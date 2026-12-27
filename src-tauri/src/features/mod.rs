use crate::game::{LcuLockfile, LcuService};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HumanDelayKind {
    ReadyAccept,
    DraftIntent,
    DraftBan,
    DraftPick,
    AramBenchSwap,
}

/// 自动化动作的随机毫秒延迟（用户要求整体缩短一半以下）：
/// - 自动接受对局：260 ~ 860 ms（1 秒内随机，避免每次都在同一瞬间秒接受）
/// - 选人预选亮英雄：120 ~ 310 ms
/// - 自动禁选：180 ~ 470 ms
/// - 自动选定锁定：210 ~ 480 ms
/// - 大乱斗替补秒抢：90 ~ 230 ms
pub fn random_human_delay_ms(kind: HumanDelayKind) -> u64 {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    match kind {
        HumanDelayKind::ReadyAccept => rng.gen_range(260..=860),
        HumanDelayKind::DraftIntent => rng.gen_range(120..=310),
        HumanDelayKind::DraftBan => rng.gen_range(180..=470),
        HumanDelayKind::DraftPick => rng.gen_range(210..=480),
        HumanDelayKind::AramBenchSwap => rng.gen_range(90..=230),
    }
}

static READY_ACCEPT_ACTIVE: AtomicBool = AtomicBool::new(false);
static READY_ACCEPT_EPOCH: AtomicU64 = AtomicU64::new(0);

/// 离开 ReadyCheck 阶段时重置随机延迟任务状态，确保下一局重新抽签随机时间
pub fn reset_ready_check_state() {
    READY_ACCEPT_EPOCH.fetch_add(1, Ordering::SeqCst);
    READY_ACCEPT_ACTIVE.store(false, Ordering::SeqCst);
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LanePresetCandidates {
    #[serde(default)]
    pub primary: Vec<i64>,
    #[serde(default)]
    pub backup: Vec<i64>,
    #[serde(default)]
    pub bans: Vec<i64>,
    #[serde(default)]
    pub auto_pick: Option<bool>,
    #[serde(default)]
    pub auto_ban: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRulesConfig {
    pub auto_accept: bool,
    pub auto_pick: bool,
    pub auto_ban: bool,
    pub pick_candidates: Vec<i64>,
    pub ban_candidates: Vec<i64>,
    pub aram_wishlist: Vec<i64>,
    /// 大乱斗替补席自动换人总开关；为 false 时即使 wishlist 非空也绝不换人
    pub aram_auto_grab: bool,
    #[serde(default)]
    pub aram_swap_delay_ms: u64,
    /// 进入选人后自动把战力速览发到队伍聊天（只走 LCU 聊天，不模拟键鼠）
    #[serde(default)]
    pub auto_chat_enabled: bool,
    #[serde(default)]
    pub team_hud: bool,
    #[serde(default)]
    pub haidou_hud: bool,
    /// 选人阶段是否拉取队友段位/战绩（由前端的查询开关与播报开关合成）
    #[serde(default)]
    pub scout_rank_lookup: bool,
    /// 首选分路（FLEX=补位；TOP/JUNGLE/MID/ADC/SUPPORT）
    #[serde(default)]
    pub preferred_lane: String,
    /// 次选分路（FLEX=补位）
    #[serde(default)]
    pub secondary_lane: String,
    /// 进入大厅房间后是否自动向客户端同步首选/次选分路偏好
    #[serde(default)]
    pub auto_set_lobby_positions: bool,
    /// 无限爽模式：结算后自动跳过点赞、再来一局并自动开始匹配
    #[serde(default)]
    pub auto_requeue: bool,
    /// 各分路独立首选/备选/禁选列表，排位被分配对应位置或补位时自动匹配
    #[serde(default)]
    pub lane_presets: std::collections::HashMap<String, LanePresetCandidates>,
}

impl AutomationRulesConfig {
    pub fn any_pick_or_ban_enabled(&self) -> bool {
        self.auto_pick
            || self.auto_ban
            || self
                .lane_presets
                .values()
                .any(|p| p.auto_pick == Some(true) || p.auto_ban == Some(true))
    }
}

#[derive(Default)]
struct Attempts {
    count: u8,
    last: Option<Instant>,
    completed: bool,
    rejected: Vec<i64>,
}

impl Attempts {
    fn ready(&self) -> bool {
        !self.completed
            && self.count < 6
            && self
                .last
                .is_none_or(|time| time.elapsed() >= Duration::from_millis(500))
    }
}

static ACTIONS: LazyLock<Mutex<Vec<(String, Attempts)>>> = LazyLock::new(|| Mutex::new(Vec::new()));

/// 已经自动发过话术的对局，避免重复刷屏。
static CHAT_SENT_SESSIONS: LazyLock<Mutex<Vec<i64>>> = LazyLock::new(|| Mutex::new(Vec::new()));
/// 发送失败后的节流：同一局至少间隔 6 秒再试，既不刷接口也不至于错过选人阶段。
static CHAT_ATTEMPTS: LazyLock<Mutex<Vec<(i64, Instant)>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));
/// 同局多人同时开软件时的错峰发送：按「上号房间顺序 / 队友顺序」给每个实例排一个发送时间。
static CHAT_ELIGIBLE: LazyLock<Mutex<Vec<(i64, Instant)>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

#[derive(Default)]
struct AramGrabState {
    session_id: i64,
    last_grabbed: Option<i64>,
    seen_wishlist: bool,
    paused: bool,
    grabbed: Vec<i64>,
}

static ARAM_GRAB_STATE: LazyLock<Mutex<AramGrabState>> =
    LazyLock::new(|| Mutex::new(AramGrabState::default()));

/// 本局替补秒抢决策：
/// - 只要玩家在自动换入后（或原本拿着心愿单英雄时）手动换成了别的英雄，本局立刻暂停自动秒抢，绝不反复抢回去；
/// - 同一英雄在同一场选人里最多只自动换入一次。
fn decide_aram_bench_grab_with(
    state: &mut AramGrabState,
    session_id: i64,
    current: Option<i64>,
    bench_ids: &[i64],
    wishlist: &[i64],
) -> (Option<i64>, bool) {
    if state.session_id != session_id {
        *state = AramGrabState {
            session_id,
            ..AramGrabState::default()
        };
    }
    if state.paused {
        return (None, false);
    }
    if let Some(prev) = state.last_grabbed {
        if current != Some(prev) {
            state.paused = true;
            return (None, true);
        }
    }
    if let Some(cur) = current {
        if wishlist.contains(&cur) {
            state.seen_wishlist = true;
        } else if state.seen_wishlist {
            state.paused = true;
            return (None, true);
        }
    }
    for &wanted in wishlist {
        if current == Some(wanted) {
            break;
        }
        if wanted > 0 && bench_ids.contains(&wanted) && !state.grabbed.contains(&wanted) {
            return (Some(wanted), false);
        }
    }
    (None, false)
}

fn decide_aram_bench_grab(
    session_id: i64,
    current: Option<i64>,
    bench_ids: &[i64],
    wishlist: &[i64],
) -> (Option<i64>, bool) {
    let Ok(mut state) = ARAM_GRAB_STATE.lock() else {
        return (None, false);
    };
    decide_aram_bench_grab_with(&mut state, session_id, current, bench_ids, wishlist)
}

fn record_aram_bench_grabbed(session_id: i64, champion_id: i64) {
    if let Ok(mut state) = ARAM_GRAB_STATE.lock() {
        if state.session_id == session_id {
            state.last_grabbed = Some(champion_id);
            state.seen_wishlist = true;
            if !state.grabbed.contains(&champion_id) {
                state.grabbed.push(champion_id);
            }
        }
    }
}

/// 播报只留文件日志（不占界面）：出问题时能看出是没数据、没登录还是接口拒绝。
fn broadcast_log(message: &str) {
    if cfg!(test) {
        return;
    }
    use std::io::Write;
    let dir = crate::core::resolve_app_paths().logs_dir;
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("auto-broadcast.log"))
    {
        let _ = writeln!(file, "[{}] {message}", crate::timefmt::now_rfc3339());
    }
}

/// 选人自动化诊断日志。
///
/// 自动选人/ban 出问题时界面没有任何反馈（不像播报会弹 toast），只能靠日志：
/// 是没轮到、没动作、还是候选为空。用 `pick_log_once` 按事件去重，避免每秒刷屏。
fn pick_log(message: &str) {
    if cfg!(test) {
        return;
    }
    use std::io::Write;
    let dir = crate::core::resolve_app_paths().logs_dir;
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("auto-pick.log"))
    {
        let _ = writeln!(file, "[{}] {message}", crate::timefmt::now_rfc3339());
    }
}

/// 同一个事件只记一次（键用 session:action:原因），避免轮询把日志写爆。
fn pick_log_once(key: &str, message: &str) {
    static SEEN: LazyLock<Mutex<Vec<String>>> = LazyLock::new(|| Mutex::new(Vec::new()));
    let Ok(mut guard) = SEEN.lock() else {
        return;
    };
    if guard.iter().any(|k| k == key) {
        return;
    }
    guard.push(key.to_string());
    if guard.len() > 128 {
        guard.remove(0);
    }
    drop(guard);
    pick_log(message);
}

/// 第一次遇到这局时登记「最早可发送时间」，之后每轮检查是否到点。
/// 返回 true 表示现在可以尝试发送（rank 0 立即发，其余人错峰等待后再看聊天室）。
fn chat_delay_ready(session_id: i64, delay_ms: u64) -> bool {
    let Ok(mut guard) = CHAT_ELIGIBLE.lock() else {
        return true;
    };
    let now = Instant::now();
    if let Some((_, at)) = guard.iter().find(|(id, _)| *id == session_id) {
        return now >= *at;
    }
    let ready_at = now + Duration::from_millis(delay_ms);
    guard.push((session_id, ready_at));
    if guard.len() > 32 {
        guard.remove(0);
    }
    now >= ready_at
}

/// 队友内稳定排序：按 puuid（没有就 summonerId）字典序，所有客户端看到同一份名单。
fn roster_speaker_rank(session: &Value) -> usize {
    let Some(cell) = session["localPlayerCellId"].as_i64().filter(|c| *c >= 0) else {
        return 0;
    };
    let Some(team) = session["myTeam"].as_array() else {
        return 0;
    };
    let mut rows: Vec<(String, i64)> = team
        .iter()
        .filter_map(|m| {
            let cid = m["cellId"].as_i64()?;
            let key = m["puuid"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| m["summonerId"].as_str())
                .unwrap_or("")
                .to_string();
            Some((key, cid))
        })
        .collect();
    if rows.len() < 2 || rows.iter().any(|(k, _)| k.is_empty()) {
        return 0;
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    rows.iter().position(|(_, cid)| *cid == cell).unwrap_or(0)
}

/// 上号语音房成员顺序：同一频道的成员看到同一份 members 列表，按序号决定谁先发。
/// 优先只看「游戏中」成员；不足 2 人时退回全体成员顺序。
fn host_speaker_rank(members: &[Value]) -> Option<usize> {
    let self_idx = members
        .iter()
        .position(|m| m.get("isSelf").and_then(|v| v.as_bool()) == Some(true))?;
    let in_game: Vec<&Value> = members
        .iter()
        .filter(|m| m.get("presence").and_then(|v| v.as_str()) == Some("in-game"))
        .collect();
    if in_game.len() >= 2 {
        if let Some(idx) = in_game
            .iter()
            .position(|m| m.get("isSelf").and_then(|v| v.as_bool()) == Some(true))
        {
            return Some(idx);
        }
    }
    Some(self_idx)
}

/// 自动战报错峰延迟：连了上号就按语音房成员顺序排主次，再用队友顺序做细调；
/// 没连上号就只按队友顺序。不同实例的延迟必然不同，先到的人发完后，后面的人读聊天室跳过。
fn broadcast_delay_ms(session: &Value, host_members: &[Value]) -> u64 {
    let roster = roster_speaker_rank(session) as u64;
    match host_speaker_rank(host_members) {
        Some(host) => (host.min(6) as u64) * 900 + roster * 150,
        None => roster * 900,
    }
}

fn chat_retry_allowed(session_id: i64) -> bool {
    let Ok(guard) = CHAT_ATTEMPTS.lock() else {
        return true;
    };
    match guard.iter().find(|(id, _)| *id == session_id) {
        Some((_, at)) => at.elapsed() >= Duration::from_secs(6),
        None => true,
    }
}

fn note_chat_attempt(session_id: i64) {
    if let Ok(mut guard) = CHAT_ATTEMPTS.lock() {
        if let Some(entry) = guard.iter_mut().find(|(id, _)| *id == session_id) {
            entry.1 = Instant::now();
        } else {
            guard.push((session_id, Instant::now()));
            if guard.len() > 32 {
                guard.remove(0);
            }
        }
    }
}

pub fn feature_backend_version() -> &'static str {
    "0.2.0-lcu"
}

/// 纯函数：安全禁选决策（严格避让所有队友预选英雄，绝不误 Ban）
pub fn evaluate_safe_ban_target(
    ban_candidates: &[i64],
    ally_hovers: &[i64],
    unavailable: &[i64],
) -> Option<i64> {
    for &cid in ban_candidates {
        if cid <= 0 {
            continue;
        }
        if ally_hovers.contains(&cid) || unavailable.contains(&cid) {
            continue;
        }
        return Some(cid);
    }
    None
}

/// 纯函数：1～3 顺位候选英雄选择
pub fn evaluate_safe_pick_target(pick_candidates: &[i64], unavailable: &[i64]) -> Option<i64> {
    for &cid in pick_candidates {
        if cid > 0 && !unavailable.contains(&cid) {
            return Some(cid);
        }
    }
    None
}

pub async fn accept_ready_check(lcu: &LcuService, cred: &LcuLockfile) -> Result<(), String> {
    if let Ok(state) = lcu
        .lcu_request(
            cred,
            reqwest::Method::GET,
            "/lol-matchmaking/v1/ready-check",
            None,
        )
        .await
    {
        let resp = state
            .get("playerResponse")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if resp == "Accepted" || resp == "Declined" {
            return Ok(());
        }
    }
    lcu.lcu_request(
        cred,
        reqwest::Method::POST,
        "/lol-matchmaking/v1/ready-check/accept",
        None,
    )
    .await?;
    Ok(())
}

/// 自动接受对局：先读 ready-check 确认仍在进行中，再随机延迟 1 秒内（260~860ms）接受，
/// 避免每次都固定零延迟秒确认；延迟后重新核对 epoch，离场/取消时不误点下一局。
pub fn schedule_ready_check_accept(lcu: Arc<LcuService>, cred: LcuLockfile) {
    if READY_ACCEPT_ACTIVE
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    let epoch = READY_ACCEPT_EPOCH.load(Ordering::SeqCst);
    tokio::spawn(async move {
        if READY_ACCEPT_EPOCH.load(Ordering::SeqCst) != epoch {
            return;
        }
        let Ok(state) = lcu
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-matchmaking/v1/ready-check",
                None,
            )
            .await
        else {
            return;
        };
        let resp = state
            .get("playerResponse")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if resp == "Accepted" || resp == "Declined" {
            return;
        }
        // 只有确实存在进行中的就绪确认才提交：避免客户端刚启动/阶段切换瞬间的残留状态被误确认。
        if let Some(phase) = state.get("state").and_then(|v| v.as_str()) {
            if phase != "InProgress" {
                return;
            }
        }
        let delay_ms = random_human_delay_ms(HumanDelayKind::ReadyAccept);
        if !cfg!(test) {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        if READY_ACCEPT_EPOCH.load(Ordering::SeqCst) != epoch {
            return;
        }
        if lcu
            .lcu_request(
                &cred,
                reqwest::Method::POST,
                "/lol-matchmaking/v1/ready-check/accept",
                None,
            )
            .await
            .is_ok()
        {
            crate::notify_desktop(crate::DesktopNoticePayload {
                title: "已接受对局".into(),
                detail: Some("匹配就绪已确认，正在进入选人".into()),
                badge: Some("自动对局".into()),
                tone: Some("success".into()),
                champion_id: None,
            });
        }
    });
}

fn normalize_lcu_lane(raw: &str) -> &'static str {
    match raw.trim().to_ascii_uppercase().as_str() {
        "TOP" => "TOP",
        "JUNGLE" => "JUNGLE",
        "MID" | "MIDDLE" => "MID",
        "ADC" | "BOTTOM" | "BOT" => "ADC",
        "SUPPORT" | "UTILITY" => "SUPPORT",
        _ => "",
    }
}

fn lcu_position_api_name(lane: &str) -> &'static str {
    match lane.trim().to_ascii_uppercase().as_str() {
        "TOP" => "TOP",
        "JUNGLE" => "JUNGLE",
        "MID" | "MIDDLE" => "MIDDLE",
        "ADC" | "BOTTOM" | "BOT" => "BOTTOM",
        "SUPPORT" | "UTILITY" => "UTILITY",
        _ => "FILL",
    }
}

pub fn resolve_lobby_position_pair(
    preferred_lane: &str,
    secondary_lane: &str,
) -> (&'static str, &'static str) {
    let first = lcu_position_api_name(preferred_lane);
    let mut second = lcu_position_api_name(secondary_lane);
    if first != "FILL" && second == first {
        second = "FILL";
    }
    (first, second)
}

static LAST_LOBBY_POSITION_SYNC: LazyLock<Mutex<(String, Option<Instant>)>> =
    LazyLock::new(|| Mutex::new((String::new(), None)));

#[derive(Default)]
struct RequeueState {
    pending_search: bool,
    last_action_at: Option<Instant>,
}

static REQUEUE_STATE: LazyLock<Mutex<RequeueState>> =
    LazyLock::new(|| Mutex::new(RequeueState::default()));

/// 清除无限爽模式的待开排状态（关闭开关或已经进入匹配队列时调用）。
pub fn clear_requeue_pending() {
    if let Ok(mut guard) = REQUEUE_STATE.lock() {
        guard.pending_search = false;
        guard.last_action_at = None;
    }
}

fn requeue_throttle_ready(cooldown_ms: u64) -> bool {
    let Ok(mut guard) = REQUEUE_STATE.lock() else {
        return false;
    };
    if guard
        .last_action_at
        .is_some_and(|at| at.elapsed() < Duration::from_millis(cooldown_ms))
    {
        return false;
    }
    guard.last_action_at = Some(Instant::now());
    true
}

/// 结算阶段（PreEndOfGame / EndOfGame）：自动跳过点赞、关闭结算统计并点「再来一局」。
pub async fn tick_post_game_requeue(lcu: &LcuService, cred: &LcuLockfile) {
    if let Ok(mut guard) = REQUEUE_STATE.lock() {
        guard.pending_search = true;
    }
    if !requeue_throttle_ready(1800) {
        return;
    }
    let phase_str = lcu
        .lcu_request(
            cred,
            reqwest::Method::GET,
            "/lol-gameflow/v1/gameflow-phase",
            None,
        )
        .await
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();
    if phase_str == "PreEndOfGame" {
        let _ = lcu
            .lcu_request(
                cred,
                reqwest::Method::POST,
                "/lol-honor-v2/v1/ballot",
                Some(serde_json::json!({ "summonerId": 0 })),
            )
            .await;
        let _ = lcu
            .lcu_request(
                cred,
                reqwest::Method::POST,
                "/lol-end-of-game/v1/state/dismiss-stats",
                None,
            )
            .await;
    }
    if lcu
        .lcu_request(
            cred,
            reqwest::Method::POST,
            "/lol-lobby/v2/play-again",
            None,
        )
        .await
        .is_ok()
    {
        crate::game_ui::diag("requeue", &format!("play-again ok phase={phase_str}"));
    }
}

/// 回到房间大厅且有待开排标记时：核对自己是房主且可开排后，自动开始匹配。
pub async fn tick_lobby_requeue(lcu: &LcuService, cred: &LcuLockfile) {
    let pending = REQUEUE_STATE.lock().ok().is_some_and(|g| g.pending_search);
    if !pending || !requeue_throttle_ready(1500) {
        return;
    }
    let Ok(lobby) = lcu
        .lcu_request(cred, reqwest::Method::GET, "/lol-lobby/v2/lobby", None)
        .await
    else {
        return;
    };
    let is_leader = lobby
        .pointer("/localMember/isLeader")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !is_leader {
        clear_requeue_pending();
        return;
    }
    let can_start = lobby
        .get("canStartActivity")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if !can_start {
        return;
    }
    if lcu
        .lcu_request(
            cred,
            reqwest::Method::POST,
            "/lol-lobby/v2/lobby/matchmaking/search",
            None,
        )
        .await
        .is_ok()
    {
        clear_requeue_pending();
        crate::game_ui::diag("requeue", "matchmaking search started");
    }
}

/// 进入排位/匹配组队房间时，按预设向客户端写入首选与次选分路偏好（遇到无位置选择队列由客户端自动忽略）
pub async fn sync_lobby_position_preference(
    lcu: &LcuService,
    cred: &LcuLockfile,
    preferred_lane: &str,
    secondary_lane: &str,
) {
    let (first, second) = resolve_lobby_position_pair(preferred_lane, secondary_lane);
    let key = format!("{}:{}:{first}:{second}", cred.port, cred.pid);
    if let Ok(mut guard) = LAST_LOBBY_POSITION_SYNC.lock() {
        if guard.0 == key
            && guard
                .1
                .is_some_and(|t| t.elapsed() < Duration::from_secs(20))
        {
            return;
        }
        *guard = (key, Some(Instant::now()));
    }
    let _ = lcu
        .lcu_request(
            cred,
            reqwest::Method::PUT,
            "/lol-lobby/v2/lobby/members/localMember/position-preferences",
            Some(json!({ "firstPreference": first, "secondPreference": second })),
        )
        .await;
}

fn session_active_lane(session: &Value) -> &'static str {
    session["localPlayerCellId"]
        .as_i64()
        .and_then(|cell| {
            session["myTeam"]
                .as_array()?
                .iter()
                .find(|m| m["cellId"].as_i64() == Some(cell))
        })
        .and_then(|m| m["assignedPosition"].as_str())
        .map(normalize_lcu_lane)
        .unwrap_or("")
}

/// 按当前实际分配分路（排位/补位）或「匹配/通用」解析是否启用自动选人/自动禁选：
/// - 排位有明确分路：若分路设置了「跟随通用」(`auto_pick == None`) 则继承 `cfg.auto_pick`，否则按本路开关；禁选同理默认继承全局通用 `cfg.auto_ban`。
/// - 匹配/无分路模式：走「匹配/通用」(`cfg.auto_pick` / `cfg.auto_ban`)。
pub fn effective_turn_flags(session: &Value, cfg: &AutomationRulesConfig) -> (bool, bool) {
    let lane = session_active_lane(session);
    if !lane.is_empty() {
        if let Some(preset) = cfg.lane_presets.get(lane) {
            return (
                preset.auto_pick.unwrap_or(cfg.auto_pick),
                preset.auto_ban.unwrap_or(cfg.auto_ban),
            );
        }
        return (false, cfg.auto_ban);
    }
    (cfg.auto_pick, cfg.auto_ban)
}

/// 根据实际分配位置（排位/补位）或「匹配/通用」解析本轮选/禁候选池
pub fn resolve_candidates(session: &Value, cfg: &AutomationRulesConfig, ban: bool) -> Vec<i64> {
    let mut out = Vec::new();
    let mut push_unique = |id: i64| {
        if id > 0 && !out.contains(&id) {
            out.push(id);
        }
    };

    let active_lane = session_active_lane(session);

    if !active_lane.is_empty() {
        if let Some(preset) = cfg.lane_presets.get(active_lane) {
            if ban {
                // 只有该分路显式配置了独立禁选 (`auto_ban.is_some()`) 才覆盖，否则继承全局通用禁选池
                if preset.auto_ban.is_some() {
                    for &id in &preset.bans {
                        push_unique(id);
                    }
                    return out;
                }
            } else if preset.auto_pick.is_some() {
                for &id in &preset.primary {
                    push_unique(id);
                }
                for &id in &preset.backup {
                    push_unique(id);
                }
                return out;
            }
        } else if !ban {
            return out;
        }
    }

    let fallback = if ban {
        &cfg.ban_candidates
    } else {
        &cfg.pick_candidates
    };
    for &id in fallback {
        push_unique(id);
    }
    out
}

pub async fn grab_aram_bench_champion(
    lcu: &LcuService,
    cred: &LcuLockfile,
    champion_id: i64,
) -> Result<String, String> {
    let path = format!("/lol-champ-select/v1/session/bench/swap/{champion_id}");
    match lcu
        .lcu_request(cred, reqwest::Method::POST, &path, None)
        .await
    {
        Ok(_) => Ok(format!("已从替补席换入英雄 #{champion_id}")),
        Err(e) => {
            crate::game_ui::diag("bench", &format!("swap #{champion_id} failed: {e}"));
            let lower = e.to_lowercase();
            let friendly = if e.contains("LCU 请求失败") {
                "连接客户端失败，请确认客户端仍在选人阶段后重试".to_string()
            } else if lower.contains("cooldown") || e.contains("冷却") {
                "客户端接口提示换人冷却中，请稍后再试".to_string()
            } else if lower.contains("bench") || lower.contains("not found") || e.contains("404") {
                "这个英雄已经不在可用席位上（可能被别人换走了）".to_string()
            } else {
                format!("换人未成功（可能已锁定英雄或不在选人阶段）：{e}")
            };
            Err(friendly)
        }
    }
}

const BROADCAST_HEADER: &str = "【上号｜峡谷工具箱】";

/// 前端算好的队内战报：头部 + 每个席位一行（带 puuid / 原楼层），发送前按当前选人会话再核验。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoBroadcastEntry {
    /// 席位编号（b1..b5），匿名队友没有 puuid 时用它回落到原楼层
    #[serde(default)]
    pub slot_id: String,
    /// 这名队友的 puuid：发送时按它重新对到当前楼层，换位后行也跟着人走
    #[serde(default)]
    pub puuid: String,
    /// 生成这行时他在几楼
    #[serde(default)]
    pub floor_index: i64,
    #[serde(default)]
    pub line: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoBroadcastDoc {
    #[serde(default)]
    pub header: String,
    #[serde(default)]
    pub entries: Vec<AutoBroadcastEntry>,
}

/// 战绩是否已经查全：己方每个人都在快照里，且详细战绩都回填完了（不再是列表半成品）。
fn report_scout_ready(session: &Value, live_slots: &[Value]) -> bool {
    let Some(team) = session["myTeam"].as_array() else {
        return false;
    };
    if team.is_empty() || live_slots.is_empty() {
        return false;
    }
    let Some(self_team) = live_slots
        .iter()
        .find(|s| s["isSelf"].as_bool() == Some(true))
        .and_then(|s| s["team"].as_str())
    else {
        return false;
    };
    let allies: Vec<&Value> = live_slots
        .iter()
        .filter(|s| s["team"].as_str() == Some(self_team))
        .collect();
    if allies.len() < team.len() {
        return false;
    }
    for member in team {
        let puuid = member["puuid"].as_str().unwrap_or("");
        if !puuid.is_empty() && !allies.iter().any(|s| s["puuid"].as_str() == Some(puuid)) {
            return false;
        }
    }
    allies.iter().all(|s| {
        if s["isAnonymous"].as_bool() == Some(true) {
            return true;
        }
        s["detailReady"].as_bool() == Some(true)
    })
}

/// 己方是否已经全部选完英雄：
/// 每个人都有英雄，且（排位/匹配等需要逐一锁定的模式）己方选人动作都已完成。
fn report_allies_picked(session: &Value, queue_id: Option<i64>) -> bool {
    let Some(team) = session["myTeam"].as_array() else {
        return false;
    };
    if team.is_empty() {
        return false;
    }
    if !team
        .iter()
        .all(|m| m["championId"].as_i64().unwrap_or(0) > 0)
    {
        return false;
    }
    // 海克斯大乱斗 / 斗魂竞技场没有逐一锁定环节，英雄到手、数据查全就可以发
    if matches!(queue_id, Some(2400) | Some(3270) | Some(1700)) {
        return true;
    }
    if let Some(rounds) = session["actions"].as_array() {
        let ally_cells: Vec<i64> = team.iter().filter_map(|m| m["cellId"].as_i64()).collect();
        for round in rounds {
            let Some(list) = round.as_array() else {
                continue;
            };
            for action in list {
                if action["type"].as_str() != Some("pick") {
                    continue;
                }
                let actor = action["actorCellId"].as_i64().unwrap_or(-1);
                if !ally_cells.contains(&actor) {
                    continue;
                }
                if action["completed"].as_bool() != Some(true) {
                    return false;
                }
            }
        }
    }
    true
}

fn renumber_floor_line(line: &str, floor: i64) -> String {
    let rest = line.trim_start_matches(|c: char| c.is_ascii_digit());
    if let Some(stripped) = rest.strip_prefix('楼') {
        format!("{floor}楼{stripped}")
    } else {
        line.to_string()
    }
}

/// 发送前按当前选人会话重新核对：每行跟着 puuid 对到最新楼层，找不到这个人的行丢掉，最后按楼层排序。
pub fn verified_report_lines(session: &Value, doc: &AutoBroadcastDoc) -> Vec<String> {
    let Some(team) = session["myTeam"].as_array() else {
        return Vec::new();
    };
    let mut rows: Vec<(i64, String)> = Vec::new();
    for entry in &doc.entries {
        let line = entry.line.trim();
        if line.is_empty() {
            continue;
        }
        let floor = if entry.puuid.is_empty() {
            // 匿名队友没有 puuid：按原楼层回落到当前同位置的成员
            (entry.floor_index >= 1 && (entry.floor_index as usize) <= team.len())
                .then_some(entry.floor_index)
        } else {
            team.iter()
                .position(|m| m["puuid"].as_str() == Some(entry.puuid.as_str()))
                .map(|idx| idx as i64 + 1)
        };
        let Some(floor) = floor else {
            continue;
        };
        let renumbered = renumber_floor_line(line, floor);
        if !rows.iter().any(|(f, _)| *f == floor) {
            rows.push((floor, renumbered));
        }
    }
    if rows.is_empty() {
        return Vec::new();
    }
    rows.sort_by_key(|(floor, _)| *floor);
    let header = if doc.header.trim().is_empty() {
        BROADCAST_HEADER.to_string()
    } else {
        doc.header.trim().to_string()
    };
    let mut out = Vec::with_capacity(rows.len() + 1);
    out.push(header);
    out.extend(rows.into_iter().map(|(_, line)| line));
    out
}

/// 选人阶段的自动化调度：自动播报、大乱斗替补席换人、自动选人/禁用。
pub async fn tick_champ_select_automation(
    lcu: &LcuService,
    cred: &LcuLockfile,
    cfg: &AutomationRulesConfig,
    broadcast: &AutoBroadcastDoc,
    lobby_id: &str,
    live_slots: &[Value],
    queue_id: Option<i64>,
) -> Result<(), String> {
    let session = match lcu
        .lcu_request(
            cred,
            reqwest::Method::GET,
            "/lol-champ-select/v1/session",
            None,
        )
        .await
    {
        Ok(v) => v,
        Err(e) => {
            pick_log_once("session-error", &format!("读取选人会话失败：{e}"));
            return Err(e);
        }
    };

    if lobby_id.is_empty() {
        return Ok(());
    }
    if let Some(id) = session["gameId"].as_i64().filter(|id| *id > 0) {
        if lobby_id.starts_with("game-") && lobby_id != format!("game-{id}") {
            return Ok(());
        }
    }
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    session["gameId"]
        .as_i64()
        .filter(|id| *id > 0)
        .map(|id| id.to_string())
        .or_else(|| {
            session["chatDetails"]["chatRoomName"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| lobby_id.to_owned())
        .hash(&mut hash);
    let session_id = hash.finish() as i64;

    // 选禁有倒计时，先处理本人当前动作。聊天与选禁互不依赖。
    if cfg.any_pick_or_ban_enabled() {
        if let Err(e) = submit_turn(lcu, cred, cfg, &session, session_id).await {
            pick_log(&format!("选禁请求失败：{e}"));
        }
    }
    // 自动播报：等全队选完英雄、战绩也全部查完再发；发送前按当前会话重新核对每行对应的人。
    // 每个对局只发一次；发送失败保留重试（6 秒节流）。
    if cfg.auto_chat_enabled && !broadcast.entries.is_empty() {
        let ready =
            report_scout_ready(&session, live_slots) && report_allies_picked(&session, queue_id);
        let already_sent = CHAT_SENT_SESSIONS
            .lock()
            .map(|g| g.contains(&session_id))
            .unwrap_or(true);
        let host_members = crate::host::current_host_context().members;
        let delay_ms = broadcast_delay_ms(&session, &host_members);
        // 就绪后才开始计错峰延迟：所有客户端同一刻查完也不会同时刷屏
        if ready
            && !already_sent
            && chat_retry_allowed(session_id)
            && chat_delay_ready(session_id, delay_ms)
        {
            let lines = verified_report_lines(&session, broadcast);
            if lines.is_empty() {
                broadcast_log(&format!(
                    "跳过（{session_id}）：没有可以对应到当前阵容的战报行"
                ));
            } else {
                match lcu
                    .send_chat_in_session(
                        cred,
                        lines,
                        session["chatDetails"]["chatRoomName"].as_str(),
                    )
                    .await
                {
                    Ok(msg) => {
                        let skipped = msg.contains("不重复");
                        if skipped {
                            broadcast_log(&format!("跳过（{session_id}）：{msg}"));
                        } else {
                            broadcast_log(&format!("已发送（{session_id}）：{msg}"));
                            crate::notify_desktop(crate::DesktopNoticePayload {
                                title: "已发送队内战报".into(),
                                detail: Some("队友近况摘要已发至选人聊天室".into()),
                                badge: Some("自动播报".into()),
                                tone: Some("info".into()),
                                champion_id: None,
                            });
                        }
                        if let Ok(mut guard) = CHAT_SENT_SESSIONS.lock() {
                            guard.push(session_id);
                            if guard.len() > 32 {
                                guard.remove(0);
                            }
                        }
                    }
                    Err(e) => {
                        if e.contains("聊天过滤") {
                            // 三种文案都被国服过滤撤回：继续重试只会刷屏，本局就此跳过并提示
                            broadcast_log(&format!("被过滤（{session_id}）：{e}"));
                            crate::notify_desktop(crate::DesktopNoticePayload {
                                title: "队内战报被聊天过滤撤回".into(),
                                detail: Some("本局已停止重发，可在设置里换一种战报格式".into()),
                                badge: Some("自动播报".into()),
                                tone: Some("warning".into()),
                                champion_id: None,
                            });
                            if let Ok(mut guard) = CHAT_SENT_SESSIONS.lock() {
                                guard.push(session_id);
                                if guard.len() > 32 {
                                    guard.remove(0);
                                }
                            }
                        } else {
                            broadcast_log(&format!("发送失败（{session_id}）：{e}"));
                            note_chat_attempt(session_id);
                        }
                    }
                }
            }
        }
    }

    // 大乱斗替补席自动换人（必须显式开启总开关，wishlist 非空本身不构成授权）
    if cfg.aram_auto_grab && !cfg.aram_wishlist.is_empty() {
        let current = session["myTeam"]
            .as_array()
            .and_then(|team| {
                team.iter().find(|m| {
                    m["cellId"].is_number() && m["cellId"] == session["localPlayerCellId"]
                })
            })
            .and_then(|m| m["championId"].as_i64());
        let bench_ids: Vec<i64> = session
            .get("benchChampions")
            .and_then(|v| v.as_array())
            .map(|bench| {
                bench
                    .iter()
                    .filter_map(|c| c.get("championId").and_then(|v| v.as_i64()))
                    .collect()
            })
            .unwrap_or_default();
        let (target, just_paused) =
            decide_aram_bench_grab(session_id, current, &bench_ids, &cfg.aram_wishlist);
        if just_paused {
            crate::notify_desktop(crate::DesktopNoticePayload {
                title: "已暂停本局替补秒抢".into(),
                detail: Some("检测到你手动换了英雄，本局不再自动换回".into()),
                badge: Some("替补秒抢".into()),
                tone: Some("info".into()),
                champion_id: current,
            });
        }
        if let Some(wanted) = target {
            if !cfg!(test) {
                let delay_ms = random_human_delay_ms(HumanDelayKind::AramBenchSwap);
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            }
            if grab_aram_bench_champion(lcu, cred, wanted).await.is_ok() {
                record_aram_bench_grabbed(session_id, wanted);
                crate::notify_desktop(crate::DesktopNoticePayload {
                    title: "已换入替补英雄".into(),
                    detail: Some("大乱斗替补席秒抢成功".into()),
                    badge: Some("替补秒抢".into()),
                    tone: Some("success".into()),
                    champion_id: Some(wanted),
                });
            }
        }
    }

    Ok(())
}

pub(crate) fn action_live(act: &Value) -> bool {
    // 部分客户端省略默认的 completed=false。缺少明确进行中信号时不提交。
    act.get("isInProgress")
        .or_else(|| act.get("inProgress"))
        .and_then(Value::as_bool)
        == Some(true)
        && act.get("completed").is_none_or(|v| v == false)
}
fn current_turn(
    session: &Value,
    cfg: &AutomationRulesConfig,
) -> Option<(i64, bool, Vec<i64>, Vec<i64>)> {
    let cell = session["localPlayerCellId"].as_i64().filter(|x| *x >= 0)?;
    let allies = session["myTeam"].as_array()?;
    if !allies.iter().any(|m| m["cellId"].as_i64() == Some(cell)) {
        return None;
    }
    let mut unavailable = ["myTeamBans", "theirTeamBans"]
        .iter()
        .filter_map(|key| session["bans"][*key].as_array())
        .flatten()
        .filter_map(Value::as_i64)
        .filter(|id| *id > 0)
        .collect::<Vec<_>>();
    let mut protected = Vec::new();
    for member in allies {
        if let Some(id) = member["championPickIntent"].as_i64().filter(|id| *id > 0) {
            protected.push(id);
        }
        if member["cellId"].as_i64() != Some(cell) {
            if let Some(id) = member["championId"].as_i64().filter(|id| *id > 0) {
                unavailable.push(id);
            }
        }
    }
    let (auto_pick_on, auto_ban_on) = effective_turn_flags(session, cfg);
    let mut turn = None;
    for act in session["actions"]
        .as_array()?
        .iter()
        .filter_map(Value::as_array)
        .flatten()
    {
        let kind = act["type"].as_str().unwrap_or("");
        if !matches!(kind, "pick" | "ban") {
            continue;
        }
        if act["completed"] == true {
            if let Some(id) = act["championId"].as_i64().filter(|id| *id > 0) {
                unavailable.push(id);
            }
        } else if act["actorCellId"].as_i64() == Some(cell)
            && action_live(act)
            && ((kind == "pick" && auto_pick_on) || (kind == "ban" && auto_ban_on))
        {
            turn = Some((act["id"].as_i64().filter(|id| *id >= 0)?, kind == "ban"));
        }
    }
    turn.map(|(id, ban)| (id, ban, unavailable, protected))
}

fn same_action(
    before: &Value,
    after: &Value,
    cfg: &AutomationRulesConfig,
    id: i64,
    ban: bool,
    target: i64,
) -> bool {
    before["gameId"] == after["gameId"]
        && before["localPlayerCellId"] == after["localPlayerCellId"]
        && before["chatDetails"]["chatRoomName"] == after["chatDetails"]["chatRoomName"]
        && current_turn(after, cfg).is_some_and(|(next, kind, blocked, protected)| {
            next == id
                && kind == ban
                && !blocked.contains(&target)
                && !(ban && protected.contains(&target))
        })
}

fn action_confirmed(before: &Value, after: &Value, id: i64, ban: bool, target: i64) -> bool {
    let kind = if ban { "ban" } else { "pick" };
    before["gameId"] == after["gameId"]
        && before["localPlayerCellId"] == after["localPlayerCellId"]
        && before["chatDetails"]["chatRoomName"] == after["chatDetails"]["chatRoomName"]
        && after["actions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_array)
            .flatten()
            .any(|a| {
                a["id"] == id
                    && a["type"] == kind
                    && a["actorCellId"] == before["localPlayerCellId"]
                    && a["completed"] == true
                    && a["championId"] == target
            })
}

fn planning_target(session: &Value, cfg: &AutomationRulesConfig, pool: &[Value]) -> Option<i64> {
    let (auto_pick_on, _) = effective_turn_flags(session, cfg);
    if !auto_pick_on || session["timer"]["phase"] != "PLANNING" || session["benchEnabled"] == true {
        return None;
    }
    let cell = session["localPlayerCellId"].as_i64().filter(|c| *c >= 0)?;
    let team = session["myTeam"].as_array()?;
    let me = team.iter().find(|a| a["cellId"] == cell)?;
    if me["championId"].as_i64().unwrap_or(0) > 0
        || me["championPickIntent"].as_i64().unwrap_or(0) > 0
    {
        return None;
    }
    let pick_pool = resolve_candidates(session, cfg, false);
    pick_pool.into_iter().find(|id| {
        *id > 0
            && (pool.is_empty() || pool.iter().any(|v| v.as_i64() == Some(*id)))
            && !team.iter().any(|a| a["championId"] == *id)
    })
}

async fn show_intent(
    lcu: &LcuService,
    cred: &LcuLockfile,
    cfg: &AutomationRulesConfig,
    session: &Value,
    session_id: i64,
) -> Result<(), String> {
    if planning_target(session, cfg, &[]).is_none() {
        return Ok(());
    }
    let key = format!("{session_id}:intent");
    {
        let mut history = ACTIONS.lock().map_err(|_| "预选状态不可用")?;
        if let Some((_, attempt)) = history.iter_mut().find(|(k, _)| k == &key) {
            if !attempt.ready() {
                return Ok(());
            }
            attempt.last = Some(Instant::now());
            attempt.count += 1;
        } else {
            if history.len() >= 64 {
                history.remove(0);
            }
            history.push((
                key.clone(),
                Attempts {
                    count: 1,
                    last: Some(Instant::now()),
                    ..Default::default()
                },
            ));
        }
    }
    let ids = lcu
        .lcu_request(
            cred,
            reqwest::Method::GET,
            "/lol-champ-select/v1/pickable-champion-ids",
            None,
        )
        .await
        .unwrap_or_default();
    let pool = ids.as_array().map(Vec::as_slice).unwrap_or_default();
    if !cfg!(test) {
        let intent_delay_ms = random_human_delay_ms(HumanDelayKind::DraftIntent);
        tokio::time::sleep(Duration::from_millis(intent_delay_ms)).await;
    }
    let fresh = lcu
        .lcu_request(
            cred,
            reqwest::Method::GET,
            "/lol-champ-select/v1/session",
            None,
        )
        .await?;
    if session["gameId"] != fresh["gameId"]
        || session["localPlayerCellId"] != fresh["localPlayerCellId"]
        || session["chatDetails"]["chatRoomName"] != fresh["chatDetails"]["chatRoomName"]
    {
        return Ok(());
    }
    let Some(target) = planning_target(&fresh, cfg, pool) else {
        return Ok(());
    };
    let pick = fresh["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_array)
        .flatten()
        .find(|act| {
            act["actorCellId"] == fresh["localPlayerCellId"]
                && act["type"] == "pick"
                && act["completed"] != true
        });
    if pick.is_some_and(|a| a["championId"].as_i64().unwrap_or(0) > 0) {
        return Ok(());
    }
    if let Some(id) = pick.and_then(|a| a["id"].as_i64()).filter(|n| *n >= 0) {
        lcu.lcu_request(
            cred,
            reqwest::Method::PATCH,
            &format!("/lol-champ-select/v1/session/actions/{id}"),
            Some(json!({"championId":target,"completed":false})),
        )
        .await?;
    } else {
        lcu.lcu_request(
            cred,
            reqwest::Method::PATCH,
            "/lol-champ-select/v1/session/my-selection",
            Some(json!({"championPickIntent":target})),
        )
        .await?;
    }
    pick_log_once(&key, &format!("已请求预选英雄 {target}，等待正式选禁"));
    crate::notify_desktop(crate::DesktopNoticePayload {
        title: "已预选英雄".into(),
        detail: Some("已帮你提前亮起目标英雄".into()),
        badge: Some("自动预选".into()),
        tone: Some("info".into()),
        champion_id: Some(target),
    });
    Ok(())
}

async fn submit_turn(
    lcu: &LcuService,
    cred: &LcuLockfile,
    cfg: &AutomationRulesConfig,
    session: &Value,
    session_id: i64,
) -> Result<(), String> {
    // 规划阶段只亮英雄。此时客户端可能提前把下一轮 ban 标成进行中。
    if session["timer"]["phase"] == "PLANNING" {
        return show_intent(lcu, cred, cfg, session, session_id).await;
    }
    let Some((id, ban, mut unavailable, mut protected)) = current_turn(session, cfg) else {
        let phase = session["timer"]["phase"].as_str().unwrap_or("unknown");
        pick_log_once(
            &format!("{session_id}:idle:{phase}"),
            &format!(
                "等待本人选禁回合 {phase} · 选 {} / 禁 {} · 动作组 {}",
                cfg.auto_pick,
                cfg.auto_ban,
                session["actions"].as_array().map_or(0, Vec::len)
            ),
        );
        return Ok(());
    };
    let (auto_pick_on, _) = effective_turn_flags(session, cfg);
    let resolved_pick = resolve_candidates(session, cfg, false);
    let resolved_ban = resolve_candidates(session, cfg, true);
    if ban && auto_pick_on {
        if let Some(id) = evaluate_safe_pick_target(&resolved_pick, &unavailable) {
            protected.push(id);
        }
    }
    let kind = if ban { "ban" } else { "pick" };
    let key = format!("{session_id}:{kind}:{id}");
    {
        let mut history = ACTIONS.lock().map_err(|_| "选禁状态不可用")?;
        if let Some((_, attempt)) = history.iter().find(|(k, _)| k == &key) {
            if !attempt.ready() {
                return Ok(());
            }
            unavailable.extend_from_slice(&attempt.rejected);
        } else {
            if history.len() >= 64 {
                history.remove(0);
            }
            history.push((key.clone(), Attempts::default()));
        }
    }
    let blocked_before_pool = unavailable.clone();
    let pool = if ban {
        "bannable-champion-ids"
    } else {
        "pickable-champion-ids"
    };
    if let Ok(ids) = lcu
        .lcu_request(
            cred,
            reqwest::Method::GET,
            &format!("/lol-champ-select/v1/{pool}"),
            None,
        )
        .await
    {
        if let Some(arr) = ids
            .as_array()
            .filter(|arr| !arr.is_empty() && arr.iter().all(Value::is_i64))
        {
            let candidates = if ban { &resolved_ban } else { &resolved_pick };
            // 禁用池有时在阶段交接时只给出上一轮/残缺的列表。若没有一个配置项命中，
            // 保留会话确认过的排除项，让当前禁用动作由客户端校验。
            if !ban
                || candidates
                    .iter()
                    .any(|id| arr.iter().any(|a| a.as_i64() == Some(*id)))
            {
                unavailable.extend(
                    candidates
                        .iter()
                        .filter(|id| !arr.iter().any(|a| a.as_i64() == Some(**id)))
                        .copied(),
                );
            } else {
                pick_log_once(
                    &format!("{key}:pool"),
                    &format!("禁用池 {} 项与配置不重叠，复核本轮动作", arr.len()),
                );
            }
        }
    }
    let target = if ban {
        evaluate_safe_ban_target(&resolved_ban, &protected, &unavailable)
            .or_else(|| evaluate_safe_ban_target(&resolved_ban, &protected, &blocked_before_pool))
    } else {
        evaluate_safe_pick_target(&resolved_pick, &unavailable)
    };
    let Some(target) = target else {
        pick_log_once(
            &format!("{key}:none"),
            &format!("{kind} 没有可用目标，已占用或不可选 {unavailable:?}，预选 {protected:?}"),
        );
        return Ok(());
    };
    let delay_ms = if cfg!(test) {
        0
    } else {
        let ms = random_human_delay_ms(if ban {
            HumanDelayKind::DraftBan
        } else {
            HumanDelayKind::DraftPick
        });
        tokio::time::sleep(Duration::from_millis(ms)).await;
        ms
    };
    // 延迟等待期间队友或玩家本人可能更新状态，提交前再次核对会话、本人回合与目标。
    let live = lcu
        .lcu_request(
            cred,
            reqwest::Method::GET,
            "/lol-champ-select/v1/session",
            None,
        )
        .await?;
    if live["timer"]["phase"] == "PLANNING" || !same_action(session, &live, cfg, id, ban, target) {
        return Ok(());
    }
    // 直接提交这一个 action。禁用时绝不能向 my-selection 写入目标英雄。
    let result = lcu
        .lcu_request(
            cred,
            reqwest::Method::PATCH,
            &format!("/lol-champ-select/v1/session/actions/{id}"),
            Some(json!({ "championId": target, "completed": true })),
        )
        .await;
    let result = match result {
        Ok(_) => {
            tokio::time::sleep(Duration::from_millis(160)).await;
            let after = lcu
                .lcu_request(
                    cred,
                    reqwest::Method::GET,
                    "/lol-champ-select/v1/session",
                    None,
                )
                .await;
            if !after.is_ok_and(|a| action_confirmed(session, &a, id, ban, target)) {
                Err("客户端仍显示未完成，本回合稍后复核".to_string())
            } else {
                Ok(())
            }
        }
        Err(e) => Err(e),
    };
    if let Ok(mut history) = ACTIONS.lock() {
        if let Some((_, attempt)) = history.iter_mut().find(|(k, _)| k == &key) {
            attempt.count += 1;
            attempt.last = Some(Instant::now());
            attempt.completed = result.is_ok();
            if let Err(e) = &result {
                if e.starts_with("LCU HTTP 400") || e.starts_with("LCU HTTP 422") {
                    attempt.rejected.push(target);
                }
            }
        }
    }
    if let Err(e) = &result {
        pick_log(&format!(
            "{kind} #{target}（action {id} · 延迟 {delay_ms}ms）：{e}"
        ));
    } else {
        pick_log(&format!(
            "{kind} 已提交：英雄 {target}（action {id} · 延迟 {delay_ms}ms）"
        ));
        crate::notify_desktop(crate::DesktopNoticePayload {
            title: if ban {
                "已自动禁用"
            } else {
                "已锁定英雄"
            }
            .into(),
            detail: Some(if ban {
                "已安全避开队友预选目标".into()
            } else {
                "已为你选定并锁定英雄".into()
            }),
            badge: Some(if ban { "自动禁用" } else { "自动选人" }.into()),
            tone: Some(if ban { "info" } else { "success" }.into()),
            champion_id: Some(target),
        });
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn full_draft_round_trip_with_partial_and_repeated_updates() {
        use std::sync::Arc;
        let draft = json!({"localPlayerCellId":0,"gameId":713,"myTeam":[{"cellId":0},{"cellId":1,"championPickIntent":103}],
            "chatDetails":{"chatRoomName":"draft-713"},
            "actions":[[{"id":1,"type":"ban","actorCellId":0,"isInProgress":true,"completed":false}],
                       [{"id":2,"type":"pick","actorCellId":0,"inProgress":false}]]});
        let trace = Arc::new(Mutex::new((draft, Vec::new(), 0)));
        let stub = trace.clone();
        let mut service = LcuService::new();
        service.fixture = Some(Box::new(move |method, path, body| {
            let mut state = stub.lock().unwrap();
            let data = body.unwrap_or_default();
            match (method.as_str(), path) {
                ("GET", "/lol-champ-select/v1/session") => Ok(state.0.clone()),
                ("GET", "/lol-champ-select/v1/pickable-champion-ids") => Ok(json!([145])),
                ("GET", "/lol-champ-select/v1/bannable-champion-ids") => Ok(json!([103, 777])),
                (
                    "PATCH",
                    "/lol-champ-select/v1/session/actions/1"
                    | "/lol-champ-select/v1/session/actions/2",
                ) => {
                    assert_eq!(data["completed"], true);
                    let i = usize::from(path.ends_with('2'));
                    state.1.push(data["championId"].as_i64().unwrap());
                    state.0["actions"][i][0]["completed"] = json!(true);
                    state.0["actions"][i][0]["championId"] = data["championId"].clone();
                    Ok(Value::Null)
                }
                ("GET", "/lol-chat/v1/conversations") => Ok(
                    json!([{"type":"championSelect","id":"old@room"},{"type":"championSelect","id":"draft-713@room"}]),
                ),
                ("POST", "/lol-chat/v1/conversations/draft-713@room/messages") => {
                    assert_eq!(data, json!({"body":"RiftKit\n摘要","type":"chat"}));
                    state.2 += 1;
                    Ok(Value::Null)
                }
                ("GET", "/lol-chat/v1/conversations/draft-713@room/messages") => {
                    Ok(json!([{"body":"RiftKit\n摘要"}]))
                }
                _ => panic!("unexpected {method} {path}"),
            }
        }));
        let cred = LcuLockfile {
            port: 1,
            pid: 0,
            process_name: String::new(),
            protocol: "https".into(),
            password_ephemeral: String::new(),
        };
        let mut cfg = AutomationRulesConfig {
            auto_chat_enabled: false,
            auto_ban: true,
            auto_pick: true,
            pick_candidates: vec![11, 145],
            ban_candidates: vec![103, 777],
            ..Default::default()
        };
        let live_slots = vec![
            json!({"slotId":"b1","floorIndex":1,"team":"blue","puuid":"","isSelf":true,"isAnonymous":false,"detailReady":true,"matches":[]}),
            json!({"slotId":"b2","floorIndex":2,"team":"blue","puuid":"","isSelf":false,"isAnonymous":false,"detailReady":true,"matches":[]}),
        ];
        let doc = AutoBroadcastDoc {
            header: "RiftKit".into(),
            entries: vec![AutoBroadcastEntry {
                slot_id: "b1".into(),
                puuid: "".into(),
                floor_index: 1,
                line: "摘要".into(),
            }],
        };
        tick_champ_select_automation(
            &service,
            &cred,
            &cfg,
            &doc,
            "game-712",
            &live_slots,
            Some(420),
        )
        .await
        .unwrap();
        assert!(trace.lock().unwrap().1.is_empty());
        tick_champ_select_automation(
            &service,
            &cred,
            &cfg,
            &doc,
            "game-713",
            &live_slots,
            Some(420),
        )
        .await
        .unwrap();
        assert_eq!(trace.lock().unwrap().2, 0);
        {
            let mut guard = trace.lock().unwrap();
            guard.0["actions"][1][0]["inProgress"] = json!(true);
            guard.0["myTeam"][0]["championId"] = json!(145);
            guard.0["myTeam"][1]["championId"] = json!(103);
        }
        cfg.auto_chat_enabled = true;
        // 还没锁定前：即使战绩已查全也不发
        tick_champ_select_automation(
            &service,
            &cred,
            &cfg,
            &doc,
            "game-713",
            &live_slots,
            Some(420),
        )
        .await
        .unwrap();
        assert_eq!(trace.lock().unwrap().2, 0);
        for _ in 0..4 {
            tick_champ_select_automation(
                &service,
                &cred,
                &cfg,
                &doc,
                "game-713",
                &live_slots,
                Some(420),
            )
            .await
            .unwrap();
        }
        let result = trace.lock().unwrap();
        assert_eq!(result.1, vec![777, 145]);
        assert_eq!(result.2, 1);
    }

    fn pick_session(all_completed: bool, all_champion: bool) -> Value {
        json!({
            "localPlayerCellId": 0,
            "gameId": 801,
            "myTeam": [
                {"cellId": 0, "puuid": "p-a", "championId": if all_champion { 103 } else { 0 }},
                {"cellId": 1, "puuid": "p-b", "championId": if all_champion { 145 } else { 0 }}
            ],
            "actions": [[
                {"id": 1, "type": "pick", "actorCellId": 0, "completed": all_completed},
                {"id": 2, "type": "pick", "actorCellId": 1, "completed": all_completed}
            ]]
        })
    }

    fn ready_slot(team: &str, floor: i64, puuid: &str, self_slot: bool, ready: bool) -> Value {
        json!({
            "slotId": format!("b{floor}"),
            "floorIndex": floor,
            "team": team,
            "puuid": puuid,
            "isSelf": self_slot,
            "isAnonymous": false,
            "detailReady": ready,
            "matches": []
        })
    }

    #[test]
    fn broadcast_waits_for_all_allies_to_pick_in_ranked_but_not_in_hex() {
        // 排位：必须全员锁定（动作 completed + 人人有英雄）
        assert!(!report_allies_picked(&pick_session(false, true), Some(420)));
        assert!(!report_allies_picked(&pick_session(true, false), Some(420)));
        assert!(report_allies_picked(&pick_session(true, true), Some(420)));
        // 海克斯大乱斗：拿到英雄即可，没有逐一锁定流程
        assert!(report_allies_picked(&pick_session(false, true), Some(2400)));
    }

    #[test]
    fn broadcast_waits_until_every_ally_snapshot_is_fully_scanned() {
        let session = pick_session(true, true);
        let partial = vec![
            ready_slot("blue", 1, "p-a", true, true),
            ready_slot("blue", 2, "p-b", false, false),
        ];
        assert!(!report_scout_ready(&session, &partial));
        // 少一个己方席位也不能算查完
        assert!(!report_scout_ready(&session, &partial[..1]));
        let complete = vec![
            ready_slot("blue", 1, "p-a", true, true),
            ready_slot("blue", 2, "p-b", false, true),
        ];
        assert!(report_scout_ready(&session, &complete));
    }

    #[test]
    fn verified_report_lines_follow_the_player_after_floor_swap() {
        let session = json!({
            "myTeam": [
                {"cellId": 0, "puuid": "p-b"},
                {"cellId": 1, "puuid": "p-a"},
                {"cellId": 2, "puuid": "p-c"}
            ]
        });
        let doc = AutoBroadcastDoc {
            header: "【上号｜峡谷工具箱】".into(),
            entries: vec![
                AutoBroadcastEntry {
                    slot_id: "b1".into(),
                    puuid: "p-a".into(),
                    floor_index: 1,
                    line: "1楼: A | 胜率60.0% | KD 5.0".into(),
                },
                AutoBroadcastEntry {
                    slot_id: "b2".into(),
                    puuid: "p-b".into(),
                    floor_index: 2,
                    line: "2楼｜B｜胜率50.0%｜🟢🟢🟢🔴🔴".into(),
                },
                AutoBroadcastEntry {
                    slot_id: "b3".into(),
                    puuid: "p-gone".into(),
                    floor_index: 3,
                    line: "3楼: 路人 | 胜率40.0% | KD 2.0".into(),
                },
            ],
        };
        let lines = verified_report_lines(&session, &doc);
        assert_eq!(
            lines,
            vec![
                "【上号｜峡谷工具箱】",
                "1楼｜B｜胜率50.0%｜🟢🟢🟢🔴🔴",
                "2楼: A | 胜率60.0% | KD 5.0",
            ]
        );
    }

    #[tokio::test]
    async fn planning_hover_and_ban_are_separate() {
        use std::sync::Arc;
        let phase = Arc::new(Mutex::new(
            json!({"localPlayerCellId":0,"gameId":721,"timer":{"phase":"PLANNING"},"myTeam":[{"cellId":0},{"cellId":1,"championPickIntent":103}],"actions":[[{"id":1,"type":"ban","actorCellId":0,"isInProgress":true,"completed":false}],[{"id":2,"type":"pick","actorCellId":0,"completed":false}]]}),
        ));
        let stub = phase.clone();
        let mut svc = LcuService::new();
        svc.fixture = Some(Box::new(move |m, path, data| {
            let mut draft = stub.lock().unwrap();
            match (m.as_str(), path) {
                ("GET", "/lol-champ-select/v1/session") => Ok(draft.clone()),
                ("GET", "/lol-champ-select/v1/pickable-champion-ids") => Ok(json!([55])),
                ("GET", "/lol-champ-select/v1/bannable-champion-ids") => Ok(json!([11])),
                ("PATCH", "/lol-champ-select/v1/session/actions/2") => {
                    assert_eq!(data, Some(json!({"championId":55,"completed":false})));
                    draft["myTeam"][0]["championPickIntent"] = json!(55);
                    Ok(Value::Null)
                }
                ("PATCH", "/lol-champ-select/v1/session/actions/1") => {
                    assert_eq!(draft["timer"]["phase"], "BAN_PICK");
                    assert_eq!(data, Some(json!({"championId":90,"completed":true})));
                    draft["actions"][0][0]["completed"] = json!(true);
                    draft["actions"][0][0]["championId"] = json!(90);
                    Ok(Value::Null)
                }
                _ => panic!("unexpected {path}"),
            }
        }));
        let cred = LcuLockfile {
            port: 1,
            pid: 0,
            process_name: String::new(),
            protocol: "https".into(),
            password_ephemeral: String::new(),
        };
        let cfg = AutomationRulesConfig {
            auto_pick: true,
            auto_ban: true,
            pick_candidates: vec![55],
            ban_candidates: vec![103, 90],
            ..Default::default()
        };
        let before = phase.lock().unwrap().clone();
        submit_turn(&svc, &cred, &cfg, &before, 721).await.unwrap();
        assert_eq!(phase.lock().unwrap()["myTeam"][0]["championPickIntent"], 55);
        phase.lock().unwrap()["timer"]["phase"] = json!("BAN_PICK");
        let next = phase.lock().unwrap().clone();
        submit_turn(&svc, &cred, &cfg, &next, 721).await.unwrap();
        let after = phase.lock().unwrap();
        assert!(action_confirmed(&next, &after, 1, true, 90));
        assert!(!action_confirmed(&next, &after, 1, true, 103));
    }

    #[test]
    fn only_own_active_action_and_valid_cell() {
        let cfg = AutomationRulesConfig {
            auto_ban: true,
            ..Default::default()
        };
        let mut session = json!({"localPlayerCellId":0,"myTeam":[{"cellId":0},{"cellId":1,"championPickIntent":103}],
            "actions":[[{"id":3,"actorCellId":1,"type":"pick","completed":true,"championId":42}],
            [{"id":0,"actorCellId":0,"type":"ban","isInProgress":true,"completed":false}]]});
        assert_eq!(
            current_turn(&session, &cfg),
            Some((0, true, vec![42], vec![103]))
        );
        session["localPlayerCellId"] = json!(-1);
        assert!(current_turn(&session, &cfg).is_none());
        session["localPlayerCellId"] = json!(0);
        session["actions"][1][0]["completed"] = json!(true);
        assert!(current_turn(&session, &cfg).is_none());
    }

    #[test]
    fn adapt_action_fields_and_recheck_ally_hover() {
        let cfg = AutomationRulesConfig {
            auto_pick: true,
            auto_ban: true,
            ..Default::default()
        };
        for kind in ["pick", "ban"] {
            let before = json!({"gameId":9,"localPlayerCellId":0,"myTeam":[{"cellId":0},{"cellId":1}],"bans":{"myTeamBans":[11]},"actions":[[{"id":1,"type":kind,"inProgress":true,"actorCellId":0}]]});
            let mut after = before.clone();
            assert!(same_action(&before, &after, &cfg, 1, kind == "ban", 103));
            assert!(!same_action(&before, &after, &cfg, 1, kind == "ban", 11));
            after["myTeam"][1]["championPickIntent"] = json!(103);
            assert_eq!(
                same_action(&before, &after, &cfg, 1, kind == "ban", 103),
                kind == "pick"
            );
            after["gameId"] = json!(10);
            assert!(!same_action(&before, &after, &cfg, 1, kind == "ban", 103));
            after["actions"][0][0]["inProgress"] = json!(false);
            assert!(current_turn(&after, &cfg).is_none());
        }
    }
    #[test]
    fn bounded_retries_stop_on_success() {
        let mut a = Attempts::default();
        assert!(a.ready());
        a.last = Some(Instant::now());
        assert!(!a.ready());
        a.last = Some(Instant::now() - Duration::from_secs(2));
        assert!(a.ready());
        a.completed = true;
        assert!(!a.ready());
        a.completed = false;
        a.count = 5;
        assert!(a.ready());
        a.count = 6;
        assert!(!a.ready());
    }

    #[test]
    fn skips_ally_hovered_champions_on_ban() {
        assert_eq!(
            evaluate_safe_ban_target(&[777, 157, 238], &[777], &[157]),
            Some(238)
        );
        assert_eq!(evaluate_safe_ban_target(&[777], &[777], &[]), None);
    }

    #[test]
    fn picks_priority_candidate_avoiding_taken() {
        assert_eq!(
            evaluate_safe_pick_target(&[103, 777, 145], &[103]),
            Some(777)
        );
    }

    #[test]
    fn human_delays_stay_within_expected_bounds_and_vary() {
        let mut accept_samples = Vec::new();
        for _ in 0..24 {
            let accept = random_human_delay_ms(HumanDelayKind::ReadyAccept);
            let ban = random_human_delay_ms(HumanDelayKind::DraftBan);
            let pick = random_human_delay_ms(HumanDelayKind::DraftPick);
            let intent = random_human_delay_ms(HumanDelayKind::DraftIntent);
            let aram_swap = random_human_delay_ms(HumanDelayKind::AramBenchSwap);
            assert!((260..=860).contains(&accept));
            assert!(accept < 1000);
            assert!((180..=470).contains(&ban));
            assert!((210..=480).contains(&pick));
            assert!((120..=310).contains(&intent));
            assert!((90..=230).contains(&aram_swap));
            accept_samples.push(accept);
        }
        let first = accept_samples[0];
        assert!(accept_samples.iter().any(|&v| v != first));
    }

    #[test]
    fn autofill_uses_assigned_lane_preset_instead_of_preferred_lane() {
        let mut lane_presets = std::collections::HashMap::new();
        lane_presets.insert(
            "SUPPORT".to_string(),
            LanePresetCandidates {
                primary: vec![412],
                backup: vec![117],
                bans: vec![53],
                auto_pick: Some(true),
                auto_ban: Some(true),
            },
        );
        lane_presets.insert(
            "MID".to_string(),
            LanePresetCandidates {
                primary: vec![103],
                backup: vec![777],
                bans: vec![238],
                auto_pick: Some(true),
                auto_ban: Some(true),
            },
        );
        lane_presets.insert(
            "JUNGLE".to_string(),
            LanePresetCandidates {
                primary: vec![64],
                backup: vec![],
                bans: vec![],
                auto_pick: Some(false),
                auto_ban: Some(false),
            },
        );
        let cfg = AutomationRulesConfig {
            auto_pick: false,
            auto_ban: false,
            preferred_lane: "MID".to_string(),
            pick_candidates: vec![103, 145],
            ban_candidates: vec![777],
            lane_presets,
            ..Default::default()
        };
        let support_session = json!({
            "localPlayerCellId": 2,
            "myTeam": [{ "cellId": 2, "assignedPosition": "utility" }],
            "actions": [[{ "id": 1, "type": "pick", "actorCellId": 2, "isInProgress": true, "completed": false }]]
        });
        assert_eq!(effective_turn_flags(&support_session, &cfg), (true, true));
        assert_eq!(
            resolve_candidates(&support_session, &cfg, false),
            vec![412, 117]
        );
        assert_eq!(resolve_candidates(&support_session, &cfg, true), vec![53]);
        assert_eq!(
            current_turn(&support_session, &cfg),
            Some((1, false, vec![], vec![]))
        );

        // 未启用自动选禁的位置（例如打野），即使分配到了也绝不自动选或禁
        let jungle_session = json!({
            "localPlayerCellId": 2,
            "myTeam": [{ "cellId": 2, "assignedPosition": "jungle" }],
            "actions": [[{ "id": 1, "type": "pick", "actorCellId": 2, "isInProgress": true, "completed": false }]]
        });
        assert_eq!(effective_turn_flags(&jungle_session, &cfg), (false, false));
        assert!(current_turn(&jungle_session, &cfg).is_none());

        assert_eq!(resolve_lobby_position_pair("MID", "TOP"), ("MIDDLE", "TOP"));
        assert_eq!(
            resolve_lobby_position_pair("MID", "MID"),
            ("MIDDLE", "FILL")
        );
    }

    #[test]
    fn normal_blind_without_bans_picks_directly() {
        let mut lane_presets = std::collections::HashMap::new();
        lane_presets.insert(
            "MID".to_string(),
            LanePresetCandidates {
                primary: vec![103],
                backup: vec![777],
                bans: vec![],
                auto_pick: Some(false),
                auto_ban: None,
            },
        );
        let cfg = AutomationRulesConfig {
            auto_pick: true,
            auto_ban: true,
            preferred_lane: "MID".to_string(),
            pick_candidates: vec![145],
            ban_candidates: vec![777],
            lane_presets,
            ..Default::default()
        };
        // 匹配/无分路模式 (`assignedPosition == ""`) 必须严格走「匹配/默认」配置，不能被 preferred_lane=MID 抢走或关掉
        let session = json!({
            "localPlayerCellId": 0,
            "myTeam": [{ "cellId": 0, "assignedPosition": "" }],
            "actions": [[{ "id": 10, "type": "pick", "actorCellId": 0, "isInProgress": true, "completed": false }]]
        });
        assert_eq!(effective_turn_flags(&session, &cfg), (true, true));
        assert_eq!(
            current_turn(&session, &cfg),
            Some((10, false, vec![], vec![]))
        );
        assert_eq!(resolve_candidates(&session, &cfg, false), vec![145]);

        // 排位有明确分路 (MID) 但未开启自动选人、且禁选走全局通用时：
        // - 自动选人不触发 (false)
        // - 自动禁选继承全局通用禁选 (true, [777])
        let ranked_mid = json!({
            "localPlayerCellId": 0,
            "myTeam": [{ "cellId": 0, "assignedPosition": "middle" }],
            "actions": [[{ "id": 11, "type": "ban", "actorCellId": 0, "isInProgress": true, "completed": false }]]
        });
        assert_eq!(effective_turn_flags(&ranked_mid, &cfg), (false, true));
        assert_eq!(resolve_candidates(&ranked_mid, &cfg, true), vec![777]);
    }

    #[test]
    fn broadcast_delay_staggers_by_room_and_roster_order() {
        // 队友名单按 puuid 排序：a(cell2) → b(cell3) → c(cell1)
        let self_cell2 = json!({
            "localPlayerCellId": 2,
            "myTeam": [
                {"cellId": 1, "puuid": "c"},
                {"cellId": 2, "puuid": "a"},
                {"cellId": 3, "puuid": "b"}
            ]
        });
        let self_cell3 = json!({
            "localPlayerCellId": 3,
            "myTeam": [
                {"cellId": 1, "puuid": "c"},
                {"cellId": 2, "puuid": "a"},
                {"cellId": 3, "puuid": "b"}
            ]
        });
        // 离线：队友顺序决定错峰，第一个立即发，第二个晚 0.9s
        assert_eq!(broadcast_delay_ms(&self_cell2, &[]), 0);
        assert_eq!(broadcast_delay_ms(&self_cell3, &[]), 900);

        // 连上上号：同一频道成员顺序优先（self 排第 2），再加队友顺序细调
        let members_self_second = vec![
            json!({"id": "u1", "isSelf": false, "presence": "in-game"}),
            json!({"id": "u2", "isSelf": true, "presence": "in-game"}),
        ];
        assert_eq!(
            broadcast_delay_ms(&self_cell3, &members_self_second),
            900 + 150
        );
        assert_eq!(broadcast_delay_ms(&self_cell2, &members_self_second), 900);
    }

    #[test]
    fn aram_bench_grab_pauses_after_manual_swap_and_resets_next_session() {
        let mut state = AramGrabState::default();
        let wishlist = [55, 11, 17];

        // 1. 候选 #2 在替补席，自动换入
        assert_eq!(
            decide_aram_bench_grab_with(&mut state, 1001, Some(99), &[11], &wishlist),
            (Some(11), false)
        );
        state.last_grabbed = Some(11);
        state.seen_wishlist = true;
        state.grabbed.push(11);

        // 2. 玩家自己想换别的英雄（如 999），11 回到替补席：立刻暂停本局秒抢，不再反复抢回 11
        assert_eq!(
            decide_aram_bench_grab_with(&mut state, 1001, Some(999), &[11, 55], &wishlist),
            (None, true)
        );
        assert_eq!(
            decide_aram_bench_grab_with(&mut state, 1001, Some(999), &[11, 55], &wishlist),
            (None, false)
        );

        // 3. 下一局（session_id 变化）自动恢复正常
        assert_eq!(
            decide_aram_bench_grab_with(&mut state, 1002, Some(99), &[55], &wishlist),
            (Some(55), false)
        );
    }
}
