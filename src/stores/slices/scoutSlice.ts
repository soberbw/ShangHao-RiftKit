import type { StateCreator } from "zustand";
import type { LobbySlotAnalysis } from "@/features/prophet/types";
import type { MatchParticipantStats } from "@/types/domain";
import { desktopBridge } from "@/services/bridge";
import { fingerprintOf } from "@/services/requestContext";
import type { AppState } from "@/stores/appStore";

// 轮询周期短（选人阶段 1s）而后端探测可能超过 1s，不做在途去重会堆积并发请求
let matchesInFlight = false;
let scoutInFlight = false;

/**
 * 上下文指纹：账号 + 客户端代次 + 选人会话。
 * 只保留这一种判定方式——之前还叠了一个「事件代次」变量，但没有任何地方递增它，
 * 实际起作用的只有指纹，留着反而让人以为有两层保护。
 */
const contextKey = fingerprintOf;

export interface ScoutSlice {
  slotsSessionId: string | null;
  slotsVersion: number;
  restoreLobbySlots: () => Promise<void>;
  cachedMatches: MatchParticipantStats[];
  liveLobbySlots: LobbySlotAnalysis[];
  /** 战绩展示范围（本地库可能远超 30 场） */
  matchLimit: number;
  setMatchLimit: (limit: number) => void;
  setLiveLobbySlots: (slots: LobbySlotAnalysis[]) => void;
  refreshMatches: () => Promise<void>;
  syncSelfMatches: (options?: { limit?: number; force?: boolean }) => Promise<void>;
  refreshLiveLobbyScout: () => Promise<void>;
  /** 消费 Rust 广播的双方阵容；离开选人且不在对局中时清空 */
  applyLobbySlotsEvent: (payload: {
    version: number;
    sessionId: string | null;
    slots: LobbySlotAnalysis[];
  }) => void;
}

export const createScoutSlice = (): StateCreator<AppState, [], [], ScoutSlice> => (set, get) => ({
  slotsSessionId: null,
  slotsVersion: -1,
  restoreLobbySlots: async () => {
    const data = await desktopBridge.getCachedLobbySlots();
    if (data) get().applyLobbySlotsEvent(data);
  },
  cachedMatches: [],
  liveLobbySlots: [],
  matchLimit: 30,

  setMatchLimit: (matchLimit) => set({ matchLimit }),

  setLiveLobbySlots: (liveLobbySlots) => set({ liveLobbySlots }),

  refreshMatches: async () => {
    if (matchesInFlight) return;
    // 开发预览注入了演示数据时不要被空缓存覆盖
    if (import.meta.env.DEV) {
      const demo = await import("@/dev/demoLobby");
      if (demo.demoSeedActive) return;
    }
    matchesInFlight = true;
    const ctx = contextKey(get());
    try {
      const matches = await desktopBridge.getCachedMatches(
        get().clientStatus.puuid ?? null,
        "CN",
        get().matchLimit,
      );
      // 期间换了账号 / 换了客户端：结果作废，不能覆盖当前界面
      if (ctx !== contextKey(get())) return;
      set({ cachedMatches: matches });
    } finally {
      matchesInFlight = false;
    }
  },

  /** 实机把本人近期对局写入 SQLite 缓存后再读回，让「战绩」页真正有数据 */
  syncSelfMatches: async (options) => {
    if (matchesInFlight) return;
    matchesInFlight = true;
    const ctx = contextKey(get());
    const limit = options?.limit ?? get().matchLimit;
    try {
      await desktopBridge.syncSelfMatches(limit, options?.force ?? false);
      const matches = await desktopBridge.getCachedMatches(
        get().clientStatus.puuid ?? null,
        "CN",
        limit,
      );
      if (ctx !== contextKey(get())) return;
      set({ cachedMatches: matches });
    } finally {
      matchesInFlight = false;
    }
  },

  refreshLiveLobbyScout: async () => {
    if (scoutInFlight) return;
    scoutInFlight = true;
    try {
      const acc = get().profile;
      // 自动播报要用队友战绩：开启播报时即使没勾「查询队友段位」也要取数据
      const rankLookup = Boolean(
        acc.prophetConfig.rankLookupEnabled || acc.prophetConfig.autoSendLobbyMsg,
      );
      const ctx = contextKey(get());
      const slots = await desktopBridge.getLiveLobbyScout(rankLookup);
      // 数据回来时可能已经进入下一场选人（或已换号），旧阵容一律丢弃
      if (ctx !== contextKey(get())) return;
      const phase = get().clientStatus.phase;
      // 选人阶段的数据在加载/对局中要留着：LCU 此时已不返回 session，
      // 但「双方战力」正好是进游戏后最需要看的
      if (slots.length === 0 && (phase === "loading" || phase === "in-game")) {
        return;
      }
      set({ liveLobbySlots: slots });
    } finally {
      scoutInFlight = false;
    }
  },

  applyLobbySlotsEvent: ({ sessionId, slots, version }) => {
    const { clientStatus, slotsVersion, slotsSessionId, liveLobbySlots } = get();
    if (version <= slotsVersion) return;
    if (slots.length && clientStatus.lobbySessionId && sessionId !== clientStatus.lobbySessionId) return;
    // 同一场次的渐进推送（每名玩家查完就推一次）只合并、不整表覆盖：
    // 半成品列表如果直接盖掉完整阵容，界面和 HUD 会每轮「消失 → 重新出现」，看起来一直在闪。
    let next = slots;
    if (
      slots.length > 0 &&
      sessionId &&
      sessionId === slotsSessionId &&
      liveLobbySlots.length > 0
    ) {
      const incoming = new Map(slots.map((s) => [s.slotId, s]));
      const merged = liveLobbySlots.map((s) => incoming.get(s.slotId) ?? s);
      for (const s of slots) {
        if (!liveLobbySlots.some((p) => p.slotId === s.slotId)) merged.push(s);
      }
      next = merged;
    }
    set({ liveLobbySlots: next, slotsSessionId: sessionId, slotsVersion: version });
  },
});
