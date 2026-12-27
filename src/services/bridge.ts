import { hotkeyLabel, type HudHotkeysConfig } from "@/features/hud/hotkeys";
import type { LobbySlotAnalysis } from "@/features/prophet/types";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { isLaneMode } from "@/data/modeLabels";
import type { ChampionMeta } from "@/types/domain";
import type {
  ClientStatusSnapshot,
  FriendLiveStatus,
  MatchParticipantStats,
  OptimizationTransaction,
  PlayerNoteRecord,
} from "@/types/domain";

/** 开黑档案一行：聚合后的同队玩家 */
export interface TeammateRecord {
  puuid?: string;
  displayName: string;
  encounters: number;
  lastSeen: string;
  championId: number | null;
  mode?: string | null;
  wins?: number;
  decided?: number;
  completed?: number;
  firstSeen?: string | null;
}

/** Rust 状态中心推送的完整快照：version 用于解决初始化期间的竞争 */
/** 与 Rust updater::service::UpdateStatus 对应 */
export interface UpdateStatus {
  phase: "idle" | "checking" | "available" | "downloading" | "staged" | "failed";
  currentVersion: string;
  latestVersion: string | null;
  changelog: string | null;
  signatureVerified: boolean;
  stagedPath: string | null;
  message: string | null;
  checkedAt: string | null;
}

export interface GameStateSnapshot {
  sessionId: number;
  version: number;
  status: ClientStatusSnapshot;
}

/** Windows 原生 OCR 识别出的一行文字（坐标是相对截图区域的 0–1 比例） */
export interface OcrLine {
  text: string;
  centerX: number;
  centerY: number;
}

/** 一次屏幕 OCR 抓取的结果 */
export interface OcrCapture {
  available: boolean;
  text: string;
  lines: OcrLine[];
  message: string;
  width: number;
  height: number;
}

/** LCU 选人会话中的一张卡：候选/备战席只有英雄，队友栏才带召唤师信息 */
export interface DraftChampionCard {
  championId: number;
  displayName: string | null;
  puuid: string | null;
  isSelf: boolean;
  locked: boolean;
  onBench: boolean;
  cellId: number;
}

/** 一次选人会话的最小快照，来自 /lol-champ-select/v1/session */
export interface DraftSnapshot {
  active: boolean;
  gameId: number | null;
  queueId: number | null;
  candidates: DraftChampionCard[];
  alliedTeam: DraftChampionCard[];
  enemyTeam: DraftChampionCard[];
  bench: DraftChampionCard[];
  myPickActionId: number | null;
  myBanActionId: number | null;
}

import type { HostRoomContext } from "@shanghao-lol/host-sdk";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

const CHAMP_BY_ID = new Map<number, ChampionMeta>(CHAMPIONS_DB.map((c) => [c.id, c]));

/**
 * 用本地静态英雄库补全后端未提供的字段。
 * 后端只给 championId，archetype / damageType / 英雄名都在前端静态库里；
 * 仅对召唤师峡谷分路模式（单双排/灵活/匹配）做主定位兜底，
 * 大乱斗、海克斯大乱斗、斗魂竞技场等无分路模式保持 FLEX，绝不强行标「中单」。
 */
function enrichMatch(m: MatchParticipantStats): MatchParticipantStats {
  const meta = CHAMP_BY_ID.get(m.championId);
  const laneMode = isLaneMode(m.mode);
  if (!meta) {
    return laneMode ? m : { ...m, role: "FLEX" };
  }
  return {
    ...m,
    championName: meta.name,
    archetype: meta.archetype,
    role: laneMode
      ? (m.role === "FLEX" && meta.roles.length > 0 ? meta.roles[0] : m.role)
      : "FLEX",
  };
}

function enrichSlot(s: LobbySlotAnalysis): LobbySlotAnalysis {
  const meta = CHAMP_BY_ID.get(s.championId);
  const matches = s.matches.map(enrichMatch);
  if (!meta) return { ...s, matches };
  return {
    ...s,
    championName: meta.name,
    damageType: meta.damageType,
    matches,
  };
}

export const desktopBridge = {
  /** 记录一次同队遇到的玩家（只写本机，不发网络） */
  /**
   * 记录同队玩家。调用方必须提供真实的比赛/选人会话标识与己方队伍，
   * 后端会再校验一次「只记己方、同一场只记一次」。
   */
  async recordTeammates(payload: {
    accountPuuid: string;
    region?: string;
    matchKey: string;
    selfTeam: "blue" | "red";
    entries: Array<{
      puuid: string;
      displayName: string;
      championId: number;
      team: string;
      mode?: string;
      won?: boolean;
      completed?: boolean;
    }>;
  }): Promise<number> {
    if (!isTauriRuntime() || payload.entries.length === 0) return 0;
    return tauriInvoke<number>("record_teammates", {
      accountPuuid: payload.accountPuuid,
      region: payload.region ?? "CN",
      matchKey: payload.matchKey,
      selfTeam: payload.selfTeam,
      entries: payload.entries,
    });
  },

  async listTeammates(accountPuuid?: string | null): Promise<TeammateRecord[]> {
    if (!isTauriRuntime()) return [];
    return tauriInvoke<TeammateRecord[]>("list_teammates", {
      accountPuuid: accountPuuid ?? null,
    });
  },

  async saveAiReport(payload: {
    id: string;
    accountPuuid: string;
    matchId: string;
    model: string;
    report: unknown;
  }): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke<void>("save_ai_report", payload);
  },

  async listAiReports(
    accountPuuid: string,
    matchId: string,
  ): Promise<Array<{ id: string; createdAt: string; model: string; report: unknown }>> {
    if (!isTauriRuntime()) return [];
    return tauriInvoke("list_ai_reports", { accountPuuid, matchId });
  },

  async checkGameDataUpdate(): Promise<{
    version: string;
    patch: string;
    generatedAt: string;
    files: [string, number][];
  } | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<{ version: string; patch: string; generatedAt: string; files: [string, number][] }>(
      "check_game_data_update",
    );
  },

  async applyGameDataUpdate(): Promise<{ version: string; patch: string } | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<{ version: string; patch: string }>("apply_game_data_update");
  },

  /**
   * 把推荐出装写进客户端「配装方案」。
   * blocks 结构：[{ type: "核心出装", items: [{ id: "6655", count: 1 }] }]
   */
  async applyRunes(
    championId: number,
    primary: number,
    secondary: number,
    perks: number[],
    allowOutsideChampSelect = false,
  ): Promise<void> {
    if (!isTauriRuntime()) throw new Error("请在桌面版连接客户端后使用");
    await tauriInvoke("apply_runes", { championId, primary, secondary, perks, allowOutsideChampSelect });
  },

  async applyItemSet(
    title: string,
    championId: number | null,
    blocks: Array<{ type: string; items: Array<{ id: string; count: number }> }>,
  ): Promise<{ title: string; count: number } | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke("apply_item_set", { title, championId, blocks });
  },

  /** 写一条前端诊断日志到 logs/hud.log（自动导入等关键流程排查用，失败不抛错） */
  async frontendDiag(scope: string, message: string): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await tauriInvoke("frontend_diag", { scope, message });
    } catch {
      // 诊断日志失败不影响业务
    }
  },

  async clientDiagnostics(): Promise<{
    processes: { pid: number; name: string; exe: string | null }[];
    lcuRunning: boolean;
    lcuRunningWin32: boolean;
    installDir: string | null;
    lockfile: string;
    cmdlinePort: number | null;
    cmdlineToken: string | null;
    httpsOk: boolean;
    httpsError: string | null;
    champSelectConversation: string | null;
  } | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke("client_diagnostics");
  },

  async gameDataDir(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<string>("game_data_dir");
  },

  /** 在系统浏览器打开官方页面（仅允许受信任的项目链接） */
  /** 打开内置的《数据来源、攻略与提示文案总表》Markdown（写入数据目录 docs 后用系统默认程序打开） */
  async openAuditDoc(): Promise<{ ok: boolean; message: string }> {
    if (!isTauriRuntime()) {
      return { ok: false, message: "仅桌面客户端支持打开本地 MD 总表" };
    }
    try {
      return await tauriInvoke<{ ok: boolean; message: string }>("open_audit_doc");
    } catch (err) {
      return { ok: false, message: String(err) };
    }
  },

  async openExternal(url: string): Promise<{ ok: boolean; message: string }> {
    if (!isTauriRuntime()) {
      window.open(url, "_blank", "noopener,noreferrer");
      return { ok: true, message: "" };
    }
    try {
      return await tauriInvoke<{ ok: boolean; message: string }>("open_external_url", { url });
    } catch (err) {
      return { ok: false, message: String(err) };
    }
  },

  async updateStatus(): Promise<UpdateStatus | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<UpdateStatus>("update_status");
  },

  async updateCheck(): Promise<UpdateStatus | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<UpdateStatus>("update_check");
  },

  async updateDownload(): Promise<UpdateStatus | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<UpdateStatus>("update_download");
  },

  /** 应用已暂存的更新：辅助进程替换后重启，只有工具箱自己退出 */
  async updateRestart(): Promise<{ ok: boolean; message: string }> {
    if (!isTauriRuntime()) {
      return { ok: false, message: "仅桌面客户端可应用更新" };
    }
    return tauriInvoke<{ ok: boolean; message: string }>("update_restart");
  },

  async updateConfigure(
    feedUrl: string | null,
    publicKeyHex: string | null,
  ): Promise<{ ok: boolean; message: string }> {
    if (!isTauriRuntime()) {
      return { ok: false, message: "仅桌面客户端可配置更新源" };
    }
    return tauriInvoke<{ ok: boolean; message: string }>("update_configure", {
      feedUrl,
      publicKeyHex,
    });
  },

  /** 读取状态中心的内存快照，不触发 IO */
  async getGameState(): Promise<GameStateSnapshot | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<GameStateSnapshot>("get_game_state");
  },

  /** 主动要求 Rust 立刻探测一次（用户点「重新探测」时用） */
  async refreshGameState(): Promise<GameStateSnapshot | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<GameStateSnapshot>("refresh_game_state");
  },

  /** 把自定义客户端路径交给状态中心 */
  async setClientPath(path: string | null): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke<void>("set_client_path", { path: path || null });
  },

  /**
   * 订阅状态变化。返回取消订阅函数。
   * 调用方必须在组件卸载/窗口关闭时调用返回值，避免重复注册监听器。
   */
  async onGameState(handler: (snapshot: GameStateSnapshot) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    const unlisten = await listen<GameStateSnapshot>("riftkit://game-state", (event) => {
      handler(event.payload);
    });
    return unlisten;
  },

  /**
   * 订阅双方阵容变化（Rust 集中探测后广播，主窗口与悬浮窗共用一份）。
   */
  async onLobbySlots(
    handler: (payload: { version: number; sessionId: string | null; slots: LobbySlotAnalysis[] }) => void,
  ): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    const unlisten = await listen<{
      version: number;
      sessionId: string | null;
      slots: LobbySlotAnalysis[];
    }>("riftkit://lobby-slots", (event) => {
      handler({ ...event.payload, slots: event.payload.slots.map(enrichSlot) });
    });
    return unlisten;
  },

  /** 跨窗口业务配置：写入 SQLite（唯一真源）并广播 */
  async saveAppConfig(key: string, value: unknown): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke<void>("save_app_config", { key, value });
  },

  async loadAppConfig<T>(key: string): Promise<T | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<T | null>("load_app_config", { key });
  },

  async onAppConfig(
    handler: (payload: { key: string; value: unknown }) => void,
  ): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    const unlisten = await listen<{ key: string; value: unknown }>(
      "riftkit://config",
      (event) => {
        handler(event.payload);
      },
    );
    return unlisten;
  },

  /** 读取 Rust 侧缓存的双方阵容（用于窗口打开时初始化） */
  async getCachedLobbySlots() {
    if (!isTauriRuntime()) return null;
    const data = await tauriInvoke<{version: number; sessionId: string | null; slots: LobbySlotAnalysis[]}>("get_cached_lobby_slots");
    return { ...data, slots: data.slots.map(enrichSlot) };
  },

  async getClientStatus(customPath?: string | null): Promise<ClientStatusSnapshot> {
    if (isTauriRuntime()) {
      return tauriInvoke<ClientStatusSnapshot>("get_client_status", { customPath: customPath ?? null });
    }
    // 非桌面环境不伪造任何客户端状态，一律如实返回“未识别”
    return {
      phase: "stopped",
      runtimeSource: "preview-sandbox",
      installPath: customPath || null,
      wegameDetected: false,
      summonerName: null,
      summonerTag: null,
    puuid: null,
      region: "未连接",
      patch: "-",
      rankedTier: null,
      rankedLp: null,
      sessionGeneration: 1,
      lastError: null,
      updatedAt: new Date().toISOString(),
    };
  },

  async getCachedMatches(
    puuid?: string | null,
    region?: string | null,
    limit?: number,
  ): Promise<MatchParticipantStats[]> {
    if (!isTauriRuntime()) return [];
    const matches = await tauriInvoke<MatchParticipantStats[]>("get_cached_matches", {
      puuid: puuid ?? null,
      region: region ?? null,
      limit: limit ?? 30,
    });
    return matches.map(enrichMatch);
  },

  /** 实机拉取本人近期对局并写入本地 SQLite 缓存；返回本次落库条数 */
  async syncSelfMatches(limit?: number, force?: boolean): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>("sync_self_matches", { limit: limit ?? 30, force: force ?? false });
  },

  async applyOptimization(target: string, targetValue: string, dryRun: boolean): Promise<OptimizationTransaction> {
    if (isTauriRuntime()) {
      return tauriInvoke<OptimizationTransaction>("apply_optimization", { target, targetValue, dryRun });
    }
    return {
      id: `tx-${Date.now()}`,
      target,
      originalValue: "",
      targetValue,
      appliedAt: new Date().toISOString(),
      restoreCondition: "",
      status: "failed",
      note: "需要桌面客户端才能读写系统电源方案；网页环境未做任何修改",
    };
  },

  async restoreOptimization(txId: string): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("restore_optimization", { txId });
    }
    return { ok: false, message: "仅桌面客户端可执行系统优化回滚" };
  },

  async saveAiApiKey(
    provider: string,
    apiKey: string,
    endpoint?: string | null,
  ): Promise<{ ok: boolean; masked: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; masked: string }>("save_ai_key_secure", {
        provider,
        apiKey,
        endpoint: endpoint ?? null,
      });
    }
    return { ok: false, masked: "" };
  },

  async getAiKeyStatus(provider: string): Promise<{ configured: boolean; masked: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ configured: boolean; masked: string }>("ai_key_status", { provider });
    }
    return { configured: false, masked: "" };
  },

  /** 调用用户自配的 OpenAI 兼容接口；未配置密钥时也可用于本地模型 */
  async analyzeMatchWithAi(
    endpoint: string,
    model: string,
    facts: string,
  ): Promise<{ ok: boolean; content?: string; message?: string }> {
    if (isTauriRuntime()) {
      try {
        const content = await tauriInvoke<string>("analyze_match_with_ai", { endpoint, model, facts });
        return { ok: true, content };
      } catch (err) {
        return { ok: false, message: String(err) };
      }
    }
    return { ok: false, message: "需要桌面客户端才能调用模型服务" };
  },

  /** 局内战况分析的实时 AI 建议（短提示词、短超时，返回 2 条短建议的 JSON） */
  async analyzeLiveTactics(
    endpoint: string,
    model: string,
    facts: string,
  ): Promise<{ ok: boolean; content?: string; message?: string }> {
    if (isTauriRuntime()) {
      try {
        const content = await tauriInvoke<string>("analyze_live_tactics", { endpoint, model, facts });
        return { ok: true, content };
      } catch (err) {
        return { ok: false, message: String(err) };
      }
    }
    return { ok: false, message: "需要桌面客户端才能调用模型服务" };
  },

  /** 当前运行的可执行文件路径与文件时间，用于确认是否最新构建 */
  async getRuntimeInfo(): Promise<{ exePath: string; exeModifiedMs: number; appVersion: string } | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<{ exePath: string; exeModifiedMs: number; appVersion: string }>("runtime_info");
  },

  async setTranscriptAlignment(enabled: boolean) {
    if (isTauriRuntime()) await tauriInvoke("set_transcript_alignment", {enabled});
    localStorage.setItem("rk.alignTranscript", String(enabled));
  },
  async getHostRoomContext(): Promise<HostRoomContext> {
    if (isTauriRuntime()) {
      return tauriInvoke<HostRoomContext>("get_host_room_context");
    }
    return {
      connected: false,
      hostVersion: "未连接",
      roomId: "",
      roomName: "独立运行模式",
      members: [],
      authorizedCapabilities: {
        roomContext: false,
        friendsStatus: false,
        recordingMetadata: false,
        transcriptAlignment: false,
        themeSync: false,
        audioPresetSync: false,
      },
    };
  },

  /** 从悬浮窗回到主界面：显示、取消最小化并聚焦主窗口 */
  async focusMainWindow(): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke("focus_main_window");
    }
  },

  async pushDesktopNotice(payload: {
    title: string;
    detail?: string;
    badge?: string;
    tone?: "success" | "info" | "warning";
    championId?: number;
  }): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke("push_desktop_notice", { payload });
    }
  },

  async dismissDesktopNotice(): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke("dismiss_desktop_notice");
    }
  },

  async windowControl(action: "minimize" | "toggleMaximize" | "close" | "exit" | "setAlwaysOnTop", value?: boolean): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke("window_control", { action, value: value ?? false });
    }
  },

  async toggleOverlayWindow(open?: boolean): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("toggle_overlay_window", { open: open ?? null });
    }
    return {
      ok: false,
      message: "需要桌面客户端的独立悬浮窗；网页环境不支持",
    };
  },

  /** 局内快捷键配置同步给原生键盘钩子（只读按键，不注入） */
  async setHudHotkeys(config: HudHotkeysConfig): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await tauriInvoke("set_hud_hotkeys", {
        config: { ...config, spellTimerKeyLabel: hotkeyLabel(config.spellTimerVk) },
      });
    } catch {
      // 同步失败不影响界面使用，下次启动会再推一次
    }
  },

  async relaunchAsAdmin(): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("relaunch_as_admin");
    }
    return { ok: false, message: "仅桌面客户端支持以管理员身份重启" };
  },

  async setLcuAvailability(availability: "chat" | "away" | "offline"): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("set_lcu_availability", { availability });
    }
    return { ok: false, message: "需要桌面客户端连接游戏后才能切换在线状态" };
  },

  async setLcuProfileBackground(skinId: number): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("set_lcu_profile_background", { skinId });
    }
    return { ok: false, message: "需要桌面客户端连接游戏后才能设置生涯背景" };
  },

  async getFriendsLiveStatus(watchedPuuids?: string[]): Promise<FriendLiveStatus[]> {
    if (isTauriRuntime()) {
      return tauriInvoke<FriendLiveStatus[]>("get_lcu_friends_live", {
        watchedPuuids: watchedPuuids ?? [],
      });
    }
    return [];
  },

  async getLiveLobbyScout(rankLookup = false): Promise<LobbySlotAnalysis[]> {
    if (isTauriRuntime()) {
      const slots = await tauriInvoke<LobbySlotAnalysis[]>("get_live_lobby_scout", { rankLookup });
      return slots.map(enrichSlot);
    }
    return [];
  },

  async expandPlayerMatches(slotId: string, puuid: string) {
    const games = await tauriInvoke<MatchParticipantStats[]>("expand_player_matches", { slotId, puuid });
    return games.map(enrichMatch);
  },
  async lookupSummonerMatches(
    query: string,
    rankLookup = false,
  ): Promise<{ ok: boolean; message?: string; slot?: LobbySlotAnalysis }> {
    if (isTauriRuntime()) {
      const res = await tauriInvoke<{ ok: boolean; message?: string; slot?: LobbySlotAnalysis }>(
        "lookup_summoner_matches",
        { query, rankLookup },
      );
      if (res.ok && res.slot) {
        return { ok: true, slot: enrichSlot(res.slot) };
      }
      return res;
    }
    return { ok: false, message: "需要桌面客户端连接游戏后才能查询战绩" };
  },
  /** 把结构化队内战报交给后台：等全员选完、数据查全后由后台核验楼层并自动发到队伍聊天 */
  async setAutoBroadcast(
    doc: {
      header: string;
      entries: Array<{ slotId: string; puuid: string; floorIndex: number; line: string }>;
    },
    sessionId: string,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await tauriInvoke("set_auto_broadcast", {
        sessionId,
        header: doc.header,
        entries: doc.entries,
      });
    } catch {
      // 播报同步失败不影响主流程，下次对局刷新时会重试
    }
  },

  async sendLcuLobbyChat(lines: string[]): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("send_lcu_lobby_chat", { lines });
    }
    return { ok: false, message: "需要桌面客户端且进入选人阶段才能发送聊天室消息" };
  },

  async grabAramBenchChampion(championId: number): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("grab_aram_bench_champion", { championId });
    }
    return { ok: false, message: "仅实机大乱斗选人阶段支持自动换入替补席英雄" };
  },

  /** 首屏渲染完成后回报：后端据此确认 WebView2 渲染正常（沙箱自愈探针） */
  async markWebviewReady(): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await tauriInvoke("mark_webview_ready");
    } catch {
      // 探针失败不影响使用，下次启动最多多重试一次兼容模式
    }
  },

  /** 局内公开数据（127.0.0.1:2999 allgamedata）；不在对局或读不到时返回 null */
  async liveGameData(): Promise<unknown> {
    if (!isTauriRuntime()) return null;
    try {
      return await tauriInvoke<unknown>("live_game_data");
    } catch {
      return null;
    }
  },

  /** 读取当前选人会话；未在选人阶段时返回 active=false 的空快照 */
  async getDraftSnapshot(): Promise<DraftSnapshot> {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<DraftSnapshot>("get_draft_snapshot");
      } catch {
        // LCU 凭证短暂失效不该让界面报错，下一轮轮询会重试
        return {
          active: false,
          gameId: null,
          queueId: null,
          candidates: [],
          alliedTeam: [],
          enemyTeam: [],
          bench: [],
          myPickActionId: null,
          myBanActionId: null,
        };
      }
    }
    return {
      active: false,
      gameId: null,
      queueId: null,
      candidates: [],
      alliedTeam: [],
      enemyTeam: [],
      bench: [],
      myPickActionId: null,
      myBanActionId: null,
    };
  },

  /** 截取屏幕区域做 OCR（Windows 原生中文识别）。只读屏幕像素。 */
  async ocrCaptureRegion(
    x: number,
    y: number,
    width: number,
    height: number,
    game: number[],
  ): Promise<OcrCapture> {
    const unavailable: OcrCapture = {
      available: false,
      text: "",
      lines: [],
      message: "OCR 需要 Windows 桌面客户端",
      width: 0,
      height: 0,
    };
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<OcrCapture>("ocr_capture_region", {
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
          game,
        });
      } catch (err) {
        return { ...unavailable, message: String(err) };
      }
    }
    return unavailable;
  },

  /** 锁定候选英雄：常规选人走 pick action，大乱斗走备战席换人 */
  async lockInChampion(championId: number): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<{ ok: boolean; message: string }>("lock_in_champion", { championId });
      } catch (err) {
        return { ok: false, message: String(err) };
      }
    }
    return { ok: false, message: "需要桌面客户端且进入选人阶段才能锁定英雄" };
  },

  async syncAutomationRules(config: {
    autoAccept: boolean;
    autoChatEnabled: boolean;
    teamHud: boolean;
    haidouHud: boolean;
    autoPick: boolean;
    autoBan: boolean;
    pickCandidates: number[];
    banCandidates: number[];
    aramWishlist: number[];
    aramAutoGrab: boolean;
    aramSwapDelayMs: number;
    scoutRankLookup?: boolean;
    autoRequeue?: boolean;
    preferredLane?: string;
    secondaryLane?: string;
    autoSetLobbyPositions?: boolean;
    lanePresets?: Record<
      string,
      { primary: number[]; backup: number[]; bans: number[]; autoPick?: boolean; autoBan?: boolean }
    >;
  }): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke("sync_automation_rules", { config });
    }
  },

  async listPlayerNotes(): Promise<PlayerNoteRecord[]> {
    if (isTauriRuntime()) {
      return tauriInvoke<PlayerNoteRecord[]>("list_player_notes");
    }
    return [];
  },

  async upsertPlayerNote(playerKey: string, alias: string, tags: string[], pinned: boolean): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke("upsert_player_note", { playerKey, alias, tags, pinned });
    }
  },

  async deletePlayerNote(playerKey: string): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke("delete_player_note", { playerKey });
    }
  },

  async publishGameStatusToHost(summary: {
    phase: string;
    championName?: string;
    scoreLabel?: string;
  }): Promise<{ ok: boolean; message: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; message: string }>("publish_host_game_status", { summary });
    }
    return { ok: false, message: "仅桌面客户端支持对局状态上报" };
  },
};
