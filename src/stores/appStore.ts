import { create } from "zustand";
import {
  createAutomationSlice,
  DEFAULT_ACCOUNT_CONFIG,
  normalizeAccount,
  type AccountProfileConfig,
  type AutomationSlice,
  type ProfilePresetId,
  type ProphetOptionsConfig,
} from "@/stores/slices/automationSlice";
import { createLcuSlice, type ClientAvailability, type LcuSlice } from "@/stores/slices/lcuSlice";
import { DEFAULT_HUD_HOTKEYS, normalizeHotkeys, type HudHotkeysConfig } from "@/features/hud/hotkeys";
import { createScoutSlice, type ScoutSlice } from "@/stores/slices/scoutSlice";
import { createSquadSlice, type SquadSlice } from "@/stores/slices/squadSlice";
import { createUiSlice, type UiSlice } from "@/stores/slices/uiSlice";

export type { ProfilePresetId, AccountProfileConfig, ProphetOptionsConfig, ClientAvailability };

/** 一级导航：对局 / 战绩 / 攻略 / 自动化 + 设置（设置固定在底部） */
export type PrimaryNavId = "prophet" | "records" | "library" | "autoRules" | "settings";

export type RecordsTabId = "matches" | "players" | "analysis" | "squad";
/** 攻略：英雄 / 装备 / 符文 / 海克斯 */
export type GuidesTabId = "heroes" | "items" | "runes" | "augments";
export type SettingsTabId = "general" | "host" | "data" | "about";

export type AppState = UiSlice & LcuSlice & AutomationSlice & ScoutSlice & SquadSlice;

const STORAGE_KEY = "shanghao-lol-config-v1";

/**
 * 已执行的配置迁移标记。
 * 迁移必须是幂等的、只跑一次——不能每次启动都去「纠正」用户数据。
 */
let appliedMigrations: Record<string, boolean> = {};

const MIGRATION_FAVORITE_CLEANUP = "favoriteDefaultCleanupV1";

/** 把迁移标记写回磁盘配置（与主快照共用同一份 JSON） */
function persistMigrations(migrations: Record<string, boolean>) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    parsed.migrations = migrations;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // 存储不可用时忽略：下一次成功持久化会补上
  }
}

function loadInitialPersisted(): {
  minimalMode: boolean;
  wallpaperUrl: string;
  wallpaperKind: "none" | "image" | "video";
  particlesEnabled: boolean;
  entertainmentRank: string;
  nicknameGlow: boolean;
  alwaysOnTop: boolean;
  hudHotkeys: HudHotkeysConfig;
  customClientPath: string;
  profile: AccountProfileConfig;
  profilePreset: ProfilePresetId;
  pinnedFeatures: string[];
} {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schemaVersion === 1) {
        const legacyAccounts = (parsed.accounts ?? {}) as Record<string, Partial<AccountProfileConfig>>;
        const legacyKey = typeof parsed.activeAccountKey === "string" ? parsed.activeAccountKey : "";
        const rawProfile =
          (parsed.profile as Partial<AccountProfileConfig> | undefined) ??
          (legacyKey && legacyAccounts[legacyKey] ? legacyAccounts[legacyKey] : undefined) ??
          Object.values(legacyAccounts)[0];
        const profile = normalizeAccount(rawProfile);

        // 旧版本把 [阿狸, 盲僧, 卡莎] 当作默认收藏写进了配置。这是一次性迁移：
        // 只清空「完全等于旧默认值」的那一组，已执行过就跳过，绝不每次启动都动用户数据。
        const migrations: Record<string, boolean> = {
          ...(parsed.migrations && typeof parsed.migrations === "object" ? parsed.migrations : {}),
        };
        if (!migrations[MIGRATION_FAVORITE_CLEANUP]) {
          const LEGACY_DEFAULT_FAV = [103, 64, 145];
          const fav = profile.favoriteChampions;
          if (
            Array.isArray(fav) &&
            fav.length === LEGACY_DEFAULT_FAV.length &&
            LEGACY_DEFAULT_FAV.every((id) => fav.includes(id))
          ) {
            profile.favoriteChampions = [];
          }
          migrations[MIGRATION_FAVORITE_CLEANUP] = true;
          persistMigrations(migrations);
        }
        appliedMigrations = migrations;

        return {
          minimalMode: true,
          wallpaperUrl: "",
          wallpaperKind: "none",
          particlesEnabled: false,
          entertainmentRank: parsed.entertainmentRank ?? "冰蓝领航员",
          nicknameGlow: false,
          alwaysOnTop: Boolean(parsed.alwaysOnTop),
          hudHotkeys: normalizeHotkeys(parsed.hudHotkeys),
          customClientPath: parsed.customClientPath ?? "",
          profile,
          profilePreset: parsed.profilePreset ?? "balanced",
          pinnedFeatures: Array.isArray(parsed.pinnedFeatures) ? parsed.pinnedFeatures : [],
        };
      }
    }
  } catch {
    // 损坏本地缓存回退默认
  }
  return {
    minimalMode: true,
    wallpaperUrl: "",
    wallpaperKind: "none",
    particlesEnabled: false,
    entertainmentRank: "冰蓝领航员",
    nicknameGlow: true,
    alwaysOnTop: false,
    hudHotkeys: { ...DEFAULT_HUD_HOTKEYS },
    customClientPath: "",
    profile: normalizeAccount(undefined),
    profilePreset: "balanced",
    pinnedFeatures: [],
  };
}

function persistSnapshot(state: AppState) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        migrations: appliedMigrations,
        minimalMode: state.minimalMode,
        wallpaperUrl: state.wallpaperUrl,
        wallpaperKind: state.wallpaperKind,
        particlesEnabled: state.particlesEnabled,
        entertainmentRank: state.entertainmentRank,
        nicknameGlow: state.nicknameGlow,
        alwaysOnTop: state.alwaysOnTop,
        hudHotkeys: state.hudHotkeys,
        customClientPath: state.customClientPath,
        profile: state.profile,
        profilePreset: state.profilePreset,
        pinnedFeatures: state.pinnedFeatures,
      }),
    );
  } catch {
    // ignore storage quota
  }
}

const init = loadInitialPersisted();

export const useAppStore = create<AppState>()((...a) => ({
  ...createUiSlice(init, persistSnapshot)(...a),
  ...createLcuSlice(init.customClientPath, persistSnapshot)(...a),
  ...createAutomationSlice(init, persistSnapshot)(...a),
  ...createScoutSlice()(...a),
  ...createSquadSlice()(...a),
}));

export function getActiveAccount(state: AppState): AccountProfileConfig {
  return state.profile ?? DEFAULT_ACCOUNT_CONFIG;
}

/**
 * 直接读取最新落盘的账号配置。
 * 局内浮层窗口在启动时就预建了，主窗口之后保存的 AI 配置不会同步进它的内存快照；
 * 浮层需要配置时（例如战况面板读取 AI 模型设置）用这个函数取最新值。
 */
export function readPersistedProfile(): AccountProfileConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schemaVersion === 1) {
        const legacyAccounts = (parsed.accounts ?? {}) as Record<string, Partial<AccountProfileConfig>>;
        const legacyKey = typeof parsed.activeAccountKey === "string" ? parsed.activeAccountKey : "";
        const rawProfile =
          (parsed.profile as Partial<AccountProfileConfig> | undefined) ??
          (legacyKey && legacyAccounts[legacyKey] ? legacyAccounts[legacyKey] : undefined) ??
          Object.values(legacyAccounts)[0];
        if (rawProfile) return normalizeAccount(rawProfile);
      }
    }
  } catch {
    // 存储不可用时退回默认值
  }
  return normalizeAccount(undefined);
}
