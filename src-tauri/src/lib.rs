pub mod ai;
pub mod core;
pub mod database;
pub mod features;
pub mod game;
pub mod game_data;
pub mod game_ui;
pub mod host;
#[cfg(windows)]
mod hud;
pub mod install;
mod loadout;
pub mod ocr;
pub mod performance;
pub mod security;
pub mod state;
pub mod timefmt;
pub mod updater;

use crate::ai::validate_endpoint;
use crate::core::resolve_app_paths;
use crate::database::{AppDatabase, OptimizationTxRow, PlayerNoteRow};
use crate::features::AutomationRulesConfig;
use crate::game::{ClientStatusSnapshot, FriendLiveStatus, LcuService};
use crate::host::HostRoomContext;
use crate::performance::{
    apply_reversible_optimization, restore_all_pending_optimizations, restore_optimization_by_id,
};
use crate::security::{load_dpapi_secret, save_dpapi_secret};
use crate::state::{GameStateService, GameStateSnapshot};
use serde::Serialize;
use serde_json::Value;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State, WindowEvent,
};

static LAUNCHED_SILENT: AtomicBool = AtomicBool::new(false);

/// 构造不弹出黑色控制台窗口的子进程（Windows 11 下防止触发 WindowsTerminal/conhost 弹窗）
pub fn silent_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// 将 Windows 命令行输出（可能为 GBK/CP936 OEM 编码）无损转换为 UTF-8，避免中文乱码
pub fn decode_console_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn MultiByteToWideChar(
                code_page: u32,
                flags: u32,
                multi_byte_str: *const u8,
                cb_multi_byte: i32,
                wide_char_str: *mut u16,
                cch_wide_char: i32,
            ) -> i32;
        }
        const CP_OEMCP: u32 = 1;
        if let Ok(len) = i32::try_from(bytes.len()) {
            let needed = unsafe {
                MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0)
            };
            if needed > 0 {
                let mut wide = vec![0u16; needed as usize];
                let written = unsafe {
                    MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), needed)
                };
                if written > 0 {
                    return String::from_utf16_lossy(&wide[..written as usize]);
                }
            }
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

struct AppRuntime {
    db: Arc<AppDatabase>,
    state: Arc<GameStateService>,
    updater: Arc<crate::updater::service::UpdateService>,
    vault_dir: std::path::PathBuf,
    lcu: Arc<LcuService>,
    automation_rules: Arc<tokio::sync::RwLock<AutomationRulesConfig>>,
    /// 前端生成的战力速览（头部 + 每席位一行带 puuid），选人阶段由后台核验后发到队伍聊天
    auto_broadcast: Arc<tokio::sync::RwLock<(String, crate::features::AutoBroadcastDoc)>>,
    exit_on_close: Arc<AtomicBool>,
}

/// 统一的退出入口。
///
/// 直接调用 `app.exit(0)` 时，Tauri 会先尝试关闭所有窗口，而 `on_window_event` 里的
/// `CloseRequested` 会调用 `api.prevent_close()`（为了「最小化到托盘」），
/// 结果退出请求被拦下、进程继续留在后台——这就是「点退出退不掉」的原因。
/// 因此这里先把关闭标志置为放行，回滚系统优化，再真正退出，并留一个兜底强杀。
/// 供宿主协议等外部入口触发统一退出流程
pub fn request_shutdown(app: &tauri::AppHandle) {
    shutdown_app(app);
}

fn shutdown_app(app: &tauri::AppHandle) {
    if let Some(runtime) = app.try_state::<AppRuntime>() {
        runtime.exit_on_close.store(true, Ordering::Relaxed);
        // 1) 先让状态中心停下：不再发起新的 LCU 探测
        runtime.state.stop();
        // 2) 回滚仍在生效的系统优化（电源方案等），避免留下改过的系统设置
        let _ = restore_all_pending_optimizations(&runtime.db);
        // 3) 宿主连接最后释放：外壳进程此时仍在等我们的退出事件
        host::shutdown();
        // 4) SQLite 走 WAL，关闭前落盘一次 checkpoint
        runtime.db.checkpoint();
    }
    // 5) 有已校验的暂存更新就交给辅助进程（幂等：已拉起过则直接返回）
    crate::updater::service::spawn_update_on_exit();
    app.exit(0);
    // 最后兜底：仅当事件循环仍被窗口关闭拦截时才强杀，正常路径不会走到这里
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(2500));
        std::process::exit(0);
    });
}

#[derive(Serialize)]
struct SaveKeyResult {
    ok: bool,
    masked: String,
}

#[derive(Serialize)]
struct RestoreResult {
    ok: bool,
    message: String,
}

#[derive(Serialize)]
struct ActionResult {
    ok: bool,
    message: String,
}

/// 兼容旧调用：返回状态中心的最新快照（单飞探测，不再各窗口独立请求 LCU）
#[tauri::command]
async fn get_client_status(
    app: tauri::AppHandle,
    state: State<'_, AppRuntime>,
    custom_path: Option<String>,
) -> Result<ClientStatusSnapshot, String> {
    state.state.set_custom_path(custom_path);
    Ok(state.state.refresh_once(Some(&app)).await.status)
}

/// 快照读取：不触发任何 IO，前端首屏与事件恢复用
#[tauri::command]
fn get_game_state(state: State<AppRuntime>) -> GameStateSnapshot {
    state.state.snapshot()
}

/// 按需刷新（用户点「重新探测」）
#[tauri::command]
async fn refresh_game_state(
    app: tauri::AppHandle,
    state: State<'_, AppRuntime>,
) -> Result<GameStateSnapshot, String> {
    // 用户主动刷新：跳过最小间隔与请求合并，拿到当下真实状态
    state.state.request_force_refresh();
    Ok(state.state.refresh_once(Some(&app)).await)
}

/// 跨窗口业务配置：写进 SQLite（唯一真源），再广播给所有窗口。
///
/// 之前这些配置各存各的 localStorage：主窗口改了，悬浮窗还是旧主题，
/// 两个窗口互相覆盖。现在 key 固定为 `cfg:<name>`，前端只当缓存。
#[tauri::command]
fn save_app_config(
    app: tauri::AppHandle,
    state: State<'_, AppRuntime>,
    key: String,
    value: Value,
) -> Result<(), String> {
    if key.trim().is_empty() {
        return Err("配置键不能为空".into());
    }
    let payload = value.to_string();
    state.db.set_app_setting(&format!("cfg:{key}"), &payload)?;
    let _ = app.emit(
        "riftkit://config",
        serde_json::json!({ "key": key, "value": value }),
    );
    Ok(())
}

#[tauri::command]
fn load_app_config(state: State<'_, AppRuntime>, key: String) -> Option<Value> {
    state
        .db
        .get_app_setting(&format!("cfg:{key}"))
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
}

/// 前端把关键业务流程（如选人自动导入）写进 logs/hud.log，排查「没触发 / 失败被吞」。
#[tauri::command]
fn frontend_diag(scope: String, message: String) {
    let scope: String = scope
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(24)
        .collect();
    let message: String = message
        .replace(['\r', '\n'], " ")
        .chars()
        .take(400)
        .collect();
    crate::game_ui::diag(&format!("web-{scope}"), &message);
}

/// 读取状态中心缓存的双方阵容（窗口打开时先渲染，再等事件增量）
#[tauri::command]
fn get_cached_lobby_slots(state: State<'_, AppRuntime>) -> Value {
    state.state.lobby_payload()
}

/// 设置自定义客户端路径（状态中心据此探测）
#[tauri::command]
fn set_client_path(state: State<AppRuntime>, path: Option<String>) {
    state.state.set_custom_path(path);
}

/// 读取当前账号的本地战绩。
///
/// 传了 puuid 就用它；没传（如未连接客户端）则回退到「上次使用的账号」，
/// 绝不把所有账号的战绩混在一起返回。
#[tauri::command]
fn get_cached_matches(
    state: State<AppRuntime>,
    puuid: Option<String>,
    region: Option<String>,
    limit: Option<usize>,
) -> Vec<Value> {
    let resolved = puuid.filter(|p| !p.trim().is_empty()).or_else(|| {
        state
            .db
            .get_app_setting("last_identity_puuid")
            .ok()
            .flatten()
    });
    let Some(puuid) = resolved else {
        return Vec::new();
    };
    let region = region.or_else(|| {
        state
            .db
            .get_app_setting("last_identity_region")
            .ok()
            .flatten()
    });
    // 30 只是默认展示量，本地库可以给出更多历史
    let limit = limit.unwrap_or(30).clamp(1, 500);
    state
        .db
        .list_matches_for_identity(region.as_deref(), &puuid, limit)
        .unwrap_or_default()
}

/// 本地已有战绩的账号列表（未连接客户端时供用户显式选择）
#[tauri::command]
fn list_local_identities(state: State<AppRuntime>) -> Vec<serde_json::Value> {
    state
        .db
        .list_local_identities()
        .unwrap_or_default()
        .into_iter()
        .map(|(puuid, region, last_played)| {
            serde_json::json!({ "puuid": puuid, "region": region, "lastPlayed": last_played })
        })
        .collect()
}

#[tauri::command]
async fn get_live_lobby_scout(
    state: State<'_, AppRuntime>,
    rank_lookup: Option<bool>,
) -> Result<Vec<Value>, String> {
    Ok(state
        .lcu
        .fetch_live_lobby_scout(None, rank_lookup.unwrap_or(false), None)
        .await)
}

/// 客户端匹配大厅玩家卡牌下方的大厅战绩卡：本人近期战绩 + 当前队列。
/// 不在匹配大厅（主页 / 自定义 / 云顶）返回 None。
#[tauri::command]
async fn lobby_card_scout(state: State<'_, AppRuntime>) -> Result<Option<Value>, String> {
    Ok(state.lcu.fetch_lobby_card_scout().await)
}

/// Only expand a visible slot of the current roster. Never resolve anonymous identities.
#[tauri::command]
async fn expand_player_matches(
    state: State<'_, AppRuntime>,
    slot_id: String,
    puuid: String,
) -> Result<Vec<Value>, String> {
    let lobby = state.state.lobby_payload();
    let visible = |snapshot: &Value| {
        snapshot["slots"]
            .as_array()
            .and_then(|rows| {
                rows.iter().find(|s| {
                    s["slotId"] == slot_id && s["puuid"] == puuid && s["isAnonymous"] == false
                })
            })
            .cloned()
    };
    let slot = visible(&lobby).ok_or("玩家已离开或战绩不可见")?;
    if puuid.is_empty()
        || !puuid
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err("玩家标识不可用".into());
    }
    let (creds, _, _) = state
        .lcu
        .discover_credentials_with_diag(state.state.custom_path().as_deref())
        .await;
    let (_, cred) = creds.ok_or("请先连接游戏客户端")?;
    let games = state
        .lcu
        .fetch_recent_matches_by_puuid(&cred, &puuid, 100)
        .await?;
    let latest = state.state.lobby_payload();
    if latest["sessionId"] != lobby["sessionId"] || visible(&latest).is_none() {
        return Err("对局已切换".into());
    }
    Ok(game::LcuService::parse_lcu_match_list(
        &games,
        &puuid,
        slot["displayName"].as_str().unwrap_or(""),
        slot["roleLabel"].as_str().unwrap_or("FLEX"),
        if slot["team"] == "blue" { 100 } else { 200 },
        100,
    ))
}

#[tauri::command]
async fn lookup_summoner_matches(
    state: State<'_, AppRuntime>,
    query: String,
    rank_lookup: Option<bool>,
) -> Result<Value, String> {
    match state
        .lcu
        .lookup_summoner_matches(None, &query, rank_lookup.unwrap_or(false))
        .await
    {
        Ok(slot) => Ok(serde_json::json!({ "ok": true, "slot": slot })),
        Err(msg) => Ok(serde_json::json!({ "ok": false, "message": msg })),
    }
}

/// 实机拉取本人近期对局并写入本地 SQLite 缓存（此前 match_cache 没有任何写入路径）
/// 战绩缓存结构版本：v2 起每场带完整 10 人统计（MVP/SVP、最高输出、KDA 三项队内第一）。
/// 旧版缓存只有本人数据，这些标注永远算不出来；版本不一致时自动强制整批重建一次。
const MATCH_CACHE_SCHEMA: &str = "2";

#[tauri::command]
async fn sync_self_matches(
    state: State<'_, AppRuntime>,
    limit: Option<usize>,
    force: Option<bool>,
) -> Result<usize, String> {
    let requested = limit.unwrap_or(30).clamp(1, 200);
    let schema_stale = state
        .db
        .get_app_setting("match_cache_schema")
        .ok()
        .flatten()
        .as_deref()
        != Some(MATCH_CACHE_SCHEMA);
    // 旧缓存整批重拉：本地旧库最多 100 条，拉满 100 场才能全部覆盖成带队友数据的版本
    let effective_limit = if schema_stale {
        requested.max(100)
    } else {
        requested
    };
    if force.unwrap_or(false) || schema_stale {
        // 刚结算那一场会被 120 秒 TTL 缓存挡住，强制同步时必须先失效
        state.lcu.invalidate_match_cache().await;
    }
    let records = state
        .lcu
        .fetch_self_matches_for_cache(None, effective_limit)
        .await
        .map_err(|e| format!("同步战绩失败：{e}"))?;
    let mut written = 0usize;
    let mut enriched = 0usize;
    let mut mvp_svp = 0usize;
    let mut last_puuid: Option<String> = None;
    for (match_id, queue_id, played_at, mut payload) in records {
        // 把 matchId 一起写进快照：前端之前只有「下标」可用来定位某一场，
        // 列表一变就指错比赛（AI 复盘尤其依赖稳定身份）
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("matchId".into(), serde_json::json!(match_id.clone()));
        }
        let Some(puuid) = payload.get("puuid").and_then(|v| v.as_str()) else {
            continue;
        };
        if puuid.is_empty() {
            continue;
        }
        if state
            .db
            .upsert_match_cache(&match_id, "CN", queue_id, puuid, &payload, &played_at)
            .is_ok()
        {
            written += 1;
            if payload
                .get("teamDamage")
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
                > 0
            {
                enriched += 1;
            }
            if payload.get("mvp").and_then(|v| v.as_bool()) == Some(true)
                || payload.get("svp").and_then(|v| v.as_bool()) == Some(true)
            {
                mvp_svp += 1;
            }
            last_puuid = Some(puuid.to_string());
        }
    }
    if written > 0 {
        crate::game_ui::diag(
            "matches",
            &format!(
                "sync requested={requested} effective={effective_limit} stale={schema_stale} written={written} enriched={enriched} mvp_svp={mvp_svp}"
            ),
        );
    }
    if written > 0 && schema_stale {
        let _ = state
            .db
            .set_app_setting("match_cache_schema", MATCH_CACHE_SCHEMA);
    }
    // 记录「上次使用的账号」，离线时据此回放该账号的战绩而不是混在一起
    if let Some(puuid) = last_puuid {
        let _ = state.db.set_app_setting("last_identity_puuid", &puuid);
        let _ = state.db.set_app_setting("last_identity_region", "CN");
    }
    Ok(written)
}

#[tauri::command]
async fn get_lcu_friends_live(
    state: State<'_, AppRuntime>,
    watched_puuids: Option<Vec<String>>,
) -> Result<Vec<FriendLiveStatus>, String> {
    let watched = watched_puuids.unwrap_or_default();
    Ok(state.lcu.get_friends_live(None, &watched).await)
}

#[tauri::command]
async fn set_lcu_availability(
    state: State<'_, AppRuntime>,
    availability: String,
) -> Result<ActionResult, String> {
    match state.lcu.set_availability(None, &availability).await {
        Ok(msg) => Ok(ActionResult {
            ok: true,
            message: msg,
        }),
        Err(msg) => Ok(ActionResult {
            ok: false,
            message: msg,
        }),
    }
}

#[tauri::command]
async fn set_lcu_profile_background(
    state: State<'_, AppRuntime>,
    skin_id: i64,
) -> Result<ActionResult, String> {
    match state.lcu.set_profile_background(None, skin_id).await {
        Ok(msg) => Ok(ActionResult {
            ok: true,
            message: msg,
        }),
        Err(msg) => Ok(ActionResult {
            ok: false,
            message: msg,
        }),
    }
}

#[tauri::command]
async fn send_lcu_lobby_chat(
    state: State<'_, AppRuntime>,
    lines: Vec<String>,
) -> Result<ActionResult, String> {
    match state
        .lcu
        .send_champ_select_chat(state.state.custom_path().as_deref(), lines)
        .await
    {
        Ok(msg) => Ok(ActionResult {
            ok: true,
            message: msg,
        }),
        Err(msg) => Ok(ActionResult {
            ok: false,
            message: msg,
        }),
    }
}

#[tauri::command]
async fn grab_aram_bench_champion(
    state: State<'_, AppRuntime>,
    champion_id: i64,
) -> Result<ActionResult, String> {
    let (cred_opt, _, need_admin) = state
        .lcu
        .discover_credentials_with_diag(state.state.custom_path().as_deref())
        .await;
    let Some((_dir, cred)) = cred_opt else {
        return Ok(ActionResult {
            ok: false,
            message: if need_admin {
                "国服客户端以管理员权限运行，暂时无法使用自动换人".into()
            } else {
                "仅运行中的客户端支持大乱斗替补换人".into()
            },
        });
    };
    match crate::features::grab_aram_bench_champion(&state.lcu, &cred, champion_id).await {
        Ok(msg) => Ok(ActionResult {
            ok: true,
            message: msg,
        }),
        Err(msg) => Ok(ActionResult {
            ok: false,
            message: msg,
        }),
    }
}

/// 截取屏幕指定区域并用 Windows 原生中文 OCR 识别文字。
/// 只读屏幕像素，不读游戏内存、不模拟键鼠、不改游戏文件。
/// 供海克斯三选一浮层识别当前三个选项使用。
#[tauri::command]
async fn ocr_capture_region(
    state: State<'_, AppRuntime>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    game: [i32; 4],
    window: tauri::WebviewWindow,
) -> Result<crate::ocr::OcrCapture, String> {
    let status = state.state.snapshot().status;
    let draft = status.phase == game::ClientPhase::ChampSelect;
    if window.label() != "augment-overlay"
        || status.current_queue_id != Some(2400)
        || !(draft || status.phase == game::ClientPhase::InGame)
        || !state.automation_rules.read().await.haidou_hud
        || x < game[0]
        || y < game[1]
        || width <= 0
        || height <= 0
        || x.saturating_add(width) > game[0].saturating_add(game[2])
        || y.saturating_add(height) > game[1].saturating_add(game[3])
    {
        return Err("未处于海斗识别阶段".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if hud::foreground(draft) != Some(game) {
            return Err("游戏已切出".to_string());
        }
        Ok(crate::ocr::capture_and_recognize(
            x,
            y,
            width,
            height,
            Some(if draft { 170 } else { 130 }),
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
/// 局内公开数据（127.0.0.1:2999）：只读、免鉴权，不包含战争迷雾外的信息。
#[tauri::command]
async fn live_game_data(state: tauri::State<'_, AppRuntime>) -> Result<Value, String> {
    state.lcu.live_all_game_data().await
}

#[tauri::command]
fn present_hud(
    window: tauri::WebviewWindow,
    epoch: u64,
    kind: String,
    labels: Vec<hud::Label>,
) -> Result<(), String> {
    hud::present(window, epoch, kind, labels)
}

#[cfg(not(windows))]
#[tauri::command]
fn present_hud() {}

/// 按住 Tab 的战况分析长框是否应显示（前端轮询，避免隐藏窗口漏事件）。
#[tauri::command]
fn tactics_state() -> bool {
    #[cfg(windows)]
    {
        hud::tactics_visible()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BuildPanelState {
    show: bool,
    fountain_hint: bool,
}

/// 出装跟随浮窗是否可见 + 泉水停留提醒是否该显示（前端轮询，避免隐藏窗口漏事件）。
#[tauri::command]
fn build_state() -> BuildPanelState {
    #[cfg(windows)]
    {
        BuildPanelState {
            show: hud::build_visible(),
            fountain_hint: hud::build_fountain_hint(),
        }
    }
    #[cfg(not(windows))]
    {
        BuildPanelState {
            show: false,
            fountain_hint: false,
        }
    }
}

/// 前端渲染完战况面板内容后的确认：由后端把已排好位置的窗口显示出来
#[tauri::command]
fn tactics_ready(app: tauri::AppHandle) {
    #[cfg(windows)]
    hud::reveal_tactics(&app);
    #[cfg(not(windows))]
    let _ = app;
}

/// 前端渲染完出装跟随内容后的确认
#[tauri::command]
fn build_ready(app: tauri::AppHandle) {
    #[cfg(windows)]
    hud::reveal_build(&app);
    #[cfg(not(windows))]
    let _ = app;
}

/// 记录一个敌方召唤师技能倒计时（Tab 战况面板里点击技能图标触发）。
#[tauri::command]
fn start_spell_timer(
    key: String,
    champion: String,
    spell_id: u32,
    spell_name: String,
    seconds: u32,
) {
    #[cfg(windows)]
    hud::start_spell_timer(&key, &champion, spell_id, &spell_name, seconds);
    #[cfg(not(windows))]
    let _ = (key, champion, spell_id, spell_name, seconds);
}

/// 取消一个召唤师技能倒计时（右键技能图标触发）。
#[tauri::command]
fn cancel_spell_timer(key: String) {
    #[cfg(windows)]
    hud::cancel_spell_timer(&key);
    #[cfg(not(windows))]
    let _ = key;
}

/// 当前还在倒计时的召唤师技能列表（Tab 战况面板显示用）。
#[cfg(windows)]
#[tauri::command]
fn spell_timers_state() -> Vec<hud::SpellTimerStatus> {
    hud::spell_timers_state()
}

#[cfg(not(windows))]
#[tauri::command]
fn spell_timers_state() -> Vec<serde_json::Value> {
    Vec::new()
}

/// 最近一条「技能快好了」单行提醒（提醒窗轮询兜底用）。
#[cfg(windows)]
#[tauri::command]
fn latest_spell_alert() -> Option<(u64, hud::SpellAlert)> {
    hud::latest_spell_alert()
}

#[cfg(not(windows))]
#[tauri::command]
fn latest_spell_alert() -> Option<(u64, serde_json::Value)> {
    None
}

/// 提醒窗把内容画好后回调，后端确认序号未过期才显示窗口。
#[tauri::command]
fn spell_alert_ready(app: tauri::AppHandle, epoch: u64) {
    #[cfg(windows)]
    hud::spell_alert_ready(&app, epoch);
    #[cfg(not(windows))]
    let _ = (app, epoch);
}

/// 技能计时侧栏当前的显示模式与收起/展开按键名（侧栏顶部展示用）。
#[cfg(windows)]
#[tauri::command]
fn spell_dock_info() -> hud::SpellDockInfo {
    hud::spell_dock_info()
}

#[cfg(not(windows))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SpellDockInfoStub {
    tab_mode: bool,
    key_label: String,
}

#[cfg(not(windows))]
#[tauri::command]
fn spell_dock_info() -> SpellDockInfoStub {
    SpellDockInfoStub {
        tab_mode: false,
        key_label: "F9".into(),
    }
}

/// 选人阶段快照：候选英雄卡 / 双方队伍 / 备战席 / 是否轮到自己。
/// 纯只读，凭证拿不到时返回 active=false，前端据此显示等待状态。
#[tauri::command]
async fn get_draft_snapshot(
    state: State<'_, AppRuntime>,
) -> Result<crate::game::DraftSnapshot, String> {
    Ok(state.lcu.fetch_draft_snapshot(None).await)
}

/// 手动锁定指定英雄：在轮到自己的 pick 动作上提交，走 LCU 公开接口。
/// 不模拟键鼠、不读内存。复用与自动选人一致的两步提交流程。
#[tauri::command]
async fn lock_in_champion(
    state: State<'_, AppRuntime>,
    champion_id: i64,
) -> Result<ActionResult, String> {
    if champion_id <= 0 {
        return Ok(ActionResult {
            ok: false,
            message: "英雄无效".into(),
        });
    }
    let (cred_opt, _, need_admin) = state
        .lcu
        .discover_credentials_with_diag(state.state.custom_path().as_deref())
        .await;
    let Some((_dir, cred)) = cred_opt else {
        return Ok(ActionResult {
            ok: false,
            message: if need_admin {
                "客户端以管理员权限运行，暂时无法锁定英雄".into()
            } else {
                "仅运行中的客户端支持锁定英雄".into()
            },
        });
    };

    // 只处理轮到自己的 pick 动作，避免误提交别人的动作
    let session = match state
        .lcu
        .lcu_request(
            &cred,
            reqwest::Method::GET,
            "/lol-champ-select/v1/session",
            None,
        )
        .await
    {
        Ok(s) => s,
        Err(e) => {
            return Ok(ActionResult {
                ok: false,
                message: format!("读取选人会话失败：{e}"),
            })
        }
    };
    let self_cell = session
        .get("localPlayerCellId")
        .and_then(|v| v.as_i64())
        .unwrap_or(-1);
    let mut action_id: Option<i64> = None;
    let mut has_self_pick_action = false;
    if let Some(actions) = session.get("actions").and_then(|v| v.as_array()) {
        'outer: for group in actions.iter().filter_map(|g| g.as_array()) {
            for action in group {
                let is_pick = action.get("type").and_then(|v| v.as_str()) == Some("pick");
                let is_self = action
                    .get("actorCellId")
                    .and_then(|v| v.as_i64())
                    .map(|c| c == self_cell)
                    .unwrap_or(false);
                if is_pick && is_self {
                    has_self_pick_action = true;
                }

                let in_progress = features::action_live(action);
                let completed = action
                    .get("completed")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if is_pick && is_self && in_progress && !completed {
                    action_id = action.get("id").and_then(|v| v.as_i64());
                    break 'outer;
                }
            }
        }
    }

    // 大乱斗/海斗没有 pick 动作，但确实有备战席：走换人接口。
    // 常规排位只是还没轮到自己时，不能误调备战席换人，否则会给出误导性的失败提示。
    let bench_available = session
        .get("benchChampions")
        .and_then(|v| v.as_array())
        .map(|arr| !arr.is_empty())
        .unwrap_or(false);
    let Some(action_id) = action_id else {
        if has_self_pick_action && !bench_available {
            return Ok(ActionResult {
                ok: false,
                message: "还没轮到你选人，请稍候再锁定".into(),
            });
        }
        return match crate::features::grab_aram_bench_champion(&state.lcu, &cred, champion_id).await
        {
            Ok(msg) => Ok(ActionResult {
                ok: true,
                message: msg,
            }),
            Err(msg) => Ok(ActionResult {
                ok: false,
                message: msg,
            }),
        };
    };

    // 两步提交，和自动选人一致：先设置选择，再完成动作
    let _ = state
        .lcu
        .lcu_request(
            &cred,
            reqwest::Method::PATCH,
            "/lol-champ-select/v1/session/my-selection",
            Some(serde_json::json!({ "championId": champion_id })),
        )
        .await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    match state
        .lcu
        .lcu_request(
            &cred,
            reqwest::Method::PATCH,
            &format!("/lol-champ-select/v1/session/actions/{action_id}"),
            Some(serde_json::json!({ "championId": champion_id, "completed": true })),
        )
        .await
    {
        Ok(_) => Ok(ActionResult {
            ok: true,
            message: format!("已提交锁定英雄 #{champion_id}"),
        }),
        Err(e) => Ok(ActionResult {
            ok: false,
            message: format!("锁定失败：{e}"),
        }),
    }
}

#[tauri::command]
async fn sync_automation_rules(
    state: State<'_, AppRuntime>,
    config: AutomationRulesConfig,
) -> Result<(), String> {
    hud::set_auto_requeue(config.auto_requeue);
    let mut guard = state.automation_rules.write().await;
    *guard = config;
    Ok(())
}

#[tauri::command]
fn list_player_notes(state: State<AppRuntime>) -> Result<Vec<PlayerNoteRow>, String> {
    state.db.list_player_notes()
}

#[tauri::command]
fn upsert_player_note(
    state: State<AppRuntime>,
    player_key: String,
    alias: String,
    tags: Vec<String>,
    pinned: bool,
) -> Result<(), String> {
    state
        .db
        .upsert_player_note(&player_key, &alias, &tags, pinned)
}

#[tauri::command]
fn delete_player_note(state: State<AppRuntime>, player_key: String) -> Result<(), String> {
    state.db.delete_player_note(&player_key)
}

#[tauri::command]
fn publish_host_game_status(_summary: Value) -> ActionResult {
    // 助手 → 宿主方向的 publishGameStatus 尚未实现，如实返回未生效而不是伪装成功
    ActionResult {
        ok: false,
        message: "对局状态上报通道尚未接通（助手→宿主 publishGameStatus 未实现），本次未同步"
            .into(),
    }
}

#[tauri::command]
fn apply_optimization(
    state: State<AppRuntime>,
    target: String,
    target_value: String,
    dry_run: bool,
) -> Result<OptimizationTxRow, String> {
    apply_reversible_optimization(&state.db, &target, &target_value, dry_run)
}

#[tauri::command]
fn restore_optimization(state: State<AppRuntime>, tx_id: String) -> Result<RestoreResult, String> {
    // 按事务 ID 精确回滚；传入 "all" 时才回滚全部待恢复项
    let count = if tx_id == "all" {
        restore_all_pending_optimizations(&state.db)?
    } else {
        restore_optimization_by_id(&state.db, &tx_id)?
    };
    Ok(RestoreResult {
        ok: true,
        message: if count == 0 {
            format!("未找到待恢复的事务 {tx_id}")
        } else {
            format!("已回滚事务 {tx_id}（共 {count} 项记录）")
        },
    })
}

#[tauri::command]
fn save_ai_key_secure(
    state: State<AppRuntime>,
    provider: String,
    api_key: String,
    endpoint: Option<String>,
) -> Result<SaveKeyResult, String> {
    let masked = save_dpapi_secret(&state.vault_dir, &provider, &api_key)?;
    // 把密钥与「它属于哪个服务地址」绑定，避免更换地址后旧密钥被静默发到新主机
    if let Some(endpoint) = endpoint.filter(|e| !e.trim().is_empty()) {
        let normalized = validate_endpoint(&endpoint)?;
        if let Some(origin) = crate::ai::endpoint_origin(&normalized) {
            let _ = state.db.set_app_setting("ai_endpoint_origin", &origin);
        }
    }
    Ok(SaveKeyResult { ok: true, masked })
}

/// 是否已配置过该提供方的密钥（只回传布尔与脱敏值，绝不回传明文）
#[tauri::command]
fn ai_key_status(state: State<AppRuntime>, provider: String) -> Result<Value, String> {
    let secret = load_dpapi_secret(&state.vault_dir, &provider)?;
    Ok(match secret {
        Some(key) if !key.is_empty() => serde_json::json!({
            "configured": true,
            "masked": crate::security::mask_secret(&key)
        }),
        _ => serde_json::json!({ "configured": false, "masked": "" }),
    })
}

/// 调用模型前的统一校验：规范化地址、检查模型名/事实、取密钥并确认 Key 没被带到新主机
fn prepare_ai_call(
    state: &AppRuntime,
    endpoint: &str,
    model: &str,
    facts: &str,
) -> Result<(String, String, Option<String>), String> {
    let normalized = validate_endpoint(endpoint)?;
    let model_name = model.trim().to_string();
    if model_name.is_empty() {
        return Err("请先填写模型名称".into());
    }
    if facts.trim().is_empty() {
        return Err("没有可分析的对局事实".into());
    }
    let api_key = load_dpapi_secret(&state.vault_dir, "user_ai_provider")?;
    // 地址变了就不再携带旧密钥：否则一次误填、或恶意替换地址，都会把 Key 发给新主机
    if api_key.is_some() {
        let saved_origin = state
            .db
            .get_app_setting("ai_endpoint_origin")
            .ok()
            .flatten();
        let current_origin = crate::ai::endpoint_origin(&normalized);
        if let (Some(saved), Some(current)) = (saved_origin, current_origin) {
            if saved != current {
                return Err(
                    "模型服务地址已更换。为避免把原有密钥发送到新地址，请重新保存一次密钥。".into(),
                );
            }
        }
    }
    Ok((normalized, model_name, api_key))
}

/// 调用用户自配的 OpenAI 兼容接口做赛后复盘；未配置密钥也能调用本地模型
#[tauri::command]
async fn analyze_match_with_ai(
    state: State<'_, AppRuntime>,
    endpoint: String,
    model: String,
    facts: String,
) -> Result<String, String> {
    let (normalized, model_name, api_key) =
        prepare_ai_call(state.inner(), &endpoint, &model, &facts)?;
    crate::ai::analyze(&normalized, &model_name, api_key.as_deref(), &facts).await
}

/// 局内按住 Tab 的战况分析实时 AI 建议：短超时、只要 2 条立刻可执行的短建议
#[tauri::command]
async fn analyze_live_tactics(
    state: State<'_, AppRuntime>,
    endpoint: String,
    model: String,
    facts: String,
) -> Result<String, String> {
    let (normalized, model_name, api_key) =
        prepare_ai_call(state.inner(), &endpoint, &model, &facts)?;
    crate::ai::analyze_live(&normalized, &model_name, api_key.as_deref(), &facts).await
}

#[tauri::command]
fn record_teammates(
    state: State<AppRuntime>,
    account_puuid: Option<String>,
    region: Option<String>,
    match_key: Option<String>,
    self_team: Option<String>,
    entries: Vec<serde_json::Value>,
) -> Result<usize, String> {
    let account = account_puuid.unwrap_or_default();
    let match_key = match_key.unwrap_or_default();
    let self_team = self_team.unwrap_or_else(|| "blue".into());
    let region = region.unwrap_or_else(|| "CN".into());

    let rows: Vec<crate::database::TeammateEntry> = entries
        .into_iter()
        .filter_map(|entry| {
            let puuid = entry.get("puuid").and_then(|v| v.as_str())?.to_string();
            if puuid.trim().is_empty() {
                return None;
            }
            Some(crate::database::TeammateEntry {
                puuid,
                display_name: entry
                    .get("displayName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                champion_id: entry
                    .get("championId")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0),
                team: entry
                    .get("team")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                mode: entry
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                won: entry.get("won").and_then(|v| v.as_bool()),
                completed: entry
                    .get("completed")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
            })
        })
        .collect();

    state
        .db
        .record_teammates(&account, &region, &match_key, &self_team, &rows)
}

/// 同队档案：按当前账号隔离
#[tauri::command]
fn list_teammates(
    state: State<AppRuntime>,
    account_puuid: Option<String>,
) -> Result<Vec<Value>, String> {
    state
        .db
        .list_teammates(&account_puuid.unwrap_or_default(), 50)
}

/// 保存单局 AI 复盘（按账号 + 比赛隔离）
#[tauri::command]
fn save_ai_report(
    state: State<AppRuntime>,
    id: String,
    account_puuid: String,
    match_id: String,
    model: String,
    report: Value,
) -> Result<(), String> {
    state
        .db
        .save_ai_report(&id, &account_puuid, &match_id, &model, &report)
}

#[tauri::command]
fn list_ai_reports(
    state: State<AppRuntime>,
    account_puuid: String,
    match_id: String,
) -> Result<Vec<Value>, String> {
    state.db.list_ai_reports(&account_puuid, &match_id, 20)
}

/// 读取外部游戏数据包（无包时返回 null，前端继续用内置数据）
static GAME_DATA_PACKAGE_CACHE: std::sync::OnceLock<std::sync::Mutex<Option<Value>>> =
    std::sync::OnceLock::new();

#[tauri::command]
async fn load_game_data_package() -> Result<Option<Value>, String> {
    if let Some(cached) = GAME_DATA_PACKAGE_CACHE
        .get_or_init(|| std::sync::Mutex::new(None))
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
    {
        return Ok(Some(cached));
    }
    // 读盘与校验放到阻塞线程池，避免外部资料包较大时卡住 IPC / 其他窗口
    let loaded = tauri::async_runtime::spawn_blocking(|| {
        crate::game_data::load_package(&crate::core::resolve_app_paths().data_dir)
    })
    .await
    .map_err(|e| e.to_string())??;
    if let Some(ref value) = loaded {
        if let Ok(mut guard) = GAME_DATA_PACKAGE_CACHE
            .get_or_init(|| std::sync::Mutex::new(None))
            .lock()
        {
            *guard = Some(value.clone());
        }
    }
    Ok(loaded)
}

/// 检查远端资料包（默认走项目自己的 release 资产）
#[tauri::command]
async fn check_game_data_update(manifest_url: Option<String>) -> Result<serde_json::Value, String> {
    let url = manifest_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| crate::game_data::DEFAULT_DATA_MANIFEST_URL.to_string());
    let (_, info) = crate::game_data::fetch_remote_manifest(&url).await?;
    Ok(serde_json::json!({
        "manifestUrl": url,
        "version": info.version,
        "patch": info.patch,
        "generatedAt": info.generated_at,
        "files": info.files,
    }))
}

/// 下载并安装远端资料包：逐文件校验 SHA-256 与条目数，全部通过才替换
#[tauri::command]
async fn apply_game_data_update(manifest_url: Option<String>) -> Result<serde_json::Value, String> {
    let url = manifest_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| crate::game_data::DEFAULT_DATA_MANIFEST_URL.to_string());
    let paths = crate::core::resolve_app_paths();
    let info = crate::game_data::install_remote_package(&url, &paths.data_dir).await?;
    if let Some(cell) = GAME_DATA_PACKAGE_CACHE.get() {
        if let Ok(mut guard) = cell.lock() {
            *guard = None;
        }
    }
    Ok(serde_json::json!({
        "version": info.version,
        "patch": info.patch,
        "files": info.files,
    }))
}

/// 连接诊断：把「找进程 → 读凭据 → 打接口 → 找聊天室」每一步的结果摊开。
///
/// 之前只有一句「客户端未识别」，用户和我们都只能猜；现在能看到卡在哪一步。
#[tauri::command]
async fn client_diagnostics(state: State<'_, AppRuntime>) -> Result<serde_json::Value, String> {
    let processes: Vec<serde_json::Value> = crate::game::describe_processes()
        .into_iter()
        .map(|(pid, name, exe)| serde_json::json!({ "pid": pid, "name": name, "exe": exe }))
        .collect();

    let scan_dir = crate::game::cached_process_scan();
    let install_dir = scan_dir
        .process_install_dir
        .clone()
        .or_else(|| crate::game::detect_lol_install_dir(None));

    let lockfile = install_dir
        .as_ref()
        .map(|dir| match crate::game::read_lockfile_state(dir) {
            crate::game::LockfileState::Ok(_) => "ok",
            crate::game::LockfileState::Empty => "empty",
            crate::game::LockfileState::Missing => "missing",
            crate::game::LockfileState::Denied => "denied",
        })
        .unwrap_or("no-dir");

    let cmdline_win32 = crate::game::query_ux_cmdline_win32();
    let cmdline_native = cmdline_win32
        .clone()
        .or_else(crate::game::query_ux_cmdline_native);
    let cmdline = cmdline_native
        .clone()
        .or_else(crate::game::query_ux_cmdline_via_cim);
    let mut https_ok = false;
    let mut conversation: Option<String> = None;
    let mut https_error: Option<String> = None;

    let (cred_opt, _, _) = state
        .lcu
        .discover_credentials_with_diag(state.state.custom_path().as_deref())
        .await;
    if let Some((_dir, cred)) = cred_opt {
        match state
            .lcu
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-chat/v1/conversations",
                None,
            )
            .await
        {
            Ok(list) => {
                https_ok = true;
                conversation = list.as_array().and_then(|arr| {
                    arr.iter()
                        .find(|c| c.get("type").and_then(|t| t.as_str()) == Some("championSelect"))
                        .and_then(|c| c.get("id").and_then(|id| id.as_str()))
                        .map(|s| s.to_string())
                });
            }
            Err(e) => https_error = Some(e),
        }
    }

    Ok(serde_json::json!({
        "processes": processes,
        "lcuRunning": scan_dir.lcu_running,
        "lcuRunningWin32": crate::game::lol_client_running_win32(),
        "installDir": install_dir.map(|p| p.to_string_lossy().to_string()),
        "lockfile": lockfile,
        "cmdlineSource": if cmdline_win32.is_some() {
            "win32"
        } else if cmdline_native.is_some() {
            "native"
        } else if cmdline.is_some() {
            "cim"
        } else {
            "none"
        },
        "cmdlinePort": cmdline.as_ref().map(|c| c.port),
        "cmdlineToken": cmdline.as_ref().map(|c| {
            let t = &c.password_ephemeral;
            if t.len() <= 6 { "***".to_string() } else { format!("{}***{}", &t[..3], &t[t.len()-3..]) }
        }),
        "httpsOk": https_ok,
        "httpsError": https_error,
        "champSelectConversation": conversation,
    }))
}

/// 把推荐出装写进客户端的「配装方案」。
///
/// 这是 LCU 的公开能力（/lol-item-sets/v1/item-sets/{summonerId}/sets），
/// 不读内存、不改游戏文件；写进去之后商店的「配装方案」页就能直接点。
/// 关键点：**保留用户已有方案**，只在最前面插入我们这一条。
/// 配装写入遇到这些错误说明客户端还没就绪/接口短暂不可用（选人刚切入时常见 404 No active delegate），
/// 值得稍等重试；400 之类的参数错误重试也没用，直接返回。
fn item_set_retryable(error: &str) -> bool {
    if error.contains("LCU HTTP 400") {
        return false;
    }
    error.contains("LCU 请求失败")
        || error.contains("LCU HTTP 404")
        || error.contains("LCU HTTP 409")
        || error.contains("LCU HTTP 429")
        || error.contains("LCU HTTP 5")
        || error.contains("summonerId")
        || error.contains("还没连上客户端")
        || error.contains("配装回读失败")
        || error.contains("客户端未确认配装方案")
}

#[tauri::command]
async fn apply_item_set(
    state: State<'_, AppRuntime>,
    title: String,
    champion_id: Option<i64>,
    blocks: Vec<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    static SHOP_WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = SHOP_WRITE.lock().await;
    let mut last_error = String::new();
    let mut succeeded: Option<serde_json::Value> = None;
    for attempt in 0..3u8 {
        crate::game_ui::diag(
            "itemset",
            &format!(
                "apply attempt={} champion={:?} blocks={}",
                attempt + 1,
                champion_id,
                blocks.len()
            ),
        );
        match apply_item_set_once(state.inner(), &title, champion_id, &blocks).await {
            Ok(result) => {
                crate::game_ui::diag(
                    "itemset",
                    &format!(
                        "apply ok attempt={} champion={:?} sets={}",
                        attempt + 1,
                        champion_id,
                        result.get("count").and_then(|v| v.as_u64()).unwrap_or(0)
                    ),
                );
                succeeded = Some(result);
                break;
            }
            Err(error) => {
                crate::game_ui::diag(
                    "itemset",
                    &format!(
                        "apply fail attempt={} champion={:?}: {}",
                        attempt + 1,
                        champion_id,
                        error
                    ),
                );
                let retryable = item_set_retryable(&error);
                last_error = error;
                if !retryable || attempt == 2 {
                    break;
                }
                // 客户端重启/切号后旧端口会失效：先清凭证缓存；其余情况只短暂退避等接口就绪
                if last_error.contains("LCU 请求失败") || last_error.contains("LCU HTTP 404") {
                    state.lcu.clear_cached_cred().await;
                }
                tokio::time::sleep(std::time::Duration::from_millis(
                    350 * u64::from(attempt + 1),
                ))
                .await;
            }
        }
    }
    if let Some(result) = succeeded {
        return Ok(result);
    }
    if last_error.contains("LCU 请求失败") {
        return Err("连接游戏客户端失败（客户端可能刚重启、切号或正忙）。请确认客户端仍在登录状态，再点一次「导入商店配装」".into());
    }
    Err(last_error)
}

async fn apply_item_set_once(
    state: &AppRuntime,
    title: &str,
    champion_id: Option<i64>,
    blocks: &[serde_json::Value],
) -> Result<serde_json::Value, String> {
    let (cred_opt, _, _) = state
        .lcu
        .discover_credentials_with_diag(state.state.custom_path().as_deref())
        .await;
    let Some((_dir, cred)) = cred_opt else {
        return Err("还没连上客户端，无法写入配装方案".into());
    };

    let summoner = state
        .lcu
        .lcu_request(
            &cred,
            reqwest::Method::GET,
            "/lol-summoner/v1/current-summoner",
            None,
        )
        .await?;
    let summoner_id = summoner
        .get("summonerId")
        .and_then(|v| v.as_i64())
        .ok_or("客户端还没登录，拿不到 summonerId")?;

    let path = format!("/lol-item-sets/v1/item-sets/{summoner_id}/sets");
    let mut current = state
        .lcu
        .lcu_request(&cred, reqwest::Method::GET, &path, None)
        .await?;
    let sets = current
        .get_mut("itemSets")
        .and_then(|v| v.as_array_mut())
        .ok_or("无法读取已有配装，已停止写入")?;
    let title_trimmed: String = title.chars().take(40).collect();
    const RIFTKIT_SET_PREFIX: &str = "7a9309da-12a4-4fa1-a527-";
    let uid = format!(
        "{RIFTKIT_SET_PREFIX}{:012x}",
        champion_id.unwrap_or_default()
    );
    sets.retain(|s| s["uid"].as_str() != Some(uid.as_str()));
    // 控制 RiftKit 写入的配装总数，防止英雄越攒越多导致 LCU 返回 413 Content length is too large
    let mut kept_rk = 0usize;
    sets.retain(|s| {
        let is_rk = s["uid"]
            .as_str()
            .is_some_and(|u| u.starts_with(RIFTKIT_SET_PREFIX));
        if !is_rk {
            return true;
        }
        kept_rk += 1;
        kept_rk <= 8
    });
    let set = serde_json::json!({
        "uid": uid,
        "title": title_trimmed,
        "type": "custom",
        "map": "any",
        "mode": "any",
        "priority": true,
        "sortrank": 0,
        "startedFrom": "blank",
        // 关联到当前英雄时只在选到这个英雄时出现；不传则对所有英雄可见
        "associatedChampions": champion_id.map(|id| vec![id]).unwrap_or_default(),
        "associatedMaps": [],
        "blocks": blocks,
    });
    sets.insert(0, set);

    current["timestamp"] = serde_json::json!(crate::timefmt::now_millis());
    if let Err(err) = state
        .lcu
        .lcu_request(&cred, reqwest::Method::PUT, &path, Some(current.clone()))
        .await
    {
        if err.contains("413") {
            // 仍超限时清掉其它旧的 RiftKit 配装仅保留当前这一套，保住用户自建配装
            if let Some(arr) = current.get_mut("itemSets").and_then(|v| v.as_array_mut()) {
                arr.retain(|s| {
                    let u = s["uid"].as_str().unwrap_or("");
                    !u.starts_with(RIFTKIT_SET_PREFIX) || u == uid
                });
            }
            current["timestamp"] = serde_json::json!(crate::timefmt::now_millis());
            state
                .lcu
                .lcu_request(&cred, reqwest::Method::PUT, &path, Some(current))
                .await?;
        } else {
            return Err(err);
        }
    }
    let check = state
        .lcu
        .lcu_request(&cred, reqwest::Method::GET, &path, None)
        .await?;
    let sets = check["itemSets"].as_array().ok_or("配装回读失败")?;
    if !sets.iter().any(|s| {
        s["uid"] == uid
            && s["title"] == title_trimmed
            && s["blocks"].as_array().is_some_and(|read| {
                read.len() == blocks.len()
                    && read
                        .iter()
                        .zip(blocks)
                        .all(|(a, b)| a["type"] == b["type"] && a["items"] == b["items"])
            })
    }) {
        return Err("客户端未确认配装方案，请在商店核对".into());
    }
    Ok(serde_json::json!({ "title": title_trimmed, "count": sets.len() }))
}

#[tauri::command]
fn game_data_dir() -> String {
    crate::game_data::package_dir(&crate::core::resolve_app_paths().data_dir)
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
fn update_status(state: State<AppRuntime>) -> crate::updater::service::UpdateStatus {
    state.updater.status()
}

#[tauri::command]
async fn update_check(
    state: State<'_, AppRuntime>,
) -> Result<crate::updater::service::UpdateStatus, String> {
    Ok(state.updater.check().await)
}

#[tauri::command]
async fn update_download(
    state: State<'_, AppRuntime>,
) -> Result<crate::updater::service::UpdateStatus, String> {
    let data_dir = crate::core::resolve_app_paths().data_dir;
    state.updater.download_and_stage(&data_dir).await
}

/// 应用已暂存的更新：启动辅助进程，退出当前实例，由辅助进程完成替换并重启。
#[tauri::command]
fn update_restart(app: tauri::AppHandle) -> ActionResult {
    match crate::updater::service::spawn_update_helper(true) {
        Ok(()) => {
            request_shutdown(&app);
            ActionResult {
                ok: true,
                message: "正在重启峡谷工具箱以完成更新".into(),
            }
        }
        Err(e) => ActionResult {
            ok: false,
            message: e,
        },
    }
}

/// 配置更新源与公钥（公钥为 32 字节 Ed25519 的 hex）
#[tauri::command]
fn update_configure(
    state: State<'_, AppRuntime>,
    feed_url: Option<String>,
    public_key_hex: Option<String>,
) -> ActionResult {
    state
        .updater
        .configure(feed_url.clone(), public_key_hex.clone());
    let _ = state
        .db
        .set_app_setting("update_feed_url", feed_url.as_deref().unwrap_or(""));
    let _ = state
        .db
        .set_app_setting("update_public_key", public_key_hex.as_deref().unwrap_or(""));
    ActionResult {
        ok: state.updater.is_configured(),
        message: if state.updater.is_configured() {
            "更新源已配置".into()
        } else {
            "缺少更新源或公钥：自动更新保持关闭".into()
        },
    }
}

#[tauri::command]
fn runtime_info() -> serde_json::Value {
    let exe = std::env::current_exe().ok();
    let exe_path = exe
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let modified_ms = exe
        .as_ref()
        .and_then(|p| std::fs::metadata(p).ok())
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    serde_json::json!({
        "exePath": exe_path,
        "exeModifiedMs": modified_ms,
        "appVersion": env!("CARGO_PKG_VERSION")
    })
}

/// 自动化执行诊断：界面用它解释「为什么没有动作」，而不是让开关变成一个黑盒。
#[tauri::command]
async fn set_auto_broadcast(
    state: State<'_, AppRuntime>,
    session_id: String,
    header: String,
    entries: Vec<crate::features::AutoBroadcastEntry>,
) -> Result<(), String> {
    let cleaned_entries: Vec<crate::features::AutoBroadcastEntry> = entries
        .into_iter()
        .filter_map(|mut entry| {
            entry.line = entry.line.trim().to_string();
            entry.slot_id = entry.slot_id.trim().to_string();
            entry.puuid = entry.puuid.trim().to_string();
            if entry.line.is_empty() {
                None
            } else {
                Some(entry)
            }
        })
        .take(12)
        .collect();
    let doc = crate::features::AutoBroadcastDoc {
        header: header.trim().chars().take(40).collect(),
        entries: cleaned_entries,
    };
    if state.state.lobby_session_id().as_deref() == Some(&session_id) {
        *state.auto_broadcast.write().await = (session_id, doc);
    }
    Ok(())
}

#[tauri::command]
fn get_host_room_context() -> HostRoomContext {
    host::current_host_context()
}

/// 只允许用系统浏览器打开项目自己的官方页面，避免被当作任意链接启动器。
fn validate_external_url(url: &str) -> Result<(), String> {
    const ALLOWED: &[&str] = &[
        "https://github.com/soberbw/shanghao",
        "https://soberbw.github.io/shanghao",
    ];
    let trimmed = url.trim();
    let allowed = ALLOWED.iter().any(|prefix| {
        trimmed == *prefix
            || trimmed.starts_with(&format!("{prefix}/"))
            || trimmed.starts_with(&format!("{prefix}?"))
            || trimmed.starts_with(&format!("{prefix}#"))
    });
    if allowed {
        Ok(())
    } else {
        Err(format!("不允许打开该链接: {url}"))
    }
}

/// 把内置的《数据来源、攻略与提示文案总表》写到数据目录并用系统默认程序打开。
/// 内嵌 include_str! 保证用户本机看到的永远和当前 exe 的攻略/提示文案一致。
#[tauri::command]
fn open_audit_doc() -> ActionResult {
    const AUDIT_DOC: &str = include_str!("../../research/DATA_AND_COPY_AUDIT.md");
    let dir = crate::core::resolve_app_paths().data_dir.join("docs");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return ActionResult {
            ok: false,
            message: format!("创建文档目录失败: {e}"),
        };
    }
    let path = dir.join("DATA_AND_COPY_AUDIT.md");
    if let Err(e) = std::fs::write(&path, AUDIT_DOC) {
        return ActionResult {
            ok: false,
            message: format!("写入总表失败: {e}"),
        };
    }
    let display_path = path.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }
        let to_wide = |s: &std::ffi::OsStr| -> Vec<u16> {
            s.encode_wide().chain(std::iter::once(0)).collect()
        };
        let op = to_wide(std::ffi::OsStr::new("open"));
        let file = to_wide(path.as_os_str());
        let rc = unsafe {
            ShellExecuteW(
                0,
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if rc > 32 {
            return ActionResult {
                ok: true,
                message: display_path,
            };
        }
        return ActionResult {
            ok: false,
            message: format!(
                "已写入 {display_path}，但系统默认程序打开失败（文件仍在数据目录 docs 下）"
            ),
        };
    }
    #[cfg(not(windows))]
    {
        ActionResult {
            ok: true,
            message: display_path,
        }
    }
}

#[tauri::command]
fn open_external_url(url: String) -> ActionResult {
    if let Err(message) = validate_external_url(&url) {
        return ActionResult { ok: false, message };
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }
        let to_wide = |s: &std::ffi::OsStr| -> Vec<u16> {
            s.encode_wide().chain(std::iter::once(0)).collect()
        };
        let op = to_wide(std::ffi::OsStr::new("open"));
        let file = to_wide(std::ffi::OsStr::new(url.trim()));
        let rc = unsafe {
            ShellExecuteW(
                0,
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if rc > 32 {
            return ActionResult {
                ok: true,
                message: "已在浏览器中打开".into(),
            };
        }
        return ActionResult {
            ok: false,
            message: "打开浏览器失败".into(),
        };
    }
    #[cfg(not(windows))]
    {
        ActionResult {
            ok: false,
            message: "仅 Windows 支持打开外部链接".into(),
        }
    }
}

#[tauri::command]
fn relaunch_as_admin(app: tauri::AppHandle) -> ActionResult {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }
        let Ok(exe) = std::env::current_exe() else {
            return ActionResult {
                ok: false,
                message: "无法获取当前可执行文件路径".into(),
            };
        };
        let to_wide = |s: &std::ffi::OsStr| -> Vec<u16> {
            s.encode_wide().chain(std::iter::once(0)).collect()
        };
        let op = to_wide(std::ffi::OsStr::new("runas"));
        let file = to_wide(exe.as_os_str());
        let rc = unsafe {
            ShellExecuteW(
                0,
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if rc > 32 {
            app.exit(0);
            return ActionResult {
                ok: true,
                message: "正在以管理员身份重启助手...".into(),
            };
        }
        return ActionResult {
            ok: false,
            message: "已取消管理员授权，当前继续以普通模式运行".into(),
        };
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        ActionResult {
            ok: false,
            message: "仅 Windows 支持管理员提权重启".into(),
        }
    }
}

/// 局内快捷键：配置真源在前端本地存储，这里只把值交给键盘钩子。
/// 0 = 计分板键跟随游戏内设置（默认 Tab）。
#[tauri::command]
fn set_hud_hotkeys(app: tauri::AppHandle, config: serde_json::Value) -> Result<(), String> {
    let enabled = config
        .get("enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let vk = |key: &str, fallback: i32| -> i32 {
        config
            .get(key)
            .and_then(|v| v.as_i64())
            .map(|n| n.clamp(0, 255) as i32)
            .unwrap_or(fallback)
    };
    let spell_enabled = config
        .get("spellTimerEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let tips_enabled = config
        .get("inGameTipsEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let tab_badges_enabled = config
        .get("tabBadgesEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let spell_tab_mode = config
        .get("spellTimerMode")
        .and_then(|v| v.as_str())
        .map(|s| s == "tab")
        .unwrap_or(false);
    let death_douyin_enabled = config
        .get("deathDouyinEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let death_douyin_url = config
        .get("deathDouyinUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("https://www.douyin.com/");
    let spell_key_label = config
        .get("spellTimerKeyLabel")
        .and_then(|v| v.as_str())
        .unwrap_or("F7");
    hud::set_hotkeys(
        enabled,
        vk("scoreboardVk", 0),
        vk("buildVk", 0x77),
        vk("spellTimerVk", 0x76),
        spell_enabled,
        tips_enabled,
        tab_badges_enabled,
        spell_tab_mode,
        death_douyin_enabled,
        death_douyin_url,
        spell_key_label,
    );
    if !enabled {
        hud::hide_panels(&app);
    }
    Ok(())
}

/// Windows 11 圆角：不透明窗口也能有圆角，避免之前为了圆角去开透明合成。
#[cfg(windows)]
fn apply_rounded_corners(win: &tauri::WebviewWindow) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const i32, size: u32) -> i32;
    }
    if let Ok(hwnd) = win.hwnd() {
        // DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2
        let preference: i32 = 2;
        unsafe {
            DwmSetWindowAttribute(hwnd.0 as isize, 33, &preference, 4);
        }
    }
}

#[cfg(not(windows))]
fn apply_rounded_corners(_win: &tauri::WebviewWindow) {}

/// 悬浮窗统一创建入口：不透明窗口 + 启动时预创建，
/// 避免运行时临时创建 WebView2 阻塞主线程，也避免透明合成导致的白屏。
#[cfg(windows)]
fn client_window_rect(pid: u32) -> Option<(i32, i32, i32, i32)> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    };

    struct Ctx {
        pid: u32,
        best: Option<(i32, i32, i32, i32)>,
        best_area: i64,
    }

    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut wpid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut wpid));
        if wpid != ctx.pid {
            return BOOL(1);
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_ok() {
            let w = rect.right - rect.left;
            let h = rect.bottom - rect.top;
            // 客户端还带一些小工具窗口，按面积取最大的那个主窗口
            let area = i64::from(w) * i64::from(h);
            if w > 400 && h > 300 && area > ctx.best_area {
                ctx.best_area = area;
                ctx.best = Some((rect.left, rect.top, w, h));
            }
        }
        BOOL(1)
    }

    let mut ctx = Ctx {
        pid,
        best: None,
        best_area: 0,
    };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut _ as isize));
    }
    ctx.best
}

/// 把悬浮窗贴到英雄联盟窗口旁边。
///
/// 以前位置写死在 (18,110)：客户端不在屏幕左上角时，浮窗就飘在莫名其妙的角落。
/// 找窗口的顺序：大厅窗口优先（不全屏的那个），找不到再退到对局窗口；
/// 右侧放不下就换左侧，两边都放不下就贴屏幕右边缘——总之别跑到画面外。
fn anchor_overlay_to_client(win: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        let scale = win.scale_factor().unwrap_or(1.0);
        let size = win
            .outer_size()
            .unwrap_or(tauri::PhysicalSize::new(430, 720));
        let ow = size.width as f64;
        let oh = size.height as f64;
        let gap = 8.0 * scale;

        let (screen_w, screen_h) = win
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| (m.size().width as f64, m.size().height as f64))
            .unwrap_or((1920.0, 1080.0));

        let pids: Vec<u32> = crate::game::probe_win32_processes()
            .into_iter()
            .filter(|(_, name)| {
                let n = name.to_ascii_lowercase();
                // 大厅窗口其实属于 LeagueClientUxRender.exe，只认 LeagueClientUx.exe 会一个窗口都找不到
                n.contains("leagueclientux")
                    || n.contains("league of legends")
                    || n.contains("riotclient")
            })
            .map(|(pid, _)| pid)
            .collect();

        let mut rects: Vec<(i32, i32, i32, i32)> = pids
            .iter()
            .filter_map(|pid| client_window_rect(*pid))
            .collect();
        // 面积大的排前面，但全屏的那个（对局）排到最后：优先贴着大厅窗口
        rects.sort_by_key(|r| {
            let area = i64::from(r.2) * i64::from(r.3);
            let fullscreen = f64::from(r.2) >= screen_w * 0.9 && f64::from(r.3) >= screen_h * 0.9;
            (fullscreen, -area)
        });

        let Some((cx, cy, cw, _ch)) = rects.first().copied() else {
            return;
        };

        let Ok(Some(m)) = win.monitor_from_point((cx + cw / 2) as f64, (cy + _ch / 2) as f64)
        else {
            return;
        };
        let area = m.work_area();
        let min_x = area.position.x as f64 + 12.0 * m.scale_factor();
        let min_y = area.position.y as f64 + 8.0 * m.scale_factor();
        let max_x = (min_x + area.size.width as f64 - ow - 12.0 * m.scale_factor()).max(min_x);
        let max_y = (min_y + area.size.height as f64 - oh - 8.0 * m.scale_factor()).max(min_y);
        // 收窄舒适上限至 400 逻辑像素，不顶死屏幕左边缘；空间更紧时继续收窄至 300。
        let available = cx as f64 - min_x - gap;
        let max_w = 400.0 * m.scale_factor();
        let width = ow.min(max_w).min(available.max(300.0 * m.scale_factor()));
        if (width - ow).abs() > 1.0 {
            let _ = win.set_size(tauri::PhysicalSize::new(width.round() as u32, size.height));
        }
        let x = cx as f64 - width - gap;
        let _ = win.set_position(tauri::PhysicalPosition::new(
            x.clamp(min_x, max_x) as i32,
            (cy as f64).clamp(min_y, max_y) as i32,
        ));
    }
    #[cfg(not(windows))]
    let _ = win;
}

fn ensure_overlay_window(
    app: &tauri::AppHandle,
    visible: bool,
) -> Result<tauri::WebviewWindow, String> {
    if let Some(win) = app.get_webview_window("overlay") {
        apply_rounded_corners(&win);
        if visible {
            anchor_overlay_to_client(&win);
            let _ = win.show();
            let _ = win.set_always_on_top(true);
        }
        return Ok(win);
    }
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "overlay",
        tauri::WebviewUrl::App("index.html?mode=overlay".into()),
    )
    .title("上号 · 对局悬浮窗")
    // 首帧按待机内容估算，宽度收敛到 400 逻辑像素，留出屏幕左边缘呼吸空间。
    .inner_size(400.0, 208.0)
    .min_inner_size(300.0, 44.0)
    .position(18.0, 110.0)
    .transparent(false)
    .shadow(true)
    .decorations(false)
    .always_on_top(true)
    .resizable(true)
    .visible(visible)
    .skip_taskbar(true)
    .focused(false);

    let win = builder
        .build()
        .map_err(|e| format!("创建悬浮窗失败: {e}"))?;
    apply_rounded_corners(&win);
    if visible {
        anchor_overlay_to_client(&win);
    }
    Ok(win)
}

#[tauri::command]
fn toggle_overlay_window(
    app: tauri::AppHandle,
    open: Option<bool>,
) -> Result<ActionResult, String> {
    if let Some(win) = app.get_webview_window("overlay") {
        let currently_visible = win.is_visible().unwrap_or(false);
        let should_open = open.unwrap_or(!currently_visible);
        if should_open {
            anchor_overlay_to_client(&win);
            let _ = win.emit_to("overlay", "riftkit://panel-open", ());
            win.show().map_err(|e| e.to_string())?;
            let _ = win.set_always_on_top(true);
            return Ok(ActionResult {
                ok: true,
                message: "已显示游戏悬浮洞察窗".into(),
            });
        }
        let _ = win.hide();
        if let Some(toast) = app.get_webview_window("overlay-toast") {
            hide_toast_window(&toast);
        }
        return Ok(ActionResult {
            ok: true,
            message: "已隐藏游戏悬浮洞察窗".into(),
        });
    }
    if open == Some(false) {
        return Ok(ActionResult {
            ok: true,
            message: "悬浮窗当前已隐藏".into(),
        });
    }
    // 启动时已有创建计划，避免在主线程同步创建第二个 WebView。
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        for _ in 0..30 {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            if let Some(win) = handle.get_webview_window("overlay") {
                if open.is_none()
                    || handle.state::<AppRuntime>().state.snapshot().status.phase
                        == game::ClientPhase::ChampSelect
                {
                    anchor_overlay_to_client(&win);
                    let _ = win.show();
                }
                break;
            }
        }
    });
    Ok(ActionResult {
        ok: true,
        message: "悬浮窗初始化中".into(),
    })
}

/// 悬浮窗通知（贴在「战局洞察」悬浮窗正下方的独立小窗）内容。
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct OverlayToastPayload {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub tone: Option<String>,
}

/// 悬浮窗通知窗口当前高度（物理像素）：悬浮窗移动 / 缩放时按它重新贴合。
static OVERLAY_TOAST_HEIGHT: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);
static LAST_OVERLAY_TOASTS: std::sync::OnceLock<std::sync::Mutex<Vec<OverlayToastPayload>>> =
    std::sync::OnceLock::new();

fn ensure_overlay_toast_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    if let Some(win) = app.get_webview_window("overlay-toast") {
        apply_rounded_corners(&win);
        return Ok(win);
    }
    let win = tauri::WebviewWindowBuilder::new(
        app,
        "overlay-toast",
        tauri::WebviewUrl::App("index.html?mode=overlay-toast".into()),
    )
    .title("悬浮窗通知")
    .inner_size(480.0, 64.0)
    .transparent(false)
    .background_color(tauri::window::Color(230, 235, 242, 255))
    .shadow(false)
    .decorations(false)
    .always_on_top(true)
    .resizable(false)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .build()?;
    apply_rounded_corners(&win);
    Ok(win)
}

/// 计算通知小窗位置（测试用）：固定在工作区左下角（不遮挡悬浮窗、不挡游戏核心区域）。
#[cfg(test)]
fn overlay_toast_rect(
    _overlay_x: i32,
    _overlay_y: i32,
    _overlay_w: i32,
    _overlay_h: i32,
    toast_h: i32,
    work_area: Option<(i32, i32, i32, i32)>,
) -> (i32, i32, i32, i32) {
    let th = toast_h.max(1);
    let tw = 340;
    if let Some((left, top, right, bottom)) = work_area {
        let margin = 18;
        let tx = (left + margin).min((right - tw).max(left));
        let ty = (bottom - th - margin).max(top);
        return (tx, ty, tw.min((right - left).max(1)), th);
    }
    (18, 18, tw, th)
}

/// 把悬浮窗关联通知固定放到工作区左下角，避免被悬浮窗或客户端挡住。
fn place_overlay_toast(app: &tauri::AppHandle, logical_height: Option<f64>, show: bool) {
    let Some(toast) = app.get_webview_window("overlay-toast") else {
        return;
    };
    if !show && !toast.is_visible().unwrap_or(false) {
        return;
    }
    let scale = toast.scale_factor().unwrap_or(1.0);
    let th = match logical_height {
        Some(lh) if lh.is_finite() && lh > 0.0 => {
            let px = ((lh * scale).round() as i32).max((36.0 * scale).round() as i32);
            OVERLAY_TOAST_HEIGHT.store(px, Ordering::Relaxed);
            px
        }
        _ => {
            let saved = OVERLAY_TOAST_HEIGHT.load(Ordering::Relaxed);
            if saved > 0 {
                saved
            } else {
                (56.0 * scale).round() as i32
            }
        }
    };
    let monitor = toast
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| toast.current_monitor().ok().flatten());
    if let Some(m) = monitor {
        let area = m.work_area();
        let tw = (340.0 * m.scale_factor()).round() as i32;
        let margin = (18.0 * m.scale_factor()).round() as i32;
        let tx = area.position.x + margin;
        let ty = (area.position.y + area.size.height as i32 - th - margin).max(area.position.y);
        let _ = toast.set_size(tauri::PhysicalSize::new(tw as u32, th as u32));
        let _ = toast.set_position(tauri::PhysicalPosition::new(tx, ty));
    }
    if show {
        let _ = toast.set_always_on_top(true);
        show_toast_no_activate(&toast);
    }
}

#[tauri::command]
fn sync_overlay_toasts(
    app: tauri::AppHandle,
    toasts: Vec<OverlayToastPayload>,
) -> Result<(), String> {
    if let Ok(mut guard) = LAST_OVERLAY_TOASTS
        .get_or_init(|| std::sync::Mutex::new(Vec::new()))
        .lock()
    {
        *guard = toasts.clone();
    }
    let _ = app.emit_to("overlay-toast", "riftkit://overlay-toast", toasts.clone());
    if toasts.is_empty() {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(win) = handle.get_webview_window("overlay-toast") {
                hide_toast_window(&win);
            }
        });
    }
    Ok(())
}

#[tauri::command]
fn latest_overlay_toasts() -> Vec<OverlayToastPayload> {
    LAST_OVERLAY_TOASTS
        .get_or_init(|| std::sync::Mutex::new(Vec::new()))
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn layout_overlay_toast(app: tauri::AppHandle, height: f64) -> Result<(), String> {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if height.is_finite() && height > 0.0 {
            place_overlay_toast(&handle, Some(height), true);
        } else if let Some(win) = handle.get_webview_window("overlay-toast") {
            hide_toast_window(&win);
        }
    });
    Ok(())
}

#[tauri::command]
fn hide_overlay_toast(app: tauri::AppHandle) -> Result<(), String> {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = handle.get_webview_window("overlay-toast") {
            hide_toast_window(&win);
        }
    });
    Ok(())
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNoticePayload {
    pub title: String,
    pub detail: Option<String>,
    pub badge: Option<String>,
    pub tone: Option<String>,
    pub champion_id: Option<i64>,
}

/// 发给提醒窗的事件体：序号与提醒内容平铺在一起，前端渲染完回传同一序号确认。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopNoticeWire {
    epoch: u64,
    #[serde(flatten)]
    payload: DesktopNoticePayload,
}

static NOTICE_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
static NOTICE_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// 前端已渲染并确认过的最高提醒序号：确认之前不显示窗口，避免先亮出占位/旧内容。
static NOTICE_ACKED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// 已经显示过的提醒序号：同一提醒只显示一次、只按实际显示时刻计一次自动隐藏。
static NOTICE_REVEALED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// 最近一条桌面提醒（epoch + 内容）：隐藏的提醒 WebView 偶发收不到事件时，前端可回读这里补上，
/// 避免只显示上一次/默认文案（例如误弹「已接受对局」）。
static LAST_NOTICE: std::sync::OnceLock<std::sync::Mutex<Option<(u64, DesktopNoticePayload)>>> =
    std::sync::OnceLock::new();
/// 允许提醒窗可见的截止时刻：只有经过「内容确认」或「屏外唤醒」才登记；
/// 其它任何原因把窗口露出来（WebView2 初始化闪显、系统恢复窗口状态等）都会被巡检收回。
static NOTICE_ALLOW_VISIBLE_UNTIL: std::sync::OnceLock<
    std::sync::Mutex<Option<std::time::Instant>>,
> = std::sync::OnceLock::new();

fn allow_notice_visible_for(ms: u64) {
    if let Ok(mut guard) = NOTICE_ALLOW_VISIBLE_UNTIL
        .get_or_init(|| std::sync::Mutex::new(None))
        .lock()
    {
        *guard = Some(std::time::Instant::now() + std::time::Duration::from_millis(ms));
    }
}

fn notice_visible_allowed() -> bool {
    NOTICE_ALLOW_VISIBLE_UNTIL
        .get()
        .and_then(|cell| cell.lock().ok())
        .and_then(|guard| *guard)
        .map(|until| std::time::Instant::now() < until)
        .unwrap_or(false)
}

#[cfg(windows)]
fn show_toast_no_activate(win: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    } else {
        let _ = win.show();
    }
}

#[cfg(not(windows))]
fn show_toast_no_activate(win: &tauri::WebviewWindow) {
    let _ = win.show();
}

#[cfg(windows)]
fn hide_toast_window(win: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    } else {
        let _ = win.hide();
    }
}

#[cfg(not(windows))]
fn hide_toast_window(win: &tauri::WebviewWindow) {
    let _ = win.hide();
}

fn anchor_toast_bottom_left(win: &tauri::WebviewWindow) {
    let monitor = win
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| win.current_monitor().ok().flatten());
    if let Some(m) = monitor {
        let scale = m.scale_factor();
        let area = m.work_area();
        let w = (340.0 * scale).round() as i32;
        let h = (82.0 * scale).round() as i32;
        let margin = (18.0 * scale).round() as i32;
        let x = area.position.x + margin;
        let y = area.position.y + area.size.height as i32 - h - margin;
        let _ = win.set_size(tauri::PhysicalSize::new(w as u32, h as u32));
        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

fn ensure_toast_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    if let Some(win) = app.get_webview_window("notify-toast") {
        apply_rounded_corners(&win);
        return Ok(win);
    }
    let win = tauri::WebviewWindowBuilder::new(
        app,
        "notify-toast",
        tauri::WebviewUrl::App("index.html?mode=toast".into()),
    )
    .title("峡谷工具箱提醒")
    .inner_size(340.0, 82.0)
    .transparent(false)
    .shadow(true)
    .decorations(false)
    .always_on_top(true)
    .resizable(false)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .build()?;
    apply_rounded_corners(&win);
    anchor_toast_bottom_left(&win);
    Ok(win)
}

fn reveal_notice_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("notify-toast") {
        apply_rounded_corners(&win);
        anchor_toast_bottom_left(&win);
        allow_notice_visible_for(5000);
        show_toast_no_activate(&win);
    }
}

/// 真正显示当前这条提醒并安排自动隐藏：同一 epoch 只显示一次，
/// 自动隐藏从实际显示时刻开始计时（页面加载慢时也能看满 3.8 秒）。
fn reveal_notice_once(app: &tauri::AppHandle, epoch: u64) {
    if NOTICE_EPOCH.load(Ordering::SeqCst) != epoch {
        return;
    }
    // 窗口还没预创建好时先不登记「已显示」，等窗口建好、前端回读后确认时再显示。
    if app.get_webview_window("notify-toast").is_none() {
        return;
    }
    if NOTICE_REVEALED.fetch_max(epoch, Ordering::SeqCst) >= epoch {
        return;
    }
    crate::game_ui::diag("toast", &format!("reveal epoch={epoch}"));
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || reveal_notice_window(&handle));
    let hide = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(3800)).await;
        if NOTICE_EPOCH.load(Ordering::SeqCst) == epoch {
            let inner = hide.clone();
            let _ = hide.run_on_main_thread(move || {
                if let Some(win) = inner.get_webview_window("notify-toast") {
                    hide_toast_window(&win);
                }
            });
        }
    });
}

pub(crate) fn show_desktop_notice_with_app(app: &tauri::AppHandle, payload: DesktopNoticePayload) {
    let epoch = NOTICE_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(mut guard) = LAST_NOTICE
        .get_or_init(|| std::sync::Mutex::new(None))
        .lock()
    {
        *guard = Some((epoch, payload.clone()));
    }
    let wire = DesktopNoticeWire { epoch, payload };
    crate::game_ui::diag(
        "toast",
        &format!("show epoch={epoch} title={}", wire.payload.title),
    );
    let _ = app.emit_to("notify-toast", "riftkit://desktop-notice", wire.clone());
    // 只有前端把新内容真正渲染出来并回调 notice_ready 后才显示窗口；
    // 旧逻辑 100ms 后无条件显示，页面还没读到内容时会亮出「正在读取提醒…」占位。
    // 这里重发几次事件，兼顾隐藏 WebView 偶发漏事件 / 页面仍在加载的情况。
    let retry = app.clone();
    tauri::async_runtime::spawn(async move {
        for delay_ms in [120u64, 300, 600] {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            if NOTICE_EPOCH.load(Ordering::SeqCst) != epoch
                || NOTICE_ACKED.load(Ordering::SeqCst) >= epoch
            {
                return;
            }
            let _ = retry.emit_to("notify-toast", "riftkit://desktop-notice", wire.clone());
        }
        // 最后兜底：极少数机器隐藏的 WebView 会被系统挂起，先挪到屏幕外显示一下把渲染唤醒，
        // 等前端确认渲染完成后再真正亮在右下角；没确认就收回，绝不亮出空白白框。
        tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
        if NOTICE_EPOCH.load(Ordering::SeqCst) == epoch
            && NOTICE_ACKED.load(Ordering::SeqCst) < epoch
        {
            crate::game_ui::diag("toast", &format!("fallback wake epoch={epoch}"));
            let wake_handle = retry.clone();
            let _ = retry.run_on_main_thread(move || wake_toast_offscreen(&wake_handle));
            tokio::time::sleep(tokio::time::Duration::from_millis(80)).await;
            if NOTICE_EPOCH.load(Ordering::SeqCst) == epoch
                && NOTICE_ACKED.load(Ordering::SeqCst) < epoch
            {
                let _ = retry.emit_to("notify-toast", "riftkit://desktop-notice", wire);
            }
            tokio::time::sleep(tokio::time::Duration::from_millis(720)).await;
            if NOTICE_EPOCH.load(Ordering::SeqCst) == epoch
                && NOTICE_ACKED.load(Ordering::SeqCst) < epoch
            {
                let inner = retry.clone();
                let _ = retry.run_on_main_thread(move || {
                    if let Some(win) = inner.get_webview_window("notify-toast") {
                        hide_toast_window(&win);
                    }
                });
            }
        }
    });
}

/// 把隐藏的提醒窗临时挪到屏幕外显示，唤醒可能被系统挂起的 WebView2 渲染/脚本执行；
/// 此时页面在屏幕外不可见，等前端回调 notice_ready 后再由 reveal_notice_window 挪回右下角。
fn wake_toast_offscreen(app: &tauri::AppHandle) {
    let Some(win) = app.get_webview_window("notify-toast") else {
        return;
    };
    allow_notice_visible_for(1500);
    #[cfg(windows)]
    {
        if let Ok(hwnd) = win.hwnd() {
            use windows::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW,
            };
            unsafe {
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    -10000,
                    -10000,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW,
                );
            }
            return;
        }
    }
    let _ = win.set_position(tauri::PhysicalPosition::new(-10000, -10000));
    let _ = show_toast_no_activate(&win);
}

/// 右下角提醒前端渲染完成后的回调：带 epoch 确认，只有当前最新一条提醒才显示，
/// 旧提醒的迟到确认不会把窗口叫出来。
#[tauri::command]
fn notice_ready(app: tauri::AppHandle, epoch: u64) {
    crate::game_ui::diag(
        "toast",
        &format!(
            "ready epoch={epoch} latest={}",
            NOTICE_EPOCH.load(Ordering::SeqCst)
        ),
    );
    if epoch == 0 || NOTICE_EPOCH.load(Ordering::SeqCst) != epoch {
        return;
    }
    let current = LAST_NOTICE
        .get()
        .and_then(|cell| cell.lock().ok())
        .and_then(|guard| guard.as_ref().map(|(e, _)| *e))
        .unwrap_or(0);
    if current != epoch {
        return;
    }
    NOTICE_ACKED.fetch_max(epoch, Ordering::SeqCst);
    reveal_notice_once(&app, epoch);
}

pub(crate) fn notify_desktop(payload: DesktopNoticePayload) {
    if let Some(app) = NOTICE_APP.get() {
        show_desktop_notice_with_app(app, payload);
    }
}

#[tauri::command]
fn push_desktop_notice(app: tauri::AppHandle, payload: DesktopNoticePayload) {
    show_desktop_notice_with_app(&app, payload);
}

#[tauri::command]
fn latest_desktop_notice() -> Option<(u64, DesktopNoticePayload)> {
    let guard = LAST_NOTICE
        .get_or_init(|| std::sync::Mutex::new(None))
        .lock()
        .ok()?;
    guard.clone()
}

#[tauri::command]
fn dismiss_desktop_notice(app: tauri::AppHandle) {
    NOTICE_EPOCH.fetch_add(1, Ordering::SeqCst);
    if let Some(cell) = LAST_NOTICE.get() {
        if let Ok(mut guard) = cell.lock() {
            *guard = None;
        }
    }
    let inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = inner.get_webview_window("notify-toast") {
            hide_toast_window(&win);
        }
    });
}

/// 局内「技能就绪」单行提醒浮窗：默认隐藏，敌方技能剩 5 秒时由 hud 轮询触发显示 2.7 秒。
fn ensure_spell_alert_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    if let Some(win) = app.get_webview_window("spell-alert") {
        return Ok(win);
    }
    let win = tauri::WebviewWindowBuilder::new(
        app,
        "spell-alert",
        tauri::WebviewUrl::App("index.html?mode=spell-alert".into()),
    )
    .title("技能就绪提醒")
    .inner_size(440.0, 62.0)
    .transparent(false)
    .background_color(tauri::window::Color(6, 22, 32, 255))
    .shadow(false)
    .decorations(false)
    .resizable(false)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .always_on_top(true)
    .build()?;
    apply_rounded_corners(&win);
    let _ = win.set_ignore_cursor_events(true);
    Ok(win)
}

/// 局内「敌方技能计时」侧栏：窄竖条停在小地图左侧，直接浮现或跟随 Tab 显示。
fn ensure_spell_dock_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    if let Some(win) = app.get_webview_window("spell-dock") {
        return Ok(win);
    }
    let win = tauri::WebviewWindowBuilder::new(
        app,
        "spell-dock",
        tauri::WebviewUrl::App("index.html?mode=spell-dock".into()),
    )
    .title("敌方技能计时")
    .inner_size(162.0, 282.0)
    // 透明窗口 + 前端蒙版羽化：只浮出很淡的半透明行底和技能图标，不铺整块黑底
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .shadow(false)
    .decorations(false)
    .resizable(false)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .always_on_top(true)
    .build()?;
    let _ = win.set_ignore_cursor_events(false);
    Ok(win)
}

/// 局内「出装跟随」浮窗：默认隐藏，按 F8 呼出/收起（由 hud 的按键循环负责显示/隐藏）。
#[allow(dead_code)]
fn ensure_build_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    tauri::WebviewWindowBuilder::new(
        app,
        "build-overlay",
        tauri::WebviewUrl::App("index.html?mode=build-overlay".into()),
    )
    .title("出装跟随")
    .inner_size(345.0, 432.0)
    .transparent(false)
    .background_color(tauri::window::Color(6, 22, 32, 255))
    .shadow(false)
    .decorations(false)
    .resizable(false)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .always_on_top(true)
    .build()
}

/// 局内按住 Tab 的战况分析面板：启动时预建隐藏，由 hud 的按键循环负责显示/隐藏。
fn ensure_tactics_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let win = tauri::WebviewWindowBuilder::new(
        app,
        "tactics-overlay",
        tauri::WebviewUrl::App("index.html?mode=tactics-overlay".into()),
    )
    .title("战况分析")
    .inner_size(1000.0, 700.0)
    .transparent(false)
    .background_color(tauri::window::Color(6, 22, 32, 255))
    .shadow(false)
    .decorations(false)
    .resizable(false)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .always_on_top(true)
    .build()?;
    // 五路对位里的敌方召唤师技能图标需要点击记冷却，所以窗口不再整体穿透鼠标；
    // 但保持 focusable(false)，点击不会抢走游戏焦点。
    let _ = win.set_ignore_cursor_events(false);
    Ok(win)
}

// 只预建隐藏的识别宿主，用户点头像时才显示战绩详情。
fn ensure_augment_overlay_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    tauri::WebviewWindowBuilder::new(
        app,
        "augment-overlay",
        tauri::WebviewUrl::App("index.html?mode=augment-overlay".into()),
    )
    .title("选人战绩")
    .inner_size(380.0, 210.0)
    .transparent(false)
    .background_color(tauri::window::Color(6, 22, 32, 255))
    .shadow(false)
    .decorations(false)
    .resizable(false)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .build()
}

/// 前端首屏渲染完成后回调：清掉启动探针，表示这次 WebView2 是正常的
#[tauri::command]
fn mark_webview_ready(window: tauri::WebviewWindow) {
    let _ = std::fs::remove_file(resolve_app_paths().data_dir.join("webview-startup.pending"));
    // 主窗口等首帧真正画出来后再显示，避免先弹白窗 / 启动占位；--silent 静默重启仍只留托盘
    if window.label() == "main" && !LAUNCHED_SILENT.load(Ordering::Relaxed) {
        let _ = window.show();
    }
}

#[tauri::command]
fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不可用".to_string())?;
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    Ok(())
}

#[tauri::command]
fn window_control(
    app: tauri::AppHandle,
    action: String,
    value: Option<bool>,
) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不可用".to_string())?;
    match action.as_str() {
        "minimize" => window.minimize().map_err(|e| e.to_string()),
        "toggleMaximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize().map_err(|e| e.to_string())
            } else {
                window.maximize().map_err(|e| e.to_string())
            }
        }
        "close" => window.hide().map_err(|e| e.to_string()),
        "exit" => {
            shutdown_app(&app);
            Ok(())
        }
        "setAlwaysOnTop" => window
            .set_always_on_top(value.unwrap_or(false))
            .map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

/// 单实例互斥体名称。
///
/// 用 `Local\` 前缀：作用域是当前登录会话。这符合桌面工具的语义——
/// 同一用户重复双击应当聚焦已有窗口，而不同用户各自运行互不干扰。
#[cfg(windows)]
const SINGLE_INSTANCE_MUTEX: &str = "Local\\ShangHaoRiftKit.SingleInstance.v1";

/// 申请单实例锁。返回 false 表示已有实例在运行。
///
/// 句柄故意不释放：它必须在整个进程生命周期内持有，进程退出时由系统回收。
#[cfg(windows)]
fn acquire_single_instance() -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            attributes: *const std::ffi::c_void,
            initial_owner: i32,
            name: *const u16,
        ) -> isize;
        fn GetLastError() -> u32;
        fn SetLastError(error: u32);
    }

    const ERROR_ALREADY_EXISTS: u32 = 183;

    let name: Vec<u16> = OsStr::new(SINGLE_INSTANCE_MUTEX)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        SetLastError(0);
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle == 0 {
            // 创建失败（极端权限问题）时不阻断启动，宁可多开也不要打不开
            return true;
        }
        GetLastError() != ERROR_ALREADY_EXISTS
    }
}

/// 把已有实例的主窗口拉到前台。
///
/// 不依赖进程间通信：直接按窗口标题查找。标题改名前需要同步修改这里。
#[cfg(windows)]
fn focus_existing_window() {
    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(callback: extern "system" fn(isize, isize) -> i32, param: isize) -> i32;
        fn GetWindowTextW(window: isize, buffer: *mut u16, max_count: i32) -> i32;
        fn IsWindowVisible(window: isize) -> i32;
        fn ShowWindow(window: isize, command: i32) -> i32;
        fn SetForegroundWindow(window: isize) -> i32;
    }

    extern "system" fn find_and_focus(window: isize, _param: isize) -> i32 {
        const SW_RESTORE: i32 = 9;
        let mut buffer = [0u16; 256];
        let len = unsafe { GetWindowTextW(window, buffer.as_mut_ptr(), buffer.len() as i32) };
        if len <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buffer[..len as usize]);
        if title.contains("峡谷工具箱") || title.contains("ShangHao RiftKit") {
            unsafe {
                if IsWindowVisible(window) == 0 {
                    ShowWindow(window, SW_RESTORE);
                }
                ShowWindow(window, SW_RESTORE);
                SetForegroundWindow(window);
            }
            return 0; // 找到即停止枚举
        }
        1
    }

    unsafe {
        EnumWindows(find_and_focus, 0);
    }
}

/// 后台自动更新：启动后稍等再检查，发现新版自动下载暂存。
///
/// - 排队 / 选人 / 对局中不检查、不下载，避免抢带宽影响对局
/// - 失败按 5/10/20/40/80/160 分钟退避，避免断网时反复打更新源
/// - 成功后每 6 小时复查一次
/// - 一旦暂存完成就停下，交给 [`spawn_update_idle_applier`] 在空闲/退出时应用
fn spawn_auto_update(
    updater: Arc<crate::updater::service::UpdateService>,
    state: Arc<GameStateService>,
    data_dir: std::path::PathBuf,
) {
    if !updater.is_configured() || crate::updater::service::startup_applied() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        use crate::updater::service::{should_pause_auto_update, UpdatePhase};
        // 让主界面先完成首屏，避免启动瞬间抢带宽
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        let mut failures = 0u32;
        loop {
            // 游戏流程进行中：先不检查，过 30 秒再看
            if should_pause_auto_update(state.snapshot().status.phase) {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                continue;
            }
            let status = updater.run_cycle(&data_dir).await;
            let delay = match status.phase {
                UpdatePhase::Staged => {
                    eprintln!(
                        "[update] {} 已就绪，将在空闲或退出时自动生效",
                        status.latest_version.as_deref().unwrap_or("新版本")
                    );
                    return;
                }
                UpdatePhase::Failed => {
                    failures = (failures + 1).min(6);
                    let minutes = (5u64 << (failures - 1)).min(180);
                    eprintln!(
                        "[update] 检查失败，{} 分钟后重试：{}",
                        minutes,
                        status.message.as_deref().unwrap_or("未知原因")
                    );
                    std::time::Duration::from_secs(minutes * 60)
                }
                _ => {
                    failures = 0;
                    std::time::Duration::from_secs(6 * 3600)
                }
            };
            tokio::time::sleep(delay).await;
        }
    });
}

/// 已暂存更新后的「无感应用」：主窗口收在托盘、且不在对局流程里时静默替换并重启。
///
/// - 新进程带 `--silent` 启动，只驻留托盘，不弹窗、不抢焦点（用户下次打开即是新版）
/// - 条件需要连续满足 60 秒才执行，避免刚把窗口收起或刚退出对局时被打断
/// - 用户若在此期间从托盘彻底退出，退出钩子会用同一套辅助进程完成替换（不重启）
fn spawn_update_idle_applier(
    app: tauri::AppHandle,
    updater: Arc<crate::updater::service::UpdateService>,
    state: Arc<GameStateService>,
) {
    if !updater.is_configured() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        use crate::updater::service::{phase_allows_idle_restart, UpdatePhase};
        const IDLE_CONFIRM: std::time::Duration = std::time::Duration::from_secs(60);
        let mut safe_since: Option<tokio::time::Instant> = None;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            if updater.status().phase != UpdatePhase::Staged {
                safe_since = None;
                continue;
            }
            let window_hidden = app
                .get_webview_window("main")
                .map(|w| !w.is_visible().unwrap_or(true))
                .unwrap_or(false);
            let phase = state.snapshot().status.phase;
            if !(window_hidden && phase_allows_idle_restart(phase)) {
                safe_since = None;
                continue;
            }
            let since = *safe_since.get_or_insert_with(tokio::time::Instant::now);
            if since.elapsed() < IDLE_CONFIRM {
                continue;
            }
            match crate::updater::service::spawn_update_helper_with(true, true) {
                Ok(()) => {
                    eprintln!("[update] 空闲中，静默重启以应用新版本");
                    crate::request_shutdown(&app);
                }
                Err(e) => {
                    eprintln!("[update] 静默应用更新失败，等退出或下次启动生效: {e}");
                }
            }
            return;
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// WebView2 沙箱自愈。
///
/// 部分机器（安全软件、系统策略、Windows 更新之后）WebView2 的渲染进程起不来。
/// 症状特别有欺骗性：进程在、窗口在、标题正确，但整窗纯白，页面停在上 about:blank。
/// 这类机器只有给 WebView2 关掉沙箱才能恢复渲染。
///
/// 不能无脑全局关沙箱（会削弱隔离），所以用「两次启动」判定：
///   1. 建窗口前写 webview-startup.pending，首屏真正渲染出来后由前端删掉；
///   2. 下次启动还看到这个文件 → 说明上次连首屏都没渲染出来，写 webview-nosandbox.flag；
///   3. flag 存在时每次都带上 --no-sandbox。
/// 删掉 flag 文件即可回到默认行为。
fn setup_webview_compat() {
    let dir = resolve_app_paths().data_dir;
    let _ = std::fs::create_dir_all(&dir);
    let pending = dir.join("webview-startup.pending");
    let compat = dir.join("webview-nosandbox.flag");

    if pending.exists() {
        let _ = std::fs::write(&compat, b"1");
        eprintln!("[webview] 上次启动没渲染出首屏，启用 --no-sandbox 兼容模式");
    }

    if compat.exists() {
        let current = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !current.contains("--no-sandbox") {
            let merged = format!("{current} --no-sandbox");
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", merged.trim());
        }
    }

    let _ = std::fs::write(&pending, b"");
}

fn cleanup_old_exe_backups() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.contains(".exe.old.") || name.ends_with(".exe.old") {
            let _ = std::fs::remove_file(&path);
        }
    }
}

pub fn run() {
    // 单实例必须在任何初始化之前判定：否则第二个实例会先打开数据库，
    // 再因为抢锁失败退出，期间可能与主实例的写入冲突。
    #[cfg(windows)]
    {
        if !acquire_single_instance() {
            focus_existing_window();
            return;
        }
    }

    // WebView2 沙箱自愈必须在建窗口之前跑完。
    setup_webview_compat();

    let paths = resolve_app_paths();
    // 配对令牌必须在管道开始监听之前就写好：宿主启动工具箱后会立刻读取它。
    // 放到惰性初始化里会导致新安装的第一次联动读不到文件，只能重启再试。
    if let Err(e) = host::prepare_pairing() {
        eprintln!("[host] 准备配对令牌失败: {e}");
    }
    let db = Arc::new(AppDatabase::open(paths.db_path.clone()).expect("初始化 SQLite 失败"));

    let _ = restore_all_pending_optimizations(&db);

    let lcu = Arc::new(LcuService::new());
    let automation_rules = Arc::new(tokio::sync::RwLock::new(AutomationRulesConfig::default()));
    let auto_broadcast = Arc::new(tokio::sync::RwLock::new((
        String::new(),
        crate::features::AutoBroadcastDoc::default(),
    )));
    // 关闭主窗口固定最小化到系统托盘（不提供选项）；只有托盘「彻底退出」等显式退出才真正结束进程
    let exit_on_close = Arc::new(AtomicBool::new(false));

    let updater = crate::updater::service::UpdateService::new(env!("CARGO_PKG_VERSION"));
    // 正式版内置固定清单地址与发布者公钥；只有显式配置过才覆盖（便于本地联调）。
    updater.configure_defaults();
    let feed_override = db
        .get_app_setting("update_feed_url")
        .ok()
        .flatten()
        .filter(|v| !v.is_empty());
    let key_override = db
        .get_app_setting("update_public_key")
        .ok()
        .flatten()
        .filter(|v| !v.is_empty());
    if let (Some(feed), Some(key)) = (feed_override, key_override) {
        updater.configure(Some(feed), Some(key));
    }

    // 上次下载的更新在此刻生效：旧文件改名留底，新文件写回原路径，失败自动回滚。
    // 正常流程由 riftkit-updater.exe 在退出/空闲时完成，这里只处理辅助进程缺失的兜底。
    if let Ok(exe) = std::env::current_exe() {
        match crate::updater::service::apply_staged_update(&paths.data_dir, &exe) {
            Ok(Some(version)) => {
                eprintln!("[update] 已应用暂存更新: {version}");
                // 本次进程仍是旧代码：本轮不再自动检查更新，等下次启动运行新版
                crate::updater::service::mark_startup_applied();
                // 磁盘上的 exe 已经是新版本，卸载项版本按新版本同步
                install::sync_installed_version(&exe, &version);
            }
            Ok(None) => {
                // 自更新绕过了安装器，这里把「添加或删除程序」里的版本号同步回来
                install::sync_installed_version(&exe, env!("CARGO_PKG_VERSION"));
            }
            Err(e) => {
                eprintln!("[update] 应用暂存更新失败: {e}");
                install::sync_installed_version(&exe, env!("CARGO_PKG_VERSION"));
            }
        }
        // 清掉旧暂存包与半截下载，避免 updates 目录越积越多
        crate::updater::service::cleanup_stale_staging(&paths.data_dir);
        cleanup_old_exe_backups();
    }

    let state_service = GameStateService::new(Arc::clone(&lcu));
    // 状态变化既推 WebView，也推给订阅了事件的宿主连接
    let (state_events_tx, state_events_rx) =
        tokio::sync::broadcast::channel::<GameStateSnapshot>(64);
    state_service.attach_broadcaster(state_events_tx);
    host::spawn_event_forwarder(state_events_rx);

    let runtime = AppRuntime {
        db: Arc::clone(&db),
        state: Arc::clone(&state_service),
        updater: Arc::clone(&updater),
        vault_dir: paths.vault_dir.clone(),
        lcu: Arc::clone(&lcu),
        automation_rules: Arc::clone(&automation_rules),
        auto_broadcast: Arc::clone(&auto_broadcast),
        exit_on_close: Arc::clone(&exit_on_close),
    };

    let db_on_exit = Arc::clone(&db);
    let state_bg = Arc::clone(&state_service);
    let rules_bg = Arc::clone(&automation_rules);
    let lcu_bg = Arc::clone(&lcu);
    let broadcast_bg = Arc::clone(&auto_broadcast);
    let exit_flag_on_close = Arc::clone(&exit_on_close);
    let updater_bg = Arc::clone(&updater);
    let data_dir_bg = paths.data_dir.clone();

    let app = tauri::Builder::default()
        .manage(runtime)
        // 宿主协议的 getUpdateStatus / checkUpdate 通过 try_state 取这个实例
        .manage(Arc::clone(&updater))
        // 宿主协议等模块需要读取状态快照，单独注册一份
        .manage(Arc::clone(&state_service))
        .invoke_handler(tauri::generate_handler![
            get_client_status,
            get_game_state,
            refresh_game_state,
            get_cached_lobby_slots,
            save_app_config,
            load_app_config,
            frontend_diag,
            set_client_path,
            get_cached_matches,
            list_local_identities,
            get_live_lobby_scout,
            lobby_card_scout,
            expand_player_matches,
            lookup_summoner_matches,
            sync_self_matches,
            get_lcu_friends_live,
            set_lcu_availability,
            set_lcu_profile_background,
            send_lcu_lobby_chat,
            grab_aram_bench_champion,
            get_draft_snapshot,
            lock_in_champion,
            ocr_capture_region,
            live_game_data,
            present_hud,
            tactics_state,
            build_state,
            tactics_ready,
            build_ready,
            start_spell_timer,
            cancel_spell_timer,
            spell_timers_state,
            latest_spell_alert,
            spell_alert_ready,
            spell_dock_info,
            sync_automation_rules,
            list_player_notes,
            upsert_player_note,
            delete_player_note,
            publish_host_game_status,
            apply_optimization,
            restore_optimization,
            save_ai_key_secure,
            ai_key_status,
            analyze_match_with_ai,
            analyze_live_tactics,
            runtime_info,
            record_teammates,
            list_teammates,
            save_ai_report,
            list_ai_reports,
            load_game_data_package,
            check_game_data_update,
            apply_game_data_update,
            client_diagnostics,
            apply_item_set,
            loadout::apply_runes,
            game_data_dir,
            update_status,
            update_check,
            update_download,
            update_restart,
            update_configure,
            get_host_room_context,
            host::set_transcript_alignment,
            set_auto_broadcast,
            relaunch_as_admin,
            open_external_url,
            open_audit_doc,
            set_hud_hotkeys,
            toggle_overlay_window,
            sync_overlay_toasts,
            latest_overlay_toasts,
            layout_overlay_toast,
            hide_overlay_toast,
            focus_main_window,
            push_desktop_notice,
            latest_desktop_notice,
            dismiss_desktop_notice,
            notice_ready,
            mark_webview_ready,
            window_control
        ])
        .setup(move |app| {
            let _ = NOTICE_APP.set(app.handle().clone());
            // 主窗口默认配置为隐藏创建：普通启动等前端首帧画完回调 mark_webview_ready 再显示，
            // 避免先弹出空白窗口再等 React；静默更新重启（--silent）只留托盘，不弹窗抢焦点。
            let silent_launch = crate::updater::service::launched_silent(std::env::args());
            LAUNCHED_SILENT.store(silent_launch, Ordering::Relaxed);
            if let Some(main) = app.get_webview_window("main") {
                if silent_launch {
                    let _ = main.hide();
                } else {
                    // 兜底：前端脚本异常没能回调时 1.2 秒后仍把窗口（含启动占位/报错）显示出来
                    let handle = app.handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(1200));
                        let inner = handle.clone();
                        let _ = handle.run_on_main_thread(move || {
                            if let Some(w) = inner.get_webview_window("main") {
                                if !w.is_visible().unwrap_or(false)
                                    && !LAUNCHED_SILENT.load(Ordering::Relaxed)
                                {
                                    let _ = w.show();
                                }
                            }
                        });
                    });
                }
            }
            host::spawn_named_pipe_server(app.handle().clone());

            // 提醒窗巡检：只允许在「已确认内容」或「屏外唤醒」的时间窗内可见，
            // 其它任何原因让窗口露出来都会立刻收回，杜绝右下角卡一个没有内容的白色空窗。
            {
                let watchdog = app.handle().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_millis(600));
                    if notice_visible_allowed() {
                        continue;
                    }
                    if let Some(win) = watchdog.get_webview_window("notify-toast") {
                        if win.is_visible().unwrap_or(false) {
                            crate::game_ui::diag("toast", "watchdog hide unexpected visible");
                            let inner = watchdog.clone();
                            let _ = watchdog.run_on_main_thread(move || {
                                if let Some(win) = inner.get_webview_window("notify-toast") {
                                    hide_toast_window(&win);
                                }
                            });
                        }
                    }
                });
            }

            // 预创建悬浮窗（隐藏）：运行时创建 WebView2 会卡住主线程，所以提前建好。
            // 但绝不能和主窗口同时建 —— 同一个 WebView2 用户数据目录上并发初始化两个 webview，
            // 偶发会让主窗口停在 about:blank（整窗纯白，只剩窗口标题）。
            // 这里等主窗口页面加载完后，再回主线程补建悬浮窗。
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    // 页面加载 + 首屏渲染留出时间；提前建会抢初始化锁
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    let inner = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if inner.get_webview_window("overlay").is_none() {
                            if let Err(e) = ensure_overlay_window(&inner, false) {
                                eprintln!("[overlay] 预创建失败: {e}");
                            }
                        }
                    });
                    // 悬浮窗通知（贴在悬浮窗下方）同样提前建好，避免通知第一次弹出时现建 WebView2 卡顿
                    std::thread::sleep(std::time::Duration::from_millis(700));
                    let inner_ot = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if inner_ot.get_webview_window("overlay-toast").is_none() {
                            if let Err(e) = ensure_overlay_toast_window(&inner_ot) {
                                eprintln!("[overlay] 通知浮窗预创建失败: {e}");
                            }
                        }
                    });
                    // 评级浮层同样提前建好：运行时新建 WebView2 会卡住主线程，
                    // 之前点「评级浮层」直接卡死就是这么来的。
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    let inner2 = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if inner2.get_webview_window("augment-overlay").is_none() {
                            if let Err(e) = ensure_augment_overlay_window(&inner2) {
                                eprintln!("[overlay] 评级浮层预创建失败: {e}");
                            }
                        }
                    });
                    // 局内战况面板（按住 Tab 时与名字线注释同屏展开）同样预建隐藏
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    let inner_t = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if inner_t.get_webview_window("tactics-overlay").is_none() {
                            if let Err(e) = ensure_tactics_window(&inner_t) {
                                eprintln!("[overlay] 战况面板预创建失败: {e}");
                            }
                        }
                    });
                    // 技能就绪单行提醒窗同样预建隐藏
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    let inner_alert = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if inner_alert.get_webview_window("spell-alert").is_none() {
                            if let Err(e) = ensure_spell_alert_window(&inner_alert) {
                                eprintln!("[overlay] 技能提醒浮窗预创建失败: {e}");
                            }
                        }
                    });
                    // 敌方技能计时侧栏同样预建隐藏
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    let inner_dock = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if inner_dock.get_webview_window("spell-dock").is_none() {
                            if let Err(e) = ensure_spell_dock_window(&inner_dock) {
                                eprintln!("[overlay] 技能计时侧栏预创建失败: {e}");
                            }
                        }
                    });
                    // 右下角状态提醒浮窗同样提前隐藏创建，保证自动化触发时 0 延迟弹出
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    let inner3 = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if inner3.get_webview_window("notify-toast").is_none() {
                            if let Err(e) = ensure_toast_window(&inner3) {
                                eprintln!("[toast] 提醒浮窗预创建失败: {e}");
                            }
                        }
                    });
                });
            }

            #[cfg(windows)]
            hud::track(
                app.handle().clone(),
                state_bg.clone(),
                rules_bg.clone(),
                lcu_bg.clone(),
            );
            // 唯一的客户端状态轮询与自动化调度入口
            state_bg
                .clone()
                .spawn_loop(app.handle().clone(), rules_bg, broadcast_bg);
            // 正式版后台自动检查更新（签名有效才下载，失败退避；对局中暂停）
            spawn_auto_update(
                Arc::clone(&updater_bg),
                state_bg.clone(),
                data_dir_bg.clone(),
            );
            // 已暂存更新：空闲（托盘隐藏 + 非对局流程）时静默重启应用
            spawn_update_idle_applier(
                app.handle().clone(),
                Arc::clone(&updater_bg),
                state_bg.clone(),
            );

            let show_i = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let overlay_i = MenuItem::with_id(
                app,
                "overlay",
                "显示/隐藏 游戏悬浮洞察窗",
                true,
                None::<&str>,
            )?;
            let quit_i =
                MenuItem::with_id(app, "quit", "彻底退出并恢复系统设置", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &overlay_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("上号 · 峡谷工具箱 (ShangHao RiftKit)");

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _tray = tray_builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "overlay" => {
                        let _ = toggle_overlay_window(app.clone(), None);
                    }
                    "quit" => {
                        shutdown_app(app);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(move |window, event| {
            // 悬浮窗移动 / 缩放时，把贴在它下方的通知小窗一起带走（只跟随已显示的通知窗）
            if window.label() == "overlay"
                && matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_))
            {
                place_overlay_toast(window.app_handle(), None, false);
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // 阵亡刷抖音窗口允许直接销毁关闭，绝不隐藏到后台继续放声音；
                // 其他悬浮窗关闭只隐藏自身，主窗口受「关闭即退出」控制。
                let label = window.label();
                if label == "death-douyin" {
                    return;
                }
                let is_main = label == "main";
                if !is_main || !exit_flag_on_close.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("构建 Tauri 应用失败");
    app.run(move |_app, event| match event {
        tauri::RunEvent::ExitRequested { .. } => {
            // 系统关机 / 其他退出路径也尽早把替换交给辅助进程（幂等）
            crate::updater::service::spawn_update_on_exit();
        }
        tauri::RunEvent::Exit => {
            let _ = restore_all_pending_optimizations(&db_on_exit);
            // 有已校验的暂存更新就交给辅助进程；没有则什么都不做
            crate::updater::service::spawn_update_on_exit();
        }
        _ => {}
    });
}

#[cfg(test)]
mod itemset_tests {
    use super::item_set_retryable;

    #[test]
    fn retries_only_transient_lcu_failures() {
        assert!(item_set_retryable(
            "LCU HTTP 404: {\"message\":\"No active delegate\"}"
        ));
        assert!(item_set_retryable("LCU 请求失败: connection refused"));
        assert!(item_set_retryable("LCU HTTP 503"));
        assert!(item_set_retryable("客户端还没登录，拿不到 summonerId"));
        assert!(item_set_retryable("客户端未确认配装方案，请在商店核对"));
        assert!(!item_set_retryable(
            "LCU HTTP 400: {\"message\":\"invalid blocks\"}"
        ));
        assert!(!item_set_retryable("无法读取已有配装，已停止写入"));
    }
}

#[cfg(test)]
mod overlay_toast_tests {
    use super::overlay_toast_rect;

    #[test]
    fn toast_sits_directly_under_overlay_with_same_width() {
        let area = Some((0, 0, 1920, 1040));
        // 通知固定在工作区左下角，不被悬浮窗或客户端遮挡
        let (x, y, w, h) = overlay_toast_rect(100, 200, 400, 300, 64, area);
        assert_eq!((x, y, w, h), (18, 1040 - 64 - 18, 340, 64));
    }

    #[test]
    fn toast_is_clamped_inside_work_area_near_screen_edges() {
        let area = Some((0, 0, 1920, 1040));
        let (x, y, w, h) = overlay_toast_rect(1500, 900, 400, 120, 64, area);
        assert_eq!(x, 18);
        assert_eq!(w, 340);
        assert_eq!(h, 64);
        assert!(x + w <= 1920);
        assert_eq!(y + h, 1040 - 18);
    }
}

#[cfg(test)]
mod desktop_notice_tests {
    use super::{DesktopNoticePayload, DesktopNoticeWire};

    #[test]
    fn wire_payload_flattens_epoch_next_to_notice_fields() {
        let wire = DesktopNoticeWire {
            epoch: 7,
            payload: DesktopNoticePayload {
                title: "已锁定英雄".into(),
                detail: Some("盖伦".into()),
                badge: Some("自动选人".into()),
                tone: Some("success".into()),
                champion_id: Some(86),
            },
        };
        let json = serde_json::to_value(&wire).unwrap();
        assert_eq!(json["epoch"], 7);
        assert_eq!(json["title"], "已锁定英雄");
        assert_eq!(json["detail"], "盖伦");
        assert_eq!(json["championId"], 86);
        assert!(json.get("payload").is_none());
    }
}

#[cfg(test)]
mod external_url_tests {
    use super::validate_external_url;

    #[test]
    fn only_project_official_urls_can_be_opened() {
        assert!(validate_external_url("https://github.com/soberbw/shanghao").is_ok());
        assert!(validate_external_url("https://github.com/soberbw/shanghao/releases").is_ok());
        assert!(validate_external_url("https://soberbw.github.io/shanghao/").is_ok());
        // 域名后缀伪装 / 其它协议 / 带凭据链接都必须拒绝
        assert!(validate_external_url("https://github.com/soberbw/shanghao-evil").is_err());
        assert!(validate_external_url("https://github.com/soberbw/shanghao.evil.com").is_err());
        assert!(validate_external_url("http://github.com/soberbw/shanghao").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///C:/Windows/System32/calc.exe").is_err());
    }
}
