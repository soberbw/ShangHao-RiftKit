use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};

#[cfg(windows)]
use windows_sys::Win32::Foundation::LocalFree;
#[cfg(windows)]
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecurityRedactionReport {
    pub redacted_text: String,
    pub redactions_applied: usize,
}

/// 日志脱敏：抹除 Riot Basic 凭据、Bearer Token、sk- 密钥等敏感信息
pub fn sanitize_log_line(input: &str) -> SecurityRedactionReport {
    let mut out = input.to_string();
    let mut count = 0usize;

    for prefix in ["Bearer ", "Basic ", "sk-", "riot:"] {
        while let Some(idx) = out.find(prefix) {
            let start = idx + prefix.len();
            let end = out[start..]
                .find(|c: char| c.is_whitespace() || c == '"' || c == '\'' || c == ',')
                .map(|o| start + o)
                .unwrap_or(out.len());
            if end > start && &out[start..end] != "[REDACTED]" {
                out.replace_range(start..end, "[REDACTED]");
                count += 1;
            } else {
                break;
            }
        }
    }

    SecurityRedactionReport {
        redacted_text: out,
        redactions_applied: count,
    }
}

/// 路径穿越与非法压缩包路径校验
pub fn validate_safe_relative_path(base_dir: &Path, candidate: &str) -> Result<PathBuf, String> {
    let rel = Path::new(candidate);
    if rel.is_absolute() {
        return Err("拒绝绝对路径（路径安全校验失败）".into());
    }
    for comp in rel.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("检测到路径穿越片段（.. 或根前缀）".into());
            }
            _ => {}
        }
    }
    Ok(base_dir.join(rel))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// 脱敏展示。必须按字符边界切分：按字节切片 `&s[..4]` 在遇到中文或 emoji 密钥时会直接 panic。
pub fn mask_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}****{tail}")
}

/// Windows DPAPI 加密当前用户敏感凭据
#[cfg(windows)]
pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    if plain.is_empty() {
        return Ok(Vec::new());
    }
    unsafe {
        let mut input = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok = CryptProtectData(
            &mut input,
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 {
            return Err("Windows DPAPI CryptProtectData 加密失败".into());
        }
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let result = slice.to_vec();
        LocalFree(output.pbData as *mut _);
        Ok(result)
    }
}

#[cfg(windows)]
pub fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    if cipher.is_empty() {
        return Ok(Vec::new());
    }
    unsafe {
        let mut input = CRYPT_INTEGER_BLOB {
            cbData: cipher.len() as u32,
            pbData: cipher.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok = CryptUnprotectData(
            &mut input,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 {
            return Err("Windows DPAPI CryptUnprotectData 解密失败".into());
        }
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let result = slice.to_vec();
        LocalFree(output.pbData as *mut _);
        Ok(result)
    }
}

fn safe_key_name(key_name: &str) -> String {
    key_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn save_dpapi_secret(vault_dir: &Path, key_name: &str, secret: &str) -> Result<String, String> {
    std::fs::create_dir_all(vault_dir).map_err(|e| e.to_string())?;
    let target = vault_dir.join(format!("{}.dpapi", safe_key_name(key_name)));
    #[cfg(windows)]
    let cipher = dpapi_protect(secret.as_bytes())?;
    #[cfg(not(windows))]
    let cipher = secret.as_bytes().to_vec();

    std::fs::write(&target, &cipher).map_err(|e| e.to_string())?;
    Ok(mask_secret(secret))
}

/// 读取已加密保存的凭据；未保存过时返回 None
pub fn load_dpapi_secret(vault_dir: &Path, key_name: &str) -> Result<Option<String>, String> {
    let target = vault_dir.join(format!("{}.dpapi", safe_key_name(key_name)));
    if !target.is_file() {
        return Ok(None);
    }
    let cipher = std::fs::read(&target).map_err(|e| format!("读取凭据文件失败: {e}"))?;
    if cipher.is_empty() {
        return Ok(None);
    }
    #[cfg(windows)]
    let plain = dpapi_unprotect(&cipher)?;
    #[cfg(not(windows))]
    let plain = cipher;
    Ok(Some(String::from_utf8_lossy(&plain).to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_and_keys() {
        let res = sanitize_log_line("auth=Bearer secret_token_12345 key=sk-abcdef123456 riot:pw99");
        assert!(!res.redacted_text.contains("secret_token_12345"));
        assert!(!res.redacted_text.contains("abcdef123456"));
        assert!(!res.redacted_text.contains("pw99"));
        assert_eq!(res.redactions_applied, 3);
    }

    #[test]
    fn rejects_path_traversal() {
        let base = Path::new("C:\\AppData\\ShangHao-LoL");
        assert!(validate_safe_relative_path(base, "..\\Windows\\System32\\evil.dll").is_err());
        assert!(validate_safe_relative_path(base, "updates/patch-0.1.1.exe").is_ok());
    }

    #[test]
    fn dpapi_roundtrip_on_windows() {
        #[cfg(windows)]
        {
            let plain = b"sk-test-dpapi-987654321";
            let enc = dpapi_protect(plain).expect("encrypt");
            assert_ne!(enc, plain);
            let dec = dpapi_unprotect(&enc).expect("decrypt");
            assert_eq!(dec, plain);
        }
    }

    #[test]
    fn mask_secret_handles_multibyte_without_panic() {
        // 旧实现按字节切片，遇到中文/emoji 会 panic
        let masked = mask_secret("密钥中文测试一二三四五六");
        assert!(masked.contains("****"));
        let emoji = mask_secret("sk-🎉🎉🎉🎉🎉🎉🎉🎉");
        assert!(emoji.contains("****"));
        assert_eq!(mask_secret("short"), "****");
    }
}
