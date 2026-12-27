mod champion_archetypes;
mod discovery;
mod matches;
mod process;
mod session;
mod transport;

pub use discovery::{
    build_lcu_loopback_url, detect_lol_install_dir, parse_lockfile, parse_ux_cmdline_credentials,
};
pub(crate) use discovery::{
    lol_client_running_win32, query_ux_cmdline, query_ux_cmdline_native, query_ux_cmdline_via_cim,
    query_ux_cmdline_win32, read_lockfile_state, read_valid_lockfile, LockfileState,
};

/// 诊断用：直接暴露 Win32 命令行凭证读取，供 `probe_live` 例子和连接诊断复现同一链路。
pub fn probe_win32_cmdline() -> Option<LcuLockfile> {
    discovery::query_ux_cmdline_win32()
}

/// 诊断用：Win32 进程枚举（PID + 进程名），不依赖 sysinfo 的进程名匹配。
pub fn probe_win32_processes() -> Vec<(u32, String)> {
    discovery::enumerate_processes_win32()
}
pub use process::probe_client_status;
pub(crate) use process::{cached_process_scan, describe_processes};
pub use session::{SessionHints, SessionIds, SessionTracker};

use crate::timefmt::now_rfc3339;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Semaphore};

/// 选人阶段每人拉取的近期场次。
///
/// 客户端可能分页或限制条数，按实际可见对局统计。
pub const SCOUT_MATCH_SAMPLE: usize = 30;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ClientPhase {
    NotInstalled,
    Stopped,
    Launching,
    Login,
    Lobby,
    Matchmaking,
    ReadyCheck,
    ChampSelect,
    Loading,
    InGame,
    PostGame,
    Reconnecting,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientStatusSnapshot {
    pub phase: ClientPhase,
    pub runtime_source: String,
    pub install_path: Option<String>,
    pub wegame_detected: bool,
    pub summoner_name: Option<String>,
    pub summoner_tag: Option<String>,
    /// 真实账号标识：本地战绩/缓存一律按它隔离，昵称不作为主键
    pub puuid: Option<String>,
    pub region: String,
    pub patch: String,
    pub ranked_tier: Option<String>,
    pub ranked_lp: Option<u32>,
    pub current_champion_id: Option<i64>,
    pub current_queue_id: Option<i64>,
    pub availability: Option<String>,
    pub need_admin: bool,
    /// 单调代次：客户端重启或账号切换都会推进，旧异步结果据此作废
    pub session_generation: u64,
    /// 客户端会话（端口 + 进程号派生）。未知时为 null，不用 0 冒充。
    pub client_session_id: Option<String>,
    /// 账号会话（真实 puuid）
    pub account_session_id: Option<String>,
    /// 选人会话（gameId，或进入选人的唯一令牌）
    pub lobby_session_id: Option<String>,
    /// 比赛会话（gameId）；只有加载/对局/结算阶段才有值
    pub match_session_id: Option<String>,
    pub last_error: Option<String>,
    pub updated_at: String,
}

/// 选人阶段的一张英雄卡（候选 / 备战席 / 队友栏通用）。
///
/// 只带本地展示需要的最小字段；名字、胜率、平衡调整由前端用海斗数据包补全。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DraftChampionCard {
    pub champion_id: i64,
    /// 队友栏里的召唤师名（候选/备战席为空）
    pub display_name: Option<String>,
    pub puuid: Option<String>,
    /// 是否是玩家自己
    pub is_self: bool,
    /// 是否已经锁定（actions 完成）
    pub locked: bool,
    /// 是否在备战席（可被抢选）
    pub on_bench: bool,
    /// cellId，用于定位动作
    pub cell_id: i64,
}

/// 选人会话快照：一次请求拿到候选卡、双方队伍、备战席和"是否轮到自己"。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftSnapshot {
    pub active: bool,
    pub game_id: Option<i64>,
    pub queue_id: Option<i64>,
    /// 候选英雄卡（海斗/大乱斗的备战席可选项；排位的 pick 选项）
    pub candidates: Vec<DraftChampionCard>,
    /// 己方队伍（含召唤师名）
    pub allied_team: Vec<DraftChampionCard>,
    /// 敌方队伍
    pub enemy_team: Vec<DraftChampionCard>,
    /// 备战席（大乱斗专属）
    pub bench: Vec<DraftChampionCard>,
    /// 轮到玩家选人时对应的 actionId，供手动锁定使用
    pub my_pick_action_id: Option<i64>,
    /// 轮到玩家禁用时的 actionId
    pub my_ban_action_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendLiveStatus {
    pub puuid: String,
    pub name: String,
    pub availability: String,
    /// inGame / championSelect / outOfGame 等，来自 LCU 原始值
    pub game_status: String,
    /// 原始队列枚举（如 ARAM / RANKED_SOLO_5x5 / KIWI），用于判断常见局内时长
    pub game_queue_type: String,
    /// 队列中文名（单双排 / 灵活组排 / 大乱斗 …）；认不出时回退空串
    pub queue_label: String,
    /// 段位中文（黄金 I）；未定级给空串
    pub rank_label: String,
    pub champion_id: Option<i64>,
    pub level: Option<i64>,
    /// 对局/选人开始时间戳（毫秒 Epoch）
    pub started_at_ms: Option<i64>,
    /// 是否允许观战（客户端里要右键菜单才看得到，这里直接暴露）
    pub is_observable: bool,
}

fn parse_friend_timestamp_ms(raw: Option<&Value>) -> Option<i64> {
    let val = match raw? {
        Value::Number(n) => n.as_i64()?,
        Value::String(s) => s.trim().parse::<i64>().ok()?,
        _ => return None,
    };
    if val <= 0 {
        return None;
    }
    if val < 10_000_000_000 {
        Some(val * 1000)
    } else {
        Some(val)
    }
}

fn parse_friend_live_entries(arr: &[Value], watched_puuids: &[String]) -> Vec<FriendLiveStatus> {
    arr.iter()
        .filter_map(|f| {
            let avail = f
                .get("availability")
                .and_then(|v| v.as_str())
                .unwrap_or("offline");
            if avail == "offline" || avail == "mobile" {
                return None;
            }
            let status = f
                .pointer("/lol/gameStatus")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let puuid = f
                .get("puuid")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let is_watched = !puuid.is_empty() && watched_puuids.iter().any(|w| w == &puuid);
            let is_active_match = status == "inGame" || status == "championSelect";
            // 未设「等他打完」的好友只返回正在选人或对局中的；
            // 被关注的好友回到大厅（outOfGame）时返回一次以便前端弹窗提醒
            if !is_active_match && !(is_watched && status == "outOfGame") {
                return None;
            }
            let queue = f
                .pointer("/lol/gameQueueType")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let name = f
                .get("gameName")
                .or_else(|| f.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("好友")
                .to_string();
            let champion_id = f
                .pointer("/lol/championId")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<i64>().ok())
                .filter(|id| *id > 0);
            let level = f
                .pointer("/lol/level")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<i64>().ok());
            // 当前赛季段位优先，没有就用经典队列的旧字段兜底
            let tier = f
                .pointer("/lol/rankedLeagueTier")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    f.pointer("/lol/classicRankedLeagueTier")
                        .and_then(|v| v.as_str())
                })
                .unwrap_or("");
            let division = f
                .pointer("/lol/rankedLeagueDivision")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    f.pointer("/lol/classicRankedLeagueDivision")
                        .and_then(|v| v.as_str())
                })
                .unwrap_or("");
            let is_observable = f
                .pointer("/lol/isObservable")
                .and_then(|v| v.as_str())
                .map(|s| !s.eq_ignore_ascii_case("NONE") && !s.is_empty())
                .unwrap_or(false);
            let started_at_ms = if is_active_match {
                parse_friend_timestamp_ms(f.pointer("/lol/timeStamp"))
            } else {
                None
            };
            Some(FriendLiveStatus {
                puuid,
                name,
                availability: avail.to_string(),
                game_status: status.to_string(),
                game_queue_type: queue.to_string(),
                queue_label: queue_label_cn(queue),
                rank_label: rank_label_cn(tier, division),
                champion_id,
                level,
                started_at_ms,
                is_observable,
            })
        })
        .collect()
}

/// LCU 的队列是英文枚举，直接丢给界面会变成 RANKED_SOLO_5x5 这种毛坯。
/// 认不出的（例如 KIWI 这类内部代号）返回空串，由界面决定不显示——
/// 中文界面里既不该露裸枚举，也不该用「对局」这种废话占位。
fn queue_label_cn(raw: &str) -> String {
    match raw {
        "RANKED_SOLO_5x5" => "单双排",
        "RANKED_FLEX_SR" => "灵活组排",
        "RANKED_FLEX_TT" => "3v3 灵活",
        "ARAM" => "大乱斗",
        "CHERRY" => "斗魂竞技场",
        "PRACTICETOOL" => "训练模式",
        "NORMAL" => "匹配",
        _ => "",
    }
    .to_string()
}

/// 将腾讯国服内部大区代号（HN1 / WT2 / BGP1 等）映射为中文大区名
fn cn_region_name(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "HN1" => Some("艾欧尼亚"),
        "HN2" => Some("祖安"),
        "HN3" => Some("诺克萨斯"),
        "HN4" => Some("班德尔城"),
        "HN5" => Some("皮尔特沃夫"),
        "HN6" => Some("战争学院"),
        "HN7" => Some("巨神峰"),
        "HN8" => Some("雷瑟守备"),
        "HN9" => Some("裁决之地"),
        "HN10" => Some("黑色玫瑰"),
        "HN11" => Some("暗影岛"),
        "HN12" => Some("钢铁烈阳"),
        "HN13" => Some("水晶之痕"),
        "HN14" => Some("均衡教派"),
        "HN15" => Some("影流"),
        "HN16" => Some("守望之海"),
        "HN17" => Some("征服之海"),
        "HN18" => Some("卡拉曼达"),
        "HN19" => Some("皮城警备"),
        "WT1" => Some("比尔吉沃特"),
        "WT2" => Some("德玛西亚"),
        "WT3" => Some("弗雷尔卓德"),
        "WT4" => Some("无畏先锋"),
        "WT5" => Some("恕瑞玛"),
        "WT6" => Some("扭曲丛林"),
        "WT7" => Some("巨龙之巢"),
        "EDU1" => Some("教育网专区"),
        "BGP1" => Some("峡谷之巅"),
        "BGP2" => Some("男爵领域"),
        _ => None,
    }
}

/// 从 `/lol-chat/v1/me`、`/lol-login/v1/session` 或 `platformId` JSON 中提取国服大区中文名
fn extract_cn_region(val: &Value) -> Option<&'static str> {
    if let Some(raw) = val.as_str() {
        if let Some(name) = cn_region_name(raw) {
            return Some(name);
        }
    }
    if let Some(pid) = val.get("platformId").and_then(|v| v.as_str()) {
        if let Some(name) = cn_region_name(pid) {
            return Some(name);
        }
    }
    for key in ["id", "pid"] {
        if let Some(jid) = val.get(key).and_then(|v| v.as_str()) {
            if let Some(after_at) = jid.split('@').nth(1) {
                let code = after_at.split('.').next().unwrap_or("");
                if let Some(name) = cn_region_name(code) {
                    return Some(name);
                }
            }
        }
    }
    if let Some(reg) = val
        .get("webRegion")
        .or_else(|| val.get("region"))
        .and_then(|v| v.as_str())
    {
        if let Some(name) = cn_region_name(reg) {
            return Some(name);
        }
    }
    None
}

/// 段位中文：GOLD + I → 黄金 I；大师以上没有小段位
fn rank_label_cn(tier: &str, division: &str) -> String {
    let tier_cn = match tier.to_ascii_uppercase().as_str() {
        "IRON" => "黑铁",
        "BRONZE" => "青铜",
        "SILVER" => "白银",
        "GOLD" => "黄金",
        "PLATINUM" => "铂金",
        "EMERALD" => "翡翠",
        "DIAMOND" => "钻石",
        "MASTER" => "大师",
        "GRANDMASTER" => "宗师",
        "CHALLENGER" => "王者",
        _ => return String::new(),
    };
    match tier.to_ascii_uppercase().as_str() {
        "MASTER" | "GRANDMASTER" | "CHALLENGER" => tier_cn.to_string(),
        _ if division.is_empty() => tier_cn.to_string(),
        _ => format!("{tier_cn} {division}"),
    }
}

#[derive(Debug, Clone)]
pub struct LcuLockfile {
    pub process_name: String,
    pub pid: u32,
    pub port: u16,
    pub password_ephemeral: String,
    pub protocol: String,
}

/// 5 路并发等待：等价于 `tokio::join!`，抽出来是为了能用假请求验证「确实是并发」。
///
/// 生产路径用它发 5 个互不依赖的 LCU 读请求；测试路径用它跑 5 个可控 sleep，
/// 断言总耗时接近单个耗时而不是求和——一旦有人改回串行 await，这条测试会失败。
pub(crate) async fn fan_out5<F1, F2, F3, F4, F5, T1, T2, T3, T4, T5>(
    f1: F1,
    f2: F2,
    f3: F3,
    f4: F4,
    f5: F5,
) -> (T1, T2, T3, T4, T5)
where
    F1: std::future::Future<Output = T1>,
    F2: std::future::Future<Output = T2>,
    F3: std::future::Future<Output = T3>,
    F4: std::future::Future<Output = T4>,
    F5: std::future::Future<Output = T5>,
{
    tokio::join!(f1, f2, f3, f4, f5)
}

/// 兼容别名：老的调用点仍在用 `SessionGenerationGuard` 这个名字。
pub type SessionGenerationGuard = SessionTracker;

/// 把 LCU session JSON 解析成选人快照（纯函数，便于测试）。
///
/// 只认 LCU 公开返回的字段；任何缺失都退化为空值，不影响其余部分展示。
fn parse_draft_snapshot(session: &Value) -> DraftSnapshot {
    let self_cell = session
        .get("localPlayerCellId")
        .and_then(|v| v.as_i64())
        .unwrap_or(-1);
    let self_puuid = session
        .get("localPlayerPuuid")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let game_id = session.get("gameId").and_then(|v| v.as_i64());
    let queue_id = session.get("gameQueueConfigId").and_then(|v| v.as_i64());

    // 从 actions 里收集：哪些 cell 已锁定、轮到玩家的是哪个 action
    let mut locked_cells: std::collections::HashSet<i64> = std::collections::HashSet::new();
    let mut my_pick_action_id = None;
    let mut my_ban_action_id = None;
    if let Some(actions) = session.get("actions").and_then(|v| v.as_array()) {
        for group in actions.iter().filter_map(|g| g.as_array()) {
            for action in group {
                let is_self = action
                    .get("actorCellId")
                    .and_then(|v| v.as_i64())
                    .map(|c| c == self_cell)
                    .unwrap_or(false);
                let completed = action
                    .get("completed")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if completed {
                    if let Some(cell) = action.get("actorCellId").and_then(|v| v.as_i64()) {
                        locked_cells.insert(cell);
                    }
                }
                let is_in_progress = crate::features::action_live(action);
                if is_self && is_in_progress && !completed {
                    let id = action.get("id").and_then(|v| v.as_i64());
                    match action.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                        "pick" if my_pick_action_id.is_none() => my_pick_action_id = id,
                        "ban" if my_ban_action_id.is_none() => my_ban_action_id = id,
                        _ => {}
                    }
                }
            }
        }
    }

    let card_from = |m: &Value| DraftChampionCard {
        champion_id: m.get("championId").and_then(|v| v.as_i64()).unwrap_or(0),
        display_name: m
            .get("summonerName")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        puuid: m.get("puuid").and_then(|v| v.as_str()).map(str::to_string),
        is_self: {
            let cell = m.get("cellId").and_then(|v| v.as_i64()).unwrap_or(-2);
            (self_cell >= 0 && cell == self_cell)
                || (!self_puuid.is_empty()
                    && m.get("puuid").and_then(|v| v.as_str()) == Some(self_puuid))
        },
        locked: m
            .get("cellId")
            .and_then(|v| v.as_i64())
            .map(|c| locked_cells.contains(&c))
            .unwrap_or(false),
        on_bench: false,
        cell_id: m.get("cellId").and_then(|v| v.as_i64()).unwrap_or(-1),
    };

    let team_cards = |key: &str| -> Vec<DraftChampionCard> {
        session
            .get(key)
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().map(card_from).collect())
            .unwrap_or_default()
    };

    let bench: Vec<DraftChampionCard> = session
        .get("benchChampions")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|c| DraftChampionCard {
                    champion_id: c.get("championId").and_then(|v| v.as_i64()).unwrap_or(0),
                    display_name: None,
                    puuid: None,
                    is_self: false,
                    locked: false,
                    on_bench: true,
                    cell_id: -1,
                })
                .filter(|c| c.champion_id > 0)
                .collect()
        })
        .unwrap_or_default();

    // 候选卡：大乱斗/海斗用备战席；排位用当前轮到自己的 action 对应的英雄池
    // （LCU 的候选池不直接给出，前端用全英雄池 + 打折/已选过滤展示，这里 candidates = bench）
    let candidates = bench.clone();

    DraftSnapshot {
        active: true,
        game_id,
        queue_id,
        candidates,
        allied_team: team_cards("myTeam"),
        enemy_team: team_cards("theirTeam"),
        bench,
        my_pick_action_id,
        my_ban_action_id,
    }
}

/// 专用于本地 127.0.0.1 LCU 的 HTTPS 与并发限流客户端
#[cfg(test)]
pub(crate) type Fixture =
    Box<dyn Fn(reqwest::Method, &str, Option<Value>) -> Result<Value, String> + Send + Sync>;
pub struct LcuService {
    #[cfg(test)]
    pub(crate) fixture: Option<Fixture>,
    http_local: reqwest::Client,
    scout_semaphore: Arc<Semaphore>,
    /// 补拉单局详情（拿齐 10 人数据算 MVP / 队内对比）的全局并发闸门
    detail_semaphore: Arc<Semaphore>,
    match_ttl_cache: Mutex<HashMap<String, (Instant, Vec<Value>)>>,
    session_tracker: Arc<Mutex<SessionTracker>>,
    cached_cred: Mutex<Option<LcuLockfile>>,
    last_cim_probe: Mutex<Option<Instant>>,
    last_self_rank: Mutex<Option<(String, Option<String>, Option<u32>)>>,
    last_self_region: Mutex<Option<(String, String)>>,
}

fn merge_live_stats(slots: &mut [Value], players: &[Value]) {
    for slot in slots {
        if slot["isAnonymous"] == true || slot["team"] != "blue" {
            continue;
        }
        let Some(name) = slot["displayName"].as_str().filter(|s| !s.is_empty()) else {
            continue;
        };
        let mut hits = players.iter().filter(|p| {
            ["riotId", "summonerName", "riotIdGameName"]
                .iter()
                .any(|key| p[*key].as_str() == Some(name))
        });
        let Some(p) = hits.next() else {
            continue;
        };
        if hits.next().is_some() || !p["scores"]["kills"].is_number() {
            continue;
        }
        slot["live"] = json!({
            "level":p["level"], "dead":p["isDead"], "respawn":p["respawnTimer"].as_f64().unwrap_or_default().ceil(),
            "kills":p["scores"]["kills"], "deaths":p["scores"]["deaths"], "assists":p["scores"]["assists"]
        });
    }
}

#[test]
fn live_stats_respect_hidden_and_ambiguous_players() {
    let mut slots = vec![
        json!({"displayName":"A#1","team":"blue"}),
        json!({"displayName":"A","team":"blue"}),
        json!({"displayName":"A#1","team":"blue","isAnonymous":true}),
    ];
    let players = vec![
        json!({"riotId":"A#1","riotIdGameName":"A","scores":{"kills":0},"isDead":true,"respawnTimer":4.2}),
        json!({"riotId":"A#2","riotIdGameName":"A","scores":{"kills":3}}),
    ];
    merge_live_stats(&mut slots, &players);
    assert_eq!(slots[0]["live"]["respawn"], 5.0);
    assert!(slots[1]["live"].is_null() && slots[2]["live"].is_null());
}

impl LcuService {
    pub fn new() -> Self {
        // 仅允许本机 127.0.0.1 LCU 端点使用自签名证书（通过 build_lcu_loopback_url 严格守卫）
        let http_local = reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(4))
            .build()
            .expect("构建本地 LCU 客户端失败");

        Self {
            #[cfg(test)]
            fixture: None,
            http_local,
            scout_semaphore: Arc::new(Semaphore::new(12)),
            detail_semaphore: Arc::new(Semaphore::new(8)),
            match_ttl_cache: Mutex::new(HashMap::new()),
            session_tracker: Arc::new(Mutex::new(SessionTracker::new())),
            cached_cred: Mutex::new(None),
            last_cim_probe: Mutex::new(None),
            last_self_rank: Mutex::new(None),
            last_self_region: Mutex::new(None),
        }
    }

    pub fn generation_guard(&self) -> Arc<Mutex<SessionTracker>> {
        Arc::clone(&self.session_tracker)
    }

    /// 清掉缓存的 LCU 端口/令牌，让下一次发现重新读取 lockfile / 进程命令行。
    /// 客户端重启或切号后旧端口会失效，请求报连接失败时需要用到。
    pub async fn clear_cached_cred(&self) {
        *self.cached_cred.lock().await = None;
    }

    fn scan_running_client(&self, custom_path: Option<&str>) -> (Option<PathBuf>, bool) {
        let scan = cached_process_scan();
        (
            scan.process_install_dir
                .or_else(|| detect_lol_install_dir(custom_path)),
            scan.lcu_running,
        )
    }

    pub fn discover_credentials(
        &self,
        custom_path: Option<&str>,
    ) -> Option<(PathBuf, LcuLockfile)> {
        let (install_dir_opt, ux_running) = self.scan_running_client(custom_path);
        let install_dir = install_dir_opt?;
        if let Some(parsed) = read_valid_lockfile(&install_dir) {
            return Some((install_dir, parsed));
        }

        if ux_running {
            if let Some(cred) = query_ux_cmdline() {
                return Some((install_dir, cred));
            }
        }

        None
    }

    /// 异步缓存凭证发现，避免高频触发 PowerShell CIM 子进程，并识别是否因 WeGame 高权限导致无法读取 LCU 凭证
    pub async fn discover_credentials_with_diag(
        &self,
        custom_path: Option<&str>,
    ) -> (Option<(PathBuf, LcuLockfile)>, bool, bool) {
        let (install_dir_opt, ux_running) = self.scan_running_client(custom_path);

        if let Some(dir) = install_dir_opt.as_ref() {
            if let Some(parsed) = read_valid_lockfile(dir) {
                *self.cached_cred.lock().await = Some(parsed.clone());
                return (Some((dir.clone(), parsed)), ux_running, false);
            }
        }

        // 找不到安装目录不等于客户端没开：
        // 对局先知（hh-lol-prophet）根本不依赖目录，直接从进程命令行读 --app-port / --remoting-auth-token。
        // 这里同样按「进程在跑就试命令行」处理，避免「客户端明明开着却识别不到」。
        if !ux_running {
            let Some(dir) = install_dir_opt else {
                *self.cached_cred.lock().await = None;
                return (None, false, false);
            };
            return (
                None,
                ux_running,
                matches!(read_lockfile_state(&dir), LockfileState::Denied),
            );
        }

        let install_dir = install_dir_opt.unwrap_or_default();

        if let Some(cached) = self.cached_cred.lock().await.clone() {
            return (Some((install_dir, cached)), true, false);
        }

        let should_probe_cim = {
            let mut last = self.last_cim_probe.lock().await;
            match *last {
                Some(t) if t.elapsed() < Duration::from_secs(4) => false,
                _ => {
                    *last = Some(Instant::now());
                    true
                }
            }
        };

        if should_probe_cim {
            if let Some(cred) = query_ux_cmdline() {
                *self.cached_cred.lock().await = Some(cred.clone());
                return (Some((install_dir, cred)), true, false);
            }
        }

        // 只有「lockfile 存在但读不了」才算权限隔离。
        // 文件不存在/为空只是客户端还在启动或未登录，不能因此提示「以管理员重启」。
        let denied = matches!(read_lockfile_state(&install_dir), LockfileState::Denied);
        (None, true, denied)
    }

    fn auth_header(cred: &LcuLockfile) -> String {
        let token = B64.encode(format!("riot:{}", cred.password_ephemeral));
        format!("Basic {token}")
    }

    pub async fn probe_live_status(&self, custom_path: Option<&str>) -> ClientStatusSnapshot {
        let basic = probe_client_status(custom_path, 1);
        let (cred_opt, ux_running, need_admin) =
            self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            // 探测失败不代表换了客户端：这里不推进代次，只把会话标记为未知
            let gen = self.generation_guard().lock().await.current();
            return ClientStatusSnapshot {
                phase: if ux_running && need_admin {
                    ClientPhase::Login
                } else {
                    basic.phase
                },
                need_admin,
                last_error: if ux_running && need_admin {
                    // 不要求用户做任何操作：保持静默重试，客户端一旦可读就自动连上
                    Some(
                        "WAITING_CLIENT: 客户端以管理员权限运行，正在等待可读取（无需操作）".into(),
                    )
                } else {
                    basic.last_error
                },
                session_generation: gen,
                client_session_id: None,
                account_session_id: None,
                lobby_session_id: None,
                match_session_id: None,
                ..basic
            };
        };

        // 这 5 个接口互不依赖，原来逐个 await，一次轮询要等 5 个 RTT 相加。
        // 并发发出后总耗时 ≈ 最慢那一个；LCU 是本地回环，并发压力可以忽略。
        let (summoner_res, gameflow_res, ranked_res, patch_res, chat_res) = fan_out5(
            self.lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-summoner/v1/current-summoner",
                None,
            ),
            self.lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-gameflow/v1/gameflow-phase",
                None,
            ),
            self.lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-ranked/v1/current-ranked-stats",
                None,
            ),
            self.lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-patch/v1/game-version",
                None,
            ),
            self.lcu_request(&cred, reqwest::Method::GET, "/lol-chat/v1/me", None),
        )
        .await;

        if summoner_res.is_err() {
            // 失效缓存，避免端口重启后一直卡住
            *self.cached_cred.lock().await = None;
        }
        let summoner = summoner_res.ok();
        let gameflow = gameflow_res.ok();
        let ranked = ranked_res.ok();
        let patch_val = patch_res.ok();
        let chat_me = chat_res.ok();

        let phase = match gameflow.as_ref().and_then(|v| v.as_str()) {
            Some("None") | Some("Lobby") => ClientPhase::Lobby,
            Some("Matchmaking") => ClientPhase::Matchmaking,
            Some("ReadyCheck") => ClientPhase::ReadyCheck,
            Some("ChampSelect") => ClientPhase::ChampSelect,
            Some("GameStart") | Some("LoadingScreen") => ClientPhase::Loading,
            Some("InProgress") => ClientPhase::InGame,
            Some("PreEndOfGame") | Some("EndOfGame") => ClientPhase::PostGame,
            Some("Reconnect") => ClientPhase::Reconnecting,
            _ => {
                if summoner.is_some() {
                    ClientPhase::Lobby
                } else {
                    ClientPhase::Login
                }
            }
        };

        let summoner_name = summoner.as_ref().and_then(|s| {
            s.get("gameName")
                .or_else(|| s.get("displayName"))
                .and_then(|v| v.as_str())
                .filter(|x| !x.is_empty())
                .map(|x| x.to_string())
        });
        let summoner_tag = summoner
            .as_ref()
            .and_then(|s| s.get("tagLine").and_then(|v| v.as_str()))
            .filter(|x| !x.is_empty())
            .map(|x| x.to_string());
        let puuid = summoner
            .as_ref()
            .and_then(|s| s.get("puuid").and_then(|v| v.as_str()))
            .filter(|x| !x.is_empty())
            .map(|x| x.to_string());

        let parse_queue_rank = |q: &Value| -> Option<(String, Option<u32>)> {
            let tier = q.get("tier")?.as_str()?;
            if tier == "NONE" || tier.is_empty() {
                return None;
            }
            let div = q.get("division").and_then(|d| d.as_str()).unwrap_or("");
            let lp = q
                .get("leaguePoints")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32);
            Some((format!("{tier} {div}").trim().to_string(), lp))
        };

        let (ranked_tier, ranked_lp) = match (&ranked, &puuid) {
            (Some(r), Some(p)) => {
                let resolved = r
                    .pointer("/queueMap/RANKED_SOLO_5x5")
                    .and_then(parse_queue_rank)
                    .or_else(|| {
                        r.pointer("/queueMap/RANKED_FLEX_SR")
                            .and_then(parse_queue_rank)
                    });
                let tier = resolved.as_ref().map(|(t, _)| t.clone());
                let lp = resolved.and_then(|(_, l)| l);
                *self.last_self_rank.lock().await = Some((p.clone(), tier.clone(), lp));
                (tier, lp)
            }
            (Some(r), None) => {
                let resolved = r
                    .pointer("/queueMap/RANKED_SOLO_5x5")
                    .and_then(parse_queue_rank)
                    .or_else(|| {
                        r.pointer("/queueMap/RANKED_FLEX_SR")
                            .and_then(parse_queue_rank)
                    });
                (
                    resolved.as_ref().map(|(t, _)| t.clone()),
                    resolved.and_then(|(_, l)| l),
                )
            }
            // /lol-ranked/v1/current-ranked-stats 偶发超时/波动返回失败时，同账号沿用上次已取得的段位，避免徽章时有时无
            (None, Some(p)) => {
                let cached = self.last_self_rank.lock().await;
                match cached.as_ref() {
                    Some((prev_p, prev_tier, prev_lp)) if prev_p == p => {
                        (prev_tier.clone(), *prev_lp)
                    }
                    _ => (None, None),
                }
            }
            (None, None) => (None, None),
        };
        let availability = chat_me
            .as_ref()
            .and_then(|m| m.get("availability")?.as_str())
            .map(|s| s.to_string());

        let detected_region = chat_me.as_ref().and_then(extract_cn_region);
        let region = match (detected_region, &puuid) {
            (Some(name), Some(p)) => {
                *self.last_self_region.lock().await = Some((p.clone(), name.to_string()));
                name.to_string()
            }
            (Some(name), None) => name.to_string(),
            (None, Some(p)) => {
                let cached = self
                    .last_self_region
                    .lock()
                    .await
                    .as_ref()
                    .filter(|(prev_p, _)| prev_p == p)
                    .map(|(_, reg)| reg.clone());
                if let Some(reg) = cached {
                    reg
                } else {
                    let from_login = self
                        .lcu_request(&cred, reqwest::Method::GET, "/lol-login/v1/session", None)
                        .await
                        .ok()
                        .and_then(|v| extract_cn_region(&v));
                    let resolved = if from_login.is_some() {
                        from_login
                    } else {
                        self.lcu_request(
                            &cred,
                            reqwest::Method::GET,
                            "/lol-platform-config/v1/namespaces/LoginDataPacket/platformId",
                            None,
                        )
                        .await
                        .ok()
                        .and_then(|v| extract_cn_region(&v))
                    };
                    if let Some(name) = resolved {
                        *self.last_self_region.lock().await = Some((p.clone(), name.to_string()));
                        name.to_string()
                    } else {
                        basic.region
                    }
                }
            }
            (None, None) => basic.region,
        };

        let patch = patch_val
            .as_ref()
            .and_then(|v| v.as_str())
            .map(|s| s.split('.').take(2).collect::<Vec<_>>().join("."))
            .filter(|s| !s.is_empty())
            .unwrap_or_default();

        let mut current_champion_id: Option<i64> = None;
        let mut current_queue_id: Option<i64> = None;
        let mut game_id: Option<i64> = None;
        if matches!(
            phase,
            ClientPhase::ChampSelect
                | ClientPhase::Loading
                | ClientPhase::InGame
                | ClientPhase::PostGame
                | ClientPhase::Reconnecting
                | ClientPhase::ReadyCheck
                | ClientPhase::Matchmaking
        ) {
            if let Ok(gf_session) = self
                .lcu_request(
                    &cred,
                    reqwest::Method::GET,
                    "/lol-gameflow/v1/session",
                    None,
                )
                .await
            {
                current_queue_id = gf_session
                    .pointer("/gameData/queue/id")
                    .and_then(|v| v.as_i64());
                if gf_session
                    .pointer("/gameData/queue/gameMode")
                    .and_then(Value::as_str)
                    == Some("KIWI")
                    || current_queue_id == Some(3270)
                {
                    // 海克斯大乱斗：KIWI 模式 / 3270 活动队列统一归一为 2400，前端与 HUD 只认 2400
                    current_queue_id = Some(2400);
                }
                if let Some(id) = puuid.as_deref() {
                    current_champion_id = ["teamOne", "teamTwo"]
                        .iter()
                        .filter_map(|team| gf_session["gameData"][*team].as_array())
                        .flatten()
                        .find(|player| player["puuid"].as_str() == Some(id))
                        .and_then(|player| player["championId"].as_i64())
                        .filter(|id| *id > 0);
                }
                // gameId 是唯一可靠的「这一场」标识：选人时给出选人会话，
                // 进入加载/对局后同一个值就是比赛会话
                game_id = gf_session
                    .pointer("/gameData/gameId")
                    .and_then(|v| v.as_i64())
                    .or_else(|| gf_session.get("gameId").and_then(|v| v.as_i64()))
                    .filter(|id| *id > 0);
            }
        }
        if matches!(phase, ClientPhase::ChampSelect) {
            if let Ok(cs_session) = self
                .lcu_request(
                    &cred,
                    reqwest::Method::GET,
                    "/lol-champ-select/v1/session",
                    None,
                )
                .await
            {
                game_id = cs_session["gameId"]
                    .as_i64()
                    .filter(|id| *id > 0)
                    .or(game_id);
                let self_cell = cs_session
                    .get("localPlayerCellId")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(-1);
                if let Some(arr) = cs_session.get("myTeam").and_then(|v| v.as_array()) {
                    if let Some(me) = arr
                        .iter()
                        .find(|m| m.get("cellId").and_then(|v| v.as_i64()) == Some(self_cell))
                    {
                        let cid = me.get("championId").and_then(|v| v.as_i64()).unwrap_or(0);
                        let intent = me
                            .get("championPickIntent")
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0);
                        let resolved = if cid > 0 { cid } else { intent };
                        if resolved > 0 {
                            current_champion_id = Some(resolved);
                        }
                    }
                }
            }
        }

        let ids = {
            let guard = self.generation_guard();
            let mut tracker = guard.lock().await;
            tracker.update(
                SessionHints {
                    client_key: Some((cred.pid, cred.port)),
                    puuid: puuid.clone(),
                    // 只有加载 / 对局 / 结算阶段，gameId 才代表「比赛」；
                    // 选人阶段它只作为选人会话标识
                    game_id,
                },
                matches!(phase, ClientPhase::ChampSelect),
            )
        };
        // 只有真正进入比赛，才暴露比赛会话
        let match_session_id = if matches!(
            phase,
            ClientPhase::Loading
                | ClientPhase::InGame
                | ClientPhase::PostGame
                | ClientPhase::Reconnecting
        ) {
            ids.match_session_id.clone()
        } else {
            None
        };

        ClientStatusSnapshot {
            phase,
            runtime_source: "tauri-live".into(),
            install_path: basic.install_path,
            wegame_detected: basic.wegame_detected,
            summoner_name,
            summoner_tag,
            puuid,
            region,
            patch,
            ranked_tier,
            ranked_lp,
            current_champion_id,
            current_queue_id,
            availability,
            need_admin: false,
            session_generation: ids.generation,
            client_session_id: ids.client_session_id,
            account_session_id: ids.account_session_id,
            lobby_session_id: ids.lobby_session_id,
            match_session_id,
            last_error: None,
            updated_at: now_rfc3339(),
        }
    }

    /// 让近期对局缓存立即失效：结算后要马上看到刚结束的那场
    pub async fn invalidate_match_cache(&self) {
        self.match_ttl_cache.lock().await.clear();
    }

    /// 拉取某个账号的近期对局。
    ///
    /// 缓存键必须带查询范围：只按 puuid 做键会让「最近 10 场」的结果被当成
    /// 「最近 30 场」的完整答案返回。失败时返回 Err，便于上层区分「真的没有对局」
    /// 与「网络/权限失败」。
    pub async fn fetch_recent_matches_by_puuid(
        &self,
        cred: &LcuLockfile,
        puuid: &str,
        limit: usize,
    ) -> Result<Vec<Value>, String> {
        if let Some(cached) = self.cached_recent_matches(puuid, limit).await {
            return Ok(cached);
        }

        let _permit = match self.scout_semaphore.acquire().await {
            Ok(p) => p,
            Err(_) => return Err("并发请求过多，稍后重试".into()),
        };

        let mut games = self.fetch_match_list_page(cred, puuid, limit).await?;
        // 列表接口里每场可能只带本人数据（其它玩家 stats 被裁剪），先补拉缺完整 10 人数据的单局详情，
        // 否则队内对比（MVP/SVP、最高输出、KDA 三项全队第一、参团率）永远算不出来。
        self.enrich_match_details(cred, &mut games).await;
        self.store_recent_matches_cache(puuid, limit, &games).await;
        Ok(games)
    }

    /// 近期战绩缓存有效期：同一批玩家数分钟内反复进选人不必重复拉详情。
    const MATCH_CACHE_TTL: Duration = Duration::from_secs(180);

    /// 过期缓存兜底：刷新失败时退回旧数据，避免大厅/选人里的胜率突然变空。
    async fn cached_recent_matches_stale(&self, puuid: &str, limit: usize) -> Option<Vec<Value>> {
        let cache_key = format!("{puuid}#{limit}");
        let cache = self.match_ttl_cache.lock().await;
        cache.get(&cache_key).map(|(_, items)| items.clone())
    }

    async fn cached_recent_matches(&self, puuid: &str, limit: usize) -> Option<Vec<Value>> {
        let cache_key = format!("{puuid}#{limit}");
        let cache = self.match_ttl_cache.lock().await;
        cache
            .get(&cache_key)
            .filter(|(cached_at, _)| cached_at.elapsed() < Self::MATCH_CACHE_TTL)
            .map(|(_, items)| items.clone())
    }

    async fn store_recent_matches_cache(&self, puuid: &str, limit: usize, games: &[Value]) {
        let cache_key = format!("{puuid}#{limit}");
        let mut cache = self.match_ttl_cache.lock().await;
        cache.retain(|_, (t, _)| t.elapsed() < Self::MATCH_CACHE_TTL);
        cache.insert(cache_key, (Instant::now(), games.to_vec()));
    }

    /// 只拉战绩列表分页，不补拉单局详情。选人快照先靠它把各席位的胜率 / KDA 尽快亮出来。
    async fn fetch_match_list_page(
        &self,
        cred: &LcuLockfile,
        puuid: &str,
        limit: usize,
    ) -> Result<Vec<Value>, String> {
        let mut games = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut offset = 0;
        let mut page_size = limit.min(100);
        // 优先一次取得整批。部分客户端限制单页条数，按实际返回长度向后翻。
        for _ in 0..12 {
            if games.len() >= limit {
                break;
            }
            let end = offset + page_size.min(limit - games.len());
            let path = format!(
                "/lol-match-history/v1/products/lol/{puuid}/matches?begIndex={offset}&endIndex={end}"
            );
            let data = match self
                .lcu_request(cred, reqwest::Method::GET, &path, None)
                .await
            {
                Ok(v) => v,
                Err(_) if offset == 0 && page_size > 20 => {
                    page_size = 20;
                    continue;
                }
                Err(e) if offset == 0 => return Err(format!("拉取战绩失败: {e}")),
                Err(_) => return Ok(games),
            };
            let rows = data
                .pointer("/games/games")
                .and_then(Value::as_array)
                .ok_or_else(|| "战绩列表格式异常".to_string())?;
            let before = games.len();
            for g in rows {
                let key = g
                    .get("gameId")
                    .filter(|id| !id.is_null())
                    .map(Value::to_string)
                    .or_else(|| {
                        g.get("gameCreation")
                            .or_else(|| g.get("gameCreationDate"))
                            .map(Value::to_string)
                    })
                    .unwrap_or_else(|| g.to_string());
                if seen.insert(key.trim_matches('"').to_owned()) {
                    games.push(g.clone());
                }
                if games.len() == limit {
                    break;
                }
            }
            if games.len() == before {
                break;
            }
            offset += rows.len();
            page_size = page_size.min(rows.len());
        }
        Ok(games)
    }

    /// 单场记录里带完整 stats（含 win）的参战者数量。
    fn ready_participant_count(game: &Value) -> usize {
        game.get("participants")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter(|p| p.pointer("/stats/win").and_then(Value::as_bool).is_some())
                    .count()
            })
            .unwrap_or(0)
    }

    /// 列表接口返回的单场记录如果只有本人 stats，补拉 `/lol-match-history/v1/games/{gameId}`
    /// 拿到完整的 10 人数据替换原记录；拉取失败或详情同样不完整时保留原记录，不影响战绩列表。
    async fn enrich_match_details(&self, cred: &LcuLockfile, games: &mut [Value]) {
        let jobs: Vec<(usize, String)> = games
            .iter()
            .enumerate()
            .filter_map(|(idx, g)| {
                if Self::ready_participant_count(g) >= 10 {
                    return None;
                }
                let id = g.get("gameId").and_then(|v| {
                    v.as_i64()
                        .map(|n| n.to_string())
                        .or_else(|| v.as_str().map(str::to_owned))
                })?;
                Some((idx, id))
            })
            .collect();
        if jobs.is_empty() {
            return;
        }
        let job_count = jobs.len();
        use futures_util::StreamExt;
        let results: Vec<(usize, Option<Value>)> =
            futures_util::stream::iter(jobs.into_iter().map(|(idx, id)| async move {
                let _permit = self.detail_semaphore.acquire().await.ok();
                let path = format!("/lol-match-history/v1/games/{id}");
                let detail = self
                    .lcu_request(cred, reqwest::Method::GET, &path, None)
                    .await
                    .ok();
                (idx, detail)
            }))
            .buffer_unordered(6)
            .collect()
            .await;
        let mut ok = 0usize;
        let mut failed = 0usize;
        for (idx, detail) in results {
            let Some(detail) = detail else {
                failed += 1;
                continue;
            };
            if Self::ready_participant_count(&detail) > Self::ready_participant_count(&games[idx]) {
                games[idx] = detail;
                ok += 1;
            } else {
                failed += 1;
            }
        }
        #[cfg(test)]
        let _ = (job_count, ok, failed);
        #[cfg(not(test))]
        crate::game_ui::diag(
            "matches",
            &format!("enrich jobs={job_count} ok={ok} failed={failed}"),
        );
    }

    fn map_game_to_mode(g: &Value) -> &'static str {
        let queue_id = g.get("queueId").and_then(|v| v.as_i64()).unwrap_or(0);
        let game_mode = g.get("gameMode").and_then(|v| v.as_str()).unwrap_or("");
        if game_mode == "KIWI" || queue_id == 2400 {
            "aram_hex"
        } else if game_mode == "ARAM" || queue_id == 450 {
            "aram"
        } else if game_mode == "CHERRY" || queue_id == 1700 {
            "arena"
        } else if queue_id == 420 {
            "ranked_solo"
        } else if queue_id == 440 {
            "ranked_flex"
        } else if queue_id == 900 || queue_id == 1900 {
            "urf"
        } else {
            "normal"
        }
    }

    /// 把 LCU 的 assignedPosition 归一到前端评分引擎认识的 LaneRole
    /// （LCU 返回 top/jungle/middle/bottom/utility，直接大写会变成 MIDDLE/BOTTOM/UTILITY，
    ///  评分表查不到会算出 NaN 并被 clamp 成最低分）
    fn normalize_lane_role(raw: &str) -> &'static str {
        match raw.trim().to_ascii_uppercase().as_str() {
            "TOP" => "TOP",
            "JUNGLE" => "JUNGLE",
            "MID" | "MIDDLE" => "MID",
            "ADC" | "BOTTOM" | "BOT" => "ADC",
            "SUPPORT" | "UTILITY" => "SUPPORT",
            _ => "FLEX",
        }
    }

    async fn resolve_summoner_label(
        &self,
        cred: &LcuLockfile,
        puuid: &str,
        summoner_id: Option<i64>,
        fallback: String,
    ) -> String {
        if !puuid.is_empty() {
            let path = format!("/lol-summoner/v2/summoners/puuid/{puuid}");
            if let Ok(s) = self
                .lcu_request(cred, reqwest::Method::GET, &path, None)
                .await
            {
                let gname = s
                    .get("gameName")
                    .or_else(|| s.get("displayName"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let tag = s.get("tagLine").and_then(|v| v.as_str()).unwrap_or("");
                if !gname.is_empty() {
                    return if tag.is_empty() {
                        gname.to_string()
                    } else {
                        format!("{gname}#{tag}")
                    };
                }
            }
        }
        if let Some(sid) = summoner_id {
            if sid > 0 {
                let path = format!("/lol-summoner/v1/summoners/{sid}");
                if let Ok(s) = self
                    .lcu_request(cred, reqwest::Method::GET, &path, None)
                    .await
                {
                    let gname = s
                        .get("gameName")
                        .or_else(|| s.get("displayName"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let tag = s.get("tagLine").and_then(|v| v.as_str()).unwrap_or("");
                    if !gname.is_empty() {
                        return if tag.is_empty() {
                            gname.to_string()
                        } else {
                            format!("{gname}#{tag}")
                        };
                    }
                }
            }
        }
        fallback
    }

    /// 从 ranked-stats 的 queueMap 里取某个队列的段位（如 `EMERALD IV`）；
    /// 未定级 / 无记录 / 异常值一律返回 None。
    fn parse_queue_tier(ranked: &Value, queue: &str) -> Option<String> {
        let q = ranked.pointer(&format!("/queueMap/{queue}"))?;
        let tier = q.get("tier")?.as_str()?.trim();
        if tier.is_empty()
            || tier.eq_ignore_ascii_case("NONE")
            || tier.eq_ignore_ascii_case("UNRANKED")
        {
            return None;
        }
        let div = q
            .get("division")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|d| !d.is_empty() && !d.eq_ignore_ascii_case("NONE"))
            .unwrap_or("");
        Some(if div.is_empty() {
            tier.to_string()
        } else {
            format!("{tier} {div}")
        })
    }

    /// 从 ranked-stats 响应里同时取出单双 / 灵活两套段位。
    /// `primary` 保持主段位口径：单双优先，其次灵活；两者都没有时为 None（调用方补「未定级」）。
    fn rank_info_from_stats(ranked: &Value) -> (Option<String>, Option<String>, Option<String>) {
        let solo = Self::parse_queue_tier(ranked, "RANKED_SOLO_5x5");
        let flex = Self::parse_queue_tier(ranked, "RANKED_FLEX_SR");
        let primary = solo.clone().or_else(|| flex.clone());
        (primary, solo, flex)
    }

    /// 拉取一名玩家的单双 / 灵活两套段位。
    async fn fetch_rank_info_from_stats(
        &self,
        cred: &LcuLockfile,
        path: &str,
    ) -> Result<(Option<String>, Option<String>, Option<String>), String> {
        let ranked = self
            .lcu_request(cred, reqwest::Method::GET, path, None)
            .await
            .map_err(|e| e.to_string())?;
        Ok(Self::rank_info_from_stats(&ranked))
    }

    async fn fetch_rank_info_by_puuid(
        &self,
        cred: &LcuLockfile,
        puuid: &str,
    ) -> Result<(Option<String>, Option<String>, Option<String>), String> {
        if puuid.is_empty() {
            return Ok((None, None, None));
        }
        let path = format!("/lol-ranked/v1/ranked-stats/{puuid}");
        self.fetch_rank_info_from_stats(cred, &path).await
    }

    /// 本人的段位优先走 `/lol-ranked/v1/current-ranked-stats`：和客户端个人资料同源，
    /// 避免 `/ranked-stats/{puuid}` 偶发返回旧分段数据时把自己显示成别的段位。
    async fn fetch_self_rank_info(
        &self,
        cred: &LcuLockfile,
        puuid: &str,
    ) -> Result<(Option<String>, Option<String>, Option<String>), String> {
        match self
            .fetch_rank_info_from_stats(cred, "/lol-ranked/v1/current-ranked-stats")
            .await
        {
            Ok((primary, solo, flex)) if primary.is_some() || solo.is_some() || flex.is_some() => {
                Ok((primary, solo, flex))
            }
            _ => self.fetch_rank_info_by_puuid(cred, puuid).await,
        }
    }

    /// 构建单个席位快照。`rank_lookup` 为 false 时绝不请求 `/lol-ranked/v1/ranked-stats`。
    /// `self_team` 表示该席位所属队伍是否就是玩家自己所在的队伍——只有自己队伍里的席位才可能被判定为「我」。
    #[allow(clippy::too_many_arguments)]
    async fn build_scout_slot(
        self: &Arc<Self>,
        cred: &LcuLockfile,
        member: &Value,
        idx: usize,
        team_name: &str,
        team_id: i64,
        prefix: &str,
        self_cell: Option<i64>,
        self_puuid: &str,
        self_team: bool,
        rank_lookup: bool,
        // 分两段推送：先推「只有本人统计」的快速版，详情补拉完再推完整版。
        emit: Option<Arc<dyn Fn(Value) + Send + Sync>>,
    ) -> Value {
        let puuid = member
            .get("puuid")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let summoner_id = member.get("summonerId").and_then(|v| v.as_i64());
        let hidden = member
            .get("nameVisibilityType")
            .and_then(|v| v.as_str())
            .map(|s| s == "HIDDEN")
            .unwrap_or(false)
            || puuid.is_empty()
            || puuid == "00000000-0000-0000-0000-000000000000";
        let picked_id = member
            .get("championId")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let intent_id = member
            .get("championPickIntent")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let champ_id = if picked_id > 0 { picked_id } else { intent_id };
        let cell_id = member.get("cellId").and_then(|v| v.as_i64());
        let role = Self::normalize_lane_role(
            member
                .get("assignedPosition")
                .and_then(|v| v.as_str())
                .unwrap_or("FLEX"),
        );
        let spell1 = member.get("spell1Id").and_then(|v| v.as_u64()).unwrap_or(4);
        let spell2 = member
            .get("spell2Id")
            .and_then(|v| v.as_u64())
            .unwrap_or(14);
        let raw_name = member
            .get("summonerName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        // 关键：cellId 只在各自队伍内编号，敌方同号席位会撞上本人 cellId，
        // 因此必须限定「只有自己队伍里的席位才可能是自己」。
        let is_self = if !self_team {
            false
        } else {
            match self_cell {
                Some(cell) if cell >= 0 && self_puuid.is_empty() => cell_id == Some(cell),
                _ => !self_puuid.is_empty() && puuid == self_puuid,
            }
        };

        let display_name = if hidden {
            format!("召唤师 {}（匿名保护）", idx + 1)
        } else {
            self.resolve_summoner_label(
                cred,
                &puuid,
                summoner_id,
                if !raw_name.is_empty() {
                    raw_name
                } else if let Some(sid) = summoner_id {
                    format!("召唤师 #{sid}")
                } else {
                    format!("{}楼玩家", idx + 1)
                },
            )
            .await
        };

        // 段位查询受开关控制：未开启时不发任何 ranked-stats 请求
        let rank_task = async {
            if hidden {
                ("隐藏".to_string(), None, None)
            } else if !rank_lookup {
                ("未查询".to_string(), None, None)
            } else {
                let fetched = if is_self {
                    self.fetch_self_rank_info(cred, &puuid).await
                } else {
                    self.fetch_rank_info_by_puuid(cred, &puuid).await
                };
                match fetched {
                    Ok((primary, solo, flex)) => {
                        (primary.unwrap_or_else(|| "未定级".into()), solo, flex)
                    }
                    Err(_) => ("排位活跃".to_string(), None, None),
                }
            }
        };

        let history_task = async {
            if hidden || puuid.is_empty() {
                return (Vec::new(), false);
            }
            if let Some(cached) = self.cached_recent_matches(&puuid, SCOUT_MATCH_SAMPLE).await {
                return (cached, false);
            }
            let _permit = match self.scout_semaphore.acquire().await {
                Ok(p) => p,
                Err(_) => return (Vec::new(), false),
            };
            match self
                .fetch_match_list_page(cred, &puuid, SCOUT_MATCH_SAMPLE)
                .await
            {
                Ok(list) => (list, true),
                Err(e) => {
                    eprintln!("[scout] 拉取战绩失败: {e}");
                    (Vec::new(), false)
                }
            }
        };
        let ((rank_tier, rank_solo, rank_flex), (mut raw_games, need_enrich)) =
            tokio::join!(rank_task, history_task);

        let build_slot = |games: &[Value], detail_ready: bool| -> Value {
            let parsed_matches = Self::parse_lcu_match_list(
                games,
                &puuid,
                &display_name,
                role,
                team_id,
                SCOUT_MATCH_SAMPLE,
            );
            json!({
                "slotId": format!("{}{}", prefix, idx + 1),
                "floorIndex": idx + 1,
                "team": team_name,
                "puuid": if hidden { "" } else { puuid.as_str() },
                "displayName": display_name.as_str(),
                "isAnonymous": hidden,
                "isSelf": is_self,
                "championId": champ_id,
                "championName": if champ_id > 0 { format!("英雄#{champ_id}") } else { "待选英雄".into() },
                "roleLabel": role,
                "rankTier": &rank_tier,
                "rankSolo": &rank_solo,
                "rankFlex": &rank_flex,
                "rankQueried": rank_lookup && !hidden,
                "damageType": "MIXED",
                "summonerSpells": [spell1, spell2],
                "keystoneRune": 8112,
                "matches": parsed_matches,
                // 详情是否已经补拉完成：自动战报要等全队都变 true 再发，避免把没查完的半成品码出去
                "detailReady": detail_ready,
                "noDataReason": if hidden {
                    Some("排位选人保护：尊重匿名机制")
                } else if !rank_lookup {
                    Some("段位查询开关未开启")
                } else {
                    None::<&str>
                }
            })
        };

        let mut slot = build_slot(&raw_games, !need_enrich || raw_games.is_empty());
        // 先推送只有本人统计的列表版：名字下方的场次 / 胜率 / KDA 不用等 10 人详情补拉。
        if let Some(notify) = emit.as_ref() {
            notify(slot.clone());
        }
        if need_enrich && !raw_games.is_empty() {
            self.enrich_match_details(cred, &mut raw_games).await;
            self.store_recent_matches_cache(&puuid, SCOUT_MATCH_SAMPLE, &raw_games)
                .await;
            slot = build_slot(&raw_games, true);
            if let Some(notify) = emit.as_ref() {
                notify(slot.clone());
            }
        }
        slot
    }

    /// 读取选人会话快照，供前端渲染候选英雄卡 / 队友栏 / 备战席。
    ///
    /// 只读 LCU `/lol-champ-select/v1/session`，不模拟键鼠、不读内存。
    /// 凭证拿不到（含客户端未登录）时返回 active=false 的空快照，而不是报错，
    /// 让前端稳定显示「等待客户端」。
    pub async fn fetch_draft_snapshot(
        self: &Arc<Self>,
        custom_path: Option<&str>,
    ) -> DraftSnapshot {
        let empty = DraftSnapshot {
            active: false,
            game_id: None,
            queue_id: None,
            candidates: Vec::new(),
            allied_team: Vec::new(),
            enemy_team: Vec::new(),
            bench: Vec::new(),
            my_pick_action_id: None,
            my_ban_action_id: None,
        };
        let (cred_opt, _, _) = self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            return empty;
        };
        let Ok(session) = self
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-champ-select/v1/session",
                None,
            )
            .await
        else {
            return empty;
        };

        parse_draft_snapshot(&session)
    }

    /// 拉取本局完整公开数据（allgamedata）：对局时间、10 名玩家、击杀事件。
    pub async fn live_all_game_data(&self) -> Result<Value, String> {
        static ERR_STREAK: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let resp = self
            .http_local
            .get("https://127.0.0.1:2999/liveclientdata/allgamedata")
            .timeout(Duration::from_millis(900))
            .send()
            .await
            .map_err(|e| {
                let n = ERR_STREAK.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                if n == 1 || n % 20 == 0 {
                    crate::game_ui::diag("live", &format!("allgamedata request err (x{n}): {e}"));
                }
                format!("读取对局数据失败: {e}")
            })?;
        ERR_STREAK.store(0, std::sync::atomic::Ordering::Relaxed);
        if !resp.status().is_success() {
            return Err(format!("对局数据 HTTP {}", resp.status().as_u16()));
        }
        let body = transport::read_limited(resp, 1024 * 1024).await;
        let parsed = serde_json::from_str(&body).map_err(|e| format!("解析对局数据失败: {e}"));
        crate::game_ui::diag(
            "live",
            &match &parsed {
                Ok(_) => format!("allgamedata ok bytes={}", body.len()),
                Err(e) => format!("allgamedata parse err: {e}"),
            },
        );
        parsed
    }

    pub async fn attach_live_stats(&self, slots: &mut [Value]) {
        // Live Client Data API 不使用客户端凭据，只读本机公开的比赛数据。
        let Ok(resp) = self
            .http_local
            .get("https://127.0.0.1:2999/liveclientdata/playerlist")
            .timeout(Duration::from_millis(650))
            .send()
            .await
        else {
            return;
        };
        if !resp.status().is_success() {
            return;
        }
        let body = transport::read_limited(resp, 512 * 1024).await;
        if let Ok(players) = serde_json::from_str::<Vec<Value>>(&body) {
            merge_live_stats(slots, &players);
        }
    }

    pub(crate) fn sort_scout_slots(out: &mut [Value]) {
        out.sort_by(|a, b| {
            let ka = (
                a.get("team")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                a.get("floorIndex").and_then(|v| v.as_i64()).unwrap_or(0),
            );
            let kb = (
                b.get("team")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                b.get("floorIndex").and_then(|v| v.as_i64()).unwrap_or(0),
            );
            ka.cmp(&kb)
        });
    }

    /// 拉取选人/对局双方 10 人快照。
    /// `on_partial` 不为空时，每名玩家拿到快速版或补全版都会推一次当前已就绪的席位快照，
    /// 让前端的胜率 / KDA 先亮出来，不必等 10 人详情全部补拉完。
    pub async fn fetch_live_lobby_scout(
        self: &Arc<Self>,
        custom_path: Option<&str>,
        rank_lookup: bool,
        on_partial: Option<Arc<dyn Fn(Vec<Value>) + Send + Sync>>,
    ) -> Vec<Value> {
        let (cred_opt, _, _) = self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            return Vec::new();
        };
        let partial: Arc<std::sync::Mutex<std::collections::HashMap<String, Value>>> =
            Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
        let emit_slot: Option<Arc<dyn Fn(Value) + Send + Sync>> = on_partial.map(|notify| {
            let map = Arc::clone(&partial);
            Arc::new(move |slot: Value| {
                let key = slot
                    .get("slotId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if key.is_empty() {
                    return;
                }
                let snapshot = {
                    let Ok(mut guard) = map.lock() else {
                        return;
                    };
                    guard.insert(key, slot);
                    let mut list: Vec<Value> = guard.values().cloned().collect();
                    LcuService::sort_scout_slots(&mut list);
                    list
                };
                notify(snapshot);
            }) as Arc<dyn Fn(Value) + Send + Sync>
        });
        if let Ok(session) = self
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-champ-select/v1/session",
                None,
            )
            .await
        {
            let self_cell = session
                .get("localPlayerCellId")
                .and_then(|v| v.as_i64())
                .unwrap_or(-1);

            // 先确定玩家自己落在哪一队。不能假设 myTeam 一定等于己方：
            // 某些模式（如大乱斗）LCU 的队伍归属与直觉不一致，硬映射会把玩家放进敌方栏。
            let team_keys = ["myTeam", "theirTeam"];
            let mut self_team_key: Option<&str> = None;
            for key in team_keys {
                let Some(arr) = session.get(key).and_then(|v| v.as_array()) else {
                    continue;
                };
                let hit = arr.iter().any(|m| {
                    self_cell >= 0 && m.get("cellId").and_then(|v| v.as_i64()) == Some(self_cell)
                });
                if hit {
                    self_team_key = Some(key);
                    break;
                }
            }

            // cellId 匹配不到时，退回用当前召唤师 puuid 判断
            let mut self_puuid = String::new();
            if self_team_key.is_none() {
                if let Ok(summ) = self
                    .lcu_request(
                        &cred,
                        reqwest::Method::GET,
                        "/lol-summoner/v1/current-summoner",
                        None,
                    )
                    .await
                {
                    self_puuid = summ
                        .get("puuid")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                }
                if !self_puuid.is_empty() {
                    for key in team_keys {
                        let Some(arr) = session.get(key).and_then(|v| v.as_array()) else {
                            continue;
                        };
                        let hit = arr.iter().any(|m| {
                            m.get("puuid").and_then(|v| v.as_str()) == Some(self_puuid.as_str())
                        });
                        if hit {
                            self_team_key = Some(key);
                            break;
                        }
                    }
                }
            }
            let self_team_key = self_team_key.unwrap_or("myTeam");

            let mut set = tokio::task::JoinSet::new();
            for key in team_keys {
                let Some(arr) = session.get(key).and_then(|v| v.as_array()) else {
                    continue;
                };
                let is_self_team = key == self_team_key;
                let team_name = if is_self_team { "blue" } else { "red" };
                let team_id = if is_self_team { 100i64 } else { 200i64 };
                let prefix = if is_self_team { "b" } else { "r" };

                for (idx, member) in arr.iter().enumerate() {
                    let svc = Arc::clone(self);
                    let cred_c = cred.clone();
                    let member_c = member.clone();
                    let team_str = team_name.to_string();
                    let self_puuid_c = self_puuid.clone();
                    let emit_c = emit_slot.clone();
                    set.spawn(async move {
                        svc.build_scout_slot(
                            &cred_c,
                            &member_c,
                            idx,
                            &team_str,
                            team_id,
                            prefix,
                            Some(self_cell),
                            &self_puuid_c,
                            is_self_team,
                            rank_lookup,
                            emit_c,
                        )
                        .await
                    });
                }
            }

            let mut out = Vec::new();
            while let Some(res) = set.join_next().await {
                if let Ok(v) = res {
                    out.push(v);
                }
            }
            Self::sort_scout_slots(&mut out);
            return out;
        }

        // 加载/游戏进行中：尝试从 gameflow/v1/session 读取红蓝双方 10 人公开对局队列
        let Ok(gf) = self
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-gameflow/v1/session",
                None,
            )
            .await
        else {
            return Vec::new();
        };
        let self_summ = self
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-summoner/v1/current-summoner",
                None,
            )
            .await
            .ok();
        let self_puuid = self_summ
            .as_ref()
            .and_then(|s| s.get("puuid").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();

        let mut set = tokio::task::JoinSet::new();
        let gf_keys = ["/gameData/teamOne", "/gameData/teamTwo"];
        // 同样以「玩家在哪一队」为准决定己方阵营，而不是写死 teamOne=己方
        let mut gf_self_key: Option<&str> = None;
        for key in gf_keys {
            let Some(arr) = gf.pointer(key).and_then(|v| v.as_array()) else {
                continue;
            };
            let hit = !self_puuid.is_empty()
                && arr
                    .iter()
                    .any(|p| p.get("puuid").and_then(|v| v.as_str()) == Some(self_puuid.as_str()));
            if hit {
                gf_self_key = Some(key);
                break;
            }
        }
        let Some(gf_self_key) = gf_self_key else {
            return Vec::new();
        };

        for key in gf_keys {
            let Some(arr) = gf.pointer(key).and_then(|v| v.as_array()) else {
                continue;
            };
            let is_self_team = key == gf_self_key;
            let team_name = if is_self_team { "blue" } else { "red" };
            let team_id = if is_self_team { 100i64 } else { 200i64 };
            let prefix = if is_self_team { "b" } else { "r" };

            for (idx, p) in arr.iter().enumerate() {
                let svc = Arc::clone(self);
                let cred_c = cred.clone();
                let member_c = p.clone();
                let team_str = team_name.to_string();
                let self_puuid_c = self_puuid.clone();
                let emit_c = emit_slot.clone();
                set.spawn(async move {
                    svc.build_scout_slot(
                        &cred_c,
                        &member_c,
                        idx,
                        &team_str,
                        team_id,
                        prefix,
                        None,
                        &self_puuid_c,
                        is_self_team,
                        rank_lookup,
                        emit_c,
                    )
                    .await
                });
            }
        }

        let mut out = Vec::new();
        while let Some(res) = set.join_next().await {
            if let Ok(v) = res {
                out.push(v);
            }
        }
        Self::sort_scout_slots(&mut out);
        out
    }

    /// 实机按召唤师名称#Tag 或当前本人查询最近 15 场对局详情
    /// 大厅玩家卡片只叠加在匹配制大厅（匹配 / 排位 / 大乱斗 / 斗魂等）：
    /// 云顶、自定义游戏、训练模式的大厅页面布局不同，不叠。
    /// 返回 Some(queueId) 表示支持，None 表示不支持（队列号必须 > 0，自定义/训练通常是 0）。
    pub(crate) fn lobby_card_queue_id(lobby: &Value) -> Option<i64> {
        let cfg = lobby.get("gameConfig")?;
        let mode = cfg.get("gameMode").and_then(|v| v.as_str()).unwrap_or("");
        if mode.eq_ignore_ascii_case("TFT") {
            return None;
        }
        for key in ["isCustom", "isPracticeTool", "isLobbyPractice"] {
            if cfg.get(key).and_then(|v| v.as_bool()).unwrap_or(false) {
                return None;
            }
        }
        let queue_id = cfg
            .get("queueId")
            .and_then(|v| v.as_i64())
            .filter(|q| *q > 0)?;
        // 云顶之弈各队列（排位/匹配/狂暴/双人/新手）
        if matches!(queue_id, 1090 | 1100 | 1110 | 1130 | 6000 | 6100) {
            return None;
        }
        Some(queue_id)
    }

    /// 客户端此刻是否停在「匹配大厅」：是则返回 { queueId, lobbyId }，主页/自定义/云顶/失联返回 None。
    /// 只读 LCU，不碰游戏也不写任何东西。
    pub async fn lobby_card_info(&self) -> Option<Value> {
        let (cred_opt, _, _) = self.discover_credentials_with_diag(None).await;
        let (_dir, cred) = cred_opt?;
        let lobby = self
            .lcu_request(&cred, reqwest::Method::GET, "/lol-lobby/v2/lobby", None)
            .await
            .ok()?;
        let queue_id = Self::lobby_card_queue_id(&lobby)?;
        Some(json!({
            "queueId": queue_id,
            "lobbyId": lobby.get("lobbyId").cloned().unwrap_or(Value::Null)
        }))
    }

    /// 大厅玩家卡片数据：当前匹配大厅里所有成员（本人 + 好友）的近期战绩。
    /// 返回 `{ queueId, members: [{ puuid, summonerId, displayName, isSelf, matches }] }`，
    /// 按当前队列筛选由前端做。不在大厅 / 不支持的大厅类型 / 拿不到召唤师时返回 None。
    pub async fn fetch_lobby_card_scout(self: &Arc<Self>) -> Option<Value> {
        let (cred_opt, _, _) = self.discover_credentials_with_diag(None).await;
        let (_dir, cred) = cred_opt?;
        let lobby = self
            .lcu_request(&cred, reqwest::Method::GET, "/lol-lobby/v2/lobby", None)
            .await
            .ok()?;
        let queue_id = Self::lobby_card_queue_id(&lobby)?;
        let summoner = self
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-summoner/v1/current-summoner",
                None,
            )
            .await
            .ok()?;
        let self_puuid = summoner
            .get("puuid")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if self_puuid.is_empty() {
            return None;
        }
        let self_sid = summoner.get("summonerId").and_then(|v| v.as_i64());
        let self_display_name = {
            let gname = summoner
                .get("gameName")
                .or_else(|| summoner.get("displayName"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let tag = summoner
                .get("tagLine")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if tag.is_empty() {
                gname.to_string()
            } else {
                format!("{gname}#{tag}")
            }
        };

        // 大厅成员保持客户端返回的顺序（前端会把自己放中间、好友按顺序向两侧排开）。
        // 响应里没有 members 时退回只查本人，保证旧行为不丢。
        let mut rows: Vec<(String, Option<i64>, String, bool)> = Vec::new();
        for member in lobby
            .get("members")
            .and_then(|v| v.as_array())
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .take(5)
        {
            let puuid = member
                .get("puuid")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if puuid.is_empty() || puuid == "00000000-0000-0000-0000-000000000000" {
                continue;
            }
            let summoner_id = member.get("summonerId").and_then(|v| v.as_i64());
            let is_self = puuid == self_puuid
                || (self_sid.is_some() && self_sid == summoner_id && summoner_id.is_some());
            let gname = member
                .get("gameName")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let tag = member.get("tagLine").and_then(|v| v.as_str()).unwrap_or("");
            let mut display_name = member
                .get("displayName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if display_name.is_empty() && !gname.is_empty() {
                display_name = if tag.is_empty() {
                    gname.to_string()
                } else {
                    format!("{gname}#{tag}")
                };
            }
            if display_name.is_empty() {
                display_name = member
                    .get("summonerName")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        if is_self {
                            self_display_name.clone()
                        } else if let Some(sid) = summoner_id {
                            format!("召唤师 #{sid}")
                        } else {
                            "召唤师".to_string()
                        }
                    });
            }
            rows.push((puuid, summoner_id, display_name, is_self));
        }
        if rows.is_empty() {
            rows.push((
                self_puuid.clone(),
                self_sid,
                self_display_name.clone(),
                true,
            ));
        }
        // 5 名成员并发拉取：串行时一个人慢就拖住整排，缓存过期时更容易出现空窗
        let row_count = rows.len();
        let mut set = tokio::task::JoinSet::new();
        for (idx, (puuid, summoner_id, display_name, is_self)) in rows.into_iter().enumerate() {
            let svc = Arc::clone(self);
            let cred_c = cred.clone();
            set.spawn(async move {
                let raw_games = match svc
                    .fetch_recent_matches_by_puuid(&cred_c, &puuid, SCOUT_MATCH_SAMPLE)
                    .await
                {
                    Ok(games) => games,
                    // 刷新失败（含并发限流）时退回旧缓存，宁可数据老一点也不要整格突然变空
                    Err(_) => svc
                        .cached_recent_matches_stale(&puuid, SCOUT_MATCH_SAMPLE)
                        .await
                        .unwrap_or_default(),
                };
                let matches = LcuService::parse_lcu_match_list(
                    &raw_games,
                    &puuid,
                    &display_name,
                    "FLEX",
                    100,
                    SCOUT_MATCH_SAMPLE,
                );
                (
                    idx,
                    json!({
                        "puuid": puuid,
                        "summonerId": summoner_id,
                        "displayName": display_name,
                        "isSelf": is_self,
                        "matches": matches,
                    }),
                )
            });
        }
        let mut slots: Vec<Option<Value>> = (0..row_count).map(|_| None).collect();
        while let Some(res) = set.join_next().await {
            if let Ok((idx, member)) = res {
                if idx < slots.len() {
                    slots[idx] = Some(member);
                }
            }
        }
        let members: Vec<Value> = slots.into_iter().flatten().collect();
        if members.is_empty() {
            return None;
        }
        Some(json!({ "queueId": queue_id, "members": members }))
    }

    pub async fn lookup_summoner_matches(
        self: &Arc<Self>,
        custom_path: Option<&str>,
        query: &str,
        rank_lookup: bool,
    ) -> Result<Value, String> {
        let (cred_opt, ux_running, need_admin) =
            self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            if ux_running && need_admin {
                return Err("国服客户端以管理员权限运行，暂时无法查询".into());
            }
            return Err("未检测到运行中的国服客户端".into());
        };
        let trimmed = query.trim();
        let summoner = if trimmed.is_empty() {
            self.lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-summoner/v1/current-summoner",
                None,
            )
            .await?
        } else {
            let encoded: String = trimmed
                .bytes()
                .map(|b| match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                        (b as char).to_string()
                    }
                    _ => format!("%{:02X}", b),
                })
                .collect();
            let path = format!("/lol-summoner/v1/summoners?name={encoded}");
            self.lcu_request(&cred, reqwest::Method::GET, &path, None)
                .await?
        };

        let puuid = summoner
            .get("puuid")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "未返回该召唤师的 PUUID".to_string())?
            .to_string();
        let gname = summoner
            .get("gameName")
            .or_else(|| summoner.get("displayName"))
            .and_then(|v| v.as_str())
            .unwrap_or(trimmed);
        let tag = summoner
            .get("tagLine")
            .and_then(|v| v.as_str())
            .unwrap_or("CN");
        let display_name = if tag.is_empty() {
            gname.to_string()
        } else {
            format!("{gname}#{tag}")
        };
        let (rank_tier, rank_solo, rank_flex) = if rank_lookup {
            match self.fetch_rank_info_by_puuid(&cred, &puuid).await {
                Ok((primary, solo, flex)) => {
                    (primary.unwrap_or_else(|| "未定级".into()), solo, flex)
                }
                Err(_) => ("排位活跃".to_string(), None, None),
            }
        } else {
            ("未查询".to_string(), None, None)
        };
        let raw_games = self
            .fetch_recent_matches_by_puuid(&cred, &puuid, SCOUT_MATCH_SAMPLE)
            .await
            .map_err(|e| format!("查询失败：{e}"))?;
        let parsed_matches = Self::parse_lcu_match_list(
            &raw_games,
            &puuid,
            &display_name,
            "FLEX",
            100,
            SCOUT_MATCH_SAMPLE,
        );
        let first_champ = parsed_matches
            .first()
            .and_then(|m| m.get("championId").and_then(|v| v.as_i64()))
            .unwrap_or(103);

        Ok(json!({
            "slotId": format!("lookup-{puuid}"),
            "floorIndex": 1,
            "team": "blue",
            "puuid": puuid,
            "displayName": display_name,
            "isAnonymous": false,
            "isSelf": trimmed.is_empty(),
            "championId": first_champ,
            "championName": format!("英雄#{first_champ}"),
            "roleLabel": "RECENT",
            "rankTier": rank_tier,
            "rankSolo": rank_solo,
            "rankFlex": rank_flex,
            "rankQueried": rank_lookup,
            "damageType": "MIXED",
            "summonerSpells": [4, 14],
            "keystoneRune": 8112,
            "matches": parsed_matches,
            "noDataReason": if parsed_matches.is_empty() { Some("近期公开对局为空或受隐私设置保护") } else { None::<&str> }
        }))
    }

    pub async fn get_friends_live(
        &self,
        custom_path: Option<&str>,
        watched_puuids: &[String],
    ) -> Vec<FriendLiveStatus> {
        let (cred_opt, _, _) = self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            return Vec::new();
        };
        let Ok(Value::Array(arr)) = self
            .lcu_request(&cred, reqwest::Method::GET, "/lol-chat/v1/friends", None)
            .await
        else {
            return Vec::new();
        };
        parse_friend_live_entries(&arr, watched_puuids)
    }

    pub async fn set_availability(
        &self,
        custom_path: Option<&str>,
        availability: &str,
    ) -> Result<String, String> {
        if !matches!(availability, "chat" | "away" | "offline") {
            return Err("不支持的在线状态".into());
        }
        let (cred_opt, ux_running, need_admin) =
            self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            if ux_running && need_admin {
                return Err("国服客户端正以管理员权限运行，暂时无法切换状态".into());
            }
            return Err("未检测到运行中的国服客户端".into());
        };

        const ME_PATH: &str = "/lol-chat/v1/me";
        let mut attempts: Vec<String> = Vec::new();

        // 先做局部 PATCH（多数客户端版本支持），失败再回退为「取回完整对象后整体 PUT」
        match self
            .lcu_request(
                &cred,
                reqwest::Method::PATCH,
                ME_PATH,
                Some(json!({ "availability": availability })),
            )
            .await
        {
            Ok(_) => attempts.push("PATCH 已受理".to_string()),
            Err(patch_err) => {
                attempts.push(format!("PATCH 失败：{patch_err}"));
                let current = self
                    .lcu_request(&cred, reqwest::Method::GET, ME_PATH, None)
                    .await?;
                let mut body = current
                    .as_object()
                    .cloned()
                    .ok_or_else(|| "客户端返回的账号信息格式异常".to_string())?;
                body.insert("availability".to_string(), json!(availability));
                match self
                    .lcu_request(
                        &cred,
                        reqwest::Method::PUT,
                        ME_PATH,
                        Some(Value::Object(body)),
                    )
                    .await
                {
                    Ok(_) => attempts.push("PUT 已受理".to_string()),
                    Err(put_err) => {
                        attempts.push(format!("PUT 失败：{put_err}"));
                        return Err(format!(
                            "客户端拒绝了在线状态修改（{}）",
                            attempts.join("；")
                        ));
                    }
                }
            }
        }

        // 回读确认：只有客户端真的报出目标状态才算成功
        let me = self
            .lcu_request(&cred, reqwest::Method::GET, ME_PATH, None)
            .await?;
        let actual = me
            .get("availability")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let label = match availability {
            "chat" => "在线",
            "away" => "离开",
            _ => "隐身",
        };
        if actual == availability {
            return Ok(format!("已将客户端状态切换为「{label}」"));
        }
        Err(format!(
            "请求已受理，但客户端当前状态仍是「{actual}」，未能切换为「{label}」（{}）",
            attempts.join("；")
        ))
    }

    pub async fn set_profile_background(
        &self,
        custom_path: Option<&str>,
        skin_id: i64,
    ) -> Result<String, String> {
        let (cred_opt, ux_running, need_admin) =
            self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            if ux_running && need_admin {
                return Err("国服客户端正以管理员权限运行，暂时无法更换生涯背景".into());
            }
            return Err("未检测到运行中的国服客户端，无法设置生涯背景".into());
        };

        const PROFILE_PATH: &str = "/lol-summoner/v1/current-summoner/summoner-profile";
        let payload = json!({ "key": "backgroundSkinId", "value": skin_id });

        // 不同客户端版本对这个端点的动词不一致，POST 不行就回退 PUT
        let mut attempts: Vec<String> = Vec::new();
        let mut accepted = false;
        for method in [reqwest::Method::POST, reqwest::Method::PUT] {
            let verb = method.as_str().to_string();
            match self
                .lcu_request(&cred, method, PROFILE_PATH, Some(payload.clone()))
                .await
            {
                Ok(_) => {
                    accepted = true;
                    attempts.push(format!("{verb} 已受理"));
                    break;
                }
                Err(err) => attempts.push(format!("{verb} 失败：{err}")),
            }
        }
        if !accepted {
            return Err(format!(
                "客户端拒绝了生涯背景修改（{}）",
                attempts.join("；")
            ));
        }

        // 关键：回读确认是否真的生效，绝不把「请求被受理」当成「已经改好」
        let profile = self
            .lcu_request(&cred, reqwest::Method::GET, PROFILE_PATH, None)
            .await?;
        let actual = profile.get("backgroundSkinId").and_then(|v| v.as_i64());

        match actual {
            Some(v) if v == skin_id => Ok(format!("已将客户端生涯背景设置为皮肤 #{skin_id}")),
            Some(v) => Err(format!(
                "请求已受理，但客户端读回的背景仍为 #{v}。可能是该皮肤未拥有、或客户端在登录/对局中拒绝改背景（{}）",
                attempts.join("；")
            )),
            None => Err(format!(
                "请求已受理，但没能从客户端读回 backgroundSkinId 以确认结果（{}）",
                attempts.join("；")
            )),
        }
    }

    /// 选人聊天请求体：必须带 `type: chat`，否则国服客户端会静默丢弃。
    pub fn build_champ_select_chat_payload(text: &str) -> Value {
        json!({ "body": text, "type": "chat" })
    }

    pub async fn send_champ_select_chat(
        &self,
        custom_path: Option<&str>,
        lines: Vec<String>,
    ) -> Result<String, String> {
        let (cred_opt, _, need_admin) = self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            if need_admin {
                return Err("国服客户端正以管理员权限运行，暂时无法使用".into());
            }
            return Err("未检测到运行中的国服客户端".into());
        };

        self.send_chat_in_session(&cred, lines, None).await
    }
    pub(crate) async fn send_chat_in_session(
        &self,
        cred: &LcuLockfile,
        lines: Vec<String>,
        room: Option<&str>,
    ) -> Result<String, String> {
        // 与 hh-lol-prophet 一致：整份战报合成一条消息，用换行分段，而不是刷 6 条
        let text = lines
            .iter()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if text.is_empty() {
            return Err("没有可播报的内容".into());
        }

        let convs = self
            .lcu_request(
                cred,
                reqwest::Method::GET,
                "/lol-chat/v1/conversations",
                None,
            )
            .await?;
        let mut rooms = convs
            .as_array()
            .into_iter()
            .flatten()
            .filter(|c| c["type"] == "championSelect")
            .filter_map(|c| c["id"].as_str())
            .filter(|id| !id.is_empty() && !id.contains(['/', '?', '#']));
        let mut all = rooms.by_ref().collect::<Vec<_>>();
        if all.len() > 1 {
            all.retain(|id| {
                room.is_some_and(|name| {
                    !name.is_empty() && id.split('@').next() == name.split('@').next()
                })
            });
        }
        let mut rooms = all.into_iter();
        let Some(conv_id) = rooms.next() else {
            return Err("当前未处于选人聊天室（conversation 不存在）".into());
        };

        if rooms.next().is_some() {
            return Err("存在多个选人聊天室，等待客户端确认".into());
        }
        let path = format!("/lol-chat/v1/conversations/{conv_id}/messages");

        // 同一局里别的队友（同样开着工具箱）已经发过战报时不再重复刷屏：
        // 发送前先读聊天室最近消息，看到固定品牌头就跳过。
        if let Ok(recent) = self
            .lcu_request(cred, reqwest::Method::GET, &path, None)
            .await
        {
            if chat_has_riftkit_report(&recent) {
                return Ok("同局战报已存在，本次不重复发送".into());
            }
        }

        // 国服选人聊天会对部分文案做“秒撤回”（消息创建后约 0.5 秒被服务端删除），
        // 而且客户端 POST 返回 200 并不代表真的留在聊天室。
        // 策略：先发原文，等过滤窗口过去后回读确认；若被撤回，依次改用去掉表情符号、
        // 再去掉五字标签的兼容文案重发；全部被撤回时如实报错，绝不返回假成功。
        let variants = chat_report_variants(&lines);
        let mut failures: Vec<String> = Vec::new();
        let mut any_recalled = false;
        for (idx, text) in variants.iter().enumerate() {
            if let Err(e) = self.post_chat_message(cred, &path, text).await {
                crate::game_ui::diag("chat", &format!("variant {idx} post failed: {e}"));
                failures.push(e);
                continue;
            }
            match self.chat_message_survived(cred, &path, text).await {
                ChatDelivery::Delivered => {
                    if idx > 0 {
                        crate::game_ui::diag(
                            "chat",
                            &format!("variant {idx} delivered after earlier variant was recalled"),
                        );
                        return Ok(format!(
                            "已发送 {} 行消息到选人聊天室（原文案被过滤，已自动改用兼容文案）",
                            lines.len()
                        ));
                    }
                    return Ok(format!("已发送 {} 行消息到选人聊天室", lines.len()));
                }
                ChatDelivery::Recalled => {
                    any_recalled = true;
                    crate::game_ui::diag(
                        "chat",
                        &format!("variant {idx} recalled by chat filter, trying fallback"),
                    );
                }
                ChatDelivery::Unknown => {
                    // 聊天室已关闭或暂时读不到：不再重发，避免重复刷屏
                    crate::game_ui::diag("chat", &format!("variant {idx} unverified (room gone)"));
                    return Ok(format!(
                        "已发送 {} 行消息到选人聊天室（聊天室已关闭，未能回读确认）",
                        lines.len()
                    ));
                }
            }
        }
        if any_recalled {
            return Err("消息被客户端聊天过滤自动撤回（文案命中屏蔽词），已停止重发".into());
        }
        Err(format!("发送失败：{}", failures.join("；")))
    }

    async fn post_chat_message(
        &self,
        cred: &LcuLockfile,
        path: &str,
        text: &str,
    ) -> Result<(), String> {
        // 国服客户端要求带 type=chat；个别版本不接受额外字段，因此失败后降级为只发 body
        let mut failures: Vec<String> = Vec::new();
        match self
            .lcu_request(
                cred,
                reqwest::Method::POST,
                path,
                Some(Self::build_champ_select_chat_payload(text)),
            )
            .await
        {
            Ok(_) => return Ok(()),
            Err(e) => {
                let compat = e.starts_with("LCU HTTP 400") || e.starts_with("LCU HTTP 422");
                failures.push(e);
                if !compat {
                    return Err(failures.join("；"));
                }
            }
        }
        match self
            .lcu_request(
                cred,
                reqwest::Method::POST,
                path,
                Some(json!({ "body": text })),
            )
            .await
        {
            Ok(_) => Ok(()),
            Err(e) => {
                failures.push(e);
                Err(failures.join("；兼容模式："))
            }
        }
    }

    /// 发完后跨过国服聊天过滤窗口回读：原文要连续两次都在最近消息里才算真正送达。
    async fn chat_message_survived(
        &self,
        cred: &LcuLockfile,
        path: &str,
        text: &str,
    ) -> ChatDelivery {
        if !cfg!(test) {
            tokio::time::sleep(Duration::from_millis(850)).await;
        }
        let first = match self
            .lcu_request(cred, reqwest::Method::GET, path, None)
            .await
        {
            Ok(v) => v,
            Err(_) => return ChatDelivery::Unknown,
        };
        if !chat_message_present(&first, text) {
            // 可能只是还没入列：再等 450ms 复核一次，仍没有就按被撤回处理
            if !cfg!(test) {
                tokio::time::sleep(Duration::from_millis(450)).await;
            }
            return match self
                .lcu_request(cred, reqwest::Method::GET, path, None)
                .await
            {
                Ok(v) if chat_message_present(&v, text) => {
                    self.confirm_chat_message_survived(cred, path, text).await
                }
                Ok(_) => ChatDelivery::Recalled,
                Err(_) => ChatDelivery::Unknown,
            };
        }
        self.confirm_chat_message_survived(cred, path, text).await
    }

    async fn confirm_chat_message_survived(
        &self,
        cred: &LcuLockfile,
        path: &str,
        text: &str,
    ) -> ChatDelivery {
        // 撤回通常发生在创建后 0.4~0.6 秒；等过这个窗口再回读一次
        if !cfg!(test) {
            tokio::time::sleep(Duration::from_millis(550)).await;
        }
        match self
            .lcu_request(cred, reqwest::Method::GET, path, None)
            .await
        {
            Ok(v) if chat_message_present(&v, text) => ChatDelivery::Delivered,
            Ok(_) => ChatDelivery::Recalled,
            // 读不到（聊天室刚好关闭）按已送达处理，避免重复刷屏
            Err(_) => ChatDelivery::Delivered,
        }
    }

    /// 拉取本人近期对局并返回可直接落库的记录（matchId / queueId / playedAt / 解析后的统计）
    pub async fn fetch_self_matches_for_cache(
        &self,
        custom_path: Option<&str>,
        limit: usize,
    ) -> Result<Vec<(String, i64, String, Value)>, String> {
        let (cred_opt, _, _) = self.discover_credentials_with_diag(custom_path).await;
        let Some((_dir, cred)) = cred_opt else {
            return Err("未检测到运行中的客户端".into());
        };
        let Ok(summoner) = self
            .lcu_request(
                &cred,
                reqwest::Method::GET,
                "/lol-summoner/v1/current-summoner",
                None,
            )
            .await
        else {
            return Err("读取当前召唤师失败，客户端可能尚未登录".into());
        };
        let Some(puuid) = summoner.get("puuid").and_then(|v| v.as_str()) else {
            return Err("当前账号缺少 puuid，无法定位战绩".into());
        };
        let gname = summoner
            .get("gameName")
            .or_else(|| summoner.get("displayName"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let tag = summoner
            .get("tagLine")
            .and_then(|v| v.as_str())
            .unwrap_or("CN");
        let display_name = if tag.is_empty() {
            gname.to_string()
        } else {
            format!("{gname}#{tag}")
        };

        let raw_games = self
            .fetch_recent_matches_by_puuid(&cred, puuid, limit)
            .await
            .map_err(|e| format!("同步战绩失败：{e}"))?;
        let mut out = Vec::new();
        for g in raw_games.iter().take(limit) {
            let match_id = g
                .get("gameId")
                .and_then(|v| v.as_i64())
                .map(|v| v.to_string())
                .or_else(|| {
                    g.get("gameId")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                });
            let Some(match_id) = match_id else { continue };
            let queue_id = g.get("queueId").and_then(|v| v.as_i64()).unwrap_or(0);
            let played_at = g
                .get("gameCreationDate")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| {
                    g.get("gameCreation")
                        .and_then(|v| v.as_i64())
                        .map(|ms| crate::timefmt::millis_to_rfc3339(ms).unwrap_or_default())
                })
                .unwrap_or_default();
            if played_at.is_empty() {
                continue;
            }
            let parsed = Self::parse_lcu_match_list(
                std::slice::from_ref(g),
                puuid,
                &display_name,
                "FLEX",
                100,
                1,
            );
            if let Some(first) = parsed.into_iter().next() {
                out.push((match_id, queue_id, played_at, first));
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn friend_labels_are_localized() {
        // 界面里出现过 RANKED_SOLO_5x5 这种裸枚举，这里是防回归
        assert_eq!(queue_label_cn("RANKED_SOLO_5x5"), "单双排");
        assert_eq!(queue_label_cn("ARAM"), "大乱斗");
        assert_eq!(queue_label_cn("CHERRY"), "斗魂竞技场");
        // 认不出的内部代号不能裸露给中文界面，也不该用废话占位
        assert_eq!(queue_label_cn("KIWI"), "");
        assert_eq!(queue_label_cn(""), "");

        assert_eq!(rank_label_cn("GOLD", "I"), "黄金 I");
        assert_eq!(rank_label_cn("EMERALD", "III"), "翡翠 III");
        // 大师以上没有小段位，不能拼出「大师 I」
        assert_eq!(rank_label_cn("MASTER", "I"), "大师");
        // 未定级不显示
        assert_eq!(rank_label_cn("", ""), "");

        assert_eq!(
            extract_cn_region(&json!({ "platformId": "HN10" })),
            Some("黑色玫瑰")
        );
        assert_eq!(extract_cn_region(&json!("HN8")), Some("雷瑟守备"));
        assert_eq!(extract_cn_region(&json!({ "platformId": "NJ100" })), None);
        assert_eq!(
            extract_cn_region(&json!({ "id": "abc@wt2.pvp.net" })),
            Some("德玛西亚")
        );
        assert_eq!(extract_cn_region(&json!({ "platformId": "TENCENT" })), None);
    }

    #[test]
    fn parses_solo_and_flex_rank_from_ranked_stats() {
        let ranked = json!({
            "queueMap": {
                "RANKED_SOLO_5x5": { "tier": "EMERALD", "division": "IV" },
                "RANKED_FLEX_SR": { "tier": "PLATINUM", "division": "II" }
            }
        });
        assert_eq!(
            LcuService::parse_queue_tier(&ranked, "RANKED_SOLO_5x5").as_deref(),
            Some("EMERALD IV")
        );
        assert_eq!(
            LcuService::parse_queue_tier(&ranked, "RANKED_FLEX_SR").as_deref(),
            Some("PLATINUM II")
        );
        // 未定级 / 缺字段 / 大师以上 division=NONE 都不能拼出脏字符串
        let unranked = json!({
            "queueMap": {
                "RANKED_SOLO_5x5": { "tier": "NONE", "division": "NA" },
                "RANKED_FLEX_SR": { "tier": "MASTER", "division": "NONE" }
            }
        });
        assert_eq!(
            LcuService::parse_queue_tier(&unranked, "RANKED_SOLO_5x5"),
            None
        );
        assert_eq!(
            LcuService::parse_queue_tier(&unranked, "RANKED_FLEX_SR").as_deref(),
            Some("MASTER")
        );
        assert_eq!(
            LcuService::parse_queue_tier(&json!({}), "RANKED_SOLO_5x5"),
            None
        );
    }

    #[test]
    fn parses_friend_timestamps_and_watched_out_of_game() {
        assert_eq!(
            parse_friend_timestamp_ms(Some(&serde_json::json!("1734224000000"))),
            Some(1_734_224_000_000)
        );
        assert_eq!(
            parse_friend_timestamp_ms(Some(&serde_json::json!(1734224000))),
            Some(1_734_224_000_000)
        );
        assert_eq!(
            parse_friend_timestamp_ms(Some(&serde_json::json!("0"))),
            None
        );
        assert_eq!(
            parse_friend_timestamp_ms(Some(&serde_json::json!(""))),
            None
        );

        let arr = vec![
            serde_json::json!({
                "puuid": "p-playing",
                "gameName": "在打兄弟",
                "availability": "dnd",
                "lol": {
                    "gameStatus": "inGame",
                    "gameQueueType": "ARAM",
                    "championId": "103",
                    "timeStamp": "1734224000000"
                }
            }),
            serde_json::json!({
                "puuid": "p-watched-finished",
                "gameName": "刚打完兄弟",
                "availability": "chat",
                "lol": {
                    "gameStatus": "outOfGame",
                    "timeStamp": "1734224000000"
                }
            }),
            serde_json::json!({
                "puuid": "p-unwatched-idle",
                "gameName": "普通空闲好友",
                "availability": "chat",
                "lol": { "gameStatus": "outOfGame" }
            }),
        ];
        let parsed = parse_friend_live_entries(&arr, &["p-watched-finished".to_string()]);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].puuid, "p-playing");
        assert_eq!(parsed[0].game_queue_type, "ARAM");
        assert_eq!(parsed[0].started_at_ms, Some(1_734_224_000_000));
        assert_eq!(parsed[1].puuid, "p-watched-finished");
        assert_eq!(parsed[1].game_status, "outOfGame");
        assert_eq!(parsed[1].started_at_ms, None);
    }

    #[test]
    fn parses_valid_lockfile() {
        let parsed =
            parse_lockfile("LeagueClient:12440:54321:temp_secret_xyz:https").expect("valid");
        assert_eq!(parsed.pid, 12440);
        assert_eq!(parsed.port, 54321);
        assert_eq!(parsed.protocol, "https");
    }

    #[test]
    fn parses_draft_snapshot_candidates_and_my_action() {
        let session = serde_json::json!({
            "gameId": 12345,
            "gameQueueConfigId": 4500,
            "localPlayerCellId": 3,
            "localPlayerPuuid": "me-puuid",
            "myTeam": [
                { "cellId": 3, "championId": 157, "summonerName": "Me", "puuid": "me-puuid" },
                { "cellId": 1, "championId": 0, "summonerName": "Ally", "puuid": "ally" }
            ],
            "theirTeam": [
                { "cellId": 6, "championId": 999, "summonerName": "Enemy", "puuid": "enemy" }
            ],
            "benchChampions": [
                { "championId": 55 },
                { "championId": 119 }
            ],
            "actions": [[
                { "id": 10, "actorCellId": 3, "type": "pick", "completed": false, "isInProgress": true },
                { "id": 11, "actorCellId": 1, "type": "pick", "completed": true, "isInProgress": false }
            ]]
        });
        let snap = parse_draft_snapshot(&session);
        assert!(snap.active);
        assert_eq!(snap.game_id, Some(12345));
        assert_eq!(snap.queue_id, Some(4500));
        assert_eq!(snap.bench.len(), 2);
        assert_eq!(snap.candidates.len(), 2);
        assert_eq!(snap.my_pick_action_id, Some(10));
        assert_eq!(snap.allied_team.len(), 2);
        assert_eq!(snap.enemy_team.len(), 1);
        // 自己被正确识别
        assert!(snap
            .allied_team
            .iter()
            .any(|c| c.is_self && c.champion_id == 157));
        // cell 1 已锁定
        assert!(snap.allied_team.iter().any(|c| c.cell_id == 1 && c.locked));
        // 备战席标记
        assert!(snap.bench.iter().all(|c| c.on_bench));
    }

    #[test]
    fn draft_snapshot_handles_empty_and_missing_fields() {
        let empty = parse_draft_snapshot(&serde_json::json!({}));
        assert!(empty.active);
        assert!(empty.bench.is_empty());
        assert!(empty.candidates.is_empty());
        assert!(empty.my_pick_action_id.is_none());
        // 无效 championId 被过滤
        let with_zero = parse_draft_snapshot(&serde_json::json!({
            "benchChampions": [{ "championId": 0 }, { "championId": 42 }]
        }));
        assert_eq!(with_zero.bench.len(), 1);
        assert_eq!(with_zero.bench[0].champion_id, 42);
    }

    #[test]
    fn parses_ux_cmdline_credentials() {
        let cmd = r#""C:\WeGameApps\英雄联盟\LeagueClient\LeagueClientUx.exe" "--app-port=59812" "--remoting-auth-token=abcXYZ_123""#;
        let parsed = parse_ux_cmdline_credentials(cmd).expect("parse ux args");
        assert_eq!(parsed.port, 59812);
        assert_eq!(parsed.password_ephemeral, "abcXYZ_123");
    }

    #[test]
    fn restricts_lcu_client_strictly_to_loopback() {
        assert!(
            build_lcu_loopback_url(54321, "/lol-summoner/v1/current-summoner")
                .unwrap()
                .starts_with("https://127.0.0.1:54321/")
        );
        assert!(build_lcu_loopback_url(54321, "https://evil.example.com").is_err());
        assert!(build_lcu_loopback_url(54321, "//evil.com").is_err());
        // 反斜杠会被 Windows 归一化成 '/'，等于绕过 // 检查
        assert!(build_lcu_loopback_url(54321, "\\\\evil.com").is_err());
        // 聊天室 id 里的 @ 属于路径，不是主机：不能因此拒绝（否则队内战报发不出去）
        let chat = build_lcu_loopback_url(
            54321,
            "/lol-chat/v1/conversations/abc@champ-select.pvp.net/messages",
        )
        .expect("conversation id 里带 @ 是合法的");
        assert!(chat.starts_with("https://127.0.0.1:54321/lol-chat/"));
    }

    /// 证明 fan_out5 真的是并发：同一台机器上先串行跑 5×40ms，再并发跑一次。
    /// 串行必然 ≥200ms，并发应接近 40ms；如果有人把生产路径改回逐个 await，
    /// 这条测试会在「并发耗时 ≈ 串行耗时」时失败。
    #[tokio::test]
    async fn fan_out5_runs_concurrently() {
        use std::time::{Duration, Instant};

        let seq_start = Instant::now();
        for _ in 0..5 {
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        let sequential = seq_start.elapsed();

        let par_start = Instant::now();
        fan_out5(
            tokio::time::sleep(Duration::from_millis(40)),
            tokio::time::sleep(Duration::from_millis(40)),
            tokio::time::sleep(Duration::from_millis(40)),
            tokio::time::sleep(Duration::from_millis(40)),
            tokio::time::sleep(Duration::from_millis(40)),
        )
        .await;
        let concurrent = par_start.elapsed();

        assert!(
            sequential >= Duration::from_millis(180),
            "串行基线异常：{sequential:?}"
        );
        assert!(
            concurrent < sequential / 2,
            "并发没有生效：串行 {sequential:?} vs 并发 {concurrent:?}"
        );
    }

    #[test]
    fn rejects_stale_generation() {
        let mut guard = SessionGenerationGuard::new();
        let old = guard.current();
        // 换账号 → 代次推进
        let next = guard
            .update(
                SessionHints {
                    client_key: Some((1, 5000)),
                    puuid: Some("a".into()),
                    game_id: None,
                },
                false,
            )
            .generation;
        let next = guard
            .update(
                SessionHints {
                    client_key: Some((1, 5000)),
                    puuid: Some("b".into()),
                    game_id: None,
                },
                false,
            )
            .generation
            .max(next);
        assert!(!guard.is_valid(old));
        assert!(guard.is_valid(next));
    }
}

#[cfg(test)]
mod chat_payload_tests {
    use super::*;

    #[test]
    fn champ_select_chat_payload_matches_client_contract() {
        let payload = LcuService::build_champ_select_chat_payload("第一行\n第二行");
        assert_eq!(payload.get("type").and_then(|v| v.as_str()), Some("chat"));
        assert_eq!(
            payload.get("body").and_then(|v| v.as_str()),
            Some("第一行\n第二行")
        );
    }
}

#[tokio::test]
async fn history_handles_capped_pages_and_ignores_repeats() {
    let mut service = LcuService::new();
    service.fixture = Some(Box::new(|_, path, _| {
        // 补拉单局详情的请求：返回不带参战者的空壳，验证失败时保留列表原记录
        if path.contains("/lol-match-history/v1/games/") {
            return Ok(json!({"gameId": 0}));
        }
        let start: usize = path
            .split("begIndex=")
            .nth(1)
            .unwrap()
            .split('&')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let base = if path.contains("/short/") { 0 } else { start };
        let page: Vec<_> = (base..base + 20).map(|i| json!({"gameId":i})).collect();
        Ok(json!({"games":{"games":page}}))
    }));
    let cred = LcuLockfile {
        port: 1,
        pid: 0,
        process_name: String::new(),
        protocol: "https".into(),
        password_ephemeral: String::new(),
    };
    let quick = service
        .fetch_recent_matches_by_puuid(&cred, "full", SCOUT_MATCH_SAMPLE)
        .await
        .unwrap();
    assert_eq!(quick.len(), 30);
    assert_eq!(quick[29]["gameId"], 29);
    let full = service
        .fetch_recent_matches_by_puuid(&cred, "full", 100)
        .await
        .unwrap();
    assert_eq!(full.len(), 100);
    assert_eq!(full[99]["gameId"], 99);
    assert_eq!(
        service
            .fetch_recent_matches_by_puuid(&cred, "short", 100)
            .await
            .unwrap()
            .len(),
        20
    );
}

#[tokio::test]
async fn enriches_list_games_with_single_participant_from_game_detail() {
    let target_stats = json!({
        "win": true, "kills": 12, "deaths": 1, "assists": 8,
        "totalDamageDealtToChampions": 32000, "totalDamageTaken": 15000,
        "goldEarned": 16000, "visionScore": 24, "timeCCingOthers": 10,
        "totalHeal": 0, "totalDamageShieldedOnTeammates": 0,
        "damageDealtToObjectives": 8000
    });
    // 列表接口只给本人一条 participant（其它玩家的 stats 被 LCU 裁剪）
    let list_game = json!({
        "gameId": 777, "queueId": 420, "gameMode": "CLASSIC", "gameDuration": 1800,
        "participantIdentities": [{ "participantId": 1, "player": { "puuid": "me" } }],
        "participants": [{
            "participantId": 1, "championId": 103, "stats": target_stats.clone()
        }]
    });
    // 详情接口返回完整 10 人（5 胜 5 负）
    let mut participants = vec![json!({
        "participantId": 1, "championId": 103, "stats": target_stats
    })];
    let mut identities = vec![json!({
        "participantId": 1, "player": { "puuid": "me" }
    })];
    for pid in 2..=10i64 {
        let win = pid <= 5;
        participants.push(json!({
            "participantId": pid, "championId": 103,
            "stats": {
                "win": win, "kills": 2, "deaths": 5, "assists": 2,
                "totalDamageDealtToChampions": 8000, "totalDamageTaken": 9000,
                "goldEarned": 8000, "visionScore": 8, "timeCCingOthers": 0,
                "totalHeal": 0, "totalDamageShieldedOnTeammates": 0,
                "damageDealtToObjectives": 1000
            }
        }));
        identities.push(json!({
            "participantId": pid, "player": { "puuid": format!("p{pid}") }
        }));
    }
    let detail = json!({
        "gameId": 777, "queueId": 420, "gameMode": "CLASSIC", "gameDuration": 1800,
        "participantIdentities": identities, "participants": participants
    });
    let mut service = LcuService::new();
    service.fixture = Some(Box::new(move |_, path, _| {
        if path.contains("/lol-match-history/v1/games/777") {
            Ok(detail.clone())
        } else {
            Ok(json!({"games":{"games":[list_game.clone()]}}))
        }
    }));
    let cred = LcuLockfile {
        port: 1,
        pid: 0,
        process_name: String::new(),
        protocol: "https".into(),
        password_ephemeral: String::new(),
    };
    let games = service
        .fetch_recent_matches_by_puuid(&cred, "me", 1)
        .await
        .unwrap();
    assert_eq!(games[0]["participants"].as_array().unwrap().len(), 10);
    let parsed = LcuService::parse_lcu_match_list(&games, "me", "Me", "MID", 100, 10);
    assert_eq!(parsed[0]["mvp"], true, "补齐 10 人数据后应能算出 MVP");
    assert_eq!(parsed[0]["teamKdaBest"], true);
    assert_eq!(parsed[0]["teamKills"], 20);
}

#[test]
fn non_lane_modes_never_receive_lane_role() {
    let raw = vec![
        json!({
            "gameId": 1001,
            "queueId": 2400,
            "gameMode": "KIWI",
            "gameDuration": 1200,
            "participantIdentities": [{ "participantId": 1, "player": { "puuid": "me" } }],
            "participants": [{
                "participantId": 1,
                "championId": 9,
                "timeline": { "lane": "MIDDLE", "role": "SOLO" },
                "stats": { "win": false, "kills": 18, "deaths": 9, "assists": 19 }
            }]
        }),
        json!({
            "gameId": 1002,
            "queueId": 420,
            "gameMode": "CLASSIC",
            "gameDuration": 1620,
            "participantIdentities": [{ "participantId": 1, "player": { "puuid": "me" } }],
            "participants": [{
                "participantId": 1,
                "championId": 55,
                "timeline": { "lane": "MIDDLE", "role": "SOLO" },
                "stats": { "win": true, "kills": 13, "deaths": 0, "assists": 2 }
            }]
        }),
    ];
    let parsed = LcuService::parse_lcu_match_list(&raw, "me", "Me", "MID", 100, 10);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0]["mode"], "aram_hex");
    assert_eq!(parsed[0]["role"], "FLEX");
    assert_eq!(parsed[1]["mode"], "ranked_solo");
    assert_eq!(parsed[1]["role"], "MID");
}

/// 最近消息里是否已经有一条 RiftKit 队内战报（固定首行品牌头，兼容去符号后的文案）。
/// 只检查最近 30 条，避免历史消息误判；选人聊天室按房间隔离，不会串到别的对局。
pub(crate) fn chat_has_riftkit_report(messages: &Value) -> bool {
    const REPORT_HEADER: &str = "【上号｜峡谷工具箱】";
    const PLAIN_HEADER: &str = "上号 峡谷工具箱";
    const LEGACY_REPORT_HEADER: &str = "【RiftKit｜峡谷工具箱】";
    const LEGACY_PLAIN_HEADER: &str = "RiftKit 峡谷工具箱";
    messages
        .as_array()
        .map(|arr| {
            arr.iter().rev().take(30).any(|m| {
                m.get("body").and_then(|b| b.as_str()).is_some_and(|b| {
                    b.contains(REPORT_HEADER)
                        || b.contains(PLAIN_HEADER)
                        || b.contains(LEGACY_REPORT_HEADER)
                        || b.contains(LEGACY_PLAIN_HEADER)
                })
            })
        })
        .unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChatDelivery {
    Delivered,
    Recalled,
    Unknown,
}

fn chat_lines_text(lines: &[String]) -> String {
    lines
        .iter()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// 去掉表情/装饰符号，只保留汉字、字母数字和少量安全标点：`1楼 天秀操作怪 胜率62.5% KD 3.2`
fn plain_chat_text(text: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.replace("\r\n", "\n").split('\n') {
        let mut line = String::new();
        for ch in raw.chars() {
            if ch == '｜' || ch == '|' {
                line.push(' ');
                continue;
            }
            if ch.is_ascii_alphanumeric()
                || matches!(ch, '%' | '.' | '-' | '+' | ':' | '/' | ' ')
                || ('\u{4e00}'..='\u{9fff}').contains(&ch)
            {
                line.push(ch);
            }
        }
        let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if !collapsed.is_empty() {
            lines.push(collapsed);
        }
    }
    lines.join("\n")
}

/// 再去掉五字标签，只留楼层 + 胜率 + KD：`1楼 胜率62.5% KD 3.2`
fn stats_only_chat_text(plain: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for line in plain.split('\n') {
        let Some(pos) = line.find("胜率") else {
            out.push(line.to_string());
            continue;
        };
        let floor = line.split_whitespace().next().unwrap_or("");
        let rest = &line[pos..];
        let is_floor = floor
            .strip_suffix('楼')
            .is_some_and(|digits| !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()));
        if is_floor {
            out.push(format!("{floor} {rest}"));
        } else {
            out.push(rest.to_string());
        }
    }
    out.join("\n")
}

/// 国服聊天过滤的逐级降级文案：原文 → 去表情符号 → 去五字标签（只留楼层与胜率/KD）。
fn chat_report_variants(lines: &[String]) -> Vec<String> {
    let base = chat_lines_text(lines);
    if base.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<String> = Vec::new();
    let mut push = |candidate: String| {
        let trimmed: String = candidate.chars().take(900).collect();
        if !trimmed.trim().is_empty() && !out.contains(&trimmed) {
            out.push(trimmed);
        }
    };
    push(base.clone());
    let plain = plain_chat_text(&base);
    push(plain.clone());
    push(stats_only_chat_text(&plain));
    out
}

fn chat_message_present(messages: &Value, needle: &str) -> bool {
    let needle = needle.trim().replace("\r\n", "\n");
    messages
        .as_array()
        .map(|arr| {
            arr.iter().rev().take(8).any(|m| {
                m.get("body")
                    .and_then(|b| b.as_str())
                    .map(|b| b.trim().replace("\r\n", "\n") == needle)
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod chat_dedupe_tests {
    use super::{
        chat_has_riftkit_report, chat_message_present, chat_report_variants, plain_chat_text,
        stats_only_chat_text,
    };
    use serde_json::json;

    #[test]
    fn detects_existing_riftkit_report_in_recent_messages() {
        let empty = json!([]);
        assert!(!chat_has_riftkit_report(&empty));
        let tip_only = json!([{"body": "【RiftKit｜阵容提示】当前阵容伤害与前排比较均衡"}]);
        assert!(!chat_has_riftkit_report(&tip_only));
        let report = json!([
            {"body": "hello"},
            {"body": "【上号｜峡谷工具箱】\n1楼 上路 58%"}
        ]);
        assert!(chat_has_riftkit_report(&report));
        let plain_report = json!([{"body": "上号 峡谷工具箱\n1楼 天秀操作怪 胜率62.5% KD 3.2"}]);
        assert!(chat_has_riftkit_report(&plain_report));
    }

    #[test]
    fn builds_escalating_fallback_variants() {
        let lines = vec![
            "【上号｜峡谷工具箱】".to_string(),
            "1楼｜🐴 天秀操作怪｜胜率62.5%｜KD 3.2".to_string(),
            "2楼｜😤 尽力局局长｜胜率48.3%｜KD 4.7".to_string(),
        ];
        let variants = chat_report_variants(&lines);
        assert_eq!(variants.len(), 3);
        assert_eq!(
            variants[0],
            "【上号｜峡谷工具箱】\n1楼｜🐴 天秀操作怪｜胜率62.5%｜KD 3.2\n2楼｜😤 尽力局局长｜胜率48.3%｜KD 4.7"
        );
        assert_eq!(
            variants[1],
            "上号 峡谷工具箱\n1楼 天秀操作怪 胜率62.5% KD 3.2\n2楼 尽力局局长 胜率48.3% KD 4.7"
        );
        assert_eq!(
            variants[2],
            "上号 峡谷工具箱\n1楼 胜率62.5% KD 3.2\n2楼 胜率48.3% KD 4.7"
        );
    }

    #[test]
    fn plain_and_stats_helpers_keep_floor_and_stats() {
        assert_eq!(
            plain_chat_text("1楼｜⚔️ 绝活哥出列｜胜率50.0%｜KD 2.1"),
            "1楼 绝活哥出列 胜率50.0% KD 2.1"
        );
        assert_eq!(
            stats_only_chat_text("1楼 绝活哥出列 胜率50.0% KD 2.1"),
            "1楼 胜率50.0% KD 2.1"
        );
        // 没有胜率的普通消息原样保留
        assert_eq!(stats_only_chat_text("上号 峡谷工具箱"), "上号 峡谷工具箱");
    }

    #[test]
    fn variants_dedupe_when_no_decoration() {
        let lines = vec![
            "【上号｜峡谷工具箱】".to_string(),
            "1楼 胜率50% KD 2.0".to_string(),
        ];
        let variants = chat_report_variants(&lines);
        // 原文去符号后已经与统计行一致，不应重复发送相同文案
        assert_eq!(variants.len(), 2);
        assert_eq!(variants[0], "【上号｜峡谷工具箱】\n1楼 胜率50% KD 2.0");
        assert_eq!(variants[1], "上号 峡谷工具箱\n1楼 胜率50% KD 2.0");
    }

    #[test]
    fn matches_echoed_body_with_newline_normalization() {
        let messages = json!([
            {"body": "别人的话"},
            {"body": "1楼｜🐴 天秀操作怪｜胜率62.5%｜KD 3.2\r\n2楼"}
        ]);
        assert!(chat_message_present(
            &messages,
            "1楼｜🐴 天秀操作怪｜胜率62.5%｜KD 3.2\n2楼"
        ));
        assert!(!chat_message_present(&messages, "不存在的消息"));
    }
}

#[cfg(test)]
mod lobby_card_tests {
    use super::LcuService;
    use serde_json::json;

    #[test]
    fn lobby_card_only_for_matchmade_lobbies() {
        // 匹配/排位大厅（自选模式 queue 430、单双排 420、海斗 2400）支持
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "CLASSIC", "queueId": 430, "isCustom": false }
            })),
            Some(430)
        );
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "CLASSIC", "queueId": 420 }
            })),
            Some(420)
        );
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "KIWI", "queueId": 2400 }
            })),
            Some(2400)
        );
        // 自定义 / 训练 / 云顶大厅布局不同，不叠
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "CLASSIC", "queueId": 430, "isCustom": true }
            })),
            None
        );
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "CLASSIC", "isPracticeTool": true }
            })),
            None
        );
        // 队列号为 0（自定义/训练大厅常见）不叠
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "CLASSIC", "queueId": 0 }
            })),
            None
        );
        // 缺队列号不叠
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "CLASSIC" }
            })),
            None
        );
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "TFT", "queueId": 1100 }
            })),
            None
        );
        assert_eq!(
            LcuService::lobby_card_queue_id(&json!({
                "gameConfig": { "gameMode": "CLASSIC", "queueId": 1100 }
            })),
            None
        );
        // 不在大厅（LCU 返回错误体/空对象）也不支持
        assert_eq!(LcuService::lobby_card_queue_id(&json!({})), None);
    }
}
