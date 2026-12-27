/**
 * 局内快捷键：设置页的键位模型 + 浏览器按键到 Windows VK 的映射。
 * 只保存 VK 数字，交给 Rust 的低级键盘钩子读取；不注入按键、不改游戏设置。
 */

export type HudHotkeyAction = "scoreboard" | "spellTimer";
type SpellTimerMode = "direct" | "tab";
type HudHotkeyField = "scoreboardVk" | "spellTimerVk";

export interface HudHotkeysConfig {
  /** 总开关：关掉后局内面板和快捷键一起停用 */
  enabled: boolean;
  /** 0 = 跟随游戏内计分板键（默认 Tab）；按住同时显示计分板注释与战况分析 */
  scoreboardVk: number;
  buildVk: number;
  /** 敌方技能计时总开关：关掉后不显示右下角技能计时栏与提醒 */
  spellTimerEnabled: boolean;
  /** 游戏提示总开关：关掉后不显示底部战况洞察条与左侧出装跟随浮窗 */
  inGameTipsEnabled: boolean;
  /** 段位与档位（等马）显示开关：关掉后按 Tab 不在计分板内显示段位与档位徽章 */
  tabBadgesEnabled: boolean;
  /** 敌方技能计时显示方式：direct = 进游戏直接浮现（热键收起/展开），tab = 跟随 Tab 显示 */
  spellTimerMode: SpellTimerMode;
  /** 阵亡时自动打开默认浏览器刷视频，复活后自动暂停并切回游戏 */
  deathDouyinEnabled: boolean;
  /** 阵亡刷视频的目标网址（默认抖音推荐流，可改 B 站或自定义网址） */
  deathDouyinUrl: string;
  /** 直接浮现模式下收起/展开技能计时栏的按键（默认 F7，避开游戏 F9 锁屏键） */
  spellTimerVk: number;
  /** 一次性迁移标记：把老版本默认 F9(0x78) 迁到 F7(0x76) */
  spellTimerF7Migrated?: boolean;
}

export const DEFAULT_HUD_HOTKEYS: HudHotkeysConfig = {
  enabled: true,
  scoreboardVk: 0,
  buildVk: 0x77,
  spellTimerEnabled: true,
  inGameTipsEnabled: true,
  tabBadgesEnabled: true,
  spellTimerMode: "direct",
  deathDouyinEnabled: false,
  deathDouyinUrl: "https://www.douyin.com/",
  spellTimerVk: 0x76,
  spellTimerF7Migrated: true,
};

export const HOTKEY_FIELD: Record<HudHotkeyAction, HudHotkeyField> = {
  scoreboard: "scoreboardVk",
  spellTimer: "spellTimerVk",
};

export const HUD_HOTKEY_ACTIONS: ReadonlyArray<{
  id: HudHotkeyAction;
  label: string;
  description: string;
}> = [
  { id: "scoreboard", label: "本局战力 + 战况分析", description: "按住同时显示计分板段位/档位与下方战况分析，松开收起" },
  { id: "spellTimer", label: "敌方技能计时开关", description: "直接浮现模式下按一下收起 / 再按展开（按住 TAB 必现）" },
];

const CODE_TO_VK: Record<string, number> = {
  Tab: 0x09,
  Space: 0x20,
  Enter: 0x0d,
  NumpadEnter: 0x0d,
  Backspace: 0x08,
  CapsLock: 0x14,
  Insert: 0x2d,
  Delete: 0x2e,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  Semicolon: 0xba,
  Equal: 0xbb,
  Comma: 0xbc,
  Minus: 0xbd,
  Period: 0xbe,
  Slash: 0xbf,
  Backquote: 0xc0,
  BracketLeft: 0xdb,
  Backslash: 0xdc,
  BracketRight: 0xdd,
  Quote: 0xde,
  NumpadMultiply: 0x6a,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e,
  NumpadDivide: 0x6f,
};

/** 这些键单独按住会破坏打字或系统快捷键，不允许作为局内快捷键 */
const RESERVED_CODES = new Set([
  "Escape",
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "ContextMenu",
  "PrintScreen",
  "NumLock",
  "ScrollLock",
  "Unidentified",
]);

const VK_NAMES: Record<number, string> = {
  0x08: "Backspace",
  0x09: "Tab",
  0x0d: "Enter",
  0x14: "Caps Lock",
  0x20: "Space",
  0x21: "Page Up",
  0x22: "Page Down",
  0x23: "End",
  0x24: "Home",
  0x25: "←",
  0x26: "↑",
  0x27: "→",
  0x28: "↓",
  0x2d: "Insert",
  0x2e: "Delete",
  0xba: ";",
  0xbb: "=",
  0xbc: ",",
  0xbd: "-",
  0xbe: ".",
  0xbf: "/",
  0xc0: "`",
  0xdb: "[",
  0xdc: "\\",
  0xdd: "]",
  0xde: "'",
};

/** 从浏览器 keydown 里取 VK；返回 null 表示该键不能绑定 */
export function keyEventToVk(event: Pick<KeyboardEvent, "code">): number | null {
  const code = event.code;
  if (!code || RESERVED_CODES.has(code)) return null;
  if (CODE_TO_VK[code] !== undefined) return CODE_TO_VK[code];

  const f = /^F(\d{1,2})$/.exec(code);
  if (f) {
    const n = Number(f[1]);
    return n >= 1 && n <= 12 ? 0x70 + n - 1 : null;
  }
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1].charCodeAt(0);
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return 0x30 + Number(digit[1]);
  const numpad = /^Numpad([0-9])$/.exec(code);
  if (numpad) return 0x60 + Number(numpad[1]);

  return null;
}

export function hotkeyLabel(vk: number): string {
  if (vk === 0) return "Tab";
  if (VK_NAMES[vk]) return VK_NAMES[vk];
  if (vk >= 0x70 && vk <= 0x7b) return `F${vk - 0x70 + 1}`;
  if (vk >= 0x30 && vk <= 0x39) return String.fromCharCode(vk);
  if (vk >= 0x41 && vk <= 0x5a) return String.fromCharCode(vk);
  if (vk >= 0x60 && vk <= 0x69) return `小键盘 ${vk - 0x60}`;
  return `键 ${vk}`;
}

function validVk(value: unknown, fallback: number, allowZero: boolean): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  if (value < (allowZero ? 0 : 1) || value > 255) return fallback;
  return value;
}

/** 本地存档可能来自旧版本或被手工改过，读取时统一收敛到合法值 */
export function normalizeHotkeys(raw: unknown): HudHotkeysConfig {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_HUD_HOTKEYS };
  const value = raw as Record<string, unknown>;
  const migrated = value.spellTimerF7Migrated === true;
  let spellTimerVk = validVk(value.spellTimerVk, DEFAULT_HUD_HOTKEYS.spellTimerVk, false);
  if (!migrated && spellTimerVk === 0x78) {
    spellTimerVk = DEFAULT_HUD_HOTKEYS.spellTimerVk;
  }
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_HUD_HOTKEYS.enabled,
    scoreboardVk: validVk(value.scoreboardVk, DEFAULT_HUD_HOTKEYS.scoreboardVk, true),
    buildVk: validVk(value.buildVk, DEFAULT_HUD_HOTKEYS.buildVk, false),
    spellTimerEnabled:
      typeof value.spellTimerEnabled === "boolean"
        ? value.spellTimerEnabled
        : DEFAULT_HUD_HOTKEYS.spellTimerEnabled,
    inGameTipsEnabled:
      typeof value.inGameTipsEnabled === "boolean"
        ? value.inGameTipsEnabled
        : DEFAULT_HUD_HOTKEYS.inGameTipsEnabled,
    tabBadgesEnabled:
      typeof value.tabBadgesEnabled === "boolean"
        ? value.tabBadgesEnabled
        : DEFAULT_HUD_HOTKEYS.tabBadgesEnabled,
    spellTimerMode: value.spellTimerMode === "tab" ? "tab" : "direct",
    deathDouyinEnabled:
      typeof value.deathDouyinEnabled === "boolean"
        ? value.deathDouyinEnabled
        : DEFAULT_HUD_HOTKEYS.deathDouyinEnabled,
    deathDouyinUrl: (() => {
      if (typeof value.deathDouyinUrl !== "string") return DEFAULT_HUD_HOTKEYS.deathDouyinUrl;
      const trimmed = value.deathDouyinUrl.trim();
      if (!/^https?:\/\/\S+$/i.test(trimmed)) return DEFAULT_HUD_HOTKEYS.deathDouyinUrl;
      return trimmed === "https://www.douyin.com/?recommend=1"
        ? DEFAULT_HUD_HOTKEYS.deathDouyinUrl
        : trimmed;
    })(),
    spellTimerVk,
    spellTimerF7Migrated: true,
  };
}
