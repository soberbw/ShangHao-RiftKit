//! 客户端安装发现与凭证解析。
//!
//! 只做「在哪里、能不能读到」，不发起任何网络请求。

use super::LcuLockfile;
use std::path::{Path, PathBuf};

pub fn parse_lockfile(content: &str) -> Result<LcuLockfile, String> {
    let parts: Vec<&str> = content.trim().split(':').collect();
    if parts.len() != 5 {
        return Err("lockfile 格式不符合 LeagueClient 标准 5 段结构".into());
    }
    let pid = parts[1].parse::<u32>().map_err(|_| "lockfile PID 无效")?;
    let port = parts[2].parse::<u16>().map_err(|_| "lockfile 端口无效")?;
    Ok(LcuLockfile {
        process_name: parts[0].to_string(),
        pid,
        port,
        password_ephemeral: parts[3].to_string(),
        protocol: parts[4].to_string(),
    })
}

/// 解析 Windows LeagueClientUx 命令行参数中的 --app-port 与 --remoting-auth-token（仅驻留内存，绝不写日志）
pub fn parse_ux_cmdline_credentials(cmdline: &str) -> Option<LcuLockfile> {
    let mut port: Option<u16> = None;
    let mut token: Option<String> = None;

    for raw_part in cmdline.split('"').flat_map(|seg| seg.split_whitespace()) {
        if let Some(p) = raw_part.strip_prefix("--app-port=") {
            port = p.trim().parse::<u16>().ok();
        } else if let Some(t) = raw_part.strip_prefix("--remoting-auth-token=") {
            let trimmed = t.trim();
            if !trimmed.is_empty() {
                token = Some(trimmed.to_string());
            }
        }
    }

    match (port, token) {
        (Some(p), Some(pw)) => Some(LcuLockfile {
            process_name: "LeagueClientUx".into(),
            pid: 0,
            port: p,
            password_ephemeral: pw,
            protocol: "https".into(),
        }),
        _ => None,
    }
}

/// 严格校验 LCU 请求目标仅限本机回环 127.0.0.1（严禁向任意外部域名开放无证书校验客户端）
///
/// 注意：**不能**因为路径里出现 `@` 就拒绝。聊天接口的 conversation id 本身就长这样
/// （`xxx@champ-select.pvp.net`），而我们的前缀永远是 `https://127.0.0.1:{port}`，
/// 路径里的 `@` 出现在 host 之后，改不了目标主机——之前这条误判直接让队内战报发不出去。
pub fn build_lcu_loopback_url(port: u16, path: &str) -> Result<String, String> {
    let bad = !path.starts_with('/')
        || path.starts_with("//")
        || path.contains("://")
        // 反斜杠会被 Windows 侧归一化成路径分隔符，等于绕过上面的检查
        || path.contains('\\')
        // 控制字符可以做请求行注入
        || path.chars().any(|c| c.is_control());
    if bad {
        return Err("非法 LCU 端点路径，仅允许本地相对路径".into());
    }
    Ok(format!("https://127.0.0.1:{port}{path}"))
}

/// 读 lockfile 的四种结果。
///
/// 之前只返回 Option，把「文件不存在 / 文件是空的 / 没权限读」混成一种，
/// 于是客户端只是还没登录就被告知「需要管理员重启」——这是误判，也是多余的操作。
pub(crate) enum LockfileState {
    Ok(LcuLockfile),
    /// 文件在但内容为空或解析失败：客户端正在启动 / 还没登录
    Empty,
    /// 没有文件
    Missing,
    /// 文件在但读不了：才是真正的权限隔离
    Denied,
}

pub(crate) fn read_lockfile_state(dir: &Path) -> LockfileState {
    let lf_candidates = [
        dir.join("LeagueClient").join("lockfile"),
        dir.join("lockfile"),
    ];
    let mut saw_file = false;
    let mut denied = false;
    for lf in lf_candidates {
        match std::fs::read_to_string(&lf) {
            Ok(content) => {
                saw_file = true;
                if content.trim().is_empty() {
                    continue;
                }
                if let Ok(parsed) = parse_lockfile(&content) {
                    return LockfileState::Ok(parsed);
                }
            }
            Err(err) => {
                if lf.exists() {
                    saw_file = true;
                    if err.kind() == std::io::ErrorKind::PermissionDenied {
                        denied = true;
                    }
                }
            }
        }
    }
    if denied {
        LockfileState::Denied
    } else if saw_file {
        LockfileState::Empty
    } else {
        LockfileState::Missing
    }
}

pub(crate) fn read_valid_lockfile(dir: &Path) -> Option<LcuLockfile> {
    match read_lockfile_state(dir) {
        LockfileState::Ok(parsed) => Some(parsed),
        _ => None,
    }
}

pub(crate) fn looks_like_lol_dir(dir: &Path) -> bool {
    if !dir.exists() || !dir.is_dir() {
        return false;
    }
    dir.join("LeagueClient").exists()
        || dir.join("Game").exists()
        || dir.join("TCLS").exists()
        || dir.join("LeagueClient.exe").exists()
}

#[cfg(windows)]
pub(crate) fn query_lol_path_from_registry() -> Option<PathBuf> {
    let reg_queries = [
        (r"HKCU\Software\Tencent\LOL", "InstallPath"),
        (r"HKCU\Software\Tencent\英雄联盟", "InstallPath"),
        (r"HKLM\SOFTWARE\WOW6432Node\Tencent\LOL", "InstallPath"),
        (r"HKLM\SOFTWARE\Tencent\LOL", "InstallPath"),
        (r"HKCU\Software\Riot Games\League of Legends", "Location"),
    ];
    for (key, value_name) in reg_queries {
        if let Ok(out) = crate::silent_command("reg")
            .args(["query", key, "/v", value_name])
            .output()
        {
            if out.status.success() {
                let text = crate::decode_console_output(&out.stdout);
                for line in text.lines() {
                    if line.contains(value_name) {
                        if let Some(idx) = line.find("REG_SZ") {
                            let val = line[idx + 6..].trim();
                            let p = PathBuf::from(val);
                            if p.exists() {
                                return Some(p);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

/// 从命令行里取安装目录；国服 WeGame 的 lockfile 经常是空壳，目录能从这里补。
pub(crate) fn parse_ux_install_dir(cmdline: &str) -> Option<PathBuf> {
    for raw_part in cmdline.split('"').flat_map(|seg| seg.split_whitespace()) {
        if let Some(value) = raw_part.strip_prefix("--install-directory=") {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                let path = PathBuf::from(trimmed);
                if looks_like_lol_dir(&path) {
                    return Some(path);
                }
            }
        }
    }
    None
}

#[cfg(windows)]
mod win32_cmdline {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::ptr;
    use std::slice;
    use windows_sys::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessBasicInformation, ProcessCommandLineInformation,
    };
    use windows_sys::Win32::Foundation::{CloseHandle, UNICODE_STRING};
    use windows_sys::Win32::System::Diagnostics::Debug::ReadProcessMemory;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
    };

    const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC0000004u32 as i32;
    const STATUS_BUFFER_TOO_SMALL: i32 = 0xC0000023u32 as i32;

    #[repr(C)]
    struct BasicInfo {
        exit_status: i32,
        peb_base: *mut c_void,
        affinity_mask: usize,
        base_priority: i32,
        unique_pid: usize,
        inherited_pid: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct UnicodeStringMini {
        length: u16,
        maximum_length: u16,
        buffer: *mut c_void,
    }

    fn process_name(entry: &PROCESSENTRY32W) -> String {
        let end = entry
            .szExeFile
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(entry.szExeFile.len());
        String::from_utf16_lossy(&entry.szExeFile[..end])
    }

    fn is_client_process(name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        lower.contains("leagueclientux")
            || lower == "leagueclient.exe"
            || lower.contains("riotclientux")
    }

    fn is_ux_process(name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        lower.contains("leagueclientux") || lower == "leagueclient.exe"
    }

    /// 用对局先知同款的 CreateToolhelp32Snapshot 枚举进程，不依赖 sysinfo 的进程名。
    pub(super) fn all_processes() -> Vec<(u32, String)> {
        let mut out = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot.is_null() || snapshot == usize::MAX as *mut c_void {
                return out;
            }
            let mut entry: PROCESSENTRY32W = zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot, &mut entry) == 0 {
                CloseHandle(snapshot);
                return out;
            }
            loop {
                out.push((entry.th32ProcessID, process_name(&entry)));
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
            CloseHandle(snapshot);
        }
        out
    }

    pub(super) fn client_pids(ux_only: bool) -> Vec<u32> {
        all_processes()
            .into_iter()
            .filter(|(_, name)| {
                if ux_only {
                    is_ux_process(name)
                } else {
                    is_client_process(name)
                }
            })
            .map(|(pid, _)| pid)
            .collect()
    }

    unsafe fn read_memory<T: Copy>(handle: *mut c_void, address: usize, out: &mut T) -> bool {
        ReadProcessMemory(
            handle,
            address as *const c_void,
            out as *mut T as *mut c_void,
            size_of::<T>(),
            ptr::null_mut(),
        ) != 0
    }

    /// Windows 官方的 ProcessCommandLineInformation：只要 LIMITED_INFORMATION 权限，
    /// 比读 PEB 更不容易被完整性级别挡住。对局先知当年用的是 PEB，这里作为第一优先。
    fn query_command_line_information(pid: u32) -> Option<String> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() || handle == usize::MAX as *mut c_void {
                return None;
            }
            let mut capacity = 4096usize;
            let result = loop {
                let mut buffer = vec![0u8; capacity];
                let mut needed = 0u32;
                let status = NtQueryInformationProcess(
                    handle,
                    ProcessCommandLineInformation,
                    buffer.as_mut_ptr() as *mut c_void,
                    capacity as u32,
                    &mut needed,
                );
                if status >= 0 {
                    let info = ptr::read_unaligned(buffer.as_ptr() as *const UNICODE_STRING);
                    let units = info.Length as usize / 2;
                    if info.Buffer.is_null() || units == 0 || units > 32768 {
                        break None;
                    }
                    let text = String::from_utf16_lossy(slice::from_raw_parts(info.Buffer, units));
                    break Some(text);
                }
                if (status == STATUS_INFO_LENGTH_MISMATCH || status == STATUS_BUFFER_TOO_SMALL)
                    && capacity < 65536
                {
                    capacity *= 2;
                    continue;
                }
                break None;
            };
            CloseHandle(handle);
            result
        }
    }

    /// 对局先知 hh-lol-prophet 使用的 PEB 读取路径。
    /// 参数：x64 下 PEB+0x20 是 ProcessParameters，RTL_USER_PROCESS_PARAMETERS+0x70 是 CommandLine。
    fn read_peb_command_line(pid: u32) -> Option<String> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid);
            if handle.is_null() || handle == usize::MAX as *mut c_void {
                return None;
            }
            let mut basic: BasicInfo = zeroed();
            let status = NtQueryInformationProcess(
                handle,
                ProcessBasicInformation,
                &mut basic as *mut BasicInfo as *mut c_void,
                size_of::<BasicInfo>() as u32,
                ptr::null_mut(),
            );
            if status < 0 || basic.peb_base.is_null() {
                CloseHandle(handle);
                return None;
            }

            let (params_offset, command_line_offset) = if size_of::<usize>() == 8 {
                (0x20usize, 0x70usize)
            } else {
                (0x10usize, 0x40usize)
            };
            let peb = basic.peb_base as usize;
            let mut process_params = 0usize;
            if !read_memory(handle, peb + params_offset, &mut process_params) || process_params == 0
            {
                CloseHandle(handle);
                return None;
            }

            let mut command_line: UnicodeStringMini = zeroed();
            if !read_memory(
                handle,
                process_params + command_line_offset,
                &mut command_line,
            ) || command_line.buffer.is_null()
                || command_line.length == 0
            {
                CloseHandle(handle);
                return None;
            }

            let units = command_line.length as usize / 2;
            if units > 32768 {
                CloseHandle(handle);
                return None;
            }
            let mut text = vec![0u16; units];
            let ok = ReadProcessMemory(
                handle,
                command_line.buffer,
                text.as_mut_ptr() as *mut c_void,
                command_line.length as usize,
                ptr::null_mut(),
            ) != 0;
            CloseHandle(handle);
            if !ok {
                return None;
            }
            Some(String::from_utf16_lossy(&text))
        }
    }

    pub(super) fn command_line(pid: u32) -> Option<String> {
        query_command_line_information(pid).or_else(|| read_peb_command_line(pid))
    }
}

/// Win32 直读进程命令行，拿到 LCU 凭证。
/// 对标对局先知 `services/lcu/windows.go` + `pkg/windows/process/process.go`：
/// 进程枚举用 Toolhelp32，命令行用 NtQueryInformationProcess → PEB 兜底。
#[cfg(windows)]
pub(crate) fn query_ux_cmdline_win32() -> Option<LcuLockfile> {
    for pid in win32_cmdline::client_pids(true) {
        if let Some(cmdline) = win32_cmdline::command_line(pid) {
            if let Some(cred) = parse_ux_cmdline_credentials(&cmdline) {
                return Some(cred);
            }
        }
    }
    None
}

#[cfg(not(windows))]
pub(crate) fn query_ux_cmdline_win32() -> Option<LcuLockfile> {
    None
}

/// Toolhelp32 进程发现，给状态中心用，避免 sysinfo 漏掉高权限进程。
#[cfg(windows)]
pub(crate) fn lol_client_running_win32() -> bool {
    !win32_cmdline::client_pids(false).is_empty()
}

#[cfg(not(windows))]
pub(crate) fn lol_client_running_win32() -> bool {
    false
}

/// 诊断面板用的 Win32 进程清单（PID + 进程名）。
#[cfg(windows)]
pub(crate) fn enumerate_processes_win32() -> Vec<(u32, String)> {
    win32_cmdline::all_processes()
}

#[cfg(not(windows))]
pub(crate) fn enumerate_processes_win32() -> Vec<(u32, String)> {
    Vec::new()
}

/// 命令行里带安装目录时用它补 process_install_dir。
#[cfg(windows)]
pub(crate) fn query_ux_install_dir_win32() -> Option<PathBuf> {
    for pid in win32_cmdline::client_pids(true) {
        if let Some(cmdline) = win32_cmdline::command_line(pid) {
            if let Some(dir) = parse_ux_install_dir(&cmdline) {
                return Some(dir);
            }
        }
    }
    None
}

#[cfg(not(windows))]
pub(crate) fn query_ux_install_dir_win32() -> Option<PathBuf> {
    None
}

/// 优先 Win32 直读（对局先知同款），拿不到再退回 PowerShell/WMI。
/// 以前中间还有一层 sysinfo，但它和 Win32 读的是同一份进程/命令行数据、还更常漏高权限客户端，
/// 去掉后安装包能少编译一大块进程枚举代码。
pub(crate) fn query_ux_cmdline_native() -> Option<LcuLockfile> {
    query_ux_cmdline_win32()
}

pub(crate) fn query_ux_cmdline() -> Option<LcuLockfile> {
    query_ux_cmdline_native().or_else(query_ux_cmdline_via_cim)
}

#[cfg(windows)]
pub(crate) fn query_ux_cmdline_via_cim() -> Option<LcuLockfile> {
    let out = crate::silent_command("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "(Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\" | Select-Object -First 1 -ExpandProperty CommandLine)",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = crate::decode_console_output(&out.stdout);
    parse_ux_cmdline_credentials(&text)
}

#[cfg(not(windows))]
pub(crate) fn query_ux_cmdline_via_cim() -> Option<LcuLockfile> {
    None
}

pub fn detect_lol_install_dir(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(p) = custom_path {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            let pb = PathBuf::from(trimmed);
            if pb.exists() {
                return Some(pb);
            }
        }
    }

    #[cfg(windows)]
    if let Some(reg_path) = query_lol_path_from_registry() {
        return Some(reg_path);
    }

    let subdirs = [
        r"WeGameApps\英雄联盟",
        r"WeGameApps\英雄联盟(体验服)",
        r"WeGameApps\LOL",
        r"WeGameApps\League of Legends",
        r"Tencent\英雄联盟",
        r"Program Files\Tencent\英雄联盟",
        r"Program Files (x86)\Tencent\英雄联盟",
        r"英雄联盟",
        r"Riot Games\League of Legends",
    ];
    for drive in ['C', 'D', 'E', 'F', 'G'] {
        let root = format!("{drive}:\\");
        if !Path::new(&root).exists() {
            continue;
        }
        for sub in subdirs {
            let candidate = PathBuf::from(format!("{root}{sub}"));
            if looks_like_lol_dir(&candidate) {
                return Some(candidate);
            }
        }
        let wegame_apps = PathBuf::from(format!("{root}WeGameApps"));
        if let Ok(entries) = std::fs::read_dir(&wegame_apps) {
            for entry in entries.flatten() {
                let p = entry.path();
                if looks_like_lol_dir(&p) {
                    return Some(p);
                }
            }
        }
    }
    None
}
