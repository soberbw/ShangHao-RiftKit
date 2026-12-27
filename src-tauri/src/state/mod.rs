//! 游戏状态中心（Game State Service）
//!
//! 全应用唯一的客户端状态真源。主窗口、悬浮窗、后台自动化都只读这里，
//! 不再各自调用 LCU 探测。
//!
//! 对外提供：
//! - `snapshot()`：读取内存中的最新快照（不触发 IO）
//! - `refresh_once()`：单飞探测一次，状态变化时递增版本号并广播事件
//! - `spawn_loop()`：自适应轮询 + 自动化调度
//! - Tauri 事件 `riftkit://game-state`：带 `version` 与 `sessionId` 的增量通知

use crate::features::{self, AutomationRulesConfig};
use crate::game::{ClientPhase, ClientStatusSnapshot, LcuService};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex as AsyncMutex;

/// 同一份快照在这个时间内可被复用：多个调用者同时到达时只真正探测一次。
const PROBE_MIN_INTERVAL: Duration = Duration::from_millis(350);

/// 状态变化事件名。前端订阅它，不再轮询。
pub const EVENT_GAME_STATE: &str = "riftkit://game-state";
/// 选人/对局双方阵容变化事件：主窗口与悬浮窗订阅同一份数据。
pub const EVENT_LOBBY_SLOTS: &str = "riftkit://lobby-slots";

/// 选人阶段阵容探测间隔：队友换英雄不会改变 gameflow 阶段，
/// 只能靠这条集中式轮询发现变化；3.5 秒足够快，也不至于把 LCU 刷爆。
const LOBBY_SCOUT_INTERVAL: Duration = Duration::from_millis(3500);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameStateSnapshot {
    /// 会话代次：客户端重启 / 换号 / 换区都会变。旧代次的异步结果一律丢弃。
    pub session_id: u64,
    /// 单调递增的状态版本号，用于解决「订阅前拿到旧快照」的竞争。
    pub version: u64,
    pub status: ClientStatusSnapshot,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Lobby {
    slots: Vec<serde_json::Value>,
    session_id: Option<String>,
    version: u64,
}

/// 同一会话内的席位快照按 slotId 增量合并；换会话（含清空信号）时整表替换。
fn merge_lobby_slots(
    old_slots: &[serde_json::Value],
    old_session: &Option<String>,
    incoming: Vec<serde_json::Value>,
    incoming_session: &Option<String>,
) -> Vec<serde_json::Value> {
    if incoming.is_empty()
        || incoming_session.is_none()
        || old_session != incoming_session
        || old_slots.is_empty()
    {
        return incoming;
    }
    let key_of = |v: &serde_json::Value| {
        v.get("slotId")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string()
    };
    let mut order: Vec<String> = Vec::with_capacity(old_slots.len() + incoming.len());
    let mut map: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::with_capacity(old_slots.len() + incoming.len());
    for old in old_slots {
        let k = key_of(old);
        if k.is_empty() {
            continue;
        }
        if !map.contains_key(&k) {
            order.push(k.clone());
        }
        map.insert(k, old.clone());
    }
    for new in &incoming {
        let k = key_of(new);
        if k.is_empty() {
            continue;
        }
        if !map.contains_key(&k) {
            order.push(k.clone());
        }
        map.insert(k, new.clone());
    }
    let mut merged: Vec<serde_json::Value> =
        order.into_iter().filter_map(|k| map.remove(&k)).collect();
    crate::game::LcuService::sort_scout_slots(&mut merged);
    merged
}

pub struct GameStateService {
    lcu: Arc<LcuService>,
    /// 用户自定义客户端路径（设置里配置，持久化在前端配置里）
    custom_path: RwLock<Option<String>>,
    snapshot: RwLock<GameStateSnapshot>,
    version: AtomicU64,
    /// 串行化探测（保证同一时刻只有一次 IO）
    probing: AsyncMutex<()>,
    /// 单飞：每个调用者进门先取一个序号，探测开始时记下已覆盖到的序号，
    /// 之后进来的调用者若发现「已有探测覆盖到我的序号」，直接复用结果，不再排队重跑。
    request_seq: AtomicU64,
    covered_seq: AtomicU64,
    last_probe_at: RwLock<Option<Instant>>,
    /// 用户点「重新探测」时 bypass 最小间隔
    force_next: AtomicBool,
    /// 双方阵容快照：主窗口与悬浮窗都从这里取，避免各自查一遍
    lobby: RwLock<Lobby>,
    started: AtomicBool,
    /// 退出流程会先置位：后台循环在下一轮醒来时干净退出，而不是被强杀
    stopped: AtomicBool,
    /// 供宿主协议等模块订阅状态变化（与 WebView 事件同一份数据）
    broadcaster: std::sync::OnceLock<tokio::sync::broadcast::Sender<GameStateSnapshot>>,
}

fn initial_snapshot() -> GameStateSnapshot {
    GameStateSnapshot {
        session_id: 0,
        version: 0,
        status: ClientStatusSnapshot {
            phase: ClientPhase::Stopped,
            runtime_source: "riftkit-state-service".into(),
            install_path: None,
            wegame_detected: false,
            summoner_name: None,
            summoner_tag: None,
            puuid: None,
            region: "CN".into(),
            patch: String::new(),
            ranked_tier: None,
            ranked_lp: None,
            current_champion_id: None,
            current_queue_id: None,
            availability: None,
            need_admin: false,
            session_generation: 0,
            client_session_id: None,
            account_session_id: None,
            lobby_session_id: None,
            match_session_id: None,
            last_error: None,
            updated_at: crate::timefmt::now_rfc3339(),
        },
    }
}

/// 只比较「有意义的字段」来决定是否需要通知前端，避免 updated_at 导致每轮都推送。
fn fingerprint(status: &ClientStatusSnapshot) -> String {
    format!(
        "{}|{}|{}|{}|{:?}|{:?}|{:?}|{}|{}|{}|{}|{:?}|{}",
        status.phase as u8,
        status.session_generation,
        status.install_path.as_deref().unwrap_or(""),
        status.need_admin,
        status.summoner_name,
        status.summoner_tag,
        status.ranked_lp,
        status.ranked_tier.as_deref().unwrap_or(""),
        status.current_champion_id.unwrap_or(0),
        status.current_queue_id.unwrap_or(0),
        status.patch,
        status.availability,
        format!(
            "{}|{:?}",
            status.last_error.as_deref().unwrap_or(""),
            status.lobby_session_id
        ),
    )
}

/// 自适应轮询间隔：越活跃的阶段越快，静止时尽量安静。
fn poll_interval(status: &ClientStatusSnapshot) -> Duration {
    let ms = match status.phase {
        ClientPhase::ChampSelect => 220,
        ClientPhase::ReadyCheck | ClientPhase::Matchmaking => 900,
        ClientPhase::Lobby => 1500,
        ClientPhase::Loading | ClientPhase::InGame => 5000,
        ClientPhase::PostGame | ClientPhase::Reconnecting => 2000,
        ClientPhase::Login | ClientPhase::Launching => 2000,
        ClientPhase::Stopped | ClientPhase::NotInstalled => 3000,
    };
    Duration::from_millis(ms)
}

impl GameStateService {
    pub fn new(lcu: Arc<LcuService>) -> Arc<Self> {
        Arc::new(Self {
            lcu,
            custom_path: RwLock::new(None),
            snapshot: RwLock::new(initial_snapshot()),
            version: AtomicU64::new(0),
            probing: AsyncMutex::new(()),
            request_seq: AtomicU64::new(0),
            covered_seq: AtomicU64::new(0),
            last_probe_at: RwLock::new(None),
            force_next: AtomicBool::new(false),
            lobby: RwLock::new(Lobby::default()),
            started: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            broadcaster: std::sync::OnceLock::new(),
        })
    }

    /// 接入广播通道：宿主协议用它把状态变化推给已订阅的宿主
    pub fn attach_broadcaster(&self, tx: tokio::sync::broadcast::Sender<GameStateSnapshot>) {
        let _ = self.broadcaster.set(tx);
    }

    fn publish(&self, snapshot: &GameStateSnapshot) {
        if let Some(tx) = self.broadcaster.get() {
            // 无订阅者时 send 会返回 Err，属于正常情况
            let _ = tx.send(snapshot.clone());
        }
    }

    pub fn set_custom_path(&self, path: Option<String>) {
        if let Ok(mut guard) = self.custom_path.write() {
            *guard = path.filter(|p| !p.trim().is_empty());
        }
    }

    pub(crate) fn custom_path(&self) -> Option<String> {
        self.custom_path.read().ok().and_then(|g| g.clone())
    }

    /// 读取内存快照，不做任何 IO。前端初始化与事件恢复都用它。
    pub fn snapshot(&self) -> GameStateSnapshot {
        self.snapshot
            .read()
            .map(|s| s.clone())
            .unwrap_or_else(|_| initial_snapshot())
    }

    /// 请求停止后台循环（退出流程第一步）
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// 强制下一次探测：用户主动刷新时不想被最小间隔挡住。
    pub fn request_force_refresh(&self) {
        self.force_next.store(true, Ordering::SeqCst);
    }

    /// 单飞刷新。
    ///
    /// 旧实现只用一把异步锁把并发调用「排队」，三个调用者会依次跑三次完全相同的
    /// 探测。现在改成请求合并：
    /// 1. 每个调用者进门先领一个递增序号；
    /// 2. 抢到锁的那位把「本次探测覆盖到的最新序号」记下来后再去做 IO；
    /// 3. 后续调用者拿到锁时，如果发现覆盖序号已经 >= 自己的序号，说明别人的探测
    ///    已经包含了我的请求，直接复用结果；
    /// 4. 另外若距上次探测不足 `PROBE_MIN_INTERVAL`，也直接复用，避免抖动式刷接口。
    pub async fn refresh_once(&self, app: Option<&AppHandle>) -> GameStateSnapshot {
        let my_seq = self.request_seq.fetch_add(1, Ordering::SeqCst) + 1;

        let force = self.force_next.swap(false, Ordering::SeqCst);
        if !force && self.probe_is_fresh() {
            return self.snapshot();
        }

        let _guard = self.probing.lock().await;

        // 等锁期间别人可能已经跑完一次，覆盖到了我的请求
        if !force && self.covered_seq.load(Ordering::SeqCst) >= my_seq {
            return self.snapshot();
        }
        if !force && self.probe_is_fresh() {
            return self.snapshot();
        }

        // 本次探测覆盖到「此刻为止所有已到达的请求」
        let covered = self.request_seq.load(Ordering::SeqCst);
        self.covered_seq.store(covered, Ordering::SeqCst);

        let path = self.custom_path();
        let mut status = self.lcu.probe_live_status(path.as_deref()).await;
        if let Ok(mut guard) = self.last_probe_at.write() {
            *guard = Some(Instant::now());
        }

        let previous = self.snapshot();
        // 选人刚切入时 /lol-champ-select/v1/session 可能短暂 404（No active delegate），
        // 这会让英雄 / 队列闪回空值，前端自动导入就错过触发窗口。同一场选人内沿用上一帧已读到的值。
        if status.phase == ClientPhase::ChampSelect
            && previous.status.phase == ClientPhase::ChampSelect
        {
            if status.current_champion_id.is_none() {
                status.current_champion_id = previous.status.current_champion_id;
            }
            if status.current_queue_id.is_none() {
                status.current_queue_id = previous.status.current_queue_id;
            }
            if status.lobby_session_id.is_none() {
                status.lobby_session_id = previous.status.lobby_session_id.clone();
            }
        }
        let changed = fingerprint(&previous.status) != fingerprint(&status);
        if !changed {
            // 状态没变：只更新内存里的 updated_at，不递增版本、不广播，避免无意义渲染
            if let Ok(mut guard) = self.snapshot.write() {
                guard.status.updated_at = status.updated_at.clone();
            }
            return self.snapshot();
        }

        let version = self.version.fetch_add(1, Ordering::SeqCst) + 1;
        let next = GameStateSnapshot {
            session_id: status.session_generation,
            version,
            status,
        };
        if let Ok(mut guard) = self.snapshot.write() {
            *guard = next.clone();
        }
        if let Some(app) = app {
            let _ = app.emit(EVENT_GAME_STATE, next.clone());
        }
        // 同一份快照同时推给宿主订阅者，避免宿主另开一条探测链路
        self.publish(&next);
        next
    }

    /// 当前缓存的双方阵容（不触发 IO）
    pub fn lobby_payload(&self) -> serde_json::Value {
        self.lobby
            .read()
            .map(|g| serde_json::json!(&*g))
            .unwrap_or_default()
    }

    pub fn lobby_session_id(&self) -> Option<String> {
        self.lobby.read().ok().and_then(|g| g.session_id.clone())
    }

    fn update_lobby_slots(
        &self,
        slots: Vec<serde_json::Value>,
        session_id: Option<String>,
        app: &AppHandle,
    ) {
        let Ok(mut lobby) = self.lobby.write() else {
            return;
        };
        // 同一场选人/对局里，渐进回推的半成品席位只做增量合并：
        // 每轮侦查一开始只有最早查完的 1~2 个席位，直接整表覆盖会把已经上屏的其余席位抹掉，
        // 前端和 HUD 每轮都会「整片消失 → 一个个重新出现」，看起来就是持续闪烁。
        let merged = merge_lobby_slots(&lobby.slots, &lobby.session_id, slots, &session_id);
        if lobby.session_id == session_id && lobby.slots == merged {
            return;
        }
        lobby.version += 1;
        lobby.slots = merged;
        lobby.session_id = session_id;
        let payload = serde_json::json!(&*lobby);
        drop(lobby);
        let _ = app.emit(EVENT_LOBBY_SLOTS, payload);
    }

    fn probe_is_fresh(&self) -> bool {
        self.last_probe_at
            .read()
            .ok()
            .and_then(|g| *g)
            .map(|at| at.elapsed() < PROBE_MIN_INTERVAL)
            .unwrap_or(false)
    }

    /// 后台循环：自适应轮询 + 在就绪/选人阶段驱动自动化。
    /// 只会被启动一次（`started` 保证幂等）。
    pub fn spawn_loop(
        self: Arc<Self>,
        app: AppHandle,
        rules: Arc<tokio::sync::RwLock<AutomationRulesConfig>>,
        broadcast: Arc<tokio::sync::RwLock<(String, crate::features::AutoBroadcastDoc)>>,
    ) {
        if self.started.swap(true, Ordering::SeqCst) {
            return;
        }
        tauri::async_runtime::spawn(async move {
            let mut last_lobby_scout: Option<Instant> = None;
            let mut previous = None;
            let mut pending = None;
            let mut roster = Vec::new();
            // 换局后旧的渐进推送立即作废，避免上一场的半成品席位覆盖新阵容
            let scout_token = Arc::new(std::sync::atomic::AtomicU64::new(0));
            loop {
                // 已请求退出：不再发起新的 LCU 请求
                if self.stopped.load(Ordering::SeqCst) {
                    break;
                }
                let snap = self.refresh_once(Some(&app)).await;
                let phase = snap.status.phase;
                let lobby_id = snap.status.lobby_session_id.clone();
                let context = (phase, snap.session_id, lobby_id.clone());
                let playing = matches!(
                    phase,
                    ClientPhase::Loading | ClientPhase::InGame | ClientPhase::Reconnecting
                );
                if previous.as_ref() != Some(&context) {
                    pending = None;
                    last_lobby_scout = None;
                    scout_token.fetch_add(1, Ordering::SeqCst);
                    let changed = previous.as_ref().is_some_and(
                        |(_, generation, id): &(ClientPhase, u64, Option<String>)| {
                            *generation != snap.session_id
                                || (id.is_some() && lobby_id.is_some() && *id != lobby_id)
                        },
                    );
                    if changed
                        || phase == ClientPhase::ChampSelect
                        || (!playing && phase != ClientPhase::PostGame)
                    {
                        roster.clear();
                        self.update_lobby_slots(Vec::new(), None, &app);
                        *broadcast.write().await = Default::default();
                    }
                    previous = Some(context);
                }

                if phase != ClientPhase::ReadyCheck {
                    features::reset_ready_check_state();
                }

                let cfg = rules.read().await.clone();
                if !cfg.auto_requeue || phase == ClientPhase::Matchmaking {
                    features::clear_requeue_pending();
                }
                if matches!(
                    phase,
                    ClientPhase::Lobby
                        | ClientPhase::ReadyCheck
                        | ClientPhase::ChampSelect
                        | ClientPhase::PostGame
                ) && !snap.status.need_admin
                {
                    let need_lobby_pos =
                        phase == ClientPhase::Lobby && cfg.auto_set_lobby_positions;
                    let need_lobby_requeue = phase == ClientPhase::Lobby && cfg.auto_requeue;
                    let need_post_game_requeue = phase == ClientPhase::PostGame && cfg.auto_requeue;
                    if need_lobby_pos
                        || need_lobby_requeue
                        || need_post_game_requeue
                        || (!matches!(phase, ClientPhase::Lobby | ClientPhase::PostGame)
                            && (cfg.auto_accept
                                || cfg.any_pick_or_ban_enabled()
                                || cfg.aram_auto_grab
                                || cfg.auto_chat_enabled))
                    {
                        let path = self.custom_path();
                        let (cred_opt, _, _) = self
                            .lcu
                            .discover_credentials_with_diag(path.as_deref())
                            .await;
                        if let Some((_dir, cred)) = cred_opt {
                            match phase {
                                ClientPhase::Lobby => {
                                    if need_lobby_pos {
                                        features::sync_lobby_position_preference(
                                            &self.lcu,
                                            &cred,
                                            &cfg.preferred_lane,
                                            &cfg.secondary_lane,
                                        )
                                        .await;
                                    }
                                    if need_lobby_requeue {
                                        features::tick_lobby_requeue(&self.lcu, &cred).await;
                                    }
                                }
                                ClientPhase::PostGame if need_post_game_requeue => {
                                    features::tick_post_game_requeue(&self.lcu, &cred).await;
                                }
                                ClientPhase::ReadyCheck if cfg.auto_accept => {
                                    features::schedule_ready_check_accept(self.lcu.clone(), cred);
                                }
                                ClientPhase::ChampSelect => {
                                    let (report_id, mut report) = broadcast.read().await.clone();
                                    if Some(&report_id) != lobby_id.as_ref() {
                                        report = Default::default();
                                    }
                                    let live_slots = {
                                        match self.lobby.read() {
                                            Ok(guard)
                                                if guard.session_id == lobby_id
                                                    && !guard.slots.is_empty() =>
                                            {
                                                guard.slots.clone()
                                            }
                                            _ => Vec::new(),
                                        }
                                    };
                                    let _ = features::tick_champ_select_automation(
                                        &self.lcu,
                                        &cred,
                                        &cfg,
                                        &report,
                                        lobby_id.as_deref().unwrap_or(""),
                                        &live_slots,
                                        snap.status.current_queue_id,
                                    )
                                    .await;
                                }
                                _ => {}
                            }
                        }
                    }
                }

                // 战绩查询与选禁倒计时解耦。换局时丢弃旧接收端，迟到的结果不会串局。
                if phase == ClientPhase::ChampSelect || playing {
                    if let Some(rx) = pending.as_mut() {
                        match tokio::sync::oneshot::Receiver::<Vec<serde_json::Value>>::try_recv(rx)
                        {
                            Ok(slots) => {
                                if !slots.is_empty() {
                                    roster = slots;
                                    if phase != ClientPhase::InGame {
                                        self.update_lobby_slots(
                                            roster.clone(),
                                            lobby_id.clone(),
                                            &app,
                                        );
                                    }
                                }
                                pending = None;
                            }
                            Err(tokio::sync::oneshot::error::TryRecvError::Closed) => {
                                pending = None
                            }
                            Err(_) => {}
                        }
                    }
                    let interval =
                        if playing && !roster.is_empty() && !roster_has_unscouted_slots(&roster) {
                            Duration::from_secs(30)
                        } else {
                            LOBBY_SCOUT_INTERVAL
                        };
                    if pending.is_none() && last_lobby_scout.is_none_or(|t| t.elapsed() >= interval)
                    {
                        last_lobby_scout = Some(Instant::now());
                        let rank = rules.read().await.scout_rank_lookup;
                        let (tx, rx) = tokio::sync::oneshot::channel();
                        pending = Some(rx);
                        let svc = self.lcu.clone();
                        let path = self.custom_path();
                        let my_token = scout_token.fetch_add(1, Ordering::SeqCst) + 1;
                        let notify = {
                            let rt = Arc::clone(&self);
                            let app_cb = app.clone();
                            let lobby_cb = lobby_id.clone();
                            let token = Arc::clone(&scout_token);
                            Some(Arc::new(move |slots: Vec<serde_json::Value>| {
                                if slots.is_empty() || token.load(Ordering::SeqCst) != my_token {
                                    return;
                                }
                                rt.update_lobby_slots(slots, lobby_cb.clone(), &app_cb);
                            })
                                as Arc<dyn Fn(Vec<serde_json::Value>) + Send + Sync>)
                        };
                        tauri::async_runtime::spawn(async move {
                            let slots = svc
                                .fetch_live_lobby_scout(path.as_deref(), rank, notify)
                                .await;
                            let _ = tx.send(slots);
                        });
                    }
                    if phase == ClientPhase::InGame && !roster.is_empty() {
                        let mut slots = roster.clone();
                        self.lcu.attach_live_stats(&mut slots).await;
                        self.update_lobby_slots(slots, lobby_id.clone(), &app);
                    }
                }

                tokio::time::sleep(poll_interval(&snap.status)).await;
            }
        });
    }
}

fn roster_has_unscouted_slots(roster: &[serde_json::Value]) -> bool {
    roster.iter().any(|s| {
        s.get("isAnonymous")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || s.get("puuid")
                .and_then(|v| v.as_str())
                .is_none_or(|p| p.is_empty())
    })
}

#[cfg(test)]
mod lobby_merge_tests {
    use super::merge_lobby_slots;
    use serde_json::json;

    fn slot(team: &str, floor: i64, win: i64) -> serde_json::Value {
        json!({ "slotId": format!("{team}{floor}"), "team": team, "floorIndex": floor, "winRate": win })
    }

    #[test]
    fn partial_push_only_fills_instead_of_replacing_roster() {
        let full = vec![slot("blue", 1, 50), slot("blue", 2, 60), slot("red", 1, 40)];
        let session = Some("game-1".to_string());
        // 新一轮侦查最先只回来 1 个席位：已上屏的其它 2 个必须保留
        let merged = merge_lobby_slots(&full, &session, vec![slot("blue", 1, 55)], &session);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0]["winRate"], 55);
        assert_eq!(merged[1]["floorIndex"], 2);
        assert_eq!(merged[2]["team"], "red");
    }

    #[test]
    fn new_slot_is_appended_in_order_and_session_change_replaces_all() {
        let old = vec![slot("blue", 1, 50)];
        let session = Some("game-1".to_string());
        let merged = merge_lobby_slots(&old, &session, vec![slot("blue", 2, 60)], &session);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[1]["slotId"], "blue2");
        // 换局 / 清空时不允许把上一局席位混进来
        let next = merge_lobby_slots(
            &merged,
            &session,
            vec![slot("blue", 1, 10)],
            &Some("game-2".to_string()),
        );
        assert_eq!(next.len(), 1);
        assert!(merge_lobby_slots(&merged, &session, Vec::new(), &None).is_empty());
    }

    #[test]
    fn identical_partial_push_is_noop() {
        let full = vec![slot("blue", 1, 50), slot("blue", 2, 60)];
        let session = Some("game-1".to_string());
        let merged = merge_lobby_slots(&full, &session, vec![slot("blue", 1, 50)], &session);
        assert_eq!(merged, full);
    }
}
