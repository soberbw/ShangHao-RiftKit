import { useHostContext } from "@/services/useHostContext";
import { useBuildSync } from "@/features/augments/rewardSync";
import { automationRules } from "@/stores/slices/automationSlice";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { applyThemeToDocument } from "@/design-system/tokens";
import { GlobalSearch } from "@/components/GlobalSearch";
import { FirstRunGuide } from "@/features/onboarding/FirstRunGuide";
import { AppShell } from "@/layouts/AppShell";
import { ProphetPage } from "@/pages/ProphetPage";
// 非首屏页面按需加载：首屏「对局」只带必要代码，其它主入口点开时再取对应分包
const AutomationConfigPage = lazy(() =>
  import("@/pages/AutomationConfigPage").then((m) => ({ default: m.AutomationConfigPage })),
);
const EncyclopediaWorkspace = lazy(() =>
  import("@/pages/workspaces/EncyclopediaWorkspace").then((m) => ({ default: m.EncyclopediaWorkspace })),
);
const RecordsWorkspace = lazy(() =>
  import("@/pages/workspaces/RecordsWorkspace").then((m) => ({ default: m.RecordsWorkspace })),
);
const SettingsWorkspace = lazy(() =>
  import("@/pages/workspaces/SettingsWorkspace").then((m) => ({ default: m.SettingsWorkspace })),
);
import type { NavPageId } from "@/features/registry/featureRegistry";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { onConfigChange } from "@/services/configStore";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import { buildAutoBroadcastLines } from "@/features/prophet/autoBroadcast";
import { isAramHexQueue } from "@/data/modeLabels";

export const App = () => {
  const activePrimaryNav = useAppStore((s) => s.activePrimaryNav);
  const clientPhase = useAppStore((s) => s.clientStatus.phase);
  const currentChampionId = useAppStore((s) => s.clientStatus.currentChampionId ?? 0);
  const currentQueueId = useAppStore((s) => s.clientStatus.currentQueueId);
  const watchedFriendCount = useAppStore((s) => Object.keys(s.watchedFriends).length);
  const sessionId = useAppStore((s) => s.sessionId);
  const liveLobbySlots = useAppStore((s) => s.liveLobbySlots);
  const customClientPath = useAppStore((s) => s.customClientPath);
  const activeAccount = useAppStore(getActiveAccount);
  useBuildSync();
  const prophetConfig = activeAccount.prophetConfig;
  const autoOpenOverview = prophetConfig.autoOpenOverview;
  const [configured, setConfigured] = useState(false);
  const waitingSince = useRef({ lobbyId: "", time: 0 });
  const lastAutoLoadoutRef = useRef("");
  const lobbyId = useAppStore((s) => s.clientStatus.lobbySessionId);
  const slotsId = useAppStore((s) => s.slotsSessionId);
  const refreshClientStatus = useAppStore((s) => s.refreshClientStatus);
  const refreshMatches = useAppStore((s) => s.refreshMatches);
  const syncSelfMatches = useAppStore((s) => s.syncSelfMatches);
  const refreshFriendsLive = useAppStore((s) => s.refreshFriendsLive);
  const loadPlayerNotes = useAppStore((s) => s.loadPlayerNotes);
  const setPrimaryAndTab = useAppStore((s) => s.setPrimaryAndTab);

  useHostContext(true);

  useEffect(() => {
    applyThemeToDocument();
  }, []);

  // 首屏画完后的空闲时段预热其它主入口的代码分包（不含体积最大的攻略/海斗数据），
  // 用户点「战绩 / 自动化 / 设置」时页面秒开，不出现加载占位闪一下。
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      void import("@/pages/AutomationConfigPage");
      void import("@/pages/workspaces/RecordsWorkspace");
      void import("@/pages/workspaces/SettingsWorkspace");
    };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) {
      const id = ric(run, { timeout: 1800 });
      return () => {
        cancelled = true;
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(run, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    // 快捷键配置真源在前端本地存储；进程启动后先把当前值交给原生键盘钩子
    if (!isTauriRuntime()) return;
    void desktopBridge.setHudHotkeys(useAppStore.getState().hudHotkeys);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (!configured) return;
    void desktopBridge
      .syncAutomationRules(automationRules(prophetConfig, activeAccount.lanePresets))
      .catch(() => {
        useAppStore.getState().pushToast({ tone: "warning", title: "自动化配置未同步，请检查客户端连接" });
      });
  }, [prophetConfig, activeAccount.lanePresets, configured]);

  useEffect(() => {
    if (!configured || clientPhase !== "champ-select" || !lobbyId || slotsId !== lobbyId) return;
    const self = liveLobbySlots.find((s) => s.isSelf);
    if (!self) return;
    const allies = liveLobbySlots.filter((s) => s.team === self.team);
    const waiting = allies.some((s) => !s.isAnonymous && !s.matches.length);
    // 一次快照包含整队。不同队列的实际人数不同，缺战绩时给下一次查询留时间。
    const lines = buildAutoBroadcastLines(liveLobbySlots, {
      horseTiers: activeAccount.horseTiers,
      includeSelf: prophetConfig.includeSelfHorse,
      sendTierIds: prophetConfig.sendTierIds,
      format: prophetConfig.lobbyReportFormat,
      queueId: currentQueueId,
    });
    if (waitingSince.current.lobbyId !== lobbyId) waitingSince.current = { lobbyId, time: Date.now() };
    const remaining = 4600 - (Date.now() - waitingSince.current.time);
    if (waiting && remaining > 0 && lines.length) {
      const timer = window.setTimeout(() => void desktopBridge.setAutoBroadcast(lines, lobbyId), remaining);
      return () => window.clearTimeout(timer);
    }
    void desktopBridge.setAutoBroadcast(lines, lobbyId);
  }, [liveLobbySlots, activeAccount.horseTiers, prophetConfig.includeSelfHorse, prophetConfig.sendTierIds, prophetConfig.lobbyReportFormat, configured, clientPhase, lobbyId, slotsId, currentQueueId]);

  useEffect(() => {
    if (!configured || !prophetConfig.autoApplyLoadout) return;
    if (clientPhase !== "champ-select" || !lobbyId || currentChampionId <= 0) return;
    const key = `${lobbyId}:${currentChampionId}`;
    if (lastAutoLoadoutRef.current === key) return;
    lastAutoLoadoutRef.current = key;
    const preferSea = isAramHexQueue(currentQueueId);
    const saved = activeAccount.championLoadouts?.[currentChampionId];
    // 配装/符文/海斗数据体积较大，只在真正进入选人并开启自动导入时才按需加载，不拖慢首屏
    void Promise.all([
      import("@/data/knowledgeBase"),
      import("@/features/augments/loadout"),
      import("@/features/augments/shop"),
    ]).then(([{ CHAMPIONS_DB }, { buildRunePresets, importLoadout }, { buildPresets }]) => {
      const hero = CHAMPIONS_DB.find((c) => c.id === currentChampionId);
      if (!hero) return;
      const validBuildId =
        saved?.buildId && buildPresets(hero, preferSea).some((b) => b.id === saved.buildId)
          ? saved.buildId
          : undefined;
      const validRune =
        saved?.runeId ? buildRunePresets(hero).find((r) => r.id === saved.runeId) : undefined;
      void importLoadout(hero, {
        silentPrefix: "已自动导入全流派",
        preferSea,
        buildPresetId: validBuildId,
        runePlan: validRune,
      }).then((res) => {
        if (res.ok) {
          void desktopBridge.pushDesktopNotice({
            title: preferSea ? "已导入海斗流派配装" : "已导入配装与符文",
            detail: res.detail,
            badge: "赛前配置",
            tone: "success",
            championId: hero.id,
          });
        }
      });
    });
  }, [configured, prophetConfig.autoApplyLoadout, clientPhase, lobbyId, currentChampionId, currentQueueId, activeAccount.championLoadouts]);

  // 初始化：先订阅状态事件，再拉一次快照。版本号会丢弃初始化期间乱序到达的事件。
  useEffect(() => {
    if (!isTauriRuntime()) {
      void refreshClientStatus();
      void refreshMatches();
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let lobbyUnlisten: (() => void) | null = null;
    let configUnlisten: (() => void) | null = null;

    void (async () => {
      await desktopBridge.setClientPath(useAppStore.getState().customClientPath || null);
      if (disposed) return;
      unlisten = await desktopBridge.onGameState((snapshot) => {
        useAppStore.getState().applyGameState(snapshot);
      });
      // 先从 Rust 真源载入主题与账号配置，再订阅其它窗口的变更
      await useAppStore.getState().hydrateSharedConfig();
      if (disposed) return;
      setConfigured(true);
      configUnlisten = await onConfigChange((key, value) => {
        useAppStore.getState().applySharedConfig(key, value);
      });
      // 双方阵容由 Rust 集中探测后广播，主窗口只消费
      lobbyUnlisten = await desktopBridge.onLobbySlots((payload) => {
        useAppStore.getState().applyLobbySlotsEvent(payload);
      });
      // 首屏必须强制探测一次：状态服务的事件可能在前端订阅之前就发完了，
      // 之后状态不变不会再推，只读内存快照会一直停在初始「待机」。
      await useAppStore.getState().requestClientRefresh();
      await useAppStore.getState().restoreLobbySlots();
      void refreshMatches();
      void loadPlayerNotes();
      void refreshFriendsLive();
    })();

    return () => {
      disposed = true;
      unlisten?.();
      lobbyUnlisten?.();
      configUnlisten?.();
    };
  }, [loadPlayerNotes, refreshClientStatus, refreshFriendsLive, refreshMatches]);

  // 自定义客户端路径变化：交给状态中心并立即重探
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void desktopBridge.setClientPath(customClientPath || null).then(() => {
      void useAppStore.getState().requestClientRefresh();
    });
  }, [customClientPath]);

  // 只在阶段切换 / 窗口可见时按需拉取，不再定时轮询
  useEffect(() => {
    if (!isTauriRuntime() || document.hidden) return;
    // 双方阵容由 Rust 状态中心集中探测并广播，这里不再单独查一次 LCU
    if (clientPhase === "lobby" || clientPhase === "matchmaking" || clientPhase === "champ-select") {
      void refreshFriendsLive();
    }
    if (clientPhase === "lobby") {
      void syncSelfMatches();
    }
    // 结算后必须绕过 120 秒缓存，否则刚打完那场要等两分钟才看得到
    if (clientPhase === "post-game") {
      void syncSelfMatches({ force: true });
    }
  }, [clientPhase, refreshFriendsLive, syncSelfMatches]);

  // 仅当用户主动开启「等他打完」提醒且客户端在线时，每 20 秒温和检测是否回到大厅
  useEffect(() => {
    if (!isTauriRuntime() || watchedFriendCount === 0 || clientPhase === "stopped") return;
    const poll = () => {
      if (!document.hidden) void refreshFriendsLive();
    };
    const timer = window.setInterval(poll, 20_000);
    const onVisible = () => {
      if (!document.hidden) void refreshFriendsLive();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [watchedFriendCount, clientPhase, refreshFriendsLive]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (!configured) return;
    if (clientPhase === "in-game" || clientPhase === "loading") {
      void desktopBridge.toggleOverlayWindow(false);
    } else if (autoOpenOverview && clientPhase === "champ-select") {
      setPrimaryAndTab("prophet");
      void desktopBridge.toggleOverlayWindow(true);
    }
  }, [autoOpenOverview, clientPhase, setPrimaryAndTab, configured]);

  // 宿主协议的真实落到界面：openPage / setTheme 会推这两个事件，
  // 没有监听时宿主那边「成功」了却什么都不会发生——那等于假成功。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const offNavigate = await listen<{ pageId: string }>("riftkit://navigate", (event) => {
        const pageId = event.payload?.pageId;
        if (!pageId) return;
        // 宿主传来的 pageId 已由 Rust 侧白名单校验，这里只做类型收窄
        useAppStore.getState().navigate(pageId as NavPageId);
      });

      if (disposed) {
        offNavigate();
        return;
      }
      unlisteners.push(offNavigate);
    })();

    return () => {
      disposed = true;
      unlisteners.forEach((off) => off());
    };
  }, []);

  // 进入选人后记录同队玩家（本机存档，供「开黑档案」使用；不发网络）
  //
  // 两个关键点：
  // 1. 去重键必须是「这一场选人」的会话标识，不能用客户端代次——
  //    同一个客户端连打十场，代次不变，会导致只有第一场被记录；
  // 2. 必须按队伍字段确认是己方，不能只排除自己（否则敌方会混进同队档案）。
  const recordedSessionRef = useRef<string | null>(null);
  const lobbySessionId = useAppStore((s) => s.clientStatus.lobbySessionId ?? null);
  const accountPuuid = useAppStore((s) => s.clientStatus.puuid ?? null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (clientPhase !== "champ-select" || liveLobbySlots.length === 0) return;
    const me = liveLobbySlots.find((slot) => slot.isSelf);
    // 连自己在哪一队都确认不了，就不记录，避免把敌方写进同队档案
    if (!me) return;
    const sessionKey = lobbySessionId ?? `live-${clientPhase}-${sessionId}`;
    if (recordedSessionRef.current === sessionKey) return;
    recordedSessionRef.current = sessionKey;
    const mates = liveLobbySlots
      .filter(
        (slot) =>
          !slot.isSelf && slot.team === me.team && (slot.puuid ?? "") !== "",
      )
      .map((slot) => ({
        puuid: slot.puuid as string,
        displayName: slot.displayName,
        championId: slot.championId,
        team: slot.team,
      }));
    if (mates.length === 0) return;
    void desktopBridge.recordTeammates({
      accountPuuid: accountPuuid ?? "",
      matchKey: sessionKey,
      selfTeam: me.team,
      entries: mates,
    });
  }, [clientPhase, liveLobbySlots, lobbySessionId, sessionId, accountPuuid]);

  const renderPage = () => {
    switch (activePrimaryNav) {
      case "prophet":
        return <ProphetPage />;
      case "autoRules":
        return <AutomationConfigPage />;
      case "records":
        return <RecordsWorkspace />;
      case "library":
        return <EncyclopediaWorkspace />;
      case "settings":
        return <SettingsWorkspace />;
    }
  };

  return (
    <AppShell>
      <GlobalSearch />
      <FirstRunGuide />
      <Suspense
        fallback={
          <div className="flex min-h-0 flex-1 items-center justify-center text-[12px] text-[var(--sg-ink-2)]">
            正在载入页面…
          </div>
        }
      >
        {renderPage()}
      </Suspense>
    </AppShell>
  );
};
