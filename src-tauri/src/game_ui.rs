//! 读取玩家本机的 HUD 设置：全局 UI 缩放、计分板镜像、计分板按键。
//!
//! 数据来自两个文件（都在 `<英雄联盟安装目录>\Game\Config\`）：
//! - `game.cfg` 的 `[HUD]` 段：`GlobalScale`、`MirroredScoreboard`
//! - `PersistedSettings.json`：`HUDEvents → evtHoldShowScoreBoard`（玩家可能改过键）
//!
//! 只读、不写；读不到就退回默认值，绝不因为解析失败影响对局内其它功能。

use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub struct GameUiPrefs {
    /// 界面缩放（全局 HUD 比例）。实测本机 0.5000，范围约 0.5 ~ 2.0。
    pub global_scale: f32,
    /// 计分板是否使用镜像布局（1 = 按己方视角镜像，己方固定左列；0 = 固定蓝左红右）。
    pub mirrored: bool,
    /// 计分板按键的归一化名字：`Tab` / `Space` / `Ctrl` / `CapsLock` …
    pub scoreboard_key: String,
    /// 商店开关按键的归一化名字（Input.ini → HUDEvents → evtOpenShop，默认 P）
    pub shop_key: String,
    /// 回城按键的归一化名字（PersistedSettings → evtUseItem7，默认 B）
    pub recall_key: String,
}

impl Default for GameUiPrefs {
    fn default() -> Self {
        Self {
            global_scale: 1.0,
            mirrored: false,
            scoreboard_key: "Tab".into(),
            shop_key: "P".into(),
            recall_key: "B".into(),
        }
    }
}

impl GameUiPrefs {
    /// 计分板按键对应的 Win32 虚拟键码
    pub fn scoreboard_vk(&self) -> i32 {
        vk_for_binding(&self.scoreboard_key)
    }

    /// 商店开关按键对应的 Win32 虚拟键码
    pub fn shop_vk(&self) -> i32 {
        vk_for_binding(&self.shop_key)
    }

    /// 回城按键对应的 Win32 虚拟键码
    pub fn recall_vk(&self) -> i32 {
        vk_for_binding(&self.recall_key)
    }

    /// 收敛到合理区间，避免异常配置把浮层摆到屏幕外
    pub fn clamped_scale(&self) -> f32 {
        self.global_scale.clamp(0.5, 2.0)
    }
}

/// 按键名 → 虚拟键码（只覆盖单键绑定，组合键取首个键）
pub fn vk_for_binding(key: &str) -> i32 {
    match key.trim().to_ascii_lowercase().as_str() {
        "space" | "spacebar" => 0x20,
        "ctrl" | "control" => 0x11,
        "capslock" | "caps" => 0x14,
        "shift" => 0x10,
        "alt" => 0x12,
        other if other.len() == 1 => {
            let ch = other.chars().next().unwrap_or('a');
            let up = ch.to_ascii_uppercase();
            if up.is_ascii_alphanumeric() {
                up as i32
            } else {
                0x09
            }
        }
        _ => 0x09, // Tab
    }
}

/// 从 `game.cfg` 文本里取 `[HUD]` 段的 `GlobalScale` 与 `MirroredScoreboard`。
pub fn parse_game_cfg(text: &str) -> (Option<f32>, Option<bool>) {
    let mut in_hud = false;
    let mut scale = None;
    let mut mirrored = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_hud = line.eq_ignore_ascii_case("[HUD]");
            continue;
        }
        if !in_hud {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let value = v.trim();
        if key.eq_ignore_ascii_case("GlobalScale") {
            scale = value
                .parse::<f32>()
                .ok()
                .filter(|s| s.is_finite() && *s > 0.0);
        } else if key.eq_ignore_ascii_case("MirroredScoreboard") {
            mirrored = value.parse::<i32>().ok().map(|n| n != 0);
        }
    }
    (scale, mirrored)
}

/// 把 `[Tab]` 这类绑定原文归一成 `Tab`；组合键 `[Ctrl] [f]` 只取第一个键。
pub fn normalize_binding(raw: &str) -> Option<String> {
    let inside = raw.trim().trim_start_matches('[');
    let token = inside.split(']').next()?.trim();
    if token.is_empty() {
        return None;
    }
    let lower = token.to_ascii_lowercase();
    let name = match lower.as_str() {
        "space" | "spacebar" => "Space".to_string(),
        "ctrl" | "control" | "lctrl" | "lcontrol" => "Ctrl".to_string(),
        "capslock" | "caps" => "CapsLock".to_string(),
        "shift" => "Shift".to_string(),
        "alt" => "Alt".to_string(),
        _ if token.len() == 1 => token.to_ascii_uppercase(),
        _ => {
            let mut chars = token.chars();
            match chars.next() {
                Some(first) => first.to_ascii_uppercase().to_string() + chars.as_str(),
                None => return None,
            }
        }
    };
    Some(name)
}

/// 从 `PersistedSettings.json` 文本里取指定事件（HUDEvents）的按键绑定。
pub fn parse_input_binding(text: &str, event: &str) -> Option<String> {
    let trimmed = text.trim_start_matches('\u{feff}');
    let value: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    fn walk(v: &serde_json::Value, event: &str) -> Option<String> {
        match v {
            serde_json::Value::Object(map) => {
                if map.get("name").and_then(|n| n.as_str()) == Some(event) {
                    if let Some(raw) = map.get("value").and_then(|x| x.as_str()) {
                        return Some(raw.to_string());
                    }
                }
                map.values().find_map(|child| walk(child, event))
            }
            serde_json::Value::Array(items) => items.iter().find_map(|child| walk(child, event)),
            _ => None,
        }
    }
    let raw = walk(&value, event)?;
    normalize_binding(&raw)
}

/// 从 `PersistedSettings.json` 文本里取 `evtHoldShowScoreBoard` 的绑定。
pub fn parse_scoreboard_binding(text: &str) -> Option<String> {
    parse_input_binding(text, "evtHoldShowScoreBoard")
}

/// 从 `PersistedSettings.json` 文本里取 `evtOpenShop`（商店开关）的绑定。
pub fn parse_shop_binding(text: &str) -> Option<String> {
    parse_input_binding(text, "evtOpenShop")
}

/// 从 `PersistedSettings.json` 文本里取 `evtUseItem7`（回城）的绑定。
pub fn parse_recall_binding(text: &str) -> Option<String> {
    parse_input_binding(text, "evtUseItem7")
}

/// 按文件字节解码：兼容 UTF-8（可能带 BOM）与 UTF-16LE（部分 Windows 配置）。
fn decode_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes)
        .trim_start_matches('\u{feff}')
        .to_string()
}

fn read_text(path: &Path) -> Option<String> {
    std::fs::read(path).ok().map(|b| decode_text(&b))
}

/// 从安装目录读取 HUD 设置；缺哪个文件就用默认值补上。
pub fn load_prefs_from_dir(install_dir: &Path) -> GameUiPrefs {
    let cfg_dir = install_dir.join("Game").join("Config");
    let mut prefs = GameUiPrefs::default();
    if let Some(text) = read_text(&cfg_dir.join("game.cfg")) {
        let (scale, mirrored) = parse_game_cfg(&text);
        if let Some(s) = scale {
            prefs.global_scale = s;
        }
        if let Some(m) = mirrored {
            prefs.mirrored = m;
        }
    }
    if let Some(text) = read_text(&cfg_dir.join("PersistedSettings.json")) {
        if let Some(key) = parse_scoreboard_binding(&text) {
            prefs.scoreboard_key = key;
        }
        if let Some(key) = parse_shop_binding(&text) {
            prefs.shop_key = key;
        }
        if let Some(key) = parse_recall_binding(&text) {
            prefs.recall_key = key;
        }
    }
    prefs
}

/// 2 秒缓存：对局内每几十毫秒轮询一次按键，不能每次都读盘。
static CACHE: LazyLock<Mutex<Option<(Instant, PathBuf, GameUiPrefs)>>> =
    LazyLock::new(|| Mutex::new(None));

pub fn load_prefs_cached(install_dir: &Path) -> GameUiPrefs {
    if let Ok(guard) = CACHE.lock() {
        if let Some((at, dir, prefs)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(2) && dir == install_dir {
                return prefs.clone();
            }
        }
    }
    let prefs = load_prefs_from_dir(install_dir);
    if let Ok(mut guard) = CACHE.lock() {
        *guard = Some((Instant::now(), install_dir.to_path_buf(), prefs.clone()));
    }
    prefs
}

/// 写一条 HUD 诊断日志（logs/hud.log）：定位局内 Tab 面板 / 附着条「没反应」时看这里。
/// 记录进入对局的 frame、计分板键按下/松开、tab-state 是否发出、present_hud 是否被拒。
pub fn diag(scope: &str, message: &str) {
    use std::io::Write;
    let dir = crate::core::resolve_app_paths().logs_dir;
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("hud.log"))
    {
        let _ = writeln!(
            file,
            "[{}] [{scope}] {message}",
            crate::timefmt::now_rfc3339()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hud_section_from_game_cfg() {
        let sample = "[General]\nGlobalScale=1.5\n[HUD]\nShowStatsPanel_StatStones=0\nGlobalScale=0.5000\nMirroredScoreboard=1\n[Other]\nGlobalScale=0.2\n";
        let (scale, mirrored) = parse_game_cfg(sample);
        // 只认 [HUD] 段里的值
        assert_eq!(scale, Some(0.5));
        assert_eq!(mirrored, Some(true));
    }

    #[test]
    fn missing_or_broken_values_fall_back() {
        let (scale, mirrored) = parse_game_cfg("[HUD]\nGlobalScale=abc\nMirroredScoreboard=0\n");
        assert_eq!(scale, None);
        assert_eq!(mirrored, Some(false));
        assert_eq!(parse_scoreboard_binding("not json"), None);
    }

    #[test]
    fn reads_scoreboard_binding_from_persisted_settings() {
        let sample = r#"{"files":[{"name":"Input.ini","sections":[{"name":"HUDEvents","settings":[
            {"name":"evtHoldShowScoreBoard","value":"[Tab]"},
            {"name":"evtOpenShop","value":"[p]"},
            {"name":"evtUseItem7","value":"[b]"},
            {"name":"evtToggleFPSAndLatency","value":"[Ctrl] [f]"}]}]}]}"#;
        assert_eq!(parse_scoreboard_binding(sample).as_deref(), Some("Tab"));
        assert_eq!(parse_shop_binding(sample).as_deref(), Some("P"));
        assert_eq!(parse_recall_binding(sample).as_deref(), Some("B"));
        assert_eq!(GameUiPrefs::default().recall_vk(), 0x42);
        assert_eq!(parse_recall_binding("not json"), None);
        assert_eq!(vk_for_binding("P"), 0x50);
        assert_eq!(normalize_binding("[Space]").as_deref(), Some("Space"));
        assert_eq!(normalize_binding("[Ctrl] [f]").as_deref(), Some("Ctrl"));
        assert_eq!(normalize_binding("[x]").as_deref(), Some("X"));
        assert_eq!(normalize_binding(""), None);
    }

    #[test]
    fn vk_codes_cover_supported_keys() {
        assert_eq!(vk_for_binding("Tab"), 0x09);
        assert_eq!(vk_for_binding("Space"), 0x20);
        assert_eq!(vk_for_binding("Ctrl"), 0x11);
        assert_eq!(vk_for_binding("CapsLock"), 0x14);
        assert_eq!(vk_for_binding("A"), 0x41);
        assert_eq!(vk_for_binding("???"), 0x09);
    }

    #[test]
    fn clamps_absurd_scale() {
        let p = GameUiPrefs {
            global_scale: 9.0,
            ..Default::default()
        };
        assert_eq!(p.clamped_scale(), 2.0);
        let q = GameUiPrefs {
            global_scale: 0.1,
            ..Default::default()
        };
        assert_eq!(q.clamped_scale(), 0.5);
    }
}
