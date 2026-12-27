import type { StateCreator } from "zustand";
import { setFeatureEnabled, setFeaturesEnabled } from "@/features/registry/featureState";
import { FEATURE_REGISTRY } from "@/features/registry/featureRegistry";
import { DEFAULT_HORSE_TIERS } from "@/features/scoring/engine";
import {
  DEFAULT_LOBBY_REPORT_FORMAT,
  resolveEffectiveReportFormat,
  type LobbyReportFormatConfig,
} from "@/features/prophet/chatReportFormatter";
import { CONFIG_KEYS, isApplyingRemoteConfig, saveConfig } from "@/services/configStore";
import type { HorseTierRule, LaneRole } from "@/types/domain";
import type { AppState } from "@/stores/appStore";

export type ProfilePresetId = "light" | "balanced" | "rich" | "custom";

/** AI 复盘配置：按账号隔离，密钥单独存系统安全存储 */
interface AiReviewConfig {
  endpoint: string;
  model: string;
  /** 用户已确认上传范围（每次生成仍需确认，这里只记默认值） */
  consentAccepted: boolean;
}

export interface ProphetOptionsConfig {
  autoAccept: boolean;
  autoPick: boolean;
  autoPickChampionId: number;
  autoPickPriorityIds: number[];
  autoBan: boolean;
  autoBanChampionId: number;
  autoBanPriorityIds: number[];
  autoSendLobbyMsg: boolean;
  teamHud: boolean;
  haidouHud: boolean;
  includeSelfHorse: boolean;
  autoOpenOverview: boolean;
  sendTierIds: string[];
  aramWishlist: number[];
  aramAutoGrab: boolean;
  aramSwapDelayMs: number;
  /** 选人阶段选中/锁定英雄后自动导入推荐装备与符文页 */
  autoApplyLoadout: boolean;
  /** 是否允许向客户端查询队友段位；关闭时后端不会请求 /lol-ranked/v1/ranked-stats */
  rankLookupEnabled: boolean;
  /** 无限爽模式：对局结束后自动点继续、再来一局并自动开始下一把匹配 */
  autoRequeue: boolean;
  /** 首选分路（FLEX=补位；TOP/JUNGLE/MID/ADC/SUPPORT） */
  preferredLane?: LaneRole;
  /** 次选分路（FLEX=补位） */
  secondaryLane?: LaneRole;
  /** 进入组队房间时自动向客户端同步首选与次选位置偏好 */
  autoSetLobbyPositions?: boolean;
  /** 队内战报排版预设与自定义字段 */
  lobbyReportFormat?: LobbyReportFormatConfig;
  /** 海斗/大乱斗出门装策略：guardian=950守护者+散件 | rush=直憋首件大件 | custom=自定义 | off=不导出门装 */
  seaStarterMode?: "guardian" | "rush" | "custom" | "off";
  /** 海斗自定义出门装装备名列表（最多 6 件） */
  seaStarterItems?: string[];
}

export interface ChampionLoadoutPreference {
  buildId?: string;
  runeId?: string;
}

export interface AccountProfileConfig {
  region: string;
  featureToggles: Record<string, boolean>;
  horseTiers: HorseTierRule[];
  prophetConfig: ProphetOptionsConfig;
  favoriteChampions: number[];
  /** 每个英雄记住的个人首选出装与符文流派 */
  championLoadouts?: Record<number, ChampionLoadoutPreference>;
  wishlistSkins: string[];
  favoriteAugments: string[];
  quickMessages: string[];
  playerNotes: Record<string, { alias: string; tags: string[]; pinned: boolean }>;
  lanePresets: Record<
    string,
    {
      primary: number[];
      backup: number[];
      bans: number[];
      autoPick?: boolean;
      autoBan?: boolean;
      /** true = 排位该分路自动选人直接跟随「通用」 */
      inheritPick?: boolean;
      /** true = 仅该分路单独设置禁选；false/未设 = 共用全局禁选 */
      customBan?: boolean;
    }
  >;
  /** AI 复盘配置（endpoint / 模型名）；空值表示还没配置 */
  aiReview: AiReviewConfig;
  /** 已完成「旧默认极简单行 → 五字概括」的一次性迁移标记；之后用户手动切回极简单行不再被改走 */
  commentaryDefaultMigrated?: boolean;
}

const DEFAULT_FEATURE_TOGGLES: Record<string, boolean> = Object.fromEntries(
  FEATURE_REGISTRY.map((f) => [f.id, f.defaultEnabled]),
);

/**
 * 首次启动的默认值（产品定义，由 tests/contracts.test.ts 守着）：
 * - 只读 / 无需替玩家做选择的：默认开启（接受对局、查询队友段位、战报附带自身标签、自动播报、进对局唤醒）
 * - 会替玩家做选择的：默认关闭，必须手动开（自动预选/锁定、自动禁选、大乱斗替补秒抢）
 */
const DEFAULT_PROPHET_CONFIG: ProphetOptionsConfig = {
  autoAccept: true,
  autoPick: false,
  autoPickChampionId: 103,
  autoPickPriorityIds: [103, 777, 145],
  autoBan: false,
  autoBanChampionId: 777,
  autoBanPriorityIds: [777, 157, 238],
  autoSendLobbyMsg: true,
  teamHud: true,
  haidouHud: true,
  includeSelfHorse: true,
  autoOpenOverview: true,
  sendTierIds: ["tongtian", "xiaodai", "shang", "zhong"],
  aramWishlist: [103, 145, 222, 81],
  aramAutoGrab: false,
  aramSwapDelayMs: 350,
  autoApplyLoadout: false,
  rankLookupEnabled: true,
  autoRequeue: false,
  preferredLane: "MID",
  secondaryLane: "FLEX",
  autoSetLobbyPositions: false,
  lobbyReportFormat: DEFAULT_LOBBY_REPORT_FORMAT,
  seaStarterMode: "guardian",
  seaStarterItems: [],
};

export const DEFAULT_ACCOUNT_CONFIG: AccountProfileConfig = {
  region: "HN1",
  commentaryDefaultMigrated: true,
  featureToggles: { ...DEFAULT_FEATURE_TOGGLES },
  horseTiers: DEFAULT_HORSE_TIERS,
  prophetConfig: { ...DEFAULT_PROPHET_CONFIG },
  favoriteChampions: [],
  championLoadouts: {},
  wishlistSkins: ["103001", "64001"],
  favoriteAugments: ["aug-mystic-punch", "aug-jeweled-gauntlet"],
  quickMessages: [
    "这把稳住前期发育，6 级打小龙团。",
    "大家看下阵容，缺前排开团我补坦辅。",
    "对局结束辛苦啦，先去喝口水再开。",
  ],
  playerNotes: {},
  lanePresets: {
    TOP: { primary: [122], backup: [777], bans: [], autoPick: false, customBan: false },
    JUNGLE: { primary: [64], backup: [122], bans: [], autoPick: false, customBan: false },
    MID: { primary: [103, 777], backup: [145], bans: [], autoPick: false, customBan: false },
    ADC: { primary: [145, 222], backup: [103], bans: [], autoPick: false, customBan: false },
    SUPPORT: { primary: [412, 117], backup: [412], bans: [], autoPick: false, customBan: false },
  },
  // 默认给 DeepSeek：地址与模型名都填好，用户只需要贴一个 Key
  aiReview: {
    endpoint: "https://api.deepseek.com/v1/chat/completions",
    model: "deepseek-chat",
    consentAccepted: false,
  },
};

const DEFAULT_AI_REVIEW: AiReviewConfig = {
  endpoint: "http://127.0.0.1:11434/v1/chat/completions",
  model: "",
  consentAccepted: false,
};

const LEGACY_UNEVEN_LABELS = ["通天代", "小代", "上等马", "中等马", "下等马", "牛马"];

function migrateHorseTiers(rawTiers: HorseTierRule[] | undefined): HorseTierRule[] {
  if (!rawTiers || rawTiers.length !== DEFAULT_HORSE_TIERS.length) {
    return DEFAULT_HORSE_TIERS;
  }
  const maxThreshold = Math.max(...rawTiers.map((t) => t.minScore));
  // 兼容从旧百位制(<=100)或四位数制(>1000)迁移到 150~999 三位分制；若用旧混排默认称号则同步升级
  const isLegacyUneven = rawTiers.every((t, i) => t.label === LEGACY_UNEVEN_LABELS[i]);
  if (maxThreshold <= 100 || maxThreshold > 1000 || isLegacyUneven) {
    return DEFAULT_HORSE_TIERS.map((def, idx) => {
      if (isLegacyUneven) return def;
      const matched = rawTiers.find((t) => t.id === def.id) ?? rawTiers[idx];
      return {
        ...def,
        label: matched?.label?.trim() ? matched.label : def.label,
      };
    });
  }
  return rawTiers;
}

function normalizeSlotArray(raw: number[] | undefined, maxLen: number, fallback: number[]): number[] {
  if (!Array.isArray(raw)) return fallback;
  const cleaned = raw.slice(0, maxLen).map((id) => (Number.isSafeInteger(id) && id > 0 ? id : 0));
  // 去掉末尾多余的 0 占位，保留中间腾空的 0 占位以免后面顺位乱跳
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === 0) {
    cleaned.pop();
  }
  return cleaned;
}

function normalizeLanePresets(
  raw: AccountProfileConfig["lanePresets"] | undefined,
): AccountProfileConfig["lanePresets"] {
  const out: AccountProfileConfig["lanePresets"] = {};
  for (const lane of ["TOP", "JUNGLE", "MID", "ADC", "SUPPORT"] as const) {
    const def = DEFAULT_ACCOUNT_CONFIG.lanePresets[lane];
    const src = raw?.[lane];
    // 只有显式配置过 customBan 布尔值时才按用户选择；老版本配置统一默认切到「通用」禁选
    const hasCustomBan = src?.customBan === true;
    out[lane] = {
      primary: normalizeSlotArray(src?.primary, 1, def.primary),
      backup: normalizeSlotArray(src?.backup, 2, def.backup),
      bans: normalizeSlotArray(src?.bans, 3, def.bans),
      autoPick: Boolean(src?.autoPick),
      inheritPick: Boolean(src?.inheritPick),
      ...(hasCustomBan ? { customBan: true, autoBan: Boolean(src?.autoBan) } : { customBan: false }),
    };
  }
  return out;
}

function normalizeChampionLoadouts(
  raw: AccountProfileConfig["championLoadouts"] | undefined,
): Record<number, ChampionLoadoutPreference> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<number, ChampionLoadoutPreference> = {};
  for (const [k, v] of Object.entries(raw)) {
    const id = Number(k);
    if (!Number.isSafeInteger(id) || id <= 0 || !v || typeof v !== "object") continue;
    const buildId = typeof v.buildId === "string" && v.buildId.trim() ? v.buildId : undefined;
    const runeId = typeof v.runeId === "string" && v.runeId.trim() ? v.runeId : undefined;
    if (buildId || runeId) out[id] = { ...(buildId ? { buildId } : {}), ...(runeId ? { runeId } : {}) };
  }
  return out;
}

export function normalizeAccount(raw: Partial<AccountProfileConfig> | undefined): AccountProfileConfig {
  const old = raw?.prophetConfig;
  const cfg = { ...DEFAULT_PROPHET_CONFIG, ...old };
  if (old) {
    // 战报模板已精简为 3 个固定预设：旧配置统一归一到当前预设；旧默认「极简单行」一次性迁到新默认「五字概括」。
    cfg.lobbyReportFormat = resolveEffectiveReportFormat(old.lobbyReportFormat);
    if (
      raw?.commentaryDefaultMigrated !== true &&
      cfg.lobbyReportFormat.preset === "standard"
    ) {
      cfg.lobbyReportFormat = resolveEffectiveReportFormat({ preset: "commentary" });
    }
    const validStarterMode = new Set(["guardian", "rush", "custom", "off"]);
    if (!cfg.seaStarterMode || !validStarterMode.has(cfg.seaStarterMode)) {
      cfg.seaStarterMode = "guardian";
    }
    cfg.seaStarterItems = Array.isArray(old.seaStarterItems)
      ? old.seaStarterItems.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 6)
      : [];
    // 老版本只有单个英雄。不能把默认的三人名单插在该英雄前面。
    cfg.autoPickPriorityIds = priorityIds(old.autoPickPriorityIds, old.autoPickChampionId);
    cfg.autoBanPriorityIds = priorityIds(old.autoBanPriorityIds, old.autoBanChampionId);
    // 老版本（未显式设置 customBan）若曾在某个分路开启过 autoBan，迁移成全局通用时保留开启态
    if (!cfg.autoBan && raw?.lanePresets) {
      const legacyLaneBanOn = Object.values(raw.lanePresets).some(
        (p) => p && typeof p.customBan !== "boolean" && p.autoBan === true,
      );
      if (legacyLaneBanOn) cfg.autoBan = true;
    }
  }
  return {
    ...DEFAULT_ACCOUNT_CONFIG,
    ...(raw ?? {}),
    commentaryDefaultMigrated: true,
    featureToggles: { ...DEFAULT_FEATURE_TOGGLES, ...(raw?.featureToggles ?? {}) },
    horseTiers: migrateHorseTiers(raw?.horseTiers),
    lanePresets: normalizeLanePresets(raw?.lanePresets),
    championLoadouts: normalizeChampionLoadouts(raw?.championLoadouts),
    prophetConfig: cfg,
    // 老配置没有 aiReview，补默认值而不是留 undefined
    aiReview: { ...DEFAULT_AI_REVIEW, ...(raw?.aiReview ?? {}) },
  };
}

export interface AutomationSlice {
  profilePreset: ProfilePresetId;
  profile: AccountProfileConfig;
  pinnedFeatures: string[];
  toggleFeature: (featureId: string, nextValue: boolean) => void;
  applyPresetScheme: (scheme: "light" | "balanced" | "rich") => void;
  disableAllFeatures: () => void;
  resetAllFeatures: () => void;
  togglePinFeature: (featureId: string) => void;
  updateActiveAccount: (updater: (acc: AccountProfileConfig) => AccountProfileConfig) => void;
}

function priorityIds(ids: number[] | undefined, legacy: number | undefined) {
  const valid = Array.isArray(ids) ? ids.filter((id) => Number.isSafeInteger(id) && id > 0) : [];
  if (valid.length) return [...new Set(valid)];
  return legacy && Number.isSafeInteger(legacy) && legacy > 0 ? [legacy] : [];
}

export function automationRules(
  cfg: ProphetOptionsConfig,
  lanePresets?: AccountProfileConfig["lanePresets"],
) {
  const normalizedLanes = normalizeLanePresets(lanePresets);
  const backendLanes = Object.fromEntries(
    Object.entries(normalizedLanes).map(([lane, p]) => [
      lane,
      {
        primary: p.inheritPick ? [] : p.primary.filter((id) => id > 0),
        backup: p.inheritPick ? [] : p.backup.filter((id) => id > 0),
        bans: p.customBan ? p.bans.filter((id) => id > 0) : [],
        ...(p.inheritPick ? {} : { autoPick: Boolean(p.autoPick) }),
        ...(p.customBan ? { autoBan: Boolean(p.autoBan) } : {}),
      },
    ]),
  );
  return {
    autoAccept: cfg.autoAccept,
    autoChatEnabled: cfg.autoSendLobbyMsg,
    teamHud: cfg.teamHud,
    haidouHud: cfg.haidouHud,
    autoPick: cfg.autoPick,
    autoBan: cfg.autoBan,
    pickCandidates: priorityIds(cfg.autoPickPriorityIds, cfg.autoPickChampionId),
    banCandidates: priorityIds(cfg.autoBanPriorityIds, cfg.autoBanChampionId),
    aramWishlist: cfg.aramWishlist,
    aramAutoGrab: cfg.aramAutoGrab,
    aramSwapDelayMs: cfg.aramSwapDelayMs,
    scoutRankLookup: Boolean(cfg.rankLookupEnabled || cfg.autoSendLobbyMsg),
    autoRequeue: Boolean(cfg.autoRequeue),
    preferredLane: cfg.preferredLane ?? "MID",
    secondaryLane: cfg.secondaryLane ?? "FLEX",
    autoSetLobbyPositions: Boolean(cfg.autoSetLobbyPositions),
    lanePresets: backendLanes,
  };
}

export const createAutomationSlice = (
  initial: {
    profilePreset: ProfilePresetId;
    profile: AccountProfileConfig;
    pinnedFeatures?: string[];
  },
  persist: (state: AppState) => void,
): StateCreator<AppState, [], [], AutomationSlice> => (set) => ({
  profilePreset: initial.profilePreset,
  profile: initial.profile,
  pinnedFeatures: initial.pinnedFeatures ?? [
    "prophet.panel",
    "matches.center",
    "guides.encyclopedia",
    "auto.matchNotify",
  ],

  toggleFeature: (featureId, nextValue) =>
    set((s) => {
      // 由 prophetConfig 驱动的功能会写进真实配置，而不是只改 UI 开关
      const updated = setFeatureEnabled(s.profile, featureId, nextValue);
      const next: AppState = {
        ...s,
        profilePreset: "custom",
        profile: updated,
      };
      persist(next);
      if (!isApplyingRemoteConfig()) {
        void saveConfig(CONFIG_KEYS.accounts, { profile: next.profile });
      }
      return next;
    }),

  applyPresetScheme: (scheme) =>
    set((s) => {
      const toggles: Record<string, boolean> = {};
      for (const f of FEATURE_REGISTRY) {
        if (f.requiresConfirmationToEnable) {
          toggles[f.id] = false;
        } else if (scheme === "light") {
          toggles[f.id] = ["overview.clientMonitor", "matches.center", "guides.encyclopedia"].includes(f.id);
        } else if (scheme === "balanced") {
          toggles[f.id] = f.defaultEnabled;
        } else {
          toggles[f.id] = !f.requiresNetwork && !f.requiresConfirmationToEnable;
        }
      }
      const updated = setFeaturesEnabled(s.profile, toggles);
      const next: AppState = {
        ...s,
        profilePreset: scheme,
        profile: updated,
      };
      persist(next);
      if (!isApplyingRemoteConfig()) {
        void saveConfig(CONFIG_KEYS.accounts, { profile: next.profile });
      }
      return next;
    }),

  disableAllFeatures: () =>
    set((s) => {
      // 「全部关闭」必须让后端真正停下来：自动化项会被写成 false 并推给 Rust
      const toggles = Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, false]));
      const updated = setFeaturesEnabled(s.profile, toggles);
      updated.prophetConfig = { ...updated.prophetConfig, teamHud: false, haidouHud: false, autoOpenOverview: false };
      const next: AppState = {
        ...s,
        profilePreset: "custom",
        profile: updated,
      };
      persist(next);
      if (!isApplyingRemoteConfig()) {
        void saveConfig(CONFIG_KEYS.accounts, { profile: next.profile });
      }
      return next;
    }),

  resetAllFeatures: () =>
    set((s) => {
      const updated = setFeaturesEnabled(
        { ...s.profile, featureToggles: { ...s.profile.featureToggles } },
        { ...DEFAULT_FEATURE_TOGGLES },
      );
      const next: AppState = {
        ...s,
        profilePreset: "balanced",
        profile: updated,
      };
      persist(next);
      if (!isApplyingRemoteConfig()) {
        void saveConfig(CONFIG_KEYS.accounts, { profile: next.profile });
      }
      return next;
    }),

  togglePinFeature: (featureId) =>
    set((s) => {
      // 置顶会影响「功能总览」的排序，属于用户偏好，必须落盘，否则重启就丢
      const pinnedFeatures = s.pinnedFeatures.includes(featureId)
        ? s.pinnedFeatures.filter((id) => id !== featureId)
        : [...s.pinnedFeatures, featureId];
      const next: AppState = { ...s, pinnedFeatures };
      persist(next);
      return { pinnedFeatures };
    }),

  updateActiveAccount: (updater) =>
    set((s) => {
      const updated = updater(s.profile);
      const next: AppState = {
        ...s,
        profile: updated,
      };
      persist(next);
      // 业务配置进 Rust 真源：悬浮窗与主窗口不会再各用一份
      if (!isApplyingRemoteConfig()) {
        void saveConfig(CONFIG_KEYS.accounts, { profile: next.profile });
      }
      return next;
    }),
});
