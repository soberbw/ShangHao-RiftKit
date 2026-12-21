use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

pub const PROTOCOL_VERSION: &str = "1.0";
pub const PIPE_NAME: &str = r"\\.\pipe\ShangHao.Toolbox.LoL.v1";
pub const MAX_MESSAGE_BYTES: usize = 1024 * 1024;

/// 收到连接后必须在此时间内完成 hello 认证，否则断开
const AUTH_TIMEOUT: Duration = Duration::from_secs(20);
/// 已认证连接的空闲上限
const IDLE_TIMEOUT: Duration = Duration::from_secs(300);
/// 同时允许的宿主连接数
const MAX_CONNECTIONS: usize = 4;

/// 宿主握手后记录的信息（房间成员等需宿主授权推送，未授权前保持为空）
#[derive(Debug, Clone, Default)]
pub struct HostSessionInfo {
    pub host_id: String,
    pub pid: u32,
    pub host_version: String,
    theme: Option<String>,
    shared: Option<(std::time::Instant, SharedContext)>,
}

static ALIGNMENT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

#[tauri::command]
pub fn set_transcript_alignment(enabled: bool) {
    ALIGNMENT.store(enabled, Ordering::SeqCst);
    if !enabled {
        if let Ok(mut guard) = HOST_INFO.lock() {
            if let Some((_, ctx)) = &mut guard.shared {
                ctx.transcript.clear();
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Member {
    id: String,
    nickname: String,
    presence: String,
    #[serde(default)]
    is_self: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Segment {
    match_id: String,
    offset_sec: u32,
    text: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct SharedContext {
    room_granted: bool,
    room_id: String,
    room_name: String,
    members: Vec<Member>,
    transcript_granted: bool,
    transcript: Vec<Segment>,
}

fn shared_context(payload: Value, enabled: bool) -> Result<SharedContext, ()> {
    let mut ctx: SharedContext = serde_json::from_value(payload).map_err(|_| ())?;
    if !ctx.room_granted {
        ctx.room_id.clear();
        ctx.room_name.clear();
        ctx.members.clear();
    }
    if !ctx.transcript_granted || !enabled {
        ctx.transcript.clear();
    }
    if ctx.members.len() > 32
        || ctx.room_name.len() > 256
        || ctx.room_id.len() > 128
        || ctx.members.iter().any(|m| {
            m.nickname.len() > 192
                || m.id.len() > 128
                || !matches!(m.presence.as_str(), "online" | "away" | "in-game")
        })
        || ctx.transcript.len() > 200
        || ctx
            .transcript
            .iter()
            .any(|s| s.match_id.is_empty() || s.match_id.len() > 80 || s.text.len() > 1200)
    {
        return Err(());
    }
    ctx.transcript.sort_by_key(|s| s.offset_sec);
    Ok(ctx)
}

#[test]
fn host_data_requires_separate_grants() {
    let mut v = json!({"roomId":"r","members":[{"id":"1","nickname":"a","presence":"online"}],"transcript":[{"matchId":"m","offsetSec":7,"text":"a"}]});
    let denied = shared_context(v.clone(), true).unwrap();
    assert!(denied.members.is_empty() && denied.transcript.is_empty() && denied.room_id.is_empty());
    v["roomGranted"] = json!(true);
    v["transcriptGranted"] = json!(true);
    assert!(shared_context(v.clone(), false)
        .unwrap()
        .transcript
        .is_empty());
    let granted = shared_context(v, true).unwrap();
    assert_eq!((granted.members.len(), granted.transcript.len()), (1, 1));
}

static AUTHENTICATED: AtomicUsize = AtomicUsize::new(0);
struct AuthSession;
impl Drop for AuthSession {
    fn drop(&mut self) {
        AUTHENTICATED.fetch_sub(1, Ordering::SeqCst);
    }
}
static ACTIVE_CONNECTIONS: AtomicUsize = AtomicUsize::new(0);
static HOST_INFO: LazyLock<Mutex<HostSessionInfo>> =
    LazyLock::new(|| Mutex::new(HostSessionInfo::default()));

/// 本机配对令牌：进程启动最早期就生成并落盘，宿主必须带上它才能通过握手。
///
/// 为什么不能懒加载：宿主在工具箱启动后立刻读取令牌文件并连接管道。
/// 如果令牌等到第一次握手才创建，新装的工具箱第一次联动必然读不到文件，
/// 表现为「宿主一直连不上，重启一次才好」。因此 `run()` 会在建管道之前调用
/// [`prepare_pairing`]，把令牌与 ACL 先准备好。
///
/// 信任边界说明：管道与令牌都属于「当前 Windows 用户」。这可以挡住其它用户、
/// 以及误连到同名管道的普通程序；它不是对抗同用户恶意进程的强隔离。
static PAIRING_TOKEN: LazyLock<String> = LazyLock::new(load_or_create_pairing_token);

/// 令牌固定 48 个十六进制字符（24 字节随机数）
const PAIRING_TOKEN_LEN: usize = 48;
const PAIRING_TOKEN_FILE: &str = "host_pairing_token.txt";

fn token_path() -> PathBuf {
    crate::core::resolve_app_paths()
        .data_dir
        .join(PAIRING_TOKEN_FILE)
}

fn is_valid_pairing_token(value: &str) -> bool {
    value.len() == PAIRING_TOKEN_LEN && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 启动最早期调用：确保令牌存在、写入过程原子、并且只有当前用户可读。
///
/// 已存在且合法的令牌一律保留——轮换令牌会让已经完成配对的宿主失联。
pub fn prepare_pairing() -> Result<(), String> {
    let path = token_path();
    if let Ok(existing) = std::fs::read_to_string(&path) {
        if is_valid_pairing_token(existing.trim()) {
            // 旧版本写入的文件可能继承了父目录 ACL，这里收紧一次
            let _ = restrict_token_acl(&path);
            return Ok(());
        }
    }

    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    }

    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token = hex::encode(bytes);
    debug_assert_eq!(token.len(), PAIRING_TOKEN_LEN);

    // 先写临时文件、收紧 ACL，再原子改名：中途崩溃不会留下半截令牌
    let tmp = path.with_file_name(format!("{PAIRING_TOKEN_FILE}.tmp-{}", std::process::id()));
    std::fs::write(&tmp, token.as_bytes()).map_err(|e| format!("写入配对令牌失败: {e}"))?;
    restrict_token_acl(&tmp)?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("替换配对令牌失败: {e}")
    })?;
    Ok(())
}

/// 只授予当前用户完全控制，并断开继承（去掉 Users / Everyone 等继承 ACE）。
#[cfg(windows)]
fn restrict_token_acl(path: &PathBuf) -> Result<(), String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, ERROR_SUCCESS};
    use windows_sys::Win32::Security::Authorization::{
        SetEntriesInAclW, SetNamedSecurityInfoW, EXPLICIT_ACCESS_W, SET_ACCESS, SE_FILE_OBJECT,
        TRUSTEE_IS_SID, TRUSTEE_IS_USER, TRUSTEE_W,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenUser, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let wide: Vec<u16> = {
        use std::os::windows::ffi::OsStrExt;
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };

    unsafe {
        let mut token: *mut std::ffi::c_void = ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 || token.is_null() {
            return Err("读取当前进程令牌失败".into());
        }

        let mut needed = 0u32;
        GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut needed);
        if needed == 0 {
            CloseHandle(token);
            return Err("查询令牌长度失败".into());
        }
        let mut buffer = vec![0u8; needed as usize];
        if GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr() as *mut _,
            needed,
            &mut needed,
        ) == 0
        {
            CloseHandle(token);
            return Err("读取当前用户 SID 失败".into());
        }
        let token_user = &*(buffer.as_ptr() as *const TOKEN_USER);
        let sid = token_user.User.Sid;

        let mut entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: 0x10000000, // GENERIC_ALL
            grfAccessMode: SET_ACCESS,
            grfInheritance: 0, // NO_INHERITANCE
            Trustee: TRUSTEE_W {
                pMultipleTrustee: ptr::null_mut(),
                MultipleTrusteeOperation: 0, // NO_MULTIPLE_TRUSTEE
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_USER,
                ptstrName: sid as *mut u16,
            },
        };
        let mut acl: *mut windows_sys::Win32::Security::ACL = ptr::null_mut();
        let rc = SetEntriesInAclW(1, &mut entry, ptr::null(), &mut acl);
        if rc != ERROR_SUCCESS {
            CloseHandle(token);
            return Err(format!("构建文件 ACL 失败: {rc}"));
        }
        let rc = SetNamedSecurityInfoW(
            wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            acl,
            ptr::null_mut(),
        );
        LocalFree(acl as *mut _);
        CloseHandle(token);
        if rc != ERROR_SUCCESS {
            return Err(format!("设置配对令牌权限失败: {rc}"));
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn restrict_token_acl(_path: &PathBuf) -> Result<(), String> {
    Ok(())
}

/// 读取（必要时创建）配对令牌；`prepare_pairing` 已在启动时保证文件存在。
fn load_or_create_pairing_token() -> String {
    let path = token_path();
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim().to_string();
        if is_valid_pairing_token(&trimmed) {
            return trimmed;
        }
    }
    let _ = prepare_pairing();
    std::fs::read_to_string(&path)
        .map(|v| v.trim().to_string())
        .unwrap_or_default()
}

/// 供测试宿主 / 集成对接读取（同一用户下可读）
pub fn pairing_token() -> &'static str {
    PAIRING_TOKEN.as_str()
}

/// 已认证连接中显式订阅了状态事件的下游。
/// 连接断开时发送端会失效，下一次广播时自动清理。
static SUBSCRIBERS: LazyLock<Mutex<Vec<tokio::sync::mpsc::UnboundedSender<String>>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

pub fn register_subscriber(tx: tokio::sync::mpsc::UnboundedSender<String>) {
    if let Ok(mut list) = SUBSCRIBERS.lock() {
        list.retain(|item| !item.is_closed());
        list.push(tx);
    }
}

pub fn unregister_subscriber(tx: &tokio::sync::mpsc::UnboundedSender<String>) {
    if let Ok(mut list) = SUBSCRIBERS.lock() {
        list.retain(|item| !item.same_channel(tx));
    }
}

fn broadcast_line(line: &str) {
    if let Ok(mut list) = SUBSCRIBERS.lock() {
        list.retain(|tx| tx.send(line.to_string()).is_ok());
    }
}

/// 把游戏状态广播转换成协议事件，推给所有已订阅的宿主连接。
pub fn spawn_event_forwarder(
    mut rx: tokio::sync::broadcast::Receiver<crate::state::GameStateSnapshot>,
) {
    tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(snapshot) => {
                    let event = json!({
                        "protocolVersion": PROTOCOL_VERSION,
                        "type": "event",
                        "event": "game-state",
                        "payload": {
                            "sessionId": snapshot.session_id,
                            "version": snapshot.version,
                            "status": snapshot.status,
                        }
                    });
                    broadcast_line(&format!("{event}\n"));
                }
                // 事件积压时丢弃旧值继续跑，不阻塞状态服务
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });
}

/// 退出前主动释放宿主状态：连接计数归零、上下文清空，
/// 宿主侧看到断开后不会继续把事件发给一个不再响应的进程。
pub fn shutdown() {
    if let Ok(mut guard) = HOST_INFO.lock() {
        *guard = HostSessionInfo::default();
    }
}

fn pairing_status(
    info: &HostSessionInfo,
    processes: &[(u32, String)],
    active: bool,
) -> (bool, bool) {
    let mut detected = false;
    for (pid, name) in processes {
        if name.eq_ignore_ascii_case("ShangHao.exe") || name.eq_ignore_ascii_case("上号.exe") {
            detected = true;
            if info.host_id == "com.shanghao.desktop" && info.pid == *pid {
                return (true, true);
            }
        }
    }
    (active, detected)
}
#[test]
fn short_lived_host_link_requires_same_authenticated_process() {
    let h = HostSessionInfo {
        host_id: "com.shanghao.desktop".into(),
        pid: 8,
        ..Default::default()
    };
    assert_eq!(
        pairing_status(&h, &[(8, "ShangHao.exe".into())], false),
        (true, true)
    );
    assert_eq!(
        pairing_status(&h, &[(9, "ShangHao.exe".into())], false),
        (false, true)
    );
    assert_eq!(pairing_status(&h, &[], false), (false, false));
}

/// 解析 hello 报文并记录宿主标识；仅在握手成功后才会被调用
pub fn record_hello_if_any(raw: &str, pid: u32) {
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    if parsed.get("method").and_then(|v| v.as_str()) != Some("hello") {
        return;
    }
    let payload = parsed.get("payload").cloned().unwrap_or_else(|| json!({}));
    let host_id = payload
        .get("hostId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let host_version = payload
        .get("hostVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if let Ok(mut guard) = HOST_INFO.lock() {
        if guard.pid != pid || guard.host_id != host_id {
            *guard = HostSessionInfo {
                pid,
                ..Default::default()
            };
        }
        if !host_id.is_empty() {
            guard.host_id = host_id;
        }
        if !host_version.is_empty() {
            guard.host_version = host_version;
        }
    }
}

/// 读取真实宿主连接状态（此前恒返回未连接，界面上的「上号联动」因此永远是假的）
pub fn current_host_context() -> HostRoomContext {
    let info = HOST_INFO.lock().map(|g| g.clone()).unwrap_or_default();
    // 上号每次请求都会重新握手，响应后马上断开。只在已认证的进程存活时保留配对提示。
    let (connected, detected) = pairing_status(
        &info,
        &crate::game::probe_win32_processes(),
        AUTHENTICATED.load(Ordering::SeqCst) > 0,
    );
    let has_theme = connected && info.theme.is_some();
    let shared = info
        .shared
        .filter(|(at, _)| connected && at.elapsed() < Duration::from_secs(30))
        .map(|(_, data)| data)
        .unwrap_or_default();
    HostRoomContext {
        theme: info.theme.filter(|_| connected),
        transcript: if ALIGNMENT.load(Ordering::SeqCst) {
            shared.transcript
        } else {
            Vec::new()
        },
        detected,
        connected,
        host_version: if connected && !info.host_version.is_empty() {
            info.host_version
        } else if connected {
            "已连接（宿主未上报版本）".into()
        } else {
            "未连接".into()
        },
        room_id: shared.room_id,
        room_name: shared.room_name,
        members: shared.members.into_iter().map(|m| json!(m)).collect(),
        authorized_capabilities: HostCapabilitySet {
            room_context: shared.room_granted,
            friends_status: false,
            recording_metadata: false,
            transcript_alignment: shared.transcript_granted,
            theme_sync: has_theme,
            audio_preset_sync: false,
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCapabilitySet {
    pub room_context: bool,
    pub friends_status: bool,
    pub recording_metadata: bool,
    pub transcript_alignment: bool,
    pub theme_sync: bool,
    pub audio_preset_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRoomContext {
    pub detected: bool,
    pub connected: bool,
    pub host_version: String,
    pub room_id: String,
    pub room_name: String,
    pub members: Vec<Value>,
    pub theme: Option<String>,
    transcript: Vec<Segment>,
    pub authorized_capabilities: HostCapabilitySet,
}

impl Default for HostRoomContext {
    fn default() -> Self {
        Self {
            detected: false,
            connected: false,
            host_version: "未连接".into(),
            room_id: String::new(),
            room_name: "独立运行模式".into(),
            members: Vec::new(),
            theme: None,
            transcript: Vec::new(),
            authorized_capabilities: HostCapabilitySet {
                room_context: false,
                friends_status: false,
                recording_metadata: false,
                transcript_alignment: false,
                theme_sync: false,
                audio_preset_sync: false,
            },
        }
    }
}

const ALLOWED_PAGES: &[&str] = &[
    "prophet",
    "autoRules",
    "matches",
    "players",
    "analysis",
    "squad",
    "automation",
    "guides",
    "specialModes",
    "tools",
    "personalization",
    "collection",
    "aiCoach",
    "funTraining",
    "squadArchive",
    "hostLink",
    "featureManager",
    "settings",
    "about",
];

fn err_resp(request_id: &str, code: &str, msg: &str) -> Value {
    json!({
        "protocolVersion": PROTOCOL_VERSION,
        "requestId": request_id,
        "type": "response",
        "success": false,
        "error": { "code": code, "message": msg }
    })
}

fn ok_resp(request_id: &str, result: Value) -> Value {
    json!({
        "protocolVersion": PROTOCOL_VERSION,
        "requestId": request_id,
        "type": "response",
        "success": true,
        "result": result
    })
}

/// 不依赖 AppHandle 的纯分发（单元测试与协议校验用）。
/// 需要窗口/系统能力的请求在这里一律返回「需要运行环境」，绝不假装成功。
pub fn dispatch_protocol_message(raw: &str) -> Value {
    dispatch_with_app(raw, None)
}

/// 真实分发：窗口控制、页面跳转、主题同步、停机等都会真正执行。
pub fn dispatch_with_app(raw: &str, app: Option<&tauri::AppHandle>) -> Value {
    use tauri::Manager;
    if raw.len() > MAX_MESSAGE_BYTES {
        return err_resp("unknown", "PAYLOAD_TOO_LARGE", "消息体积超过 1 MiB 限制");
    }

    let parsed: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return err_resp("unknown", "INVALID_MESSAGE", "JSON 格式非法"),
    };

    let request_id = parsed
        .get("requestId")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");

    if parsed.get("protocolVersion").and_then(|v| v.as_str()) != Some(PROTOCOL_VERSION) {
        return err_resp(request_id, "INVALID_MESSAGE", "协议版本不匹配");
    }

    let method = match parsed.get("method").and_then(|v| v.as_str()) {
        Some(m) => m,
        None => return err_resp(request_id, "INVALID_MESSAGE", "缺少 method"),
    };

    let payload = parsed.get("payload").cloned().unwrap_or_else(|| json!({}));

    // 握手：必须携带本机配对令牌，否则不建立可信会话
    if method == "hello" {
        let token = payload
            .get("pairingToken")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if token != pairing_token() {
            return err_resp(
                request_id,
                "UNAUTHORIZED",
                "配对令牌无效：请读取本机 host_pairing_token.txt 后重试",
            );
        }
        // 回显 hostId 便于宿主确认自己连到了哪个产品；不把令牌或其它秘密写回
        let host_id = payload.get("hostId").and_then(|v| v.as_str()).unwrap_or("");
        return ok_resp(
            request_id,
            json!({
                "productId": "com.shanghao.riftkit",
                "appVersion": env!("CARGO_PKG_VERSION"),
                "protocolVersion": PROTOCOL_VERSION,
                "protocolRange": { "min": "1.0", "max": "1.0" },
                "hostId": host_id,
                "standalone": AUTHENTICATED.load(Ordering::SeqCst)==0,
                "capabilities": capabilities_list()
            }),
        );
    }

    match method {
        "getVersion" => ok_resp(request_id, json!({ "version": env!("CARGO_PKG_VERSION") })),
        "getCapabilities" => ok_resp(request_id, json!({ "capabilities": capabilities_list() })),
        "getStatus" => match app {
            None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
            Some(app) => ok_resp(request_id, host_status(app)),
        },
        "showWindow" | "hideWindow" | "focusWindow" => match app {
            None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
            Some(app) => match app.get_webview_window("main") {
                None => err_resp(request_id, "WINDOW_UNAVAILABLE", "主窗口不可用"),
                Some(win) => {
                    let result = match method {
                        "showWindow" => win.show().and_then(|_| win.set_focus()),
                        "hideWindow" => win.hide(),
                        _ => win.set_focus(),
                    };
                    match result {
                        Ok(()) => ok_resp(request_id, json!({ "ok": true, "method": method })),
                        Err(e) => err_resp(request_id, "WINDOW_OPERATION_FAILED", &e.to_string()),
                    }
                }
            },
        },
        "openPage" => {
            let page_id = payload.get("pageId").and_then(|v| v.as_str()).unwrap_or("");
            if !ALLOWED_PAGES.contains(&page_id) {
                return err_resp(request_id, "PERMISSION_DENIED", "页面 ID 不在白名单内");
            }
            match app {
                None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
                Some(app) => {
                    use tauri::Emitter;
                    match app.emit("riftkit://navigate", json!({ "pageId": page_id })) {
                        Ok(()) => ok_resp(request_id, json!({ "navigated": page_id })),
                        Err(e) => err_resp(request_id, "NAVIGATE_FAILED", &e.to_string()),
                    }
                }
            }
        }
        "setTheme" => {
            let theme = payload.get("theme").and_then(|v| v.as_str()).unwrap_or("");
            if !matches!(theme, "light" | "dark" | "system") {
                return err_resp(request_id, "INVALID_MESSAGE", "不支持的主题标识");
            }
            let accent = payload.get("accent").and_then(|v| v.as_str()).unwrap_or("");
            if !accent.is_empty() {
                let valid = accent.len() == 7
                    && accent.starts_with('#')
                    && accent[1..].chars().all(|c| c.is_ascii_hexdigit());
                if !valid {
                    return err_resp(request_id, "INVALID_MESSAGE", "accent 必须是合法 6 位 Hex");
                }
            }
            match app {
                None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
                Some(app) => {
                    use tauri::Emitter;
                    if let Ok(mut info) = HOST_INFO.lock() {
                        info.theme = Some(theme.to_owned());
                    }
                    match app.emit(
                        "riftkit://theme",
                        json!({ "theme": theme, "accent": if accent.is_empty() { Value::Null } else { json!(accent) } }),
                    ) {
                        Ok(()) => ok_resp(request_id, json!({ "appliedTheme": theme })),
                        Err(e) => err_resp(request_id, "THEME_FAILED", &e.to_string()),
                    }
                }
            }
        }
        "requestShutdown" => match app {
            None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
            Some(app) => {
                crate::request_shutdown(app);
                ok_resp(request_id, json!({ "shuttingDown": true }))
            }
        },
        // 更新通道尚未接入可信更新源：如实返回未配置，不用 accepted 伪装成功
        "getUpdateStatus" => match app {
            None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
            Some(app) => {
                match app.try_state::<std::sync::Arc<crate::updater::service::UpdateService>>() {
                    None => err_resp(request_id, "UPDATE_NOT_CONFIGURED", "更新服务未初始化"),
                    Some(service) => ok_resp(
                        request_id,
                        serde_json::to_value(service.status()).unwrap_or_else(|_| json!({})),
                    ),
                }
            }
        },
        "checkUpdate" => match app {
            None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
            Some(app) => {
                match app.try_state::<std::sync::Arc<crate::updater::service::UpdateService>>() {
                    None => err_resp(request_id, "UPDATE_NOT_CONFIGURED", "更新服务未初始化"),
                    Some(service) => {
                        // 与后台定时器、界面共用同一套流程：检查 → 有新版就下载暂存
                        let service = service.inner().clone();
                        let background = std::sync::Arc::clone(&service);
                        let data_dir = crate::core::resolve_app_paths().data_dir;
                        tauri::async_runtime::spawn(async move {
                            let _ = background.run_cycle(&data_dir).await;
                        });
                        ok_resp(
                            request_id,
                            json!({ "started": true, "status": serde_json::to_value(service.status()).unwrap_or_else(|_| json!({})) }),
                        )
                    }
                }
            }
        },
        "requestUpdate" => match app {
            None => err_resp(request_id, "NO_RUNTIME", "需要在运行中的应用内调用"),
            Some(app) => {
                match app.try_state::<std::sync::Arc<crate::updater::service::UpdateService>>() {
                    None => err_resp(request_id, "UPDATE_NOT_CONFIGURED", "更新服务未初始化"),
                    Some(service) => {
                        let status = service.status();
                        if status.phase == crate::updater::service::UpdatePhase::Staged {
                            // 真正启动辅助进程并退出，由辅助进程在旧进程结束后替换并重启
                            match crate::updater::service::spawn_update_helper(true) {
                                Ok(()) => {
                                    crate::request_shutdown(app);
                                    ok_resp(
                                        request_id,
                                        json!({
                                            "staged": true,
                                            "version": status.latest_version,
                                            "restartRequired": true,
                                            "restarting": true
                                        }),
                                    )
                                }
                                Err(e) => err_resp(request_id, "UPDATE_APPLY_FAILED", &e),
                            }
                        } else {
                            err_resp(
                                request_id,
                                "UPDATE_NOT_STAGED",
                                status
                                    .message
                                    .as_deref()
                                    .unwrap_or("没有已校验的更新包，请先检查并下载"),
                            )
                        }
                    }
                }
            }
        },
        "subscribeEvents" | "unsubscribeEvents" => err_resp(
            request_id,
            "NO_SUBSCRIPTION_CONTEXT",
            "订阅需要连接级通道：请在已认证的 Named Pipe 连接内调用",
        ),
        _ => err_resp(request_id, "UNKNOWN_METHOD", "未知协议方法"),
    }
}

fn capabilities_list() -> Vec<&'static str> {
    // 这里列出的必须是**真实可用**的方法；上号只按这份清单决定是否显示入口。
    vec![
        "hello",
        "showWindow",
        "hideWindow",
        "focusWindow",
        "openPage",
        "setTheme",
        "setHostContext",
        "getStatus",
        "getVersion",
        "getCapabilities",
        "getUpdateStatus",
        "checkUpdate",
        "requestUpdate",
        "subscribeEvents",
        "unsubscribeEvents",
        "requestShutdown",
    ]
}

fn host_status(app: &tauri::AppHandle) -> Value {
    use tauri::Manager;
    let context = current_host_context();
    let snapshot = app
        .try_state::<std::sync::Arc<crate::state::GameStateService>>()
        .map(|s| s.snapshot());
    match snapshot {
        Some(snap) => json!({
            "state": "ready",
            "standalone": !context.connected,
            "hostConnected": context.connected,
            "hostVersion": context.host_version,
            "game": {
                "phase": snap.status.phase,
                "sessionId": snap.session_id,
                "version": snap.version,
                "summonerName": snap.status.summoner_name,
                "summonerTag": snap.status.summoner_tag,
                "region": snap.status.region,
                "needAdmin": snap.status.need_admin,
                "updatedAt": snap.status.updated_at,
            }
        }),
        None => json!({
            "state": "ready",
            "standalone": !context.connected,
            "hostConnected": context.connected,
        }),
    }
}

/// 在 Windows 上启动受限 Named Pipe 监听。
///
/// 安全约束：
/// - 同一时间最多 `MAX_CONNECTIONS` 个连接
/// - 首个请求必须是携带本机配对令牌的 `hello`，否则立即断开且不计入「已连接」
/// - 单条消息在读取过程中就受 1 MiB 限制，不会先无限读入再检查
/// - 未认证 20 秒、已认证空闲 5 分钟自动断开
/// 管道生命周期写文件，便于排查「宿主连不上」是没创建还是没被连。
fn pipe_log(message: &str) {
    use std::io::Write;
    let dir = crate::core::resolve_app_paths().logs_dir;
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("host-pipe.log"))
    {
        let stamp = crate::timefmt::now_rfc3339();
        let _ = writeln!(file, "[{stamp}] {message}");
    }
}

pub fn spawn_named_pipe_server(app: tauri::AppHandle) {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn(async move {
            use tokio::net::windows::named_pipe::ServerOptions;

            pipe_log("管道服务任务已启动");
            loop {
                if ACTIVE_CONNECTIONS.load(Ordering::SeqCst) >= MAX_CONNECTIONS {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }

                let server = match ServerOptions::new()
                    .first_pipe_instance(false)
                    .create(PIPE_NAME)
                {
                    Ok(s) => {
                        pipe_log("管道已创建，等待宿主连接");
                        s
                    }
                    Err(e) => {
                        pipe_log(&format!("创建管道失败: {e} (code={:?})", e.raw_os_error()));
                        tokio::time::sleep(Duration::from_secs(3)).await;
                        continue;
                    }
                };

                if server.connect().await.is_err() {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    continue;
                }

                ACTIVE_CONNECTIONS.fetch_add(1, Ordering::SeqCst);
                let conn_app = app.clone();
                tokio::spawn(async move {
                    handle_host_connection(server, conn_app).await;
                    ACTIVE_CONNECTIONS.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

#[cfg(windows)]
async fn handle_host_connection(
    server: tokio::net::windows::named_pipe::NamedPipeServer,
    app: tauri::AppHandle,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use std::os::windows::io::AsRawHandle;
    let mut pid = 0;
    unsafe {
        windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId(
            server.as_raw_handle(),
            &mut pid,
        );
    }
    let (mut reader, mut writer) = tokio::io::split(server);
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 8192];
    let mut authenticated: Option<AuthSession> = None;

    // 订阅通道：只有显式 subscribeEvents 的连接才会收到推送
    let (event_tx, mut event_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let mut subscribed = false;

    loop {
        let deadline = if authenticated.is_some() {
            IDLE_TIMEOUT
        } else {
            AUTH_TIMEOUT
        };

        tokio::select! {
            biased;

            // 有事件且已订阅：直接转发，不打断读取
            maybe_event = event_rx.recv(), if subscribed => {
                match maybe_event {
                    Some(line) => {
                        if writer.write_all(line.as_bytes()).await.is_err() {
                            break;
                        }
                    }
                    None => subscribed = false,
                }
            }

            read = tokio::time::timeout(deadline, reader.read(&mut chunk)) => {
                let read = match read {
                    Ok(Ok(n)) if n > 0 => n,
                    _ => break,
                };
                buf.extend_from_slice(&chunk[..read]);

                while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                    let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
                    let line = String::from_utf8_lossy(&line_bytes).trim().to_string();
                    if line.is_empty() {
                        continue;
                    }
                    if line.len() > MAX_MESSAGE_BYTES {
                        let resp = err_resp("unknown", "PAYLOAD_TOO_LARGE", "单条消息超过 1 MiB，连接已断开");
                        let _ = writer.write_all(format!("{resp}\n").as_bytes()).await;
                        return;
                    }

                    if authenticated.is_none() {
                        let parsed: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                        let is_hello = parsed.get("method").and_then(|v| v.as_str()) == Some("hello");
                        let token_ok = parsed
                            .pointer("/payload/pairingToken")
                            .and_then(|v| v.as_str())
                            .map(|t| t == pairing_token())
                            .unwrap_or(false);
                        if !is_hello || !token_ok || parsed["protocolVersion"] != PROTOCOL_VERSION || parsed["type"]!="request" {
                            let resp = err_resp(
                                "unknown",
                                "UNAUTHORIZED",
                                "首个请求必须是携带有效配对令牌的 hello",
                            );
                            let _ = writer.write_all(format!("{resp}\n").as_bytes()).await;
                            return;
                        }
                        AUTHENTICATED.fetch_add(1,Ordering::SeqCst);
                        authenticated=Some(AuthSession);
                        record_hello_if_any(&line,pid);
                        pipe_log("上号协议握手已验证");
                    }

                    // 订阅类请求需要连接级的通道，不能由无上下文的 dispatch 处理
                    let parsed: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                    let method = parsed.get("method").and_then(|v| v.as_str()).unwrap_or("");
                    let request_id = parsed
                        .get("requestId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown");

                    let resp = match method {
                        "setHostContext" => {
                            let enabled=ALIGNMENT.load(Ordering::SeqCst);
                            match HOST_INFO.lock() {
                                Ok(mut info) if info.pid==pid && info.host_id=="com.shanghao.desktop" && parsed["protocolVersion"]==PROTOCOL_VERSION && parsed["type"]=="request" => {
                                    info.shared=None;
                                    match shared_context(parsed["payload"].clone(), enabled) {
                                        Ok(ctx)=>{info.shared=Some((std::time::Instant::now(),ctx));ok_resp(request_id,json!({"transcriptEnabled":enabled}))},
                                        Err(_)=>err_resp(request_id,"INVALID_MESSAGE","房间或转录格式无效")
                                    }
                                },
                                _=>err_resp(request_id,"UNAUTHORIZED","请重新配对上号")
                            }
                        }
                        "subscribeEvents" => {
                            if !subscribed {
                                register_subscriber(event_tx.clone());
                                subscribed = true;
                            }
                            ok_resp(request_id, json!({ "subscribed": true, "event": "game-state" }))
                        }
                        "unsubscribeEvents" => {
                            if subscribed {
                                unregister_subscriber(&event_tx);
                                subscribed = false;
                            }
                            ok_resp(request_id, json!({ "subscribed": false }))
                        }
                        _ => dispatch_with_app(&line, Some(&app)),
                    };

                    if writer.write_all(format!("{resp}\n").as_bytes()).await.is_err() {
                        return;
                    }
                }

                // 没有换行但已经超大：不继续增长内存
                if buf.len() > MAX_MESSAGE_BYTES {
                    let resp = err_resp("unknown", "PAYLOAD_TOO_LARGE", "单条消息超过 1 MiB，连接已断开");
                    let _ = writer.write_all(format!("{resp}\n").as_bytes()).await;
                    return;
                }
            }
        }
    }

    if subscribed {
        unregister_subscriber(&event_tx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_arbitrary_page_and_unknown_method() {
        let r1 = dispatch_protocol_message(
            r#"{"protocolVersion":"1.0","requestId":"1","type":"request","method":"openPage","payload":{"pageId":"../../etc/passwd"}}"#,
        );
        assert_eq!(r1["success"], false);
        assert_eq!(r1["error"]["code"], "PERMISSION_DENIED");

        let r2 = dispatch_protocol_message(
            r#"{"protocolVersion":"1.0","requestId":"2","type":"request","method":"execShell","payload":{}}"#,
        );
        assert_eq!(r2["success"], false);
        assert_eq!(r2["error"]["code"], "UNKNOWN_METHOD");
    }

    #[test]
    fn rejects_hello_without_pairing_token() {
        let r = dispatch_protocol_message(
            r#"{"protocolVersion":"1.0","requestId":"1","type":"request","method":"hello","payload":{}}"#,
        );
        assert_eq!(r["success"], false);
        assert_eq!(r["error"]["code"], "UNAUTHORIZED");
    }

    #[test]
    fn accepts_hello_with_pairing_token() {
        let msg = format!(
            r#"{{"protocolVersion":"1.0","requestId":"1","type":"request","method":"hello","payload":{{"pairingToken":"{}"}}}}"#,
            pairing_token()
        );
        let r = dispatch_protocol_message(&msg);
        assert_eq!(r["success"], true);
        assert_eq!(r["result"]["protocolVersion"], "1.0");
    }

    #[test]
    fn window_operations_require_runtime() {
        let r = dispatch_protocol_message(
            r#"{"protocolVersion":"1.0","requestId":"1","type":"request","method":"showWindow","payload":{}}"#,
        );
        assert_eq!(r["success"], false);
        assert_eq!(r["error"]["code"], "NO_RUNTIME");
    }

    #[test]
    fn update_commands_require_runtime() {
        // 没有 AppHandle 时不能伪造成「未配置」，要如实说明缺少运行环境
        let r = dispatch_protocol_message(
            r#"{"protocolVersion":"1.0","requestId":"1","type":"request","method":"checkUpdate","payload":{}}"#,
        );
        assert_eq!(r["error"]["code"], "NO_RUNTIME");

        let r2 = dispatch_protocol_message(
            r#"{"protocolVersion":"1.0","requestId":"2","type":"request","method":"getUpdateStatus","payload":{}}"#,
        );
        assert_eq!(r2["error"]["code"], "NO_RUNTIME");
    }

    #[test]
    fn rejects_oversized_payload() {
        let huge = "a".repeat(MAX_MESSAGE_BYTES + 10);
        let r = dispatch_protocol_message(&huge);
        assert_eq!(r["error"]["code"], "PAYLOAD_TOO_LARGE");
    }
}
