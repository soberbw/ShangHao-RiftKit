//! 战绩条和卡片各占一个独立、穿透的小窗口。隐藏的 WebView 仅在点头像查看详情时显示。
use crate::{
    features::AutomationRulesConfig,
    game::{ClientPhase, LcuService},
    state::GameStateService,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::VecDeque;
use std::{cell::RefCell, sync::Mutex, time::Instant};
use std::{sync::Arc, time::Duration};
use tauri::{Emitter, Manager, WebviewWindow};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::{
    Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM},
    Graphics::Gdi::{
        ClientToScreen, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject,
        AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, DIB_RGB_COLORS,
    },
    UI::WindowsAndMessaging::*,
};

static ACTIVE: Mutex<Option<Frame>> = Mutex::new(None);
static CARDS_AT: Mutex<Option<Instant>> = Mutex::new(None);
thread_local! {static BADGES: RefCell<Vec<HWND>> = const { RefCell::new(Vec::new()) };}

// 详情由 SetWindowPos(SWP_SHOWWINDOW) 打开，Tao 的可见标志仍可能是 false。
// 同一 UI 线程直接收起 HWND，不依赖框架的窗口状态缓存。
fn hide_hwnd(hwnd: HWND) {
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
}

fn hide_history(win: &WebviewWindow) {
    if let Ok(hwnd) = win.hwnd() {
        hide_hwnd(hwnd);
    }
}

fn dismiss(app: &tauri::AppHandle) {
    let panel = app.get_webview_window("augment-overlay");
    let _ = app.run_on_main_thread(move || {
        clear_badges();
        if let Some(win) = panel {
            hide_history(&win);
        }
    });
}

fn clear_badges() {
    // 复用分层窗口池：清空只隐藏，避免每次更新/收起都 DestroyWindow 再重建造成主线程卡顿与闪烁
    BADGES.with(|windows| {
        for hwnd in windows.borrow().iter() {
            unsafe {
                let _ = ShowWindow(*hwnd, SW_HIDE);
            }
        }
    });
}

/// 延迟收起徽章的令牌：新内容重新上屏时递增它即可取消尚未执行的收起。
static BADGE_CLEAR_GEN: AtomicU64 = AtomicU64::new(0);

fn cancel_pending_clear() {
    BADGE_CLEAR_GEN.fetch_add(1, Ordering::SeqCst);
}

/// 延迟收起原生徽章：给前台切换 / 窗口尺寸瞬时抖动留缓冲，
/// 期间只要新内容重新上屏就会取消，不会出现「整片消失再弹出来」的闪烁。
fn schedule_clear_badges(app: &tauri::AppHandle, delay_ms: u64) {
    let gen = BADGE_CLEAR_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        if BADGE_CLEAR_GEN.load(Ordering::SeqCst) == gen {
            let _ = app.run_on_main_thread(clear_badges);
        }
    });
}

/// 延迟收起徽章并顺带隐藏战绩详情窗（帧真的离开时用）。
fn schedule_dismiss(app: &tauri::AppHandle, delay_ms: u64) {
    let gen = BADGE_CLEAR_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        if BADGE_CLEAR_GEN.load(Ordering::SeqCst) == gen {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                clear_badges();
                if let Some(win) = handle.get_webview_window("augment-overlay") {
                    hide_history(&win);
                }
            });
        }
    });
}

#[derive(Clone, PartialEq, serde::Serialize)]
pub struct Frame {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    team: bool,
    scan: bool,
    draft: bool,
    /// 局内 Tab 附着条：进入 InGame 即为 true（是否显示由玩家是否按住计分板键决定）
    tab: bool,
    /// 客户端匹配大厅：玩家卡牌（头像/称号/徽章）下方叠加大厅战绩卡
    lobby_card: bool,
    champion: Option<i64>,
    generation: u64,
    epoch: u64,
    lobby: Option<String>,
    match_id: Option<String>,
}

// ---- 低级键盘钩子：游戏以管理员运行时，普通权限进程的 GetAsyncKeyState 读不到它的按键（UIPI 拦截） ----
// 低级钩子由 win32k 直接投递到钩子线程消息队列，不受目标窗口完整性级别影响，所以用它判断计分板键是否按住。
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};

static HOOK_VK: AtomicI32 = AtomicI32::new(0x09);
static HOOK_TAB_DOWN: AtomicBool = AtomicBool::new(false);
static HOOK_STARTED: AtomicBool = AtomicBool::new(false);
/// F8：呼出/收起「出装跟随」浮窗（边沿触发，消费一次置回 false）
static HOOK_BUILD_TOGGLE: AtomicBool = AtomicBool::new(false);
static HOOK_F8_DOWN: AtomicBool = AtomicBool::new(false);
/// 商店开关（evtOpenShop，默认 P）：按下沿触发，用来让出装面板跟着商店一起出现/收起
static HOOK_SHOP_VK: AtomicI32 = AtomicI32::new(0x50);
static HOOK_SHOP_TOGGLE: AtomicBool = AtomicBool::new(false);
static HOOK_SHOP_DOWN: AtomicBool = AtomicBool::new(false);
/// Esc：商店被 Esc 关掉时同步收起出装面板
static HOOK_BUILD_CLOSE: AtomicBool = AtomicBool::new(false);
static HOOK_ESC_DOWN: AtomicBool = AtomicBool::new(false);
/// 回城键：按下沿（消费一次置回 false），用来在回城引导完成后自动弹出出装跟随
static HOOK_RECALL_PRESS: AtomicBool = AtomicBool::new(false);
static HOOK_RECALL_DOWN: AtomicBool = AtomicBool::new(false);
/// 当前对局窗口句柄（由主循环在确认进入局内后写入；0 表示当前不在对局）
static GAME_HWND: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
/// 战况分析长框（按住 Tab 时与名字线注释同屏出现）当前是否可见；前端轮询用，避免隐藏 WebView 漏事件后停在白屏
static TACTICS_VISIBLE: AtomicBool = AtomicBool::new(false);
/// 出装跟随浮窗是否可见；前端轮询用，避免隐藏 WebView 漏事件后停在「同步中」
static BUILD_VISIBLE: AtomicBool = AtomicBool::new(false);
/// 泉水提示是否该显示（复活/回城后在泉水待满 5 秒且未移动离开时置位）
static BUILD_FOUNTAIN_HINT: AtomicBool = AtomicBool::new(false);
/// 当前玩家是否阵亡（由主循环轮询 live client 数据写入；出装跟随在阵亡期间自动显示）
static LIVE_SELF_DEAD: AtomicBool = AtomicBool::new(false);
/// 当前模式能不能回城（大乱斗/海斗/斗魂没有回城，按回城键不该触发出装面板）
static LIVE_CAN_RECALL: AtomicBool = AtomicBool::new(true);
/// 是否已经真正进入游戏地图（live client 的 allgamedata 成功返回过）；加载页阶段为 false
static LIVE_GAME_READY: AtomicBool = AtomicBool::new(false);
/// 回城按键（默认 B，读自游戏 PersistedSettings 的 evtUseItem7）
static HOOK_RECALL_VK: AtomicI32 = AtomicI32::new(0x42);

/// 供前端轮询：详细战况框当前是否应显示（只读原子量，不碰窗口）
pub fn tactics_visible() -> bool {
    TACTICS_VISIBLE.load(Ordering::Relaxed)
}

/// 供前端轮询：出装跟随浮窗当前是否可见
pub fn build_visible() -> bool {
    BUILD_VISIBLE.load(Ordering::Relaxed)
}

/// 供前端轮询：泉水停留提醒是否该显示
pub fn build_fountain_hint() -> bool {
    BUILD_FOUNTAIN_HINT.load(Ordering::Relaxed)
}

/// 在泉水里待满 5 秒才提醒离开：面板可见、当前存活，且从复活/回城落点起已过阈值
fn fountain_hint_due(present: bool, dead: bool, since: Option<Instant>, now: Instant) -> bool {
    present
        && !dead
        && since.is_some_and(|t| now.saturating_duration_since(t) >= FOUNTAIN_HINT_AFTER)
}

const FOUNTAIN_HINT_AFTER: Duration = Duration::from_secs(5);

// ---------------------------------------------------------------------------
// 敌方召唤师技能计时（放在 Tab 战况面板里）+ 「快好了」单行提醒
// ---------------------------------------------------------------------------

/// 剩余时间 ≤ 5 秒时提醒一次（与前端 SPELL_WARN_MS 保持一致）
const SPELL_WARN_MS: u64 = 5_000;
/// 单行提醒在屏幕上停留的时长
const SPELL_ALERT_SHOW_MS: u64 = 2_700;

#[derive(Clone)]
struct SpellTimer {
    key: String,
    champion: String,
    spell_id: u32,
    spell_name: String,
    ends_at: Instant,
    warned: bool,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellTimerStatus {
    key: String,
    remaining_ms: u64,
    warning: bool,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellAlert {
    champion: String,
    spell_name: String,
    spell_id: u32,
    seconds: u32,
}

static SPELL_TIMERS: Mutex<Vec<SpellTimer>> = Mutex::new(Vec::new());
static SPELL_ALERT_EPOCH: AtomicU64 = AtomicU64::new(0);
static SPELL_ALERT_RECT: Mutex<Option<[i32; 4]>> = Mutex::new(None);
static SPELL_ALERT_VISIBLE: AtomicBool = AtomicBool::new(false);
static LAST_SPELL_ALERT: Mutex<Option<(u64, SpellAlert)>> = Mutex::new(None);
/// 敌方技能计时总开关：false = 彻底关闭（不显示侧栏也不弹提醒）
static SPELL_TIMER_ENABLED: AtomicBool = AtomicBool::new(true);
/// 游戏提示总开关：false = 彻底关闭（不显示底部战况洞察条与左侧出装跟随浮窗）
static IN_GAME_TIPS_ENABLED: AtomicBool = AtomicBool::new(true);
/// 段位与档位显示开关：false = 按 Tab 不显示计分板段位与档位徽章
static TAB_BADGES_ENABLED: AtomicBool = AtomicBool::new(true);
/// 敌方技能计时显示模式：false = 直接浮现（默认，热键收起/展开），true = 跟随 Tab 显示
static SPELL_TIMER_TAB_MODE: AtomicBool = AtomicBool::new(false);
/// 阵亡刷抖音开关：true = 阵亡自动弹出抖音推荐流并播放，复活后自动关闭并切回游戏
static DEATH_DOUYIN_ENABLED: AtomicBool = AtomicBool::new(false);
/// 最近一次有效的游戏客户端窗口句柄（抖音在前台时也不会被清零，用于复活后切回游戏）
static LAST_GAME_HWND: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static DOUYIN_BROWSER_HWND: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static DOUYIN_TAB_OPEN: AtomicBool = AtomicBool::new(false);
static DOUYIN_PAUSED_BY_US: AtomicBool = AtomicBool::new(false);
static DOUYIN_MUTED_BY_US: AtomicBool = AtomicBool::new(false);
static DOUYIN_OPENED_IN_MATCH: AtomicBool = AtomicBool::new(false);
static DOUYIN_SUPPRESSED_THIS_MATCH: AtomicBool = AtomicBool::new(false);
static DOUYIN_OPEN_EPOCH: AtomicU64 = AtomicU64::new(0);
static DEATH_DOUYIN_QUEUE_OK: AtomicBool = AtomicBool::new(true);
static AUTO_REQUEUE_ENABLED: AtomicBool = AtomicBool::new(false);
static GAME_END_CLICKED: AtomicBool = AtomicBool::new(false);
static DEATH_DOUYIN_URL_OVERRIDE: Mutex<String> = Mutex::new(String::new());

pub fn set_auto_requeue(enabled: bool) {
    AUTO_REQUEUE_ENABLED.store(enabled, Ordering::Relaxed);
}

fn has_game_end_event(data: &serde_json::Value) -> bool {
    data.pointer("/events/Events")
        .and_then(|v| v.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|e| e.get("EventName").and_then(|n| n.as_str()) == Some("GameEnd"))
        })
}

fn click_game_continue_button(raw_hwnd: usize) {
    if raw_hwnd == 0 {
        return;
    }
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetForegroundWindow, GetWindowRect, IsWindow,
    };
    let hwnd = HWND(raw_hwnd as *mut core::ffi::c_void);
    let (gx, gy, gw, gh) = unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        if GetForegroundWindow() != hwnd {
            focus_game_hwnd(raw_hwnd);
            std::thread::sleep(std::time::Duration::from_millis(120));
            if GetForegroundWindow() != hwnd {
                return;
            }
        }
        let mut crect = RECT::default();
        let mut top_left = POINT { x: 0, y: 0 };
        if GetClientRect(hwnd, &mut crect).is_ok()
            && ClientToScreen(hwnd, &mut top_left).as_bool()
            && (crect.right - crect.left) >= 400
            && (crect.bottom - crect.top) >= 300
        {
            (
                top_left.x,
                top_left.y,
                crect.right - crect.left,
                crect.bottom - crect.top,
            )
        } else {
            let mut wrect = RECT::default();
            if GetWindowRect(hwnd, &mut wrect).is_err() {
                return;
            }
            (
                wrect.left,
                wrect.top,
                (wrect.right - wrect.left).max(1),
                (wrect.bottom - wrect.top).max(1),
            )
        }
    };
    let rx = gx + ((gw as f64) * 0.36).round() as i32;
    let ry = gy + ((gh as f64) * 0.46).round() as i32;
    let rw = ((gw as f64) * 0.28).round() as i32;
    let rh = ((gh as f64) * 0.22).round() as i32;
    for attempt in 0..4 {
        if unsafe { !IsWindow(Some(hwnd)).as_bool() || GetForegroundWindow() != hwnd } {
            return;
        }
        let cap = crate::ocr::capture_and_recognize(rx, ry, rw, rh, None);
        if cap.available {
            if let Some(hit) = cap.lines.iter().find(|l| l.text.trim().contains("继续")) {
                let cx = rx + (hit.center_x * rw as f64).round() as i32;
                let cy = ry + (hit.center_y * rh as f64).round() as i32;
                click_screen_point(cx, cy);
                crate::game_ui::diag(
                    "requeue",
                    &format!("clicked game end continue via ocr=({cx}, {cy}) attempt={attempt}"),
                );
                return;
            }
        } else {
            break;
        }
        if attempt < 3 {
            std::thread::sleep(std::time::Duration::from_millis(600));
        }
    }
    let cx = gx + gw / 2;
    let cy = gy + ((gh as f64) * 0.562).round() as i32;
    click_screen_point(cx, cy);
    crate::game_ui::diag(
        "requeue",
        &format!("clicked game end continue fallback=({cx}, {cy})"),
    );
}

fn death_douyin_allowed_in_queue(queue_id: Option<i64>) -> bool {
    // 仅在非排位模式下触发；单双排 (420) 与灵活组排 (440) 绝不触发
    !matches!(queue_id, Some(420 | 440))
}
static DEATH_DOUYIN_STATE: Mutex<DeathDouyinState> = Mutex::new(DeathDouyinState {
    prev_dead: false,
    shown: false,
});

#[derive(Clone, Copy)]
struct DeathDouyinState {
    prev_dead: bool,
    shown: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum DeathDouyinAction {
    None,
    Open,
    Close { restore_game: bool },
}

fn decide_death_douyin(
    state: &mut DeathDouyinState,
    enabled: bool,
    in_game: bool,
    dead: bool,
) -> DeathDouyinAction {
    if !enabled || !in_game {
        let was_shown = state.shown;
        state.prev_dead = false;
        state.shown = false;
        return if was_shown {
            DeathDouyinAction::Close {
                restore_game: false,
            }
        } else {
            DeathDouyinAction::None
        };
    }
    if dead {
        if !state.prev_dead {
            state.prev_dead = true;
            state.shown = true;
            return DeathDouyinAction::Open;
        }
        return DeathDouyinAction::None;
    }
    let was_shown = state.shown;
    state.prev_dead = false;
    state.shown = false;
    if was_shown {
        DeathDouyinAction::Close { restore_game: true }
    } else {
        DeathDouyinAction::None
    }
}

const DEATH_DOUYIN_URL: &str = "https://www.douyin.com/";

fn focus_game_hwnd(raw: usize) {
    if raw == 0 {
        return;
    }
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic, IsWindow,
        SetForegroundWindow, ShowWindow, SW_RESTORE,
    };
    let hwnd = HWND(raw as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        let fg = GetForegroundWindow();
        let fg_tid = if !fg.0.is_null() {
            GetWindowThreadProcessId(fg, None)
        } else {
            0
        };
        let cur_tid = windows_sys::Win32::System::Threading::GetCurrentThreadId();
        let attached = fg_tid != 0
            && fg_tid != cur_tid
            && windows_sys::Win32::System::Threading::AttachThreadInput(cur_tid, fg_tid, 1) != 0;
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
        if attached {
            let _ = windows_sys::Win32::System::Threading::AttachThreadInput(cur_tid, fg_tid, 0);
        }
    }
}

fn foreground_is_douyin_tab(game_hwnd: usize) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW};
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() || (game_hwnd != 0 && fg.0 as usize == game_hwnd) {
            return false;
        }
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(fg, &mut buf);
        if len <= 0 {
            return false;
        }
        let title = String::from_utf16_lossy(&buf[..len as usize]).to_lowercase();
        title.contains("抖音")
            || title.contains("douyin")
            || title.contains("哔哩哔哩")
            || title.contains("bilibili")
            || title.contains("快手")
            || title.contains("kuaishou")
            || title.contains("小红书")
            || title.contains("xiaohongshu")
    }
}

fn send_vk_key(vk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };
    let key = |vk: VIRTUAL_KEY, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let inputs = [key(vk, Default::default()), key(vk, KEYEVENTF_KEYUP)];
    unsafe {
        let _ = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
}

fn send_space_key() {
    send_vk_key(windows::Win32::UI::Input::KeyboardAndMouse::VK_SPACE);
}

fn send_escape_key() {
    send_vk_key(windows::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE);
}

fn current_death_douyin_url() -> String {
    if let Ok(guard) = DEATH_DOUYIN_URL_OVERRIDE.lock() {
        let trimmed = guard.trim();
        if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
            return trimmed.to_string();
        }
    }
    DEATH_DOUYIN_URL.to_string()
}

fn resize_douyin_browser_window(raw: usize) {
    if raw == 0 {
        return;
    }
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        IsIconic, IsWindow, IsZoomed, SetWindowPos, ShowWindow, SystemParametersInfoW, HWND_TOP,
        SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOZORDER, SW_RESTORE,
    };
    let hwnd = HWND(raw as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        if IsZoomed(hwnd).as_bool() {
            return;
        }
        let mut wa = RECT::default();
        if SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut wa as *mut RECT as *mut _),
            Default::default(),
        )
        .is_err()
        {
            return;
        }
        let wa_w = (wa.right - wa.left).max(800);
        let wa_h = (wa.bottom - wa.top).max(600);
        let w = ((wa_w as f64) * 0.62).round() as i32;
        let h = ((wa_h as f64) * 0.96).round() as i32;
        let x = wa.left + (wa_w - w) / 2;
        let y = wa.top + (wa_h - h) / 2;
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOP),
            x,
            y,
            w,
            h,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
}

fn window_pid(raw: usize) -> u32 {
    if raw == 0 {
        return 0;
    }
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(HWND(raw as *mut core::ffi::c_void), Some(&mut pid));
    }
    pid
}

fn click_screen_point(cx: i32, cy: i32) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::SetCursorPos;
    unsafe {
        let _ = SetCursorPos(cx, cy);
    }
    std::thread::sleep(std::time::Duration::from_millis(40));
    let mouse = |flags| INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        let down = [mouse(MOUSEEVENTF_LEFTDOWN)];
        let _ = SendInput(&down, std::mem::size_of::<INPUT>() as i32);
    }
    std::thread::sleep(std::time::Duration::from_millis(40));
    unsafe {
        let up = [mouse(MOUSEEVENTF_LEFTUP)];
        let _ = SendInput(&up, std::mem::size_of::<INPUT>() as i32);
    }
}

fn ensure_douyin_recommend_tab(browser_hwnd: usize, epoch: u64, initial_delay_ms: u64) {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, GetWindowTextW,
    };
    if initial_delay_ms > 0 {
        std::thread::sleep(std::time::Duration::from_millis(initial_delay_ms));
    }
    let mut last_title = String::new();
    let mut ocr_attempts = 0u32;
    let mut clicked_count = 0u32;
    // 最长等待约 18 秒，兼容部分用户网络较慢、首次白屏加载数秒后才跳到「抖音精选」的情况；
    // 未出现「精选」前仅读取窗口标题，几乎零开销，且玩家一旦复活或关闭功能会立即退出
    for _ in 0..40 {
        if DOUYIN_OPEN_EPOCH.load(Ordering::Relaxed) != epoch
            || !DEATH_DOUYIN_ENABLED.load(Ordering::Relaxed)
            || !LIVE_SELF_DEAD.load(Ordering::Relaxed)
        {
            return;
        }
        let fg = unsafe { GetForegroundWindow().0 as usize };
        if fg != browser_hwnd {
            std::thread::sleep(std::time::Duration::from_millis(450));
            continue;
        }
        let mut buf = [0u16; 256];
        let len = unsafe { GetWindowTextW(HWND(browser_hwnd as *mut core::ffi::c_void), &mut buf) };
        if len <= 0 {
            std::thread::sleep(std::time::Duration::from_millis(450));
            continue;
        }
        let title = String::from_utf16_lossy(&buf[..len as usize]);
        if title != last_title {
            crate::game_ui::diag("douyin", &format!("title={title}"));
            last_title = title.clone();
        }
        let is_jingxuan = title.contains("精选") || title.contains("jingxuan");
        if !is_jingxuan {
            // 已经点过「推荐」且标题不再是「精选」，说明已成功切到推荐页；
            // 初次打开时 douyin.com 会短暂显示「抖音-记录美好生活」再重定向到「抖音精选」，所以未点过前不要提前退出
            if clicked_count > 0 && title.contains("记录美好生活") {
                crate::game_ui::diag("douyin", "confirmed switched to recommend");
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(450));
            continue;
        }
        ocr_attempts += 1;
        if ocr_attempts > 12 || clicked_count >= 3 {
            return;
        }
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(HWND(browser_hwnd as *mut core::ffi::c_void), &mut rect) }
            .is_err()
        {
            return;
        }
        let w = (rect.right - rect.left).max(400);
        let h = (rect.bottom - rect.top).max(400);
        let rx = rect.left;
        let ry = rect.top + ((h as f64) * 0.06).round() as i32;
        let rw = ((w as f64) * 0.35).round() as i32;
        let rh = ((h as f64) * 0.35).round() as i32;
        let cap = crate::ocr::capture_and_recognize(rx, ry, rw, rh, None);
        if !cap.available {
            return;
        }
        if let Some(hit) = cap.lines.iter().find(|l| {
            let t = l.text.trim();
            t == "推荐" || (t.contains("推荐") && !t.contains("精选"))
        }) {
            let cx = rx + (hit.center_x * rw as f64).round() as i32;
            let cy = ry + (hit.center_y * rh as f64).round() as i32;
            click_screen_point(cx, cy);
            clicked_count += 1;
            crate::game_ui::diag(
                "douyin",
                &format!("auto-clicked 推荐 tab #{clicked_count} at ({cx}, {cy})"),
            );
            std::thread::sleep(std::time::Duration::from_millis(700));
            continue;
        }
        let lines: Vec<&str> = cap.lines.iter().map(|l| l.text.trim()).collect();
        crate::game_ui::diag(
            "douyin",
            &format!("jingxuan ocr missed 推荐 lines={lines:?}"),
        );
        std::thread::sleep(std::time::Duration::from_millis(450));
    }
}

#[cfg(windows)]
fn browser_audio_playing(hwnd: usize) -> Option<bool> {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, Endpoints::IAudioMeterInformation, IAudioSessionControl2,
        IAudioSessionManager2, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    let target_exe = window_exe_name(hwnd)?;
    let target_pid = window_pid(hwnd);

    let sample = || -> Option<bool> {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let need_uninit = hr.is_ok();
            let result = (|| -> Option<bool> {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
                let device = enumerator
                    .GetDefaultAudioEndpoint(eRender, eMultimedia)
                    .ok()?;
                let mgr: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).ok()?;
                let list = mgr.GetSessionEnumerator().ok()?;
                let count = list.GetCount().ok()?;
                let mut found_unmuted = false;
                for i in 0..count {
                    let Ok(ctrl) = list.GetSession(i) else {
                        continue;
                    };
                    let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                        continue;
                    };
                    let Ok(spid) = ctrl2.GetProcessId() else {
                        continue;
                    };
                    if spid == 0 {
                        continue;
                    }
                    let matched = spid == target_pid
                        || process_exe_name_by_pid(spid).as_deref() == Some(target_exe.as_str());
                    if !matched {
                        continue;
                    }
                    let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() else {
                        continue;
                    };
                    if vol.GetMute().ok().is_some_and(|m| m.as_bool()) {
                        continue;
                    }
                    if vol.GetMasterVolume().ok().unwrap_or(0.0) <= 0.01 {
                        continue;
                    }
                    found_unmuted = true;
                    if let Ok(meter) = ctrl.cast::<IAudioMeterInformation>() {
                        if meter.GetPeakValue().ok().unwrap_or(0.0) > 0.001 {
                            return Some(true);
                        }
                    }
                }
                if found_unmuted {
                    Some(false)
                } else {
                    None
                }
            })();
            if need_uninit {
                CoUninitialize();
            }
            result
        }
    };

    match sample() {
        Some(true) => Some(true),
        Some(false) => {
            std::thread::sleep(std::time::Duration::from_millis(160));
            sample()
        }
        None => None,
    }
}

#[cfg(windows)]
fn set_browser_audio_mute(hwnd: usize, mute: bool) {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    let Some(target_exe) = window_exe_name(hwnd) else {
        return;
    };
    let target_pid = window_pid(hwnd);
    unsafe {
        let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        let need_uninit = hr.is_ok();
        let _ = (|| -> Option<()> {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
                .ok()?;
            let mgr: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).ok()?;
            let list = mgr.GetSessionEnumerator().ok()?;
            let count = list.GetCount().ok()?;
            for i in 0..count {
                let Ok(ctrl) = list.GetSession(i) else {
                    continue;
                };
                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let Ok(spid) = ctrl2.GetProcessId() else {
                    continue;
                };
                if spid == 0 {
                    continue;
                }
                let matched = spid == target_pid
                    || process_exe_name_by_pid(spid).as_deref() == Some(target_exe.as_str());
                if !matched {
                    continue;
                }
                if let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() {
                    let _ = vol.SetMute(mute, std::ptr::null());
                }
            }
            Some(())
        })();
        if need_uninit {
            CoUninitialize();
        }
    }
}

#[cfg(windows)]
fn process_exe_name_by_pid(pid: u32) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        path.rsplit(['\\', '/'])
            .next()
            .map(|s| s.to_ascii_lowercase())
    }
}

#[cfg(windows)]
fn window_exe_name(raw: usize) -> Option<String> {
    process_exe_name_by_pid(window_pid(raw))
}

fn is_visible_browser_window(raw: usize) -> bool {
    if raw == 0 {
        return false;
    }
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindowRect, GetWindowTextW, IsWindow, IsWindowVisible,
    };
    let hwnd = HWND(raw as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            return false;
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return false;
        }
        if (rect.right - rect.left) < 400 || (rect.bottom - rect.top) < 300 {
            return false;
        }
        let mut tbuf = [0u16; 256];
        let tlen = GetWindowTextW(hwnd, &mut tbuf);
        if tlen <= 0 {
            return false;
        }
        let title = String::from_utf16_lossy(&tbuf[..tlen as usize]);
        if title == "Program Manager" {
            return false;
        }
        let mut cbuf = [0u16; 128];
        let clen = GetClassNameW(hwnd, &mut cbuf);
        let cls = if clen > 0 {
            String::from_utf16_lossy(&cbuf[..clen as usize])
        } else {
            String::new()
        };
        if !(cls.starts_with("Chrome_WidgetWin")
            || cls == "MozillaWindowClass"
            || cls == "ApplicationFrameWindow")
        {
            return false;
        }
        // 只认真正的浏览器进程，防止把 Electron 客户端（如上号语音、微信等）误判成浏览器并调整尺寸
        #[cfg(windows)]
        {
            let Some(exe) = window_exe_name(raw) else {
                return false;
            };
            matches!(
                exe.as_str(),
                "chrome.exe"
                    | "msedge.exe"
                    | "firefox.exe"
                    | "brave.exe"
                    | "opera.exe"
                    | "vivaldi.exe"
                    | "browser.exe"
                    | "360se.exe"
                    | "360chrome.exe"
                    | "360chromex.exe"
                    | "qqbrowser.exe"
                    | "sogouexplorer.exe"
                    | "liebao.exe"
                    | "centbrowser.exe"
                    | "arc.exe"
            )
        }
        #[cfg(not(windows))]
        {
            let _ = title;
            false
        }
    }
}

#[cfg(windows)]
fn spawn_post_open_focus_guard(browser_hwnd: usize, game_hwnd: usize, epoch: u64) {
    if browser_hwnd == 0 || game_hwnd == 0 || browser_hwnd == game_hwnd {
        return;
    }
    std::thread::spawn(move || {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        // 刚弹出 1.5 秒内若因死亡惯性误点回游戏，自动拉回抖音一次；之后不再干预，方便主动切回看游戏
        std::thread::sleep(std::time::Duration::from_millis(250));
        for _ in 0..8 {
            if DOUYIN_OPEN_EPOCH.load(Ordering::Relaxed) != epoch
                || !DEATH_DOUYIN_ENABLED.load(Ordering::Relaxed)
                || !LIVE_SELF_DEAD.load(Ordering::Relaxed)
                || !is_visible_browser_window(browser_hwnd)
            {
                return;
            }
            let fg = unsafe { GetForegroundWindow().0 as usize };
            if fg == game_hwnd {
                focus_game_hwnd(browser_hwnd);
                crate::game_ui::diag("douyin", "post-open focus guard restored browser");
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(160));
        }
    });
}

#[cfg(windows)]
fn window_matches_target_site(raw: usize, target_url: &str) -> bool {
    if raw == 0 {
        return false;
    }
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowTextW;
    let mut buf = [0u16; 256];
    let len = unsafe { GetWindowTextW(HWND(raw as *mut core::ffi::c_void), &mut buf) };
    if len <= 0 {
        return false;
    }
    let title = String::from_utf16_lossy(&buf[..len as usize]).to_lowercase();
    let url = target_url.to_lowercase();
    if url.contains("douyin.com") {
        title.contains("抖音") || title.contains("douyin")
    } else if url.contains("bilibili.com") {
        title.contains("哔哩哔哩") || title.contains("bilibili")
    } else {
        false
    }
}

#[cfg(windows)]
fn find_existing_site_browser_window(target_url: &str) -> Option<usize> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::EnumWindows;
    struct Ctx {
        target_url: String,
        found: usize,
    }
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        let raw = hwnd.0 as usize;
        if is_visible_browser_window(raw) && window_matches_target_site(raw, &ctx.target_url) {
            ctx.found = raw;
            return BOOL(0);
        }
        BOOL(1)
    }
    let mut ctx = Ctx {
        target_url: target_url.to_string(),
        found: 0,
    };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    (ctx.found != 0).then_some(ctx.found)
}

fn open_death_douyin(_app: &tauri::AppHandle) {
    let epoch = DOUYIN_OPEN_EPOCH.fetch_add(1, Ordering::Relaxed) + 1;
    std::thread::spawn(move || {
        // 阵亡后固定等 1 秒准时切出网页，避免刚死瞬间误触或复活甲/假死状态
        std::thread::sleep(std::time::Duration::from_millis(1000));
        if DOUYIN_OPEN_EPOCH.load(Ordering::Relaxed) != epoch
            || !DEATH_DOUYIN_ENABLED.load(Ordering::Relaxed)
            || !DEATH_DOUYIN_QUEUE_OK.load(Ordering::Relaxed)
            || !LIVE_SELF_DEAD.load(Ordering::Relaxed)
            || !LIVE_GAME_READY.load(Ordering::Relaxed)
            || DOUYIN_SUPPRESSED_THIS_MATCH.load(Ordering::Relaxed)
        {
            return;
        }
        let target_url = current_death_douyin_url();
        let existing = DOUYIN_BROWSER_HWND.load(Ordering::Relaxed);
        let matched_open = {
            #[cfg(windows)]
            {
                find_existing_site_browser_window(&target_url)
            }
            #[cfg(not(windows))]
            {
                None
            }
        };
        let reuse_hwnd =
            if DOUYIN_TAB_OPEN.load(Ordering::Relaxed) && is_visible_browser_window(existing) {
                #[cfg(windows)]
                {
                    if window_matches_target_site(existing, &target_url) {
                        Some(existing)
                    } else {
                        matched_open.or(Some(existing))
                    }
                }
                #[cfg(not(windows))]
                {
                    Some(existing)
                }
            } else {
                matched_open
            };
        if let Some(reuse) = reuse_hwnd {
            DOUYIN_BROWSER_HWND.store(reuse, Ordering::Relaxed);
            DOUYIN_TAB_OPEN.store(true, Ordering::Relaxed);
            DOUYIN_OPENED_IN_MATCH.store(true, Ordering::Relaxed);
            let should_resume = DOUYIN_PAUSED_BY_US.swap(false, Ordering::Relaxed);
            #[cfg(windows)]
            if DOUYIN_MUTED_BY_US.swap(false, Ordering::Relaxed) {
                set_browser_audio_mute(reuse, false);
            }
            resize_douyin_browser_window(reuse);
            focus_game_hwnd(reuse);
            let mut resumed = false;
            #[cfg(windows)]
            {
                use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
                for _ in 0..15 {
                    std::thread::sleep(std::time::Duration::from_millis(40));
                    let fg = unsafe { GetForegroundWindow().0 as usize };
                    if fg == reuse {
                        std::thread::sleep(std::time::Duration::from_millis(60));
                        let audio = browser_audio_playing(reuse);
                        // 如果已经在播就不多按空格；如果已暂停（无论程序暂停还是用户手动暂停），就按空格开播
                        if audio != Some(true) && (should_resume || audio == Some(false)) {
                            send_space_key();
                            resumed = true;
                            std::thread::sleep(std::time::Duration::from_millis(180));
                            // 若按完空格仍无声（可能焦点卡在评论/搜索输入框或弹窗里），Esc 退掉焦点后再补按空格
                            if browser_audio_playing(reuse) == Some(false) {
                                send_escape_key();
                                std::thread::sleep(std::time::Duration::from_millis(70));
                                send_space_key();
                            }
                        }
                        break;
                    }
                }
            }
            crate::game_ui::diag(
                "douyin",
                &format!("reused browser hwnd={reuse} resumed={resumed}"),
            );
            #[cfg(windows)]
            spawn_post_open_focus_guard(reuse, LAST_GAME_HWND.load(Ordering::Relaxed), epoch);
            if target_url.contains("douyin.com") {
                ensure_douyin_recommend_tab(reuse, epoch, 150);
            }
            return;
        }
        if DOUYIN_OPENED_IN_MATCH.load(Ordering::Relaxed) {
            DOUYIN_SUPPRESSED_THIS_MATCH.store(true, Ordering::Relaxed);
            crate::game_ui::diag(
                "douyin",
                "suppressed for rest of match (browser closed by user)",
            );
            return;
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = std::process::Command::new("cmd")
                .creation_flags(CREATE_NO_WINDOW)
                .args(["/C", "start", "", &target_url])
                .spawn();
            DOUYIN_TAB_OPEN.store(true, Ordering::Relaxed);
            DOUYIN_OPENED_IN_MATCH.store(true, Ordering::Relaxed);
            DOUYIN_PAUSED_BY_US.store(false, Ordering::Relaxed);
            let game = LAST_GAME_HWND.load(Ordering::Relaxed);
            let self_pid = std::process::id();
            let mut found_browser = false;
            for _ in 0..50 {
                std::thread::sleep(std::time::Duration::from_millis(120));
                if DOUYIN_OPEN_EPOCH.load(Ordering::Relaxed) != epoch {
                    break;
                }
                let fg = unsafe { GetForegroundWindow().0 as usize };
                let fg_pid = window_pid(fg);
                if fg != 0
                    && fg != game
                    && fg_pid != 0
                    && fg_pid != self_pid
                    && is_visible_browser_window(fg)
                {
                    found_browser = true;
                    DOUYIN_BROWSER_HWND.store(fg, Ordering::Relaxed);
                    resize_douyin_browser_window(fg);
                    crate::game_ui::diag("douyin", &format!("opened browser hwnd={fg}"));
                    spawn_post_open_focus_guard(fg, game, epoch);
                    if target_url.contains("douyin.com") {
                        ensure_douyin_recommend_tab(fg, epoch, 1200);
                    }
                    break;
                }
            }
            if !found_browser && DOUYIN_OPEN_EPOCH.load(Ordering::Relaxed) == epoch {
                let fg = unsafe { GetForegroundWindow().0 as usize };
                crate::game_ui::diag("douyin", &format!("open browser timeout fg={fg}"));
            }
        }
    });
}

fn close_death_douyin(_app: &tauri::AppHandle, restore_game_hwnd: usize) {
    DOUYIN_OPEN_EPOCH.fetch_add(1, Ordering::Relaxed);
    std::thread::spawn(move || {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let fg_before = unsafe { GetForegroundWindow().0 as usize };
        let browser = DOUYIN_BROWSER_HWND.load(Ordering::Relaxed);
        let self_pid = std::process::id();
        let fg_pid = window_pid(fg_before);
        let is_browser = fg_before != 0
            && fg_before != restore_game_hwnd
            && fg_pid != self_pid
            && ((browser != 0 && fg_before == browser)
                || foreground_is_douyin_tab(restore_game_hwnd));
        if restore_game_hwnd == 0 {
            DOUYIN_OPENED_IN_MATCH.store(false, Ordering::Relaxed);
            DOUYIN_SUPPRESSED_THIS_MATCH.store(false, Ordering::Relaxed);
            #[cfg(windows)]
            if DOUYIN_MUTED_BY_US.swap(false, Ordering::Relaxed) && browser != 0 {
                set_browser_audio_mute(browser, false);
            }
        }
        // 复活时只暂停视频并切回游戏，不关闭标签页（方便待会继续看未看完的视频）
        if is_browser {
            let audio = {
                #[cfg(windows)]
                {
                    browser_audio_playing(fg_before)
                }
                #[cfg(not(windows))]
                {
                    None
                }
            };
            // 如果已经手动暂停（无声且未静音），就不再多按一次空格避免反而恢复播放；但仍记为待恢复，下次阵亡打开时自动开播
            if audio != Some(false) {
                send_space_key();
                std::thread::sleep(std::time::Duration::from_millis(180));
                // 若刷到直播间或焦点卡在弹幕/评论输入框里导致空格没停住声音，直接静音浏览器兜底，不吵到对局
                #[cfg(windows)]
                if audio == Some(true) && browser_audio_playing(fg_before) == Some(true) {
                    set_browser_audio_mute(fg_before, true);
                    DOUYIN_MUTED_BY_US.store(true, Ordering::Relaxed);
                    crate::game_ui::diag(
                        "douyin",
                        "muted browser fallback (live stream or input focus)",
                    );
                }
            }
            DOUYIN_PAUSED_BY_US.store(true, Ordering::Relaxed);
        }
        if restore_game_hwnd != 0 {
            focus_game_hwnd(restore_game_hwnd);
        }
        let fg_after = unsafe { GetForegroundWindow().0 as usize };
        crate::game_ui::diag(
            "douyin",
            &format!(
                "respawn paused={is_browser} fg_before={fg_before} fg_after={fg_after} game={restore_game_hwnd}"
            ),
        );
    });
}

fn sync_death_douyin(app: &tauri::AppHandle, in_game: bool, dead: bool) {
    let enabled = DEATH_DOUYIN_ENABLED.load(Ordering::Relaxed);
    let action = {
        let mut guard = DEATH_DOUYIN_STATE.lock().unwrap();
        decide_death_douyin(&mut guard, enabled, in_game, dead)
    };
    match action {
        DeathDouyinAction::None => {}
        DeathDouyinAction::Open => {
            crate::game_ui::diag("douyin", "self dead -> open death-douyin");
            open_death_douyin(app);
        }
        DeathDouyinAction::Close { restore_game } => {
            let hwnd = if restore_game {
                LAST_GAME_HWND.load(Ordering::Relaxed)
            } else {
                0
            };
            crate::game_ui::diag(
                "douyin",
                &format!("close death-douyin restore_game={restore_game} hwnd={hwnd}"),
            );
            close_death_douyin(app, hwnd);
        }
    }
}
/// 直接浮现模式下收起/展开计时栏的按键（默认 F7，避开游戏 F9 锁屏），以及给前端显示的键名
static USER_SPELL_VK: AtomicI32 = AtomicI32::new(0x76);
static SPELL_TIMER_KEY_LABEL: Mutex<String> = Mutex::new(String::new());
static SPELL_DOCK_VISIBLE: AtomicBool = AtomicBool::new(false);
/// 键盘钩子记录的计时栏开关按下状态（边沿触发）
static HOOK_SPELL_TOGGLE: AtomicBool = AtomicBool::new(false);
static HOOK_SPELL_DOWN: AtomicBool = AtomicBool::new(false);

/// 敌方技能计时侧栏的尺寸（逻辑像素）：窄竖条，停在小地图左侧，避开小地图/敌方头像。
const SPELL_DOCK_W: f64 = 162.0;
const SPELL_DOCK_H: f64 = 282.0;
/// 小地图在 1080p、MinimapScale=1.0 时的边长（约 264px），按游戏窗口高度和 MinimapScale 缩放。
const MINIMAP_BASE_PX: f64 = 264.0;
/// 「技能就绪」单行提醒窗口的尺寸（逻辑像素）：放在屏幕上方 60% 处，加宽加大更显眼。
const SPELL_ALERT_W: f64 = 440.0;
const SPELL_ALERT_H: f64 = 62.0;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellDockInfo {
    /// true = 跟随 Tab 显示；false = 直接浮现（按 key_label 收起/展开）
    tab_mode: bool,
    key_label: String,
}

/// 供计时栏前端轮询：当前显示模式 + 收起/展开按键名（显示在计时栏顶部）。
pub fn spell_dock_info() -> SpellDockInfo {
    let label = SPELL_TIMER_KEY_LABEL
        .lock()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    SpellDockInfo {
        tab_mode: SPELL_TIMER_TAB_MODE.load(Ordering::Relaxed),
        key_label: if label.is_empty() { "F7".into() } else { label },
    }
}

/// 在 Tab 面板点敌方技能图标：记录一个倒计时（同一 key 重置）。
pub fn start_spell_timer(key: &str, champion: &str, spell_id: u32, spell_name: &str, seconds: u32) {
    let key = key.trim();
    if key.is_empty() {
        return;
    }
    let seconds = seconds.clamp(1, 900);
    let ends_at = Instant::now() + Duration::from_secs(u64::from(seconds));
    let mut timers = SPELL_TIMERS.lock().unwrap();
    timers.retain(|t| t.key != key);
    timers.push(SpellTimer {
        key: key.to_string(),
        champion: champion.trim().to_string(),
        spell_id,
        spell_name: spell_name.trim().to_string(),
        ends_at,
        warned: false,
    });
}

/// 右键取消某个技能计时。
pub fn cancel_spell_timer(key: &str) {
    if let Ok(mut timers) = SPELL_TIMERS.lock() {
        timers.retain(|t| t.key != key);
    }
}

/// 离开对局 / 关闭快捷键时清空全部计时和待播提醒。
pub fn clear_spell_timers() {
    let had_timers = SPELL_TIMERS
        .lock()
        .map(|mut timers| {
            let had = !timers.is_empty();
            timers.clear();
            had
        })
        .unwrap_or(false);
    let had_alert = LAST_SPELL_ALERT
        .lock()
        .map(|mut last| last.take().is_some())
        .unwrap_or(false);
    if had_timers || had_alert || SPELL_ALERT_VISIBLE.load(Ordering::Relaxed) {
        // 让还没执行的前端 ready / 140ms 兜底显示失效
        SPELL_ALERT_EPOCH.fetch_add(1, Ordering::SeqCst);
    }
}

/// 供 Tab 面板轮询：当前还在倒计时的技能、剩余毫秒数与是否进入 5 秒提醒区。
pub fn spell_timers_state() -> Vec<SpellTimerStatus> {
    let now = Instant::now();
    let Ok(timers) = SPELL_TIMERS.lock() else {
        return Vec::new();
    };
    timers
        .iter()
        .filter_map(|t| {
            let remaining_ms = t.ends_at.saturating_duration_since(now).as_millis() as u64;
            (remaining_ms > 0).then(|| SpellTimerStatus {
                key: t.key.clone(),
                remaining_ms,
                warning: remaining_ms <= SPELL_WARN_MS,
            })
        })
        .collect()
}

/// 轮询计时器：清掉已结束的，把首次进入 ≤5 秒的塞进提醒队列（每个计时只提醒一次）。
fn collect_due_alerts(timers: &mut Vec<SpellTimer>, now: Instant, out: &mut VecDeque<SpellAlert>) {
    timers.retain(|t| t.ends_at > now);
    for t in timers.iter_mut() {
        if t.warned {
            continue;
        }
        let remain_ms = t.ends_at.duration_since(now).as_millis() as u64;
        if remain_ms <= SPELL_WARN_MS {
            t.warned = true;
            let seconds = remain_ms.div_ceil(1000).max(1) as u32;
            out.push_back(SpellAlert {
                champion: t.champion.clone(),
                spell_name: t.spell_name.clone(),
                spell_id: t.spell_id,
                seconds,
            });
        }
    }
}

/// 读取游戏内小地图缩放（`Game/Config/game.cfg` 的 `[HUD] MinimapScale`）；读不到按 1.0。
/// 小地图越大，计时栏越往左让位，避免不同玩家的小地图大小不同导致压图。
fn read_minimap_scale(install_path: Option<&str>) -> f64 {
    let Some(dir) = install_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return 1.0;
    };
    let root = std::path::Path::new(dir);
    let candidates = [
        root.join("Game").join("Config").join("game.cfg"),
        root.join("Config").join("game.cfg"),
    ];
    let Some(text) = candidates
        .into_iter()
        .find_map(|path| std::fs::read_to_string(path).ok())
    else {
        return 1.0;
    };
    let mut in_hud = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_hud = line.eq_ignore_ascii_case("[HUD]");
            continue;
        }
        if !in_hud {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            if key.trim().eq_ignore_ascii_case("MinimapScale") {
                if let Ok(v) = value.trim().parse::<f64>() {
                    if v.is_finite() {
                        return v.clamp(0.5, 2.5);
                    }
                }
            }
        }
    }
    1.0
}

/// 敌方技能计时侧栏的矩形：停在屏幕最右侧、小地图与敌方头像上方，
/// 按界面高度与 MinimapScale 自动避让，不挡 Tab 计分板、外侧徽章与小地图。
fn spell_dock_rect(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scale: f64,
    minimap_scale: f64,
) -> (i32, i32, i32, i32) {
    let dw = (SPELL_DOCK_W * scale).round() as i32;
    let dh = (SPELL_DOCK_H * scale).round() as i32;
    let gap = (12.0 * scale).round() as i32;
    let edge = (12.0 * scale).round() as i32;
    let ms = minimap_scale.clamp(0.5, 2.5);
    let minimap = (MINIMAP_BASE_PX * (h as f64 / 1080.0) * ms).round() as i32;
    let portraits = (64.0 * (h as f64 / 1080.0) * ms).round() as i32;
    let px = (x + w - edge - dw).max(x);
    let py =
        (y + h - edge - minimap - portraits - gap - dh).max(y + (h as f64 * 0.18).round() as i32);
    (px, py, dw, dh)
}

/// 敌方技能计时栏是否该显示：必须开启开关且真正进入游戏地图（拿到过 allgamedata）；
/// 按住 Tab 时必定出现（即使平时按热键收起了，按 Tab 也能顺便看一眼），松开恢复原状。
fn spell_dock_should_show(
    live_ready: bool,
    enabled: bool,
    tab_mode: bool,
    tab_held: bool,
    dock_on: bool,
) -> bool {
    enabled && live_ready && (tab_held || (!tab_mode && dock_on))
}

/// 右侧 60% 提醒矩形：屏幕上方偏上、水平 60% 处居中（比正中略偏右），醒目但不挡技能栏和小地图。
fn spell_alert_rect(x: i32, y: i32, w: i32, h: i32, scale: f64) -> (i32, i32, i32, i32) {
    let pw = (SPELL_ALERT_W * scale).round() as i32;
    let ph = (SPELL_ALERT_H * scale).round() as i32;
    let cx = x + (w as f64 * 0.60).round() as i32;
    let px = (cx - pw / 2).clamp(x, (x + w - pw).max(x));
    let py = (y + (h as f64 * 0.105).round() as i32).clamp(y, (y + h - ph).max(y));
    (px, py, pw, ph)
}

/// 定位并显示/隐藏敌方技能计时侧栏；显示时通知前端立刻刷新对局数据与计时状态。
fn place_spell_dock(app: &tauri::AppHandle, f: Option<&Frame>, visible: bool, minimap_scale: f64) {
    let app2 = app.clone();
    let rect = f.map(|fr| (fr.x, fr.y, fr.width, fr.height));
    let _ = app.run_on_main_thread(move || {
        let Some(win) = app2.get_webview_window("spell-dock") else {
            SPELL_DOCK_VISIBLE.store(false, Ordering::Relaxed);
            return;
        };
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        if !visible {
            SPELL_DOCK_VISIBLE.store(false, Ordering::Relaxed);
            hide_hwnd(hwnd);
            let _ = app2.emit_to(
                "spell-dock",
                "riftkit://spell-dock",
                serde_json::json!({ "visible": false }),
            );
            return;
        }
        let Some((x, y, w, h)) = rect else {
            return;
        };
        let scale = win.scale_factor().unwrap_or(1.0);
        let (px, py, pw, ph) = spell_dock_rect(x, y, w, h, scale, minimap_scale);
        SPELL_DOCK_VISIBLE.store(true, Ordering::Relaxed);
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                px,
                py,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
        let _ = app2.emit_to(
            "spell-dock",
            "riftkit://spell-dock",
            serde_json::json!({ "visible": true }),
        );
    });
}

/// 供提醒窗轮询兜底：最近一条提醒 + 序号（隐藏 WebView 漏事件时也能补上）。
pub fn latest_spell_alert() -> Option<(u64, SpellAlert)> {
    LAST_SPELL_ALERT.lock().ok()?.clone()
}

fn reveal_spell_alert_now(app: &tauri::AppHandle, epoch: u64) {
    if SPELL_ALERT_EPOCH.load(Ordering::SeqCst) != epoch {
        return;
    }
    let Some(rect) = *SPELL_ALERT_RECT.lock().unwrap() else {
        return;
    };
    let Some(win) = app.get_webview_window("spell-alert") else {
        return;
    };
    let Ok(hwnd) = win.hwnd() else {
        return;
    };
    let [px, py, pw, ph] = rect;
    SPELL_ALERT_VISIBLE.store(true, Ordering::Relaxed);
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            px,
            py,
            pw,
            ph,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

fn reveal_spell_alert(app: &tauri::AppHandle, epoch: u64) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || reveal_spell_alert_now(&app2, epoch));
}

/// 前端把提醒内容画好后回调：确认序号未过期再真正显示窗口。
pub fn spell_alert_ready(app: &tauri::AppHandle, epoch: u64) {
    reveal_spell_alert(app, epoch);
}

fn hide_spell_alert(app: &tauri::AppHandle) {
    if !SPELL_ALERT_VISIBLE.swap(false, Ordering::Relaxed) {
        return;
    }
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        SPELL_ALERT_VISIBLE.store(false, Ordering::Relaxed);
        if let Some(win) = app2.get_webview_window("spell-alert") {
            if let Ok(hwnd) = win.hwnd() {
                hide_hwnd(hwnd);
            }
        }
    });
}

fn show_spell_alert(app: &tauri::AppHandle, alert: SpellAlert) {
    let epoch = SPELL_ALERT_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(mut last) = LAST_SPELL_ALERT.lock() {
        *last = Some((epoch, alert.clone()));
    }
    let _ = app.emit_to(
        "spell-alert",
        "riftkit://spell-alert",
        serde_json::json!({
            "epoch": epoch,
            "champion": alert.champion,
            "spellName": alert.spell_name,
            "spellId": alert.spell_id,
            "seconds": alert.seconds,
        }),
    );
    // 隐藏 WebView 偶发漏事件时兜底显示；正常情况下前端 ready 回调会先把它亮出来
    let fallback = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(140)).await;
        if SPELL_ALERT_EPOCH.load(Ordering::SeqCst) == epoch {
            reveal_spell_alert(&fallback, epoch);
        }
    });
}

fn game_in_foreground() -> bool {
    let game = GAME_HWND.load(Ordering::Relaxed);
    game != 0 && unsafe { GetForegroundWindow().0 as usize == game }
}

// 用户在软件里配置的键位。总开关关掉后钩子直接放行，不读取任何状态。
static HOTKEYS_ENABLED: AtomicBool = AtomicBool::new(true);
/// 0 = 跟随游戏内计分板键（默认 Tab），>0 = 用户指定的 VK
static USER_SCOREBOARD_VK: AtomicI32 = AtomicI32::new(0);
static USER_BUILD_VK: AtomicI32 = AtomicI32::new(0x77);

/// 由前端设置页调用。只改原子状态，不注入按键、不改游戏配置。
pub fn set_hotkeys(
    enabled: bool,
    scoreboard_vk: i32,
    build_vk: i32,
    spell_timer_vk: i32,
    spell_timer_enabled: bool,
    in_game_tips_enabled: bool,
    tab_badges_enabled: bool,
    spell_timer_tab_mode: bool,
    death_douyin_enabled: bool,
    death_douyin_url: &str,
    spell_timer_key_label: &str,
) {
    HOTKEYS_ENABLED.store(enabled, Ordering::Relaxed);
    USER_SCOREBOARD_VK.store(scoreboard_vk.clamp(0, 255), Ordering::Relaxed);
    USER_BUILD_VK.store(build_vk.clamp(1, 255), Ordering::Relaxed);
    USER_SPELL_VK.store(spell_timer_vk.clamp(1, 255), Ordering::Relaxed);
    SPELL_TIMER_ENABLED.store(spell_timer_enabled, Ordering::Relaxed);
    IN_GAME_TIPS_ENABLED.store(in_game_tips_enabled, Ordering::Relaxed);
    TAB_BADGES_ENABLED.store(tab_badges_enabled, Ordering::Relaxed);
    SPELL_TIMER_TAB_MODE.store(spell_timer_tab_mode, Ordering::Relaxed);
    DEATH_DOUYIN_ENABLED.store(death_douyin_enabled, Ordering::Relaxed);
    if let Ok(mut url) = DEATH_DOUYIN_URL_OVERRIDE.lock() {
        let trimmed = death_douyin_url.trim();
        *url = if trimmed == "https://www.douyin.com/?recommend=1" {
            DEATH_DOUYIN_URL.to_string()
        } else {
            trimmed.to_string()
        };
    }
    if let Ok(mut label) = SPELL_TIMER_KEY_LABEL.lock() {
        *label = spell_timer_key_label.trim().chars().take(12).collect();
    }
    // 改键时清掉按住状态，避免上一次的按键残留到新键位上
    HOOK_TAB_DOWN.store(false, Ordering::Relaxed);
    HOOK_F8_DOWN.store(false, Ordering::Relaxed);
    HOOK_SHOP_DOWN.store(false, Ordering::Relaxed);
    HOOK_ESC_DOWN.store(false, Ordering::Relaxed);
    HOOK_RECALL_PRESS.store(false, Ordering::Relaxed);
    HOOK_RECALL_DOWN.store(false, Ordering::Relaxed);
    HOOK_BUILD_TOGGLE.store(false, Ordering::Relaxed);
    HOOK_SHOP_TOGGLE.store(false, Ordering::Relaxed);
    HOOK_BUILD_CLOSE.store(false, Ordering::Relaxed);
    HOOK_SPELL_TOGGLE.store(false, Ordering::Relaxed);
    HOOK_SPELL_DOWN.store(false, Ordering::Relaxed);
    crate::game_ui::diag(
        "keys",
        &format!(
            "hotkeys updated enabled={enabled} scoreboard=0x{:X} build=0x{:X} spell=0x{:X} tab_mode={spell_timer_tab_mode}",
            USER_SCOREBOARD_VK.load(Ordering::Relaxed),
            USER_BUILD_VK.load(Ordering::Relaxed),
            USER_SPELL_VK.load(Ordering::Relaxed)
        ),
    );
}

/// 关闭快捷键或离开对局时，把两个局内面板直接收掉
pub fn hide_panels(app: &tauri::AppHandle) {
    TACTICS_VISIBLE.store(false, Ordering::Relaxed);
    BUILD_VISIBLE.store(false, Ordering::Relaxed);
    clear_spell_timers();
    hide_spell_alert(app);
    place_spell_dock(app, None, false, 1.0);
    push_tab_state(app, &crate::game_ui::GameUiPrefs::default(), false, false);
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app2.get_webview_window("tactics-overlay") {
            if let Ok(hwnd) = win.hwnd() {
                hide_hwnd(hwnd);
            }
            let _ = app2.emit_to(
                "tactics-overlay",
                "riftkit://tactics-show",
                serde_json::json!({ "show": false, "detail": false }),
            );
        }
        if let Some(win) = app2.get_webview_window("build-overlay") {
            if let Ok(hwnd) = win.hwnd() {
                hide_hwnd(hwnd);
            }
            let _ = app2.emit_to(
                "build-overlay",
                "riftkit://build-show",
                serde_json::json!({ "show": false }),
            );
        }
    });
}

unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && !HOTKEYS_ENABLED.load(Ordering::Relaxed) {
        return CallNextHookEx(None, code, wparam, lparam);
    }
    if code >= 0 {
        let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let vk = kb.vkCode as i32;
        let msg = wparam.0 as u32;
        let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
        let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
        if vk == HOOK_VK.load(Ordering::Relaxed) {
            if down {
                HOOK_TAB_DOWN.store(true, Ordering::Relaxed);
            } else if up {
                HOOK_TAB_DOWN.store(false, Ordering::Relaxed);
            }
        } else if vk == USER_BUILD_VK.load(Ordering::Relaxed) {
            // 出装跟随面板开关。长按的自动重复不能反复切换，所以只在按下沿记一次
            if down {
                if !HOOK_F8_DOWN.swap(true, Ordering::Relaxed) {
                    HOOK_BUILD_TOGGLE.store(true, Ordering::Relaxed);
                }
            } else if up {
                HOOK_F8_DOWN.store(false, Ordering::Relaxed);
            }
        } else if vk == HOOK_SHOP_VK.load(Ordering::Relaxed) {
            // 商店开关（默认 P）：按一下开商店/关商店，出装面板同步出现/收起
            if down {
                if !HOOK_SHOP_DOWN.swap(true, Ordering::Relaxed) {
                    HOOK_SHOP_TOGGLE.store(true, Ordering::Relaxed);
                }
            } else if up {
                HOOK_SHOP_DOWN.store(false, Ordering::Relaxed);
            }
        } else if vk == HOOK_RECALL_VK.load(Ordering::Relaxed) {
            // 回城键：只记按下沿，交给热键任务起 8 秒引导计时
            if down {
                if !HOOK_RECALL_DOWN.swap(true, Ordering::Relaxed) {
                    HOOK_RECALL_PRESS.store(true, Ordering::Relaxed);
                }
            } else if up {
                HOOK_RECALL_DOWN.store(false, Ordering::Relaxed);
            }
        } else if vk == USER_SPELL_VK.load(Ordering::Relaxed) {
            // 技能计时栏收起/展开键（默认 F9，仅直接浮现模式生效）
            if down {
                if !HOOK_SPELL_DOWN.swap(true, Ordering::Relaxed) {
                    HOOK_SPELL_TOGGLE.store(true, Ordering::Relaxed);
                }
            } else if up {
                HOOK_SPELL_DOWN.store(false, Ordering::Relaxed);
            }
        } else if vk == 0x1B {
            // Esc 关闭商店时，出装面板跟着收起
            if down {
                if !HOOK_ESC_DOWN.swap(true, Ordering::Relaxed) {
                    HOOK_BUILD_CLOSE.store(true, Ordering::Relaxed);
                }
            } else if up {
                HOOK_ESC_DOWN.store(false, Ordering::Relaxed);
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

fn ensure_key_hook() {
    if HOOK_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("hud-key-hook".into())
        .spawn(|| unsafe {
            // 先强制创建本线程的消息队列：低级钩子要靠它接收按键消息
            let mut boot = MSG::default();
            let _ = PeekMessageW(&mut boot, None, 0, 0, PM_NOREMOVE);
            let hmod = GetModuleHandleW(None)
                .ok()
                .map(|m| windows::Win32::Foundation::HINSTANCE(m.0));
            let hook = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), hmod, 0) {
                Ok(h) => h,
                Err(e) => {
                    crate::game_ui::diag("hook", &format!("SetWindowsHookExW failed: {e}"));
                    HOOK_STARTED.store(false, Ordering::SeqCst);
                    return;
                }
            };
            crate::game_ui::diag("hook", "WH_KEYBOARD_LL installed");
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
            let _ = UnhookWindowsHookEx(hook);
        });
    if spawned.is_err() {
        HOOK_STARTED.store(false, Ordering::SeqCst);
    }
}

static TACTICS_RECT: Mutex<Option<[i32; 4]>> = Mutex::new(None);
static BUILD_RECT: Mutex<Option<[i32; 4]>> = Mutex::new(None);

/// 主线程内把已排好位置的战况面板显示出来（等前端把内容画好后再调用，避免先亮空窗）。
fn reveal_tactics_now(app: &tauri::AppHandle) {
    if !TACTICS_VISIBLE.load(Ordering::Relaxed) {
        return;
    }
    let rect = *TACTICS_RECT.lock().unwrap();
    let Some(win) = app.get_webview_window("tactics-overlay") else {
        return;
    };
    let Ok(hwnd) = win.hwnd() else {
        return;
    };
    if let Some([px, py, pw, ph]) = rect {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                px,
                py,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
}

/// 前端渲染完战况内容后的确认：立刻显示（可重复调用，已隐藏时忽略）。
pub fn reveal_tactics(app: &tauri::AppHandle) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || reveal_tactics_now(&app2));
}

/// 按住 Tab 的「战况分析」长框（与名字线注释同屏）：紧贴官方计分板下沿、与计分板同宽，像计分板的下半截。
/// 按住 Tab 的轻量文字注释不由窗口渲染，而是原生分层文字（present_hud kind="tab"）。
fn place_tactics(app: &tauri::AppHandle, f: &Frame, visible: bool, detail: bool) {
    let visible = visible && IN_GAME_TIPS_ENABLED.load(Ordering::Relaxed);
    let app2 = app.clone();
    let (x, y, w, h) = (f.x, f.y, f.width, f.height);
    let _ = app.run_on_main_thread(move || {
        if !visible || !detail {
            TACTICS_VISIBLE.store(false, Ordering::Relaxed);
            *TACTICS_RECT.lock().unwrap() = None;
            if let Some(win) = app2.get_webview_window("tactics-overlay") {
                if let Ok(hwnd) = win.hwnd() {
                    hide_hwnd(hwnd);
                }
            }
            let _ = app2.emit_to(
                "tactics-overlay",
                "riftkit://tactics-show",
                serde_json::json!({ "show": false, "detail": false }),
            );
            return;
        }
        TACTICS_VISIBLE.store(true, Ordering::Relaxed);
        // 战况洞察条：紧跟计分板下方（0.665H），高度 0.088H，停在底部 Buff 状态栏上方
        let hh = h as f64;
        let pw = (hh * 0.965).round() as i32;
        let px = x + (w - pw) / 2;
        let py = y + (hh * 0.665).round() as i32;
        let ph = (hh * 0.088).max(84.0).round() as i32;
        *TACTICS_RECT.lock().unwrap() = Some([px, py, pw, ph]);
        // 先把事件送给前端渲染，前端画完会回调 tactics_ready 再真正显示窗口；
        // 同时留 120ms 兜底，防止隐藏 WebView 漏事件时窗口一直不出来。
        let _ = app2.emit_to(
            "tactics-overlay",
            "riftkit://tactics-show",
            serde_json::json!({ "show": true, "detail": true }),
        );
        let fallback = app2.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
            let inner = fallback.clone();
            let _ = fallback.run_on_main_thread(move || reveal_tactics_now(&inner));
        });
    });
}

/// 把 Tab 状态（按住/详细/计分板镜像）推给常驻的 augment-overlay 窗口：
/// 它负责画 Tab 文字注释，不依赖弹出窗口。
fn push_tab_state(
    app: &tauri::AppHandle,
    prefs: &crate::game_ui::GameUiPrefs,
    held: bool,
    detail: bool,
) {
    let badges_held = held && TAB_BADGES_ENABLED.load(Ordering::Relaxed);
    let _ = app.emit_to(
        "augment-overlay",
        "riftkit://tab-state",
        serde_json::json!({
            "held": badges_held,
            "detail": detail,
            "scale": prefs.clamped_scale(),
            "mirrored": prefs.mirrored,
        }),
    );
}

/// 从 live client 的 allgamedata 里读当前玩家是否阵亡。
/// activePlayer 与 allPlayers 的名字格式可能不一致（带不带 #标签），与前端 findSelfPlayer 同样逐级回退。
fn self_is_dead_with_timer(data: &serde_json::Value) -> Option<(bool, Option<f64>)> {
    let active = data.get("activePlayer")?;
    let name_of = |v: &serde_json::Value| -> String {
        v.get("riotIdGameName")
            .and_then(|x| x.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| v.get("summonerName").and_then(|x| x.as_str()))
            .unwrap_or("")
            .trim()
            .to_lowercase()
    };
    let active_name = name_of(active);
    let players = data.get("allPlayers")?.as_array()?;
    let head = active_name.split('#').next().unwrap_or("").to_string();
    let mut matched: Option<&serde_json::Value> = None;
    if !active_name.is_empty() {
        matched = players.iter().find(|p| name_of(p) == active_name);
        if matched.is_none() && !head.is_empty() {
            matched = players
                .iter()
                .find(|p| name_of(p).split('#').next().unwrap_or("") == head);
        }
    }
    if matched.is_none() && players.len() == 1 {
        matched = players.first();
    }
    let target = matched?;
    let dead = target
        .get("isDead")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let timer = target.get("respawnTimer").and_then(|v| v.as_f64());
    Some((dead, timer))
}

fn self_is_dead(data: &serde_json::Value) -> Option<bool> {
    self_is_dead_with_timer(data).map(|(dead, _)| dead)
}

fn dead_for_douyin(dead: bool, respawn_timer: Option<f64>) -> bool {
    // 复活倒计时剩 ≤ 1.8 秒时提前切回游戏，留出买装备和出门走位时间
    dead && !respawn_timer.is_some_and(|t| t > 0.0 && t <= 1.8)
}

/// 当前模式是否存在回城：大乱斗(ARAM)、海斗(KIWI)、斗魂竞技场(CHERRY) 没有回城键，
/// 读不到模式时按可以回城处理（排位/匹配默认是 CLASSIC）。
fn game_allows_recall(data: &serde_json::Value) -> bool {
    let mode = data
        .get("gameData")
        .and_then(|g| g.get("gameMode"))
        .and_then(|m| m.as_str())
        .unwrap_or("")
        .to_uppercase();
    if mode.is_empty() {
        return true;
    }
    !matches!(mode.as_str(), "ARAM" | "KIWI" | "CHERRY")
}

/// 回城引导期间会打断回城的输入：右键移动、S 停止、技能键、召唤师技能键、物品栏 1~7。
/// 读不到游戏内改键，按常见默认键粗判；返回按下的位掩码，交给调用方做「新按下」判断
/// （起手前就按着的键，比如刚点完右键再按 B，不算打断）。
fn recall_key_mask() -> u32 {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    const VKS: [i32; 15] = [
        0x02, 0x53, 0x51, 0x57, 0x45, 0x52, 0x44, 0x46, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37,
    ];
    let mut mask = 0u32;
    for (i, vk) in VKS.iter().enumerate() {
        if unsafe { GetAsyncKeyState(*vk) < 0 } {
            mask |= 1 << i;
        }
    }
    mask
}

fn reveal_build_now(app: &tauri::AppHandle) {
    if !BUILD_VISIBLE.load(Ordering::Relaxed) {
        return;
    }
    let rect = *BUILD_RECT.lock().unwrap();
    let Some(win) = app.get_webview_window("build-overlay") else {
        return;
    };
    let Ok(hwnd) = win.hwnd() else {
        return;
    };
    if let Some([px, py, pw, ph]) = rect {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                px,
                py,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
}

/// 前端渲染完出装内容后的确认：立刻显示（已隐藏时忽略）。
pub fn reveal_build(app: &tauri::AppHandle) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || reveal_build_now(&app2));
}

/// 出装跟随浮窗已下线，始终保持隐藏。
fn place_build_panel(_app: &tauri::AppHandle, _f: &Frame, _visible: bool) {
    BUILD_VISIBLE.store(false, Ordering::Relaxed);
    BUILD_FOUNTAIN_HINT.store(false, Ordering::Relaxed);
    *BUILD_RECT.lock().unwrap() = None;
}

/// 客户端是否真的停在房间页面：房间底部中央常驻「寻找对局 / 取消」按钮。
///
/// 只看 gameflow 的 Lobby/Matchmaking 不够：人在房间里点开个人资料页、或在页面切换
/// 出现「加载中，请稍候」时，gameflow 仍然还是 Lobby，但房间按钮已经不在屏幕上了，
/// 此时必须收起大厅战绩卡。截取底部按钮区域做系统 OCR 判断，没装中文 OCR 时退回旧行为。
#[cfg(windows)]
fn lobby_page_visible(bounds: [i32; 4]) -> bool {
    let [x, y, w, h] = bounds;
    if w < 640 || h < 400 {
        return false;
    }
    let rx = x + (f64::from(w) * 0.29).round() as i32;
    let ry = y + (f64::from(h) * 0.885).round() as i32;
    let rw = ((f64::from(w) * 0.26).round() as i32).max(160);
    let rh = ((f64::from(h) * 0.11).round() as i32).max(48);
    let capture = crate::ocr::capture_and_recognize(rx, ry, rw, rh, None);
    if !capture.available {
        // 没装中文 OCR 或截屏失败时退回旧行为（保持显示），避免功能整体失效
        return true;
    }
    lobby_page_text_matches(&capture.text)
}

/// 房间底部按钮 OCR 文本 → 是否停在房间页（OCR 会在字间加空格，先去掉空白再匹配）
#[cfg(windows)]
fn lobby_page_text_matches(text: &str) -> bool {
    let compact: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    ["寻找", "取消", "排队", "准备", "开始"]
        .iter()
        .any(|kw| compact.contains(kw))
}

#[cfg(not(windows))]
fn lobby_page_visible(_bounds: [i32; 4]) -> bool {
    true
}

/// 前台窗口是否属于指定的英雄联盟进程。
///
/// 旧实现每次都枚举全系统进程（Toolhelp32）；它被 HUD 主循环、按键循环和每次 present
/// 校验反复调用，既慢又占 CPU，导致浮层出现/消失慢半拍。这里直接按前台窗口 PID 查映像名，
/// 只读一次进程路径，微秒级返回。
#[cfg(windows)]
fn foreground_is_client_process(draft: bool) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return false;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return false;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let name = path.rsplit(['\\', '/']).next().unwrap_or("");
        if draft {
            name.eq_ignore_ascii_case("LeagueClientUx.exe")
                || name.eq_ignore_ascii_case("LeagueClientUxRender.exe")
        } else {
            name.eq_ignore_ascii_case("League of Legends.exe")
        }
    }
}

#[cfg(not(windows))]
fn foreground_is_client_process(_draft: bool) -> bool {
    false
}

pub fn foreground(draft: bool) -> Option<[i32; 4]> {
    if !foreground_is_client_process(draft) {
        return None;
    }
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut rect = RECT::default();
        let mut origin = POINT::default();
        GetClientRect(hwnd, &mut rect).ok()?;
        if !ClientToScreen(hwnd, &mut origin).as_bool() || rect.right < 640 || rect.bottom < 400 {
            return None;
        }
        Some([origin.x, origin.y, rect.right, rect.bottom])
    }
}

/// 当前前台是不是我们自己的窗口（点「战局洞察」悬浮窗 / 浮层面板时会出现）。
#[cfg(windows)]
fn foreground_is_own_process() -> bool {
    let Ok(own) = std::env::current_exe() else {
        return false;
    };
    let own_name = own
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if own_name.is_empty() {
        return false;
    }
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return false;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return false;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let name = path.rsplit(['\\', '/']).next().unwrap_or("");
        name.eq_ignore_ascii_case(&own_name)
    }
}

#[cfg(not(windows))]
fn foreground_is_own_process() -> bool {
    false
}

/// 前台不是客户端时（例如刚点了悬浮窗），仍按客户端主窗口的区域定位 HUD：
/// 点一下悬浮窗不该让已经上屏的战绩条 / 牌面整片消失，再点回来又全部弹出来。
#[cfg(windows)]
fn client_window_bounds(draft: bool) -> Option<[i32; 4]> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClientRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    };

    let pids: Vec<u32> = crate::game::probe_win32_processes()
        .into_iter()
        .filter(|(_, name)| {
            let n = name.to_ascii_lowercase();
            if draft {
                n.contains("leagueclientux") || n.contains("riotclient")
            } else {
                n.contains("league of legends")
            }
        })
        .map(|(pid, _)| pid)
        .collect();
    if pids.is_empty() {
        return None;
    }
    struct Ctx {
        pids: Vec<u32>,
        best: Option<[i32; 4]>,
        best_area: i64,
    }
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut wpid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut wpid));
        if !ctx.pids.contains(&wpid) {
            return BOOL(1);
        }
        let mut rect = RECT::default();
        let mut origin = POINT::default();
        if GetClientRect(hwnd, &mut rect).is_err() || !ClientToScreen(hwnd, &mut origin).as_bool() {
            return BOOL(1);
        }
        let w = rect.right;
        let h = rect.bottom;
        if w < 640 || h < 400 {
            return BOOL(1);
        }
        let area = i64::from(w) * i64::from(h);
        if area > ctx.best_area {
            ctx.best_area = area;
            ctx.best = Some([origin.x, origin.y, w, h]);
        }
        BOOL(1)
    }
    let mut ctx = Ctx {
        pids,
        best: None,
        best_area: 0,
    };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut _ as isize));
    }
    ctx.best
}

#[cfg(not(windows))]
fn client_window_bounds(_draft: bool) -> Option<[i32; 4]> {
    None
}

/// 给 HUD 用的客户端区域：客户端在前台就用前台窗口，自己悬浮窗在前台则退回客户端主窗口。
fn foreground_client_bounds(draft: bool) -> Option<[i32; 4]> {
    if foreground_is_client_process(draft) {
        return foreground(draft);
    }
    if foreground_is_own_process() {
        return client_window_bounds(draft);
    }
    None
}

// 仅对选人客户端可见的五个头像做命中测试，不接管原生点击。
fn portrait_at([x, y, w, h]: [i32; 4], point: POINT) -> Option<u8> {
    let px = (point.x - x) as f64 / w as f64;
    let py = (point.y - y) as f64 / h as f64;
    (0..5)
        .find(|i| {
            let dy = py - (0.192 + f64::from(*i) * 0.108);
            ((px - 0.064) * w as f64 / h as f64).powi(2) + dy.powi(2) <= 0.036_f64.powi(2)
        })
        .map(|i| i + 1)
}

#[test]
fn only_hit_visible_portraits() {
    let bounds = [490, 373, 2400, 1350];
    assert_eq!(portrait_at(bounds, POINT { x: 645, y: 632 }), Some(1));
    assert_eq!(portrait_at(bounds, POINT { x: 645, y: 1219 }), Some(5));
    assert_eq!(portrait_at(bounds, POINT { x: 645, y: 1393 }), None);
    assert_eq!(portrait_at(bounds, POINT { x: 550, y: 632 }), None);
}

/// 出装跟随浮窗的五个来源：任一成立就显示
/// （F8 手动 / 商店 / 阵亡 / 回城完成 / 复活后泉水宽限 15 秒）。
#[derive(Default, Clone, Copy)]
struct BuildSources {
    manual: bool,
    shop: bool,
    death: bool,
    recall: bool,
    respawn: bool,
}

impl BuildSources {
    fn any(&self) -> bool {
        self.manual || self.shop || self.death || self.recall || self.respawn
    }
}

/// 独立的局内热键轮询任务（约 16ms 一次）。
///
fn cursor_hovers_bottom_hud(f: &Frame) -> bool {
    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt) }.is_err() {
        return false;
    }
    // 鼠标停在计分板下方战况条区域或底部技能/海克斯/状态栏区域（>= 0.65H）时，
    // 自动让位隐藏战况洞察条，避免挡住 LoL 原生技能/海克斯悬浮提示框。
    pt.x >= f.x
        && pt.x <= f.x + f.width
        && pt.y >= f.y + (f.height as f64 * 0.65).round() as i32
        && pt.y <= f.y + f.height
}

/// 之前热键轮询塞在主循环里，被每 1.1 秒一次的 live-game 网络请求阻塞，且只在
/// 短暂的 224ms 窗口里读键；按住 Tab 很容易正好落在请求等待里而完全没反应。
/// 现在独立成任务：读键不再依赖网络请求，也不再用上一轮的窗口句柄做前台校验。
fn spawn_hotkey_task(app: tauri::AppHandle, service: Arc<GameStateService>) {
    tauri::async_runtime::spawn(async move {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
        let mut tab_held = false;
        let mut want_tactics_shown = false;
        let mut build = BuildSources::default();
        let mut build_shown = false;
        let mut prev_dead = false;
        let mut prev_recall_down = false;
        let mut recall_due: Option<Instant> = None;
        let mut recall_hide_at: Option<Instant> = None;
        let mut respawn_hide_at: Option<Instant> = None;
        // 复活/回城落点时刻：用于「在泉水待满 5 秒」才显示提示；移动或施放后清零
        let mut fountain_since: Option<Instant> = None;
        let mut prev_cancel_mask: u32 = 0;
        let mut prev_fountain_input_mask: u32 = 0;
        let mut prev_build_down = false;
        let mut prev_shop_down = false;
        let mut prev_esc_down = false;
        let mut last_frame: Option<Frame> = None;
        let mut poll_logged: u64 = 0;
        let mut portrait_pressed = false;
        let mut alert_queue: VecDeque<SpellAlert> = VecDeque::new();
        let mut alert_until: Option<Instant> = None;
        let mut dock_on = true;
        let mut dock_shown = false;
        let mut dock_minimap_scale = 1.0_f64;
        let mut dock_scale_checked = Instant::now() - Duration::from_secs(5);
        let mut prev_spell_down = false;
        let mut last_spell_tab_mode = false;

        while !service.is_stopped() {
            tokio::time::sleep(Duration::from_millis(16)).await;
            // 选人左侧五个头像的点击命中探测：独立 16ms 轮询，不再阻塞 HUD 主循环
            let portrait_frame = ACTIVE
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .filter(|f| f.draft && f.team && !f.tab);
            if let Some(pf) = portrait_frame {
                let bounds = [pf.x, pf.y, pf.width, pf.height];
                let down = unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0 };
                if down && !portrait_pressed && foreground(true) == Some(bounds) {
                    let mut pos = POINT::default();
                    if unsafe { GetCursorPos(&mut pos) }.is_ok() {
                        if let Some(floor) = portrait_at(bounds, pos) {
                            if service.snapshot().status.phase == ClientPhase::ChampSelect {
                                let _ = app.emit_to("augment-overlay", "riftkit://portrait", floor);
                            }
                        }
                    }
                }
                portrait_pressed = down;
            } else {
                portrait_pressed = false;
            }
            let current = ACTIVE.lock().ok().and_then(|g| g.clone());
            let Some(f) = current.filter(|f| f.tab && !f.draft && game_in_foreground()) else {
                if tab_held || want_tactics_shown {
                    tab_held = false;
                    want_tactics_shown = false;
                    push_tab_state(&app, &crate::game_ui::GameUiPrefs::default(), false, false);
                    if let Some(lf) = last_frame.as_ref() {
                        place_tactics(&app, lf, false, false);
                    }
                }
                if build_shown || build.any() {
                    build = BuildSources::default();
                    build_shown = false;
                    recall_due = None;
                    recall_hide_at = None;
                    respawn_hide_at = None;
                    fountain_since = None;
                    prev_fountain_input_mask = 0;
                    BUILD_FOUNTAIN_HINT.store(false, Ordering::Relaxed);
                    if let Some(lf) = last_frame.as_ref() {
                        place_build_panel(&app, lf, false);
                    }
                }
                if alert_until.is_some() || SPELL_ALERT_VISIBLE.load(Ordering::Relaxed) {
                    alert_queue.clear();
                    alert_until = None;
                    hide_spell_alert(&app);
                }
                if dock_shown || SPELL_DOCK_VISIBLE.load(Ordering::Relaxed) {
                    dock_shown = false;
                    place_spell_dock(&app, None, false, 1.0);
                }
                prev_spell_down = false;
                last_frame = None;
                // 失焦/离开对局时清掉按住状态，避免切回来时卡在按下
                HOOK_TAB_DOWN.store(false, Ordering::Relaxed);
                HOOK_F8_DOWN.store(false, Ordering::Relaxed);
                HOOK_SHOP_DOWN.store(false, Ordering::Relaxed);
                HOOK_ESC_DOWN.store(false, Ordering::Relaxed);
                HOOK_RECALL_PRESS.store(false, Ordering::Relaxed);
                HOOK_RECALL_DOWN.store(false, Ordering::Relaxed);
                prev_build_down = false;
                prev_shop_down = false;
                prev_esc_down = false;
                prev_dead = false;
                prev_recall_down = false;
                poll_logged = 0;
                continue;
            };

            let prefs = service
                .snapshot()
                .status
                .install_path
                .as_deref()
                .map(|p| crate::game_ui::load_prefs_cached(std::path::Path::new(p)))
                .unwrap_or_default();
            // 自定义键优先；默认 0 表示继续跟随玩家自己的游戏计分板键
            let custom = USER_SCOREBOARD_VK.load(Ordering::Relaxed);
            let vk = if custom > 0 {
                custom
            } else {
                prefs.scoreboard_vk()
            };
            let shop_vk = prefs.shop_vk();
            let recall_vk = prefs.recall_vk();
            let build_vk = USER_BUILD_VK.load(Ordering::Relaxed);
            let spell_vk = USER_SPELL_VK.load(Ordering::Relaxed);
            HOOK_VK.store(vk, Ordering::Relaxed);
            HOOK_SHOP_VK.store(shop_vk, Ordering::Relaxed);
            HOOK_RECALL_VK.store(recall_vk, Ordering::Relaxed);

            if poll_logged != f.epoch {
                poll_logged = f.epoch;
                crate::game_ui::diag(
                    "keys",
                    &format!(
                        "polling epoch={} vk=0x{vk:X} build=0x{build_vk:X} client={}",
                        f.epoch,
                        GAME_HWND.load(Ordering::Relaxed)
                    ),
                );
            }

            // 低级钩子为主，GetAsyncKeyState 兜底（游戏非管理员时也能读）
            let held = HOOK_TAB_DOWN.load(Ordering::Relaxed) || unsafe { GetAsyncKeyState(vk) < 0 };
            if held != tab_held {
                tab_held = held;
                crate::game_ui::diag(
                    "keys",
                    &format!("held={tab_held} detail={tab_held} vk=0x{vk:X}"),
                );
                push_tab_state(&app, &prefs, tab_held, tab_held);
            }
            // 按住计分板键时默认在下方显示战况分析长框；当鼠标移到下方技能/海克斯提示区时自动让位隐藏，不挡游戏悬浮说明
            let want_tactics = tab_held && !cursor_hovers_bottom_hud(&f);
            if want_tactics != want_tactics_shown {
                want_tactics_shown = want_tactics;
                place_tactics(&app, &f, want_tactics, want_tactics);
            }

            // ---- 敌方技能计时侧栏：直接浮现（默认，可按热键收起）或跟随 Tab ----
            let spell_enabled = SPELL_TIMER_ENABLED.load(Ordering::Relaxed);
            let tab_mode = SPELL_TIMER_TAB_MODE.load(Ordering::Relaxed);
            if tab_mode != last_spell_tab_mode {
                last_spell_tab_mode = tab_mode;
                dock_on = true;
                dock_shown = false;
            }
            let spell_down = HOOK_SPELL_DOWN.load(Ordering::Relaxed)
                || unsafe { GetAsyncKeyState(spell_vk) < 0 };
            if spell_enabled && spell_down && !prev_spell_down && !tab_mode {
                dock_on = !dock_on;
                crate::game_ui::diag("keys", &format!("spell dock toggled on={dock_on}"));
            }
            prev_spell_down = spell_down;
            let want_dock = spell_dock_should_show(
                LIVE_GAME_READY.load(Ordering::Relaxed),
                spell_enabled,
                tab_mode,
                tab_held,
                dock_on,
            );
            if want_dock != dock_shown {
                dock_shown = want_dock;
                if want_dock {
                    dock_minimap_scale =
                        read_minimap_scale(service.snapshot().status.install_path.as_deref());
                    dock_scale_checked = Instant::now();
                }
                place_spell_dock(&app, Some(&f), want_dock, dock_minimap_scale);
            } else if dock_shown && dock_scale_checked.elapsed() >= Duration::from_secs(2) {
                // 玩家在局内改了「小地图大小」时重新读取并挪动侧栏，避免压住地图
                dock_scale_checked = Instant::now();
                let next = read_minimap_scale(service.snapshot().status.install_path.as_deref());
                if (next - dock_minimap_scale).abs() > 0.001 {
                    dock_minimap_scale = next;
                    place_spell_dock(&app, Some(&f), true, dock_minimap_scale);
                    crate::game_ui::diag(
                        "keys",
                        &format!("minimap scale changed -> dock repositioned scale={next:.2}"),
                    );
                }
            }

            // ---- 出装跟随：阵亡期间一直显示；复活后保留 15 秒方便买装备并提醒离开泉水 ----
            let dead_now = LIVE_SELF_DEAD.load(Ordering::Relaxed);
            if dead_now != prev_dead {
                prev_dead = dead_now;
                build.death = dead_now;
                if dead_now {
                    recall_due = None;
                    recall_hide_at = None;
                    respawn_hide_at = None;
                    build.respawn = false;
                    fountain_since = None;
                    prev_fountain_input_mask = 0;
                    BUILD_FOUNTAIN_HINT.store(false, Ordering::Relaxed);
                } else {
                    build.respawn = true;
                    respawn_hide_at = Some(Instant::now() + Duration::from_secs(15));
                    fountain_since = Some(Instant::now());
                    prev_fountain_input_mask = recall_key_mask();
                }
                crate::game_ui::diag("keys", &format!("self dead={dead_now}"));
            }

            // ---- 回城：按回城键开始约 8 秒引导，走完（没被打断）自动弹出 15 秒 ----
            let can_recall = LIVE_CAN_RECALL.load(Ordering::Relaxed);
            let recall_down = HOOK_RECALL_PRESS.swap(false, Ordering::Relaxed)
                || unsafe { GetAsyncKeyState(recall_vk) < 0 };
            if recall_down && !prev_recall_down && !dead_now && can_recall {
                recall_due = Some(Instant::now() + Duration::from_millis(7850));
                // 起手时已按着的键（比如刚点完地再按 B）不当作打断
                prev_cancel_mask = recall_key_mask();
                crate::game_ui::diag("keys", "recall started");
            }
            if !can_recall && recall_due.is_some() {
                recall_due = None;
            }
            prev_recall_down = recall_down;
            if let Some(due) = recall_due {
                let mask = recall_key_mask();
                let new_press = mask & !prev_cancel_mask;
                prev_cancel_mask = mask;
                if dead_now {
                    recall_due = None;
                } else if new_press != 0 {
                    recall_due = None;
                    crate::game_ui::diag("keys", &format!("recall interrupted mask={new_press}"));
                } else if Instant::now() >= due {
                    recall_due = None;
                    build.recall = true;
                    recall_hide_at = Some(Instant::now() + Duration::from_secs(15));
                    fountain_since = Some(Instant::now());
                    prev_fountain_input_mask = recall_key_mask();
                    crate::game_ui::diag("keys", "recall complete -> build panel open");
                }
            }
            if let Some(hide_at) = recall_hide_at {
                if Instant::now() >= hide_at {
                    recall_hide_at = None;
                    build.recall = false;
                    crate::game_ui::diag("keys", "recall panel timeout");
                }
            }
            if let Some(hide_at) = respawn_hide_at {
                if Instant::now() >= hide_at {
                    respawn_hide_at = None;
                    build.respawn = false;
                    crate::game_ui::diag("keys", "respawn panel timeout");
                }
            }

            // F8：可见时一键收起，不可见时手动呼出
            let build_down =
                HOOK_F8_DOWN.load(Ordering::Relaxed) || unsafe { GetAsyncKeyState(build_vk) < 0 };
            if build_down && !prev_build_down {
                if build.any() {
                    build = BuildSources::default();
                    recall_due = None;
                    recall_hide_at = None;
                    respawn_hide_at = None;
                    fountain_since = None;
                    prev_fountain_input_mask = 0;
                    BUILD_FOUNTAIN_HINT.store(false, Ordering::Relaxed);
                } else {
                    build.manual = true;
                }
                crate::game_ui::diag("keys", &format!("build panel toggled open={}", build.any()));
            }
            prev_build_down = build_down;

            // 商店开关：开商店弹出出装跟随，再按一次收起
            let shop_down =
                HOOK_SHOP_DOWN.load(Ordering::Relaxed) || unsafe { GetAsyncKeyState(shop_vk) < 0 };
            if shop_down && !prev_shop_down {
                build.shop = !build.shop;
                crate::game_ui::diag(
                    "keys",
                    &format!("shop toggled -> build panel open={}", build.any()),
                );
            }
            prev_shop_down = shop_down;

            // Esc 收起商店 / 回城 / 复活宽限 / 手动呼出；阵亡来源保留，死亡期间面板一直在
            let esc_down =
                HOOK_ESC_DOWN.load(Ordering::Relaxed) || unsafe { GetAsyncKeyState(0x1B) < 0 };
            if esc_down && !prev_esc_down && build.any() {
                build.manual = false;
                build.shop = false;
                build.recall = false;
                build.respawn = false;
                recall_due = None;
                recall_hide_at = None;
                respawn_hide_at = None;
                fountain_since = None;
                prev_fountain_input_mask = 0;
                if !build.death {
                    BUILD_FOUNTAIN_HINT.store(false, Ordering::Relaxed);
                }
                crate::game_ui::diag(
                    "keys",
                    &format!("esc -> build panel closed (death={})", build.death),
                );
            }
            prev_esc_down = esc_down;

            // 泉水计时：一旦点了鼠标移动/施放技能/用物品，就认为已经离开泉水，不再提醒
            let fountain_input = recall_key_mask();
            let fountain_new_press = fountain_input & !prev_fountain_input_mask;
            prev_fountain_input_mask = fountain_input;
            if fountain_since.is_some() && (fountain_new_press != 0 || dead_now) {
                fountain_since = None;
                if fountain_new_press != 0 {
                    crate::game_ui::diag(
                        "keys",
                        &format!("fountain timer cleared by input mask={fountain_new_press}"),
                    );
                }
            }

            let visible = build.any();
            if visible != build_shown {
                build_shown = visible;
                place_build_panel(&app, &f, visible);
            }
            let hint = fountain_hint_due(visible, dead_now, fountain_since, Instant::now());
            if hint != BUILD_FOUNTAIN_HINT.load(Ordering::Relaxed) {
                BUILD_FOUNTAIN_HINT.store(hint, Ordering::Relaxed);
                crate::game_ui::diag("keys", &format!("fountain hint={hint}"));
            }

            // ---- 召唤师技能计时：剩 5 秒时单独弹一条提醒（不用按任何键） ----
            let now = Instant::now();
            let live_ready = LIVE_GAME_READY.load(Ordering::Relaxed);
            if !live_ready && alert_until.is_some() {
                // 还在加载页或刚离开对局：不弹提醒
                alert_queue.clear();
                alert_until = None;
                hide_spell_alert(&app);
            }
            if live_ready {
                if let Ok(mut timers) = SPELL_TIMERS.lock() {
                    collect_due_alerts(&mut timers, now, &mut alert_queue);
                }
            }
            if alert_until.is_some_and(|until| now >= until) {
                alert_until = None;
                hide_spell_alert(&app);
            }
            if live_ready && alert_until.is_none() {
                if let Some(alert) = alert_queue.pop_front() {
                    let scale = app
                        .get_webview_window("spell-alert")
                        .and_then(|w| w.scale_factor().ok())
                        .unwrap_or(1.0);
                    let (px, py, pw, ph) = spell_alert_rect(f.x, f.y, f.width, f.height, scale);
                    if let Ok(mut slot) = SPELL_ALERT_RECT.lock() {
                        *slot = Some([px, py, pw, ph]);
                    }
                    show_spell_alert(&app, alert);
                    alert_until = Some(now + Duration::from_millis(SPELL_ALERT_SHOW_MS));
                }
            }

            HOOK_BUILD_TOGGLE.store(false, Ordering::Relaxed);
            HOOK_SHOP_TOGGLE.store(false, Ordering::Relaxed);
            HOOK_BUILD_CLOSE.store(false, Ordering::Relaxed);
            HOOK_SPELL_TOGGLE.store(false, Ordering::Relaxed);
            last_frame = Some(f);
        }
    });
}

pub fn track(
    app: tauri::AppHandle,
    service: Arc<GameStateService>,
    rules: Arc<tokio::sync::RwLock<AutomationRulesConfig>>,
    lcu: Arc<LcuService>,
) {
    tauri::async_runtime::spawn(async move {
        let mut last: Option<Frame> = None;
        let mut active = false;
        let mut ticks = 0;
        let mut epoch = 0;
        crate::game_ui::diag("track", "hud track started");
        ensure_key_hook();
        spawn_hotkey_task(app.clone(), service.clone());
        let mut live_at: Option<Instant> = None;
        // 大厅战绩卡：确认客户端真的停在匹配大厅里（不是主页/自定义/云顶/个人资料页），约 1.2s 查一次
        let mut lobby_at: Option<Instant> = None;
        let mut lobby_card = false;
        let mut lobby_page_ok = true;
        // 单次 LCU 超时 / OCR 误判不立刻收起战绩卡：连续两次确认不在了才隐藏
        let mut lobby_miss: u8 = 0;
        // 前台短暂丢失（切窗过渡、分辨率切换）时沿用上一次的窗口矩形，避免 HUD 整片消失再出现
        let mut last_bounds: Option<(Instant, [i32; 4])> = None;
        while !service.is_stopped() {
            // 选人期间 80ms 一轮保证浮层跟手；其它阶段放慢到 300ms 省 CPU
            tokio::time::sleep(Duration::from_millis(if active { 80 } else { 300 })).await;
            let snapshot = service.snapshot();
            let state = snapshot.status;
            let draft = state.phase == ClientPhase::ChampSelect;
            let in_game = matches!(state.phase, ClientPhase::InGame);
            let lobby_phase = matches!(state.phase, ClientPhase::Lobby | ClientPhase::Matchmaking);
            let playing = draft || in_game || lobby_phase;
            if !playing && !active {
                continue;
            }
            let Some(win) = app.get_webview_window("augment-overlay") else {
                if last.take().is_some() {
                    *ACTIVE.lock().unwrap() = None;
                    dismiss(&app);
                }
                continue;
            };
            let cfg = rules.read().await;
            let team = draft && cfg.team_hud;
            let scan = cfg.haidou_hud && (draft || in_game) && state.current_queue_id == Some(2400);
            drop(cfg);
            if lobby_phase {
                let due = lobby_at
                    .map(|t| t.elapsed() >= Duration::from_millis(1200))
                    .unwrap_or(true);
                if due {
                    lobby_at = Some(Instant::now());
                    let info_ok = lcu.lobby_card_info().await.is_some();
                    // phase 仍是 Lobby 但人可能已经切到个人资料页 / 页面加载中，
                    // 用房间底部按钮 OCR 二次确认，避免战绩卡叠在别的页面上。
                    // 客户端不在前台时沿用上次判断，别因为切窗口把大厅状态抹掉。
                    let page_ok = if info_ok {
                        match foreground_client_bounds(true) {
                            Some(bounds) => {
                                tokio::task::spawn_blocking(move || lobby_page_visible(bounds))
                                    .await
                                    .unwrap_or(true)
                            }
                            None => lobby_page_ok,
                        }
                    } else {
                        true
                    };
                    if info_ok && page_ok {
                        lobby_card = true;
                        lobby_page_ok = true;
                        lobby_miss = 0;
                    } else {
                        // 连续两次都确认不在了才收起，避免单次抖动让胜率卡片闪没
                        lobby_miss = lobby_miss.saturating_add(1);
                        if lobby_miss >= 2 {
                            lobby_card = false;
                            lobby_page_ok = false;
                        }
                    }
                }
            } else if lobby_at.is_some() || lobby_card {
                lobby_at = None;
                lobby_card = false;
                lobby_page_ok = true;
                lobby_miss = 0;
            }
            let show_lobby_card = lobby_card && lobby_page_ok && !draft && !in_game;
            let client = unsafe { GetForegroundWindow().0 as usize };
            let want_frame = playing && (team || scan || in_game || show_lobby_card);
            let live_bounds = if want_frame {
                foreground_client_bounds(draft || show_lobby_card)
            } else {
                None
            };
            let bounds = match live_bounds {
                Some(b) => {
                    last_bounds = Some((Instant::now(), b));
                    Some(b)
                }
                None if want_frame
                    && last_bounds
                        .is_some_and(|(at, _)| at.elapsed() < Duration::from_millis(700)) =>
                {
                    // 前台瞬时丢失（alt-tab 过渡、通知窗闪一下焦点、切换分辨率）：
                    // 先沿用上一帧的窗口矩形，超过缓冲期还找不到才真正收起。
                    last_bounds.map(|(_, b)| b)
                }
                None => {
                    last_bounds = None;
                    None
                }
            };
            let mut frame = bounds.map(|[x, y, width, height]| Frame {
                x,
                y,
                width,
                height,
                team,
                scan,
                draft,
                tab: in_game,
                lobby_card: show_lobby_card,
                champion: state.current_champion_id,
                generation: snapshot.session_id,
                lobby: state.lobby_session_id,
                match_id: state.match_session_id,
                epoch,
            });
            if live_bounds.is_some() && frame.as_ref().is_some_and(|f| f.tab && !f.draft) {
                GAME_HWND.store(client, Ordering::Relaxed);
                if client != 0 {
                    LAST_GAME_HWND.store(client, Ordering::Relaxed);
                }
            } else {
                GAME_HWND.store(0, Ordering::Relaxed);
            }

            let frame_changed = frame != last || active != playing;
            if frame_changed {
                crate::game_ui::diag(
                    "frame",
                    &format!(
                        "epoch={} -> {:?}",
                        epoch + 1,
                        frame.as_ref().map(|f| (
                            f.draft,
                            f.tab,
                            f.scan,
                            f.lobby_card,
                            f.x,
                            f.y,
                            f.width,
                            f.height
                        ))
                    ),
                );
                epoch += 1;
                if let Some(f) = &mut frame {
                    f.epoch = epoch;
                }
                *ACTIVE.lock().unwrap() = frame.clone();
                *CARDS_AT.lock().unwrap() = None;
                if frame.is_none() {
                    // 真的离开（切走 / 回合结束）：延迟收起，短时间内切回来不会整片消失再出现
                    schedule_dismiss(&app, 500);
                } else {
                    // 帧更新（换模式 / 尺寸变化）不立刻清空旧徽章，等前端新内容覆盖
                    cancel_pending_clear();
                }
                ticks = 0;
            }
            // OCR 超时、WebView 挂起也不让上一轮评级一直覆盖游戏。
            let expired = {
                let mut stamp = CARDS_AT.lock().unwrap();
                if stamp.is_some_and(|t| t.elapsed() > Duration::from_millis(2200)) {
                    *stamp = None;
                    true
                } else {
                    false
                }
            };
            if expired {
                let _ = app.run_on_main_thread(clear_badges);
            }
            let douyin_queue_ok = death_douyin_allowed_in_queue(state.current_queue_id);
            DEATH_DOUYIN_QUEUE_OK.store(douyin_queue_ok, Ordering::Relaxed);
            // 预加载对局公开数据：进对局后就开始拉，面板一打开就是现成的，不出现「加载中」；
            // 阵亡刷抖音开启且已阵亡时，即使抖音窗口抢走了前台焦点也要继续轮询以检测复活
            let keep_douyin_poll = DEATH_DOUYIN_ENABLED.load(Ordering::Relaxed)
                && douyin_queue_ok
                && LIVE_SELF_DEAD.load(Ordering::Relaxed);
            if in_game && (frame.is_some() || keep_douyin_poll) {
                let due = live_at
                    .map(|t| t.elapsed() >= Duration::from_millis(1100))
                    .unwrap_or(true);
                if due {
                    live_at = Some(Instant::now());
                    match lcu.live_all_game_data().await {
                        Ok(data) => {
                            let dead_info = self_is_dead_with_timer(&data);
                            if let Some((dead, timer)) = dead_info {
                                let douyin_dead = dead_for_douyin(dead, timer);
                                LIVE_SELF_DEAD.store(douyin_dead, Ordering::Relaxed);
                                LIVE_CAN_RECALL.store(game_allows_recall(&data), Ordering::Relaxed);
                                LIVE_GAME_READY.store(true, Ordering::Relaxed);
                                sync_death_douyin(&app, douyin_queue_ok, douyin_dead);
                            } else {
                                LIVE_CAN_RECALL.store(game_allows_recall(&data), Ordering::Relaxed);
                                LIVE_GAME_READY.store(true, Ordering::Relaxed);
                            }
                            if AUTO_REQUEUE_ENABLED.load(Ordering::Relaxed)
                                && has_game_end_event(&data)
                                && !GAME_END_CLICKED.swap(true, Ordering::Relaxed)
                            {
                                let game_hwnd = LAST_GAME_HWND.load(Ordering::Relaxed);
                                std::thread::spawn(move || {
                                    std::thread::sleep(std::time::Duration::from_millis(2600));
                                    if AUTO_REQUEUE_ENABLED.load(Ordering::Relaxed) {
                                        click_game_continue_button(game_hwnd);
                                        crate::game_ui::diag(
                                            "requeue",
                                            &format!("clicked game end continue hwnd={game_hwnd}"),
                                        );
                                    }
                                });
                            }
                            let _ = app.emit_to("tactics-overlay", "riftkit://live-game", &data);
                            let _ = app.emit_to("build-overlay", "riftkit://live-game", &data);
                            let _ = app.emit_to("spell-dock", "riftkit://live-game", &data);
                        }
                        Err(e) => crate::game_ui::diag("live", &format!("preload err: {e}")),
                    }
                }
            } else if !in_game {
                live_at = None;
                LIVE_SELF_DEAD.store(false, Ordering::Relaxed);
                LIVE_CAN_RECALL.store(true, Ordering::Relaxed);
                LIVE_GAME_READY.store(false, Ordering::Relaxed);
                LAST_GAME_HWND.store(0, Ordering::Relaxed);
                GAME_END_CLICKED.store(false, Ordering::Relaxed);
                DOUYIN_BROWSER_HWND.store(0, Ordering::Relaxed);
                DOUYIN_TAB_OPEN.store(false, Ordering::Relaxed);
                DOUYIN_PAUSED_BY_US.store(false, Ordering::Relaxed);
                sync_death_douyin(&app, false, false);
                clear_spell_timers();
            }
            // 帧变化立刻广播（不再等轮询计数），其余时间按节拍心跳兜底重发
            if frame_changed || ticks == 0 {
                let _ = win.emit_to("augment-overlay", "riftkit://hud-frame", &frame);
            }
            ticks = (ticks + 1) % if scan { 2 } else { 5 };
            active = playing;
            last = frame;
        }
        *ACTIVE.lock().unwrap() = None;
        dismiss(&app);
    });
}

#[derive(serde::Deserialize)]
pub struct Label {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    pixels: String,
}

impl Frame {
    fn team_label_ok(&self, l: &Label) -> bool {
        l.x >= self.width / 16
            && l.x + l.w <= self.width * 3 / 8
            && l.h <= self.height / 20
            && l.y >= self.height / 6
            && l.y + l.h <= self.height * 7 / 10
    }
    fn bench_label_ok(&self, l: &Label) -> bool {
        l.y + l.h <= self.height * 18 / 100
            && l.x >= self.width / 8
            && l.x + l.w <= self.width * 7 / 8
            && l.w <= self.width / 10
            && l.h <= self.height / 20
    }
    fn skin_label_ok(&self, l: &Label) -> bool {
        l.x >= self.width / 6
            && l.x + l.w <= self.width * 5 / 6
            && l.y >= self.height / 3
            && l.y + l.h <= self.height * 4 / 5
            && l.w <= self.width / 2
            && l.h <= self.height / 5
    }
    fn accepts(&self, kind: &str, labels: &[Label]) -> bool {
        match kind {
            "clear" => return labels.is_empty(),
            "history" => return self.draft && self.team && labels.is_empty(),
            // team：左侧 5 行队友战绩条 + 顶部备战席每个头像的「档位角标 + 小胜率」两个 label（最多 10×2=20），合计上限 25
            "team" if self.draft && self.team && (1..=25).contains(&labels.len()) => {}
            // draft：选人页同屏共存——队友战绩条 + 备战席角标/胜率 + 锁定英雄后的皮肤说明浮层（5 + 10×2 + 1 = 26）
            "draft" if self.draft && self.team && (1..=26).contains(&labels.len()) => {}
            // cards：选人牌面徽章 / 局内海克斯三选一（每张卡只有卡内评级块一层），最多 4 张卡
            "cards" if self.scan && (1..=4).contains(&labels.len()) => {}
            // skin：选人锁定英雄后的皮肤展示页，英雄简要说明浮层（玩法 / 层级胜率 / 高选取率海克斯或主推符文）
            "skin" if self.draft && self.team && (1..=4).contains(&labels.len()) => {}
            // tab：局内按住计分板键时，计分板名字线上的「胜率 / KD」简述 + 行首档位称号 + 段位小字，最多 10 人 × 3
            "tab" if !self.draft && self.tab && (1..=30).contains(&labels.len()) => {}
            // lobby：客户端匹配大厅玩家卡牌下方的战绩卡（本人 + 最多 4 个好友，五格卡槽最多 5 张）
            "lobby" if self.lobby_card && (1..=5).contains(&labels.len()) => {}
            _ => return false,
        }
        labels.iter().all(|l| {
            let base = l.w > 0
                && l.h > 0
                && l.w <= 1100
                && l.h <= 256
                && l.x >= 0
                && l.y >= 0
                && l.x <= self.width - l.w
                && l.y <= self.height - l.h
                && l.pixels.len() <= 4 * (l.w * l.h * 4 + 2) as usize / 3;
            if !base {
                return false;
            }
            match kind {
                "team" => self.team_label_ok(l) || self.bench_label_ok(l),
                "draft" => self.team_label_ok(l) || self.bench_label_ok(l) || self.skin_label_ok(l),
                "tab" => {
                    l.y >= self.height / 6
                        && l.y + l.h <= self.height * 5 / 6
                        && l.h <= self.height / 16
                        && l.w <= self.height / 2
                }
                "lobby" => {
                    // 五格卡槽横排（约 0.025W~0.81W）中下部（0.6H~0.8H），不能飘到别处
                    l.x >= self.width / 50
                        && l.x + l.w <= self.width * 5 / 6
                        && l.y >= self.height * 3 / 5
                        && l.y + l.h <= self.height * 4 / 5
                        && l.w <= self.width / 5
                        && l.h <= self.height / 10
                }
                "skin" => self.skin_label_ok(l),
                "cards" => {
                    // 卡牌区域（中段上下）：卡内评级信息块 + 卡片正上方短说明框
                    l.w <= self.width / 3
                        && l.h <= self.height / 5
                        && l.y >= self.height / 12
                        && l.y + l.h <= self.height * 92 / 100
                        && l.x >= self.width / 12
                        && l.x + l.w <= self.width * 11 / 12
                }
                _ => l.w <= self.width / 4 && l.h <= self.height / 10 && l.y >= self.height / 4,
            }
        })
    }
}

// 使用独立小位图，既没有跨行的矩形底板，也不依赖 WebView 透明合成或窗口裁剪。
// 分层窗口放进线程本地池里复用：更新时只换位图与位置（UpdateLayeredWindow），
// 不再每次刷新都 CreateWindowEx / DestroyWindow，按住 Tab 时文字条切换更跟手、不闪。
fn create_badge_window() -> windows::core::Result<HWND> {
    unsafe {
        CreateWindowExW(
            WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW,
            windows::core::w!("STATIC"),
            windows::core::w!("RiftKit HUD"),
            WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            None,
            None,
        )
    }
}

fn update_badge_window(hwnd: HWND, frame: &Frame, l: &Label) -> windows::core::Result<()> {
    let mut data = STANDARD
        .decode(&l.pixels)
        .map_err(|_| windows::core::Error::from(windows::Win32::Foundation::E_INVALIDARG))?;
    if data.len() != (l.w * l.h * 4) as usize {
        return Err(windows::Win32::Foundation::E_INVALIDARG.into());
    }
    for px in data.chunks_exact_mut(4) {
        px.swap(0, 2);
        let alpha = px[3] as u16;
        for ch in &mut px[..3] {
            *ch = ((*ch as u16 * alpha + 127) / 255) as u8;
        }
    }
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: l.w,
            biHeight: -l.h,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    let size = SIZE { cx: l.w, cy: l.h };
    let pos = POINT {
        x: frame.x + l.x,
        y: frame.y + l.y,
    };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    unsafe {
        let mut bits = std::ptr::null_mut();
        let bitmap = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() || bits.is_null() {
            let _ = DeleteObject(bitmap.into());
            if !dc.is_invalid() {
                let _ = DeleteDC(dc);
            }
            return Err(windows::core::Error::from_thread());
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), bits.cast(), data.len());
        let prev = SelectObject(dc, bitmap.into());
        let result = UpdateLayeredWindow(
            hwnd,
            None,
            Some(&pos),
            Some(&size),
            Some(dc),
            Some(&POINT::default()),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        );
        SelectObject(dc, prev);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(dc);
        result?;
    }
    Ok(())
}

pub fn present(
    win: WebviewWindow,
    epoch: u64,
    kind: String,
    labels: Vec<Label>,
) -> Result<(), String> {
    if win.label() != "augment-overlay" {
        return Ok(());
    }
    let app = win.app_handle().clone();
    let schedule_app = app.clone();
    app.run_on_main_thread(move || {
        let Some(f) = ACTIVE.lock().unwrap().clone().filter(|f| f.epoch == epoch) else {
            return;
        };
        let snapshot = win.state::<crate::AppRuntime>().state.snapshot();
        let phase_ok = if f.draft {
            snapshot.status.phase == ClientPhase::ChampSelect
        } else if f.lobby_card {
            matches!(
                snapshot.status.phase,
                ClientPhase::Lobby | ClientPhase::Matchmaking
            )
        } else {
            snapshot.status.phase == ClientPhase::InGame
        };
        let bounds = [f.x, f.y, f.width, f.height];
        let reject = if snapshot.session_id != f.generation {
            Some("session")
        } else if !phase_ok {
            Some("phase")
        } else if foreground_client_bounds(f.draft || f.lobby_card) != Some(bounds) {
            Some("foreground")
        } else if kind == "cards" && snapshot.status.current_queue_id != Some(2400) {
            Some("queue")
        } else {
            None
        };
        if let Some(reason) = reject {
            crate::game_ui::diag(
                "present",
                &format!(
                    "reject kind={kind} epoch={epoch} reason={reason} draft={} tab={}",
                    f.draft, f.tab
                ),
            );
            if reason == "foreground" {
                // 切换窗口 / 分辨率变化的瞬时帧：稍等新内容重画，别立刻把整片徽章清掉
                schedule_clear_badges(&schedule_app, 900);
            } else {
                cancel_pending_clear();
                clear_badges();
                hide_history(&win);
            }
            return;
        }
        cancel_pending_clear();
        if kind == "renew" && f.scan {
            let mut stamp = CARDS_AT.lock().unwrap();
            if stamp.is_some() {
                *stamp = Some(Instant::now());
            }
            return;
        }
        *CARDS_AT.lock().unwrap() = None;
        hide_history(&win);
        let accepted = f.accepts(&kind, &labels);
        crate::game_ui::diag(
            "present",
            &format!(
                "kind={kind} n={} accepted={accepted} draft={} tab={} scan={}",
                labels.len(),
                f.draft,
                f.tab,
                f.scan
            ),
        );
        if !accepted {
            clear_badges();
            return;
        }
        if kind == "history" {
            clear_badges();
            if let Ok(hwnd) = win.hwnd() {
                let w = (f.width * 58 / 100).min(1500);
                let h = (f.height * 70 / 100).min(1050);
                unsafe {
                    let _ = SetWindowPos(
                        hwnd,
                        Some(HWND_TOPMOST),
                        f.x + (f.width - w) / 2,
                        f.y + (f.height - h) / 2,
                        w,
                        h,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                }
            }
            return;
        }
        BADGES.with(|pool| {
            let mut pool = pool.borrow_mut();
            let mut failed = false;
            let mut used = 0usize;
            for label in &labels {
                if used == pool.len() {
                    match create_badge_window() {
                        Ok(hwnd) => pool.push(hwnd),
                        Err(_) => {
                            failed = true;
                            break;
                        }
                    }
                }
                let hwnd = pool[used];
                if update_badge_window(hwnd, &f, label).is_err() {
                    failed = true;
                    break;
                }
                if unsafe {
                    SetWindowPos(
                        hwnd,
                        Some(HWND_TOPMOST),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    )
                }
                .is_err()
                {
                    failed = true;
                    break;
                }
                used += 1;
            }
            let visible = if failed { 0 } else { used };
            for hwnd in pool.iter().skip(visible) {
                unsafe {
                    let _ = ShowWindow(*hwnd, SW_HIDE);
                }
            }
            if failed {
                return;
            }
        });
        if kind == "cards" {
            *CARDS_AT.lock().unwrap() = Some(Instant::now());
        }
    })
    .map_err(|e| e.to_string())
}

#[test]
fn no_draft_badges_in_game() {
    let mut f = Frame {
        x: 0,
        y: 0,
        width: 2400,
        height: 1350,
        team: true,
        draft: true,
        scan: false,
        tab: false,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        lobby_card: false,
        match_id: None,
    };
    let mut rows: Vec<_> = (0..5)
        .map(|i| Label {
            x: 243,
            y: 296 + i * 146,
            w: 310,
            h: 29,
            pixels: String::new(),
        })
        .collect();
    assert!(f.accepts("team", &rows));
    assert!(f.accepts("history", &[]));
    assert!(!f.accepts("team", &[]));
    rows[0].h = 622;
    assert!(!f.accepts("team", &rows));
    rows[0].h = 29;
    f.draft = false;
    assert!(!f.accepts("team", &rows));
    assert!(!f.accepts("history", &[]));
    assert!(!f.accepts("cards", &rows[..2]));
    f.scan = true;
    assert!(!f.accepts("cards", &[]));
    assert!(f.accepts("cards", &rows[..1]));
    assert!(f.accepts("cards", &rows[1..3]));
}

/// 局内海克斯三选一：每张卡只有一个卡内评级 label，最多 4 张卡；越界/超宽拒绝
#[test]
fn accepts_ingame_augment_card_labels() {
    let mut f = Frame {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        team: false,
        draft: false,
        scan: true,
        tab: false,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        lobby_card: false,
        match_id: None,
    };
    let label = |x: i32, y: i32, w: i32, h: i32| Label {
        x,
        y,
        w,
        h,
        pixels: String::new(),
    };
    let mut two = vec![label(260, 300, 420, 160), label(560, 300, 420, 160)];
    assert!(f.accepts("cards", &two));
    // 四张卡 = 4 个放行，第 5 个拒绝
    let mut four: Vec<Label> = (0..4)
        .map(|i| label(260 + i * 300, 300, 280, 100))
        .collect();
    assert!(f.accepts("cards", &four));
    four.push(label(260, 300, 280, 100));
    assert!(!f.accepts("cards", &four));
    // 卡内信息块掉到屏幕底部 / 顶出安全带 / 超过 1/3 屏宽都拒绝
    two[1].y = 900;
    assert!(!f.accepts("cards", &two));
    two[1].y = 300;
    two[0].y = 60;
    assert!(!f.accepts("cards", &two));
    two[0].y = 120;
    two[1].w = 700;
    assert!(!f.accepts("cards", &two));
    // 选人阶段没有扫描（scan=false）不接受局内 cards
    f.scan = false;
    assert!(!f.accepts("cards", &two));
}

/// 选人锁定英雄后的皮肤展示区说明浮层：只在 draft+team 接受单个居中浮层
#[test]
fn accepts_skin_info_in_draft_team_only() {
    let mut f = Frame {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        team: true,
        draft: true,
        scan: false,
        tab: false,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        lobby_card: false,
        match_id: None,
    };
    let label = |x: i32, y: i32, w: i32, h: i32| Label {
        x,
        y,
        w,
        h,
        pixels: String::new(),
    };
    // 2560 屏上 760×137 的说明浮层缩到 1920×1080：宽 570 高 103
    let skin = vec![label(675, 540, 570, 103)];
    assert!(f.accepts("skin", &skin));
    // 高度超过 1/5 屏高或太靠边拒绝
    assert!(!f.accepts("skin", &[label(675, 540, 570, 260)]));
    assert!(!f.accepts("skin", &[label(20, 540, 570, 103)]));
    // 超过 4 个图层 / 0 个拒绝
    let five: Vec<Label> = (0..5).map(|_| label(675, 540, 570, 103)).collect();
    assert!(!f.accepts("skin", &five));
    assert!(!f.accepts("skin", &[]));
    // 非选人 / 没有队伍界面不接受
    f.draft = false;
    assert!(!f.accepts("skin", &skin));
    f.draft = true;
    f.team = false;
    assert!(!f.accepts("skin", &skin));
}

/// 备战席药丸：顶部安全带内放行，超出 y<=0.18H 或过宽都拒绝
#[test]
fn accepts_bench_badges_only_in_top_band() {
    let mut f = Frame {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        team: true,
        draft: true,
        scan: false,
        tab: false,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        lobby_card: false,
        match_id: None,
    };
    let mut bench: Vec<_> = (0..10)
        .map(|i| Label {
            x: 320 + i * 130,
            y: 160,
            w: 120,
            h: 20,
            pixels: String::new(),
        })
        .collect();
    assert!(f.accepts("team", &bench));
    // 压到倒计时条（y+h 超过 0.18H）就拒绝。用靠右的第 6 格，避免落进左侧队友栏区域
    bench[5].y = 190;
    assert!(!f.accepts("team", &bench));
    bench[5].y = 160;
    // 药丸太宽（超过 1/10 屏宽）拒绝
    bench[0].w = 200;
    assert!(!f.accepts("team", &bench));
    bench[0].w = 120;
    // 混合「左侧 5 行战绩条 + 顶部备战席 10 个胜率」共 15 个仍放行
    let mut mixed: Vec<_> = (0..5)
        .map(|i| Label {
            x: 200,
            y: 220 + i * 120,
            w: 250,
            h: 24,
            pixels: String::new(),
        })
        .collect();
    mixed.extend(bench);
    assert!(f.accepts("team", &mixed));
    // 每个备战席头像再加一枚左上角角标（10 个）：共 25 个放行
    let corners: Vec<_> = (0..10)
        .map(|i| Label {
            x: 320 + i * 130,
            y: 82,
            w: 24,
            h: 24,
            pixels: String::new(),
        })
        .collect();
    mixed.extend(corners);
    assert!(f.accepts("team", &mixed));
    // 超过 25 个拒绝
    mixed.push(Label {
        x: 200,
        y: 400,
        w: 250,
        h: 24,
        pixels: String::new(),
    });
    assert!(!f.accepts("team", &mixed));
    // 选人帧不允许 tab 类型
    assert!(!f.accepts(
        "tab",
        &[Label {
            x: 100,
            y: 500,
            w: 240,
            h: 26,
            pixels: String::new()
        }]
    ));
    // 局内帧：tab 类型放行，但必须落在中段安全带内
    f.draft = false;
    f.team = false;
    f.tab = true;
    let ok: Vec<_> = (0..5)
        .map(|i| Label {
            x: 80,
            y: 300 + i * 62,
            w: 240,
            h: 26,
            pixels: String::new(),
        })
        .collect();
    assert!(f.accepts("tab", &ok));
    let bad = vec![Label {
        x: 80,
        y: 20,
        w: 240,
        h: 26,
        pixels: String::new(),
    }];
    assert!(!f.accepts("tab", &bad));
    assert!(!f.accepts("tab", &[]));
}

/// 大厅战绩卡：只在匹配大厅帧放行；最多 5 张（本人 + 4 个好友），横排落在五格卡槽区域内
#[test]
fn accepts_lobby_cards_across_five_slots() {
    let mut f = Frame {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        team: false,
        draft: false,
        scan: false,
        tab: false,
        lobby_card: true,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        match_id: None,
    };
    let label = |x: i32| Label {
        x,
        y: 710,
        w: 300,
        h: 91,
        pixels: String::new(),
    };
    let ok = vec![label(647)];
    assert!(f.accepts("lobby", &ok));
    assert!(!f.accepts("lobby", &[]));
    // 五格卡槽（1920×1080 下标定 x≈47/347/647/947/1247，步进 300）
    let five: Vec<Label> = [47, 347, 647, 947, 1247].into_iter().map(label).collect();
    assert!(f.accepts("lobby", &five));
    // 超过 5 张拒绝
    let six: Vec<Label> = [47, 347, 647, 947, 1247, 647]
        .into_iter()
        .map(label)
        .collect();
    assert!(!f.accepts("lobby", &six));
    // 飘到顶部/左边越界/右边越界都拒绝
    let mut top = label(647);
    top.y = 100;
    assert!(!f.accepts("lobby", &[top]));
    assert!(!f.accepts("lobby", &[label(10)]));
    assert!(!f.accepts("lobby", &[label(1350)]));
    // 非大厅帧不放行；大厅帧也不放行 tab 等其它类型
    f.lobby_card = false;
    assert!(!f.accepts("lobby", &ok));
    f.lobby_card = true;
    assert!(!f.accepts("tab", &ok));
    // 4K 物理像素（卡高 128）仍通过基础尺寸检查，超高拒绝
    let big = Frame {
        x: 0,
        y: 0,
        width: 3840,
        height: 2160,
        team: false,
        draft: false,
        scan: false,
        tab: false,
        lobby_card: true,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        match_id: None,
    };
    let ok4k = vec![Label {
        x: 1295,
        y: 1420,
        w: 599,
        h: 182,
        pixels: String::new(),
    }];
    assert!(big.accepts("lobby", &ok4k));
    let tall = vec![Label {
        x: 1295,
        y: 1420,
        w: 599,
        h: 300,
        pixels: String::new(),
    }];
    assert!(!big.accepts("lobby", &tall));
}

#[cfg(windows)]
#[test]
fn lobby_page_text_matches_search_or_cancel_button() {
    // 系统 OCR 常把中文识别成带空格的「寻 找 对 局」
    assert!(lobby_page_text_matches("寻 找 对 局"));
    assert!(lobby_page_text_matches("取消排队"));
    // 个人资料页 / 加载页的底部区域没有这些字样
    assert!(!lobby_page_text_matches(""));
    assert!(!lobby_page_text_matches("加载中，请稍候"));
    assert!(!lobby_page_text_matches("总览 成就 排位 精彩集锦"));
}

#[test]
fn native_badge_has_only_its_own_bounds() {
    let f = Frame {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        team: true,
        draft: true,
        scan: false,
        tab: false,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        lobby_card: false,
        match_id: None,
    };
    let label = Label {
        x: 200,
        y: 235,
        w: 264,
        h: 24,
        pixels: STANDARD.encode(vec![122u8; 264 * 24 * 4]),
    };
    let hwnd = create_badge_window().unwrap();
    update_badge_window(hwnd, &f, &label).unwrap();
    unsafe {
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).unwrap();
        assert!(!IsWindowVisible(hwnd).as_bool());
        assert_eq!(
            (rect.left, rect.top, rect.right, rect.bottom),
            (200, 235, 464, 259)
        );
        DestroyWindow(hwnd).unwrap();
    }
}

#[test]
fn native_history_cannot_outlive_draft() {
    unsafe {
        let hwnd = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            windows::core::w!("STATIC"),
            windows::core::w!("RiftKit offscreen test"),
            WS_POPUP,
            -32000,
            -32000,
            1,
            1,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        SetWindowPos(
            hwnd,
            None,
            -32000,
            -32000,
            1,
            1,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        .unwrap();
        assert!(IsWindowVisible(hwnd).as_bool());
        hide_hwnd(hwnd);
        assert!(!IsWindowVisible(hwnd).as_bool());
        DestroyWindow(hwnd).unwrap();
    }
}

#[test]
fn build_sources_keep_panel_for_respawn_and_death() {
    assert!(BuildSources {
        death: true,
        ..Default::default()
    }
    .any());
    assert!(BuildSources {
        respawn: true,
        ..Default::default()
    }
    .any());
    assert!(!BuildSources::default().any());
}

#[test]
fn fountain_hint_only_after_five_seconds_alive_in_fountain() {
    let now = Instant::now();
    let fresh = now - Duration::from_millis(4200);
    let due = now - Duration::from_secs(5);
    // 不到 5 秒、面板不可见或已阵亡时不提醒
    assert!(!fountain_hint_due(true, false, Some(fresh), now));
    assert!(!fountain_hint_due(false, false, Some(due), now));
    assert!(!fountain_hint_due(true, true, Some(due), now));
    assert!(!fountain_hint_due(true, false, None, now));
    // 存活且已待满 5 秒才提醒
    assert!(fountain_hint_due(true, false, Some(due), now));
}

#[test]
fn reads_self_dead_from_live_game_data() {
    let data = serde_json::json!({
        "activePlayer": { "riotIdGameName": "不进女色", "summonerName": "不进女色" },
        "allPlayers": [
            { "riotIdGameName": "不进女色", "summonerName": "不进女色", "isDead": true },
            { "riotIdGameName": "Faker", "summonerName": "Faker", "isDead": false }
        ]
    });
    assert_eq!(self_is_dead(&data), Some(true));
    // activePlayer 带 #标签、allPlayers 不带时也能匹配
    let tagged = serde_json::json!({
        "activePlayer": { "riotIdGameName": "不进女色#86813" },
        "allPlayers": [
            { "riotIdGameName": "Faker", "isDead": false },
            { "riotIdGameName": "不进女色", "isDead": false }
        ]
    });
    assert_eq!(self_is_dead(&tagged), Some(false));
    // 单人自定义/训练：名字对不上也取唯一玩家
    let solo = serde_json::json!({
        "activePlayer": { "summonerName": "Player" },
        "allPlayers": [{ "championName": "Annie", "isDead": true }]
    });
    assert_eq!(self_is_dead(&solo), Some(true));
    // 缺字段或找不到人：返回 None，保留上一状态而不是误判存活
    assert_eq!(self_is_dead(&serde_json::json!({ "allPlayers": [] })), None);
    assert_eq!(
        self_is_dead(&serde_json::json!({
            "activePlayer": { "riotIdGameName": "A" },
            "allPlayers": [{ "riotIdGameName": "B", "isDead": true }, { "riotIdGameName": "C", "isDead": true }]
        })),
        None
    );
    assert!(dead_for_douyin(true, None));
    assert!(dead_for_douyin(true, Some(3.0)));
    assert!(!dead_for_douyin(true, Some(1.8)));
    assert!(!dead_for_douyin(false, Some(0.0)));
    // 大乱斗/海斗/斗魂没有回城键，不按回城触发出装面板；排位/匹配/未知模式允许
    assert!(!game_allows_recall(
        &serde_json::json!({ "gameData": { "gameMode": "KIWI" } })
    ));
    assert!(!game_allows_recall(
        &serde_json::json!({ "gameData": { "gameMode": "ARAM" } })
    ));
    assert!(!game_allows_recall(
        &serde_json::json!({ "gameData": { "gameMode": "CHERRY" } })
    ));
    assert!(game_allows_recall(
        &serde_json::json!({ "gameData": { "gameMode": "CLASSIC" } })
    ));
    assert!(game_allows_recall(&serde_json::json!({})));
}

/// 名字线简述 + 行首称号 + 段位共 30 个 label 仍放行，超过 30 个拒绝
#[test]
fn accepts_tab_notes_with_tier_tags() {
    let mut f = Frame {
        x: 0,
        y: 0,
        width: 3840,
        height: 2160,
        team: false,
        draft: false,
        scan: false,
        tab: true,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        lobby_card: false,
        match_id: None,
    };
    let many = |count: usize| -> Vec<Label> {
        (0..count)
            .map(|i| Label {
                x: 120 + (i % 2) as i32 * 3000,
                y: 642 + ((i / 2) % 5) as i32 * 125,
                w: 112,
                h: 42,
                pixels: String::new(),
            })
            .collect()
    };
    let labels = many(30);
    assert!(f.accepts("tab", &labels));
    assert!(!f.accepts("tab", &many(31)));
    // 称号落在行内 ID 线附近，必须仍在中段安全带内
    let out = vec![Label {
        x: 120,
        y: 100,
        w: 112,
        h: 42,
        pixels: String::new(),
    }];
    assert!(!f.accepts("tab", &out));
    f.tab = false;
    assert!(!f.accepts("tab", &labels));
}

#[test]
fn accepts_draft_combined_team_bench_and_skin_labels() {
    let mut f = Frame {
        x: 0,
        y: 0,
        width: 2400,
        height: 1350,
        team: true,
        draft: true,
        scan: false,
        tab: false,
        champion: None,
        epoch: 1,
        generation: 1,
        lobby: None,
        lobby_card: false,
        match_id: None,
    };
    let make = || -> Vec<Label> {
        // 5 张队友战绩条
        let mut v: Vec<Label> = (0..5)
            .map(|i| Label {
                x: 243,
                y: 296 + i * 146,
                w: 310,
                h: 29,
                pixels: String::new(),
            })
            .collect();
        // 备战席 10 格：角标 + 胜率
        for i in 0..10 {
            v.push(Label {
                x: 648 + i * 96,
                y: 25,
                w: 38,
                h: 38,
                pixels: String::new(),
            });
            v.push(Label {
                x: 650 + i * 96,
                y: 118,
                w: 90,
                h: 30,
                pixels: String::new(),
            });
        }
        // 锁定英雄后的皮肤说明浮层（居中）
        v.push(Label {
            x: 632,
            y: 661,
            w: 960,
            h: 190,
            pixels: String::new(),
        });
        v
    };
    let labels = make();
    assert_eq!(labels.len(), 26);
    assert!(f.accepts("draft", &labels));
    // 多一个 / 位置不对都拒绝
    let mut too_many = make();
    too_many.push(Label {
        x: 243,
        y: 296,
        w: 310,
        h: 29,
        pixels: String::new(),
    });
    assert!(!f.accepts("draft", &too_many));
    let bad = vec![Label {
        x: 10,
        y: 10,
        w: 100,
        h: 30,
        pixels: String::new(),
    }];
    assert!(!f.accepts("draft", &bad));
    assert!(!f.accepts("draft", &[]));
    f.draft = false;
    assert!(!f.accepts("draft", &labels));
}

#[test]
fn spell_timer_warns_once_at_five_seconds_and_expires() {
    let now = Instant::now();
    let mut timers = vec![SpellTimer {
        key: "CHAOS|盲僧|LeeSin|0".into(),
        champion: "盲僧".into(),
        spell_id: 4,
        spell_name: "闪现".into(),
        ends_at: now + Duration::from_secs(300),
        warned: false,
    }];
    let mut alerts = VecDeque::new();
    // 还剩 6 秒时不提醒
    collect_due_alerts(&mut timers, now + Duration::from_secs(294), &mut alerts);
    assert!(alerts.is_empty());
    // 进入 5 秒区提醒一次
    collect_due_alerts(&mut timers, now + Duration::from_secs(295), &mut alerts);
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].champion, "盲僧");
    assert_eq!(alerts[0].spell_name, "闪现");
    assert_eq!(alerts[0].seconds, 5);
    // 同一次计时不重复提醒
    collect_due_alerts(&mut timers, now + Duration::from_secs(297), &mut alerts);
    assert_eq!(alerts.len(), 1);
    // 到点自动移除，也不再补提醒
    collect_due_alerts(&mut timers, now + Duration::from_secs(301), &mut alerts);
    assert!(timers.is_empty());
    assert_eq!(alerts.len(), 1);
}

#[test]
fn spell_timer_short_cooldown_alerts_immediately_with_real_seconds() {
    let now = Instant::now();
    let mut timers = vec![SpellTimer {
        key: "k".into(),
        champion: "锤石".into(),
        spell_id: 4,
        spell_name: "闪现".into(),
        ends_at: now + Duration::from_millis(4_200),
        warned: false,
    }];
    let mut alerts = VecDeque::new();
    collect_due_alerts(&mut timers, now, &mut alerts);
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].seconds, 5);
}

#[test]
fn spell_dock_stays_hidden_until_live_game_ready() {
    // 关闭总开关时无论什么状态都不显示
    assert!(!spell_dock_should_show(true, false, false, false, true));
    assert!(!spell_dock_should_show(true, false, true, true, true));
    // 加载页阶段 live_ready=false：即使开着直接浮现/按住 Tab 也不显示
    assert!(!spell_dock_should_show(false, true, false, false, true));
    assert!(!spell_dock_should_show(false, true, true, true, true));
    // 真正进入地图后：直接浮现看 dock_on；按住 Tab 时必定显示（即使 dock_on=false）
    assert!(spell_dock_should_show(true, true, false, false, true));
    assert!(!spell_dock_should_show(true, true, false, false, false));
    assert!(spell_dock_should_show(true, true, false, true, false));
    assert!(spell_dock_should_show(true, true, true, true, false));
    assert!(!spell_dock_should_show(true, true, true, false, true));
}

#[test]
fn spell_dock_rect_sits_left_of_minimap_and_alert_is_top_60_percent() {
    // 1920×1080、小地图默认大小：侧栏停在最右侧、小地图与敌方头像上方，不挡 Tab 计分板
    let (dx, dy, dw, dh) = spell_dock_rect(0, 0, 1920, 1080, 1.0, 1.0);
    assert_eq!(dw, 162);
    assert_eq!(dh, 282);
    assert_eq!(dx, 1920 - 12 - 162);
    assert_eq!(dy, 1080 - 12 - 264 - 64 - 12 - 282);
    assert!(dx + dw <= 1920);
    assert!(dy + dh <= 1080);

    // 小地图放大到 1.5 倍：侧栏自动往上让位，不压地图与头像
    let (_, by, _, _) = spell_dock_rect(0, 0, 1920, 1080, 1.0, 1.5);
    assert!(by < dy);
    // 小地图缩小到 0.75 倍：侧栏下移贴近小地图上方
    let (_, sy, _, _) = spell_dock_rect(0, 0, 1920, 1080, 1.0, 0.75);
    assert!(sy > dy);

    // 就绪提醒：屏幕上方偏上、水平 60% 居中（中心 1152），加宽加大更显眼
    let (ax, ay, aw, ah) = spell_alert_rect(0, 0, 1920, 1080, 1.0);
    assert_eq!(aw, 440);
    assert_eq!(ah, 62);
    assert_eq!(ax + aw / 2, (1920.0_f64 * 0.60).round() as i32);
    assert_eq!(ay, (1080.0_f64 * 0.105).round() as i32);
    assert!(ay < 1080 / 3);
}

#[test]
fn death_douyin_opens_on_death_closes_on_respawn_and_respects_manual_close() {
    let mut state = DeathDouyinState {
        prev_dead: false,
        shown: false,
    };
    // 未开启时不动作
    assert_eq!(
        decide_death_douyin(&mut state, false, true, true),
        DeathDouyinAction::None
    );
    // 开启且阵亡：首次进入死亡触发打开
    assert_eq!(
        decide_death_douyin(&mut state, true, true, true),
        DeathDouyinAction::Open
    );
    // 同一波死亡期间不重复弹出（就算用户手动关掉也不反复弹）
    assert_eq!(
        decide_death_douyin(&mut state, true, true, true),
        DeathDouyinAction::None
    );
    // 复活：关闭抖音并切回游戏
    assert_eq!(
        decide_death_douyin(&mut state, true, true, false),
        DeathDouyinAction::Close { restore_game: true }
    );
    // 再次阵亡：重新打开
    assert_eq!(
        decide_death_douyin(&mut state, true, true, true),
        DeathDouyinAction::Open
    );
    // 对局结束：关闭抖音但不切回已退出的游戏
    assert_eq!(
        decide_death_douyin(&mut state, true, false, false),
        DeathDouyinAction::Close {
            restore_game: false
        }
    );
    // 单双排(420)与灵活组排(440)绝不触发，非排位模式正常触发
    assert!(!death_douyin_allowed_in_queue(Some(420)));
    assert!(!death_douyin_allowed_in_queue(Some(440)));
    assert!(death_douyin_allowed_in_queue(Some(450)));
    assert!(death_douyin_allowed_in_queue(Some(2400)));
    assert!(death_douyin_allowed_in_queue(None));
}
