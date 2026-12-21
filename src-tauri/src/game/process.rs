//! 进程扫描与轻量状态探测。
//!
//! 全系统进程枚举代价高，这里统一走带 TTL 的缓存，避免一次探测触发多次扫描。

use super::discovery::{
    detect_lol_install_dir, enumerate_processes_win32, lol_client_running_win32,
    query_ux_install_dir_win32, read_valid_lockfile,
};
use super::{ClientPhase, ClientStatusSnapshot};
use crate::timefmt::now_rfc3339;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// 进程枚举结果快照。全系统进程扫描很贵，而状态探测一次会触发 2~3 次，
/// 后台监听器又以 650ms 周期运行，因此统一走带 TTL 的缓存。
#[derive(Clone, Debug, Default)]
pub(crate) struct ProcessScan {
    pub(crate) lcu_running: bool,
    pub(crate) game_running: bool,
    pub(crate) wegame_detected: bool,
    pub(crate) process_install_dir: Option<PathBuf>,
}

const PROCESS_SCAN_TTL_MS: u64 = 800;

static PROCESS_SCAN_CACHE: std::sync::LazyLock<std::sync::Mutex<Option<(Instant, ProcessScan)>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(None));

pub(crate) fn cached_process_scan() -> ProcessScan {
    if let Ok(guard) = PROCESS_SCAN_CACHE.lock() {
        if let Some((at, scan)) = guard.as_ref() {
            if at.elapsed() < Duration::from_millis(PROCESS_SCAN_TTL_MS) {
                return scan.clone();
            }
        }
    }
    let scan = perform_process_scan();
    if let Ok(mut guard) = PROCESS_SCAN_CACHE.lock() {
        *guard = Some((Instant::now(), scan.clone()));
    }
    scan
}

/// 用 Win32 直接取进程映像路径。
///
/// 进程枚举统一走 Toolhelp32 + `QueryFullProcessImageNameW`
/// （只要求 PROCESS_QUERY_LIMITED_INFORMATION），高权限客户端也能拿到路径；
/// 不再引入 sysinfo，安装包能少一大块进程枚举代码。
#[cfg(windows)]
fn exe_path_by_pid(pid: u32) -> Option<std::path::PathBuf> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return None;
        }
        Some(std::path::PathBuf::from(String::from_utf16_lossy(
            &buf[..len as usize],
        )))
    }
}

#[cfg(not(windows))]
fn exe_path_by_pid(_pid: u32) -> Option<std::path::PathBuf> {
    None
}

pub(crate) fn perform_process_scan() -> ProcessScan {
    let mut scan = ProcessScan::default();
    for (pid, raw_name) in enumerate_processes_win32() {
        let name = raw_name.to_ascii_lowercase();
        if name.contains("leagueclientux")
            || name == "leagueclient.exe"
            || name.contains("riotclientux")
        {
            scan.lcu_running = true;
            if scan.process_install_dir.is_none() {
                if let Some(exe) = exe_path_by_pid(pid) {
                    scan.process_install_dir = exe
                        .parent()
                        .and_then(|p| {
                            if p.ends_with("LeagueClient") {
                                p.parent()
                            } else {
                                Some(p)
                            }
                        })
                        .map(Path::to_path_buf);
                }
            }
        } else if name == "league of legends.exe" {
            scan.game_running = true;
        } else if name.contains("wegame") {
            scan.wegame_detected = true;
        }
    }

    // Toolhelp32 在少数高权限场景也可能扫不到客户端；用命令行线索 / 安装目录再补一次。
    if !scan.lcu_running {
        scan.lcu_running = lol_client_running_win32();
    }
    if scan.process_install_dir.is_none() {
        scan.process_install_dir = query_ux_install_dir_win32();
    }
    scan
}

/// 诊断用：把与客户端相关的进程列出来（进程名 / 路径）。
/// 「客户端开着却识别不到」这类问题，只有看到实际进程名才能判断。
pub fn describe_processes() -> Vec<(u32, String, Option<String>)> {
    let mut out = Vec::new();
    let win32_processes = enumerate_processes_win32();

    for (pid, name) in win32_processes {
        let lower = name.to_ascii_lowercase();
        if lower.contains("league")
            || lower.contains("riot")
            || lower.contains("wegame")
            || lower.contains("tencent")
        {
            let exe = exe_path_by_pid(pid).map(|p| p.to_string_lossy().to_string());
            out.push((pid, name, exe));
        }
    }
    out
}

/// 命令行凭证探测结果短缓存。
///
/// `probe_client_status` 在状态轮询里每几百毫秒调一次，而读命令行要枚举进程并
/// 走 NtQueryInformationProcess（几十到几百毫秒）。每次都读会拖慢整个轮询，
/// 反而让前端首屏拿不到最新状态。这里缓存 3 秒，足够覆盖轮询频率。
static CMDLINE_CRED_CACHE: std::sync::LazyLock<std::sync::Mutex<Option<(Instant, bool)>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(None));

fn cmdline_credentials_present() -> bool {
    if let Ok(guard) = CMDLINE_CRED_CACHE.lock() {
        if let Some((at, ok)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(3) {
                return *ok;
            }
        }
    }
    let ok = crate::game::query_ux_cmdline_win32().is_some()
        || crate::game::query_ux_cmdline().is_some();
    if let Ok(mut guard) = CMDLINE_CRED_CACHE.lock() {
        *guard = Some((Instant::now(), ok));
    }
    ok
}

pub fn probe_client_status(custom_path: Option<&str>, generation: u64) -> ClientStatusSnapshot {
    let scan = cached_process_scan();
    let lcu_running = scan.lcu_running;
    let game_running = scan.game_running;
    let wegame_detected = scan.wegame_detected;
    let process_install_dir = scan.process_install_dir;

    let install_dir = process_install_dir.or_else(|| detect_lol_install_dir(custom_path));

    // 凭证判定不能只看 lockfile。
    // 国服 WeGame 环境下 lockfile 经常是 0 字节残留空壳，但进程命令行里始终带着
    // --app-port / --remoting-auth-token（对局先知也靠这个）。所以这里三条任一成立
    // 就认为客户端已就绪：有效 lockfile / Win32 命令行凭证 / CIM 兜底凭证。
    // 只认 lockfile 会把「客户端开着且能连」误判成 Login（等待登录）。
    let credentials_ready = if lcu_running {
        let lockfile_ok = install_dir
            .as_ref()
            .map(|dir| read_valid_lockfile(dir).is_some())
            .unwrap_or(false);
        lockfile_ok || cmdline_credentials_present()
    } else {
        false
    };

    let phase = if game_running {
        ClientPhase::InGame
    } else if lcu_running {
        if credentials_ready {
            ClientPhase::Lobby
        } else {
            ClientPhase::Login
        }
    } else if install_dir.is_some() {
        ClientPhase::Stopped
    } else {
        ClientPhase::NotInstalled
    };

    ClientStatusSnapshot {
        phase,
        runtime_source: "tauri-live".into(),
        install_path: install_dir.map(|p| p.to_string_lossy().to_string()),
        wegame_detected,
        summoner_name: None,
        summoner_tag: None,
        puuid: None,
        region: "国服".into(),
        patch: String::new(),
        ranked_tier: None,
        ranked_lp: None,
        current_champion_id: None,
        current_queue_id: None,
        availability: None,
        need_admin: false,
        session_generation: generation,
        client_session_id: None,
        account_session_id: None,
        lobby_session_id: None,
        match_session_id: None,
        last_error: None,
        updated_at: now_rfc3339(),
    }
}
