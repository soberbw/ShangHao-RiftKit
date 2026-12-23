import { useHostContext } from "@/services/useHostContext";
import { BuildLab } from "@/features/augments/BuildLab";
import { GameText } from "@/features/augments/GameText";
import { useBuildSync } from "@/features/augments/rewardSync";
import { RecentMatches } from "@/features/prophet/RecentMatches";
import { OverlayReportBar } from "@/features/prophet/OverlayReportBar";
import { AutoLoadoutToggle } from "@/features/augments/AutoLoadoutToggle";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  RefreshCw,
  Send,
  Users,
  X,
} from "lucide-react";
import { ChampionPicker } from "@/components/ChampionPicker";
import {
  AugmentCrest,
  ChampionAvatar,
} from "@/components/LoLAssets";
import { LoadoutPanel } from "@/features/augments/LoadoutPanel";
import { insightText, mayhem, haidouHeroTier } from "@/data/haidouData";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { BrandMark, Button, IconButton, SegmentedControl, StatusPill } from "@/design-system/components";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { applyThemeToDocument } from "@/design-system/tokens";
import { recommendAugmentsForChampion } from "@/features/augments/championAugmentRecommender";
import { buildLobbyCompTip, buildTidyLobbyReport, type ComputedScoutSlot } from "@/features/prophet/chatReportFormatter";
import { BenchSwapStrip } from "@/features/prophet/BenchSwapStrip";
import { applyPremadeAnnotations } from "@/features/prophet/premadeDetector";
import { aggregateScoutScore, selectQueueMatches } from "@/features/scoring/engine";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { onConfigChange } from "@/services/configStore";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import { isAramHexQueue, isArenaQueue } from "@/data/modeLabels";

const SlotRow = ({
  slot,
  agg,
  team,
  onClick,
}: {
  slot: ComputedScoutSlot["slot"];
  agg: ComputedScoutSlot["agg"];
  team: "blue" | "red";
  onClick: () => void;
}) => {
  const personal = aggregateScoutScore(slot.isAnonymous ? [] : slot.matches.filter(m => m.championId === slot.championId));
  const known = !slot.isAnonymous && agg.validCount > 0;
  const hero = CHAMPIONS_DB.find((c) => c.id === slot.championId)?.name ?? slot.championName;
  return (
    <button type="button" onClick={onClick} data-side={team} className="rift-row"
      title={[slot.displayName, hero, slot.rankTier, known ? "近 " + agg.validCount + " 场" : "暂无公开战绩"].join(" · ")}>
      <span className="text-[var(--sg-ink-2)]">{slot.floorIndex}</span>
      <ChampionAvatar champRef={slot.championId} name={hero} size="sm" teamBorder={team} />
      <span className="min-w-0">
        <span className="block truncate font-semibold">{slot.isSelf ? "我 · " : ""}{slot.displayName}</span>
        <span className="block truncate text-[11px] text-[var(--sg-ink-2)]">
          {hero}{!slot.isAnonymous && (slot.championId ? " · " + personal.validCount + "场 " + (personal.validCount ? personal.winRate + "%" : "—") : " · " + slot.rankTier)}
        </span>
      </span>
      {known ? <>
        <span className="text-right"><b className="text-[var(--sg-ink-0)]">{agg.winRate}%</b>
          <span className="block text-[10px] text-[var(--sg-ink-2)]">{agg.validCount} 场</span>
        </span>
        <span className="text-right">
          <b>{agg.kdaRatio.toFixed(1)}</b>
          <span className="block text-[10px] text-[var(--sg-ink-2)]">KDA</span>
        </span>
        <span className="truncate text-right text-[11px] font-semibold text-[var(--sg-blue)]">{agg.tier.label}</span>
      </> : <span className="col-span-3 text-right text-[11px] text-[var(--sg-ink-2)]">{slot.isAnonymous ? "匿名保护" : "暂无战绩"}</span>}
    </button>
  );
};

type Aug = ReturnType<typeof recommendAugmentsForChampion>["gold"][number];

function AugmentGroup({ label, items, hero }: { label: string; items: Aug[]; hero?: number }) {
  const [tip, setTip] = useState<{ item: Aug; y: number }>();
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = popup.current;
    if (!el || !tip) return;
    const h = el.offsetHeight;
    // 优先放在卡片上方以避开下方延伸的鼠标指针；贴近顶部时再放到光标下方
    const canPlaceAbove = tip.y - h - 10 >= 6;
    const canPlaceBelow = tip.y + 52 + h <= window.innerHeight - 6;
    const y = canPlaceAbove
      ? tip.y - h - 10
      : canPlaceBelow
        ? tip.y + 52
        : tip.y - 10 >= window.innerHeight - tip.y - 32
          ? Math.max(6, tip.y - h - 10)
          : Math.min(window.innerHeight - h - 6, tip.y + 52);
    el.style.top = Math.max(6, Math.min(y, window.innerHeight - h - 6)) + "px";
  }, [tip]);
  if (!items.length) return null;
  return <section className="rift-group" data-tier={label}>
    <h3>{label}</h3>
    <div className="rift-grid">
      {items.map((a) => {
        const show = (node: HTMLElement) => setTip({ item: a, y: node.getBoundingClientRect().top });
        return <button key={a.id} className="rift-chip" type="button"
          onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={() => setTip(undefined)}
          onFocus={(e) => show(e.currentTarget)} onBlur={() => setTip(undefined)}
          onKeyDown={(e) => { if (e.key === "Escape") setTip(undefined); }}
          aria-label={a.name} aria-description={a.description}>
          <span className="rift-mini"><AugmentCrest augmentId={a.id} name={a.name} tier={a.tier} iconUrl={a.iconUrl} cdnFallbackUrl={a.cdnFallbackUrl} size="xs" /></span>
          <span className="truncate">{a.name}</span>
        </button>;
      })}
    </div>
    {tip && items.includes(tip.item) && <div className="rift-tip" role="tooltip" ref={popup}>
      <b>{tip.item.name} · {tip.item.tier}</b>
      <p><GameText text={tip.item.description}/></p>
      {hero && <p className="whitespace-pre-line">{insightText(hero, tip.item.name)}</p>}
    </div>}
  </section>;
}

/**
 * 通知桥：订阅 toast 队列并同步给独立通知小窗。
 * 单独抽成组件后，toast 增减只重渲染这个空组件，不会带着整个悬浮窗（队伍/攻略页）一起重渲染。
 */
function OverlayToastBridge() {
  const toasts = useAppStore((s) => s.toasts);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invoke("sync_overlay_toasts", {
      toasts: toasts.map((t) => ({
        id: t.id,
        tone: t.tone,
        title: t.title,
        detail: t.detail ?? null,
      })),
    }).catch(() => {});
  }, [toasts]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const off = listen<string>("riftkit://overlay-toast-dismiss", ({ payload }) => {
      useAppStore.getState().dismissToast(payload);
    });
    return () => {
      void off.then((fn) => fn());
    };
  }, []);
  return null;
}

export const OverlayWindow = () => {
  const [tab, setTab] = useState<"team" | "build">("team");
  const [augMode, setAugMode] = useState<"海克斯大乱斗" | "斗魂竞技场">("海克斯大乱斗");
  const [collapsed, setCollapsed] = useState(false);
  const [selectedChampId, setSelectedChampId] = useState<number>(103);
  const [inspectSlotId, setInspectSlotId] = useState<string | null>(null);
  const [enemy, setEnemy] = useState(false);
  // 队列信息还没到之前先沿用上次确认过的模式，避免海斗里先闪一下峡谷（符文）再切回来
  const [buildMode, setBuildMode] = useState<"海斗" | "峡谷">(() =>
    typeof window !== "undefined" && window.localStorage.getItem("riftkit-play-mode") === "sea"
      ? "海斗"
      : "峡谷",
  );
  const panel = useRef<HTMLDivElement>(null);
  const manualTabRef = useRef(false);
  const autoStageRef = useRef<string>("");

  useBuildSync();
  const clientStatus = useAppStore((s) => s.clientStatus);
  const liveLobbySlots = useAppStore((s) => s.liveLobbySlots);
  const hostContext = useAppStore((s) => s.hostContext);
  const account = useAppStore(getActiveAccount);

  const refreshClientStatus = useAppStore((s) => s.refreshClientStatus);
  const refreshLiveLobbyScout = useAppStore((s) => s.refreshLiveLobbyScout);
  const pushToast = useAppStore((s) => s.pushToast);

  // 固定采用浅色液态玻璃质感
  useHostContext();

  useEffect(() => {
    applyThemeToDocument();
  }, []);

  useEffect(() => {
    manualTabRef.current = false;
    autoStageRef.current = "";
    setTab("team");
    setInspectSlotId(null);
  }, [clientStatus.lobbySessionId]);

  // 主题与账号配置统一来自 Rust 真源：先订阅广播再载入，避免竞态丢变更
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void (async () => {
      unlisten = await onConfigChange((key, value) => {
        useAppStore.getState().applySharedConfig(key, value);
      });
      if (disposed) {
        unlisten?.();
        return;
      }
      await useAppStore.getState().hydrateSharedConfig();
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 内容变化直接按自然高度调整窗口，拖动和手动缩放单独合并处理。
  useEffect(() => {
    const node = panel.current;
    if (!node || !isTauriRuntime()) return;
    let closed = false;
    const offs: (() => void)[] = [];
    void (async () => {
      const { getCurrentWindow, currentMonitor, PhysicalSize, PhysicalPosition } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      let running = false;
      let pending = false;
      let timer = 0;
      let lastSize = "";
      const fit = async () => {
        if (closed || !node.offsetHeight) return;
        if (running) { pending = true; return; }
        running = true;
        try {
          const [m, pos, size, scale] = await Promise.all([currentMonitor(), win.outerPosition(), win.innerSize(), win.scaleFactor()]);
          if (closed || !m || !node.offsetHeight) return;
          const area = m.workArea;
          const w = Math.min(size.width, area.size.width - 12);
          const wanted = Math.ceil(node.getBoundingClientRect().height * scale);
          const h = Math.min(wanted, area.size.height - 12);
          const shell = node.parentElement!;
          shell.toggleAttribute("data-short", wanted > h);
          lastSize = w + "/" + h;
          if (size.height !== h || w !== size.width) await win.setSize(new PhysicalSize(w, h));
          const margin = Math.round(12 * scale);
          const x = Math.max(area.position.x + margin, Math.min(pos.x, area.position.x + area.size.width - w - margin));
          const y = Math.max(area.position.y + 8, Math.min(pos.y, area.position.y + area.size.height - h - 8));
          if (x !== pos.x || y !== pos.y) await win.setPosition(new PhysicalPosition(x, y));
          const saved = JSON.stringify({ x, y, w });
          if (localStorage.getItem("riftkit-panel-v3") !== saved) localStorage.setItem("riftkit-panel-v3", saved);
        } finally {
          running = false;
          if (pending) { pending = false; schedule(); }
        }
      };
      const schedule = () => {
        window.clearTimeout(timer);
        void fit().catch(() => { node.parentElement?.setAttribute("data-short", ""); });
      };
      const settle = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(schedule, 90);
      };
      try {
        const saved = JSON.parse(localStorage.getItem("riftkit-panel-v3") ?? "null");
        if (saved && [saved.w, saved.x, saved.y].every(Number.isFinite) && !(await win.isVisible())) {
          // 收窄悬浮窗舒适宽度至 400 逻辑像素，避免贴近或顶到屏幕左边缘
          const dpr = window.devicePixelRatio || 1;
          const minW = Math.round(320 * dpr);
          const maxW = Math.round(400 * dpr);
          const nextW = Math.max(minW, Math.min(saved.w, maxW));
          await win.setPosition(new PhysicalPosition(saved.x, saved.y));
          await win.setSize(new PhysicalSize(nextW, (await win.innerSize()).height));
        }
      } catch { /* 无旧位置时使用启动默认值 */ }
      if (closed) return;
      const observer = new ResizeObserver(schedule);
      observer.observe(node);
      offs.push(() => observer.disconnect(), () => window.clearTimeout(timer));
      offs.push(await win.onMoved(settle), await win.onResized(({ payload }) => {
        if (payload.width + "/" + payload.height !== lastSize) settle();
      }));
      offs.push(await win.listen("riftkit://panel-open", () => {
        setCollapsed(false);
        void useAppStore.getState().hydrateSharedConfig();
        void useAppStore.getState().restoreLobbySlots();
        schedule();
      }));
      if (closed) offs.forEach((off) => off());
    })();
    return () => { closed = true; offs.forEach((off) => off()); };
  }, []);

  // 订阅 Rust 状态中心：悬浮窗不再独立轮询 LCU
  useEffect(() => {
    if (!isTauriRuntime()) {
      void refreshClientStatus();
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let lobbyUnlisten: (() => void) | null = null;
    void (async () => {
      unlisten = await desktopBridge.onGameState((snapshot) => {
        useAppStore.getState().applyGameState(snapshot);
      });
      lobbyUnlisten = await desktopBridge.onLobbySlots((payload) => {
        useAppStore.getState().applyLobbySlotsEvent(payload);
      });
      if (disposed) {
        unlisten?.();
        lobbyUnlisten?.();
        return;
      }
      await useAppStore.getState().refreshClientStatus();
      // 先渲染 Rust 缓存的阵容，再等事件增量，避免刚打开时空白
      if (!disposed) await useAppStore.getState().restoreLobbySlots();
    })();
    return () => {
      disposed = true;
      unlisten?.();
      lobbyUnlisten?.();
    };
  }, [refreshClientStatus]);

  // 选人阶段自动同步自己锁定的英雄；对局模式直接决定出装/海克斯内容，不用手动切
  useEffect(() => {
    if (clientStatus.currentChampionId && clientStatus.currentChampionId > 0) {
      setSelectedChampId(clientStatus.currentChampionId);
    }
    const q = clientStatus.currentQueueId ?? 0;
    if (isAramHexQueue(q)) {
      setBuildMode("海斗");
      setAugMode("海克斯大乱斗");
      window.localStorage.setItem("riftkit-play-mode", "sea");
    } else if (isArenaQueue(q)) {
      setBuildMode("峡谷");
      setAugMode("斗魂竞技场");
      window.localStorage.setItem("riftkit-play-mode", "sea");
    } else if (q > 0) {
      setBuildMode("峡谷");
      window.localStorage.setItem("riftkit-play-mode", "rift");
    }
  }, [clientStatus.currentChampionId, clientStatus.currentQueueId]);

  const activeLobby = ["champ-select", "loading", "in-game", "post-game"].includes(clientStatus.phase);
  const rawSlots = activeLobby ? liveLobbySlots : [];
  const selfSlot = rawSlots.find((s) => s.isSelf);

  // 智能场景自动切页：
  // 1) 刚进选人（未锁定英雄）默认看「队伍」；
  // 2) 确定英雄后自动切到「攻略」（排位只看出装/符文/技能，海斗/斗魂同页直接带海克斯推荐）；
  // 3) 进入海斗 / 斗魂载入或对局时仍停在「攻略」，不用再手动切海克斯页。
  // 若玩家在当前阶段主动手动切过标签，则不打断玩家操作。
  useEffect(() => {
    const phase = clientStatus.phase;
    const queue = clientStatus.currentQueueId ?? 0;
    const lockedChamp =
      selfSlot?.championId && selfSlot.championId > 0
        ? selfSlot.championId
        : (queue === 450 || isAramHexQueue(queue)) && (clientStatus.currentChampionId ?? 0) > 0
          ? clientStatus.currentChampionId!
          : 0;
    const isHexMode = isAramHexQueue(queue) || isArenaQueue(queue);

    let stageKey: string = phase;
    let targetTab: "team" | "build" | null = null;

    if (phase === "champ-select") {
      if (lockedChamp > 0) {
        stageKey = `locked:${lockedChamp}`;
        // 锁定后显示本英雄的推荐（攻略，可用英雄栏也在攻略页顶部）
        targetTab = "build";
      } else {
        stageKey = "picking";
        targetTab = "team";
      }
    } else if ((phase === "loading" || phase === "in-game") && isHexMode) {
      stageKey = `hex:${phase}`;
      // 海克斯已并入攻略页，这里不再跳到独立的海克斯标签
      targetTab = "build";
    }

    if (targetTab && autoStageRef.current !== stageKey) {
      autoStageRef.current = stageKey;
      // 玩家手动切过页签后，本局内不再自动抢走页面（换新局时才重置）
      if (!manualTabRef.current) {
        setTab(targetTab);
        setInspectSlotId(null);
      }
    }
  }, [
    clientStatus.phase,
    clientStatus.currentQueueId,
    clientStatus.currentChampionId,
    selfSlot?.championId,
  ]);
  const hostMembers = useMemo(
    () => (hostContext.connected ? hostContext.members.map((m) => m.nickname) : []),
    [hostContext.connected, hostContext.members],
  );
  const selfTeam = rawSlots.find((s) => s.isSelf)?.team ?? "blue";
  const computedSlots = useMemo<ComputedScoutSlot[]>(() => {
    const annotated = applyPremadeAnnotations(rawSlots, hostMembers);
    return annotated
      .filter((s) => s.team === selfTeam)
      .map((slot) => ({
        slot,
        agg: aggregateScoutScore(
          selectQueueMatches(slot.matches, clientStatus.currentQueueId),
          account.horseTiers,
        ),
      }));
  }, [account.horseTiers, clientStatus.currentQueueId, hostMembers, rawSlots, selfTeam]);

  /** 敌方 5 人：同样算分，只是不做语音队友标注 */
  const enemySlots = useMemo<ComputedScoutSlot[]>(() => {
    return rawSlots
      .filter((s) => s.team !== selfTeam)
      .map((slot) => ({
        slot,
        agg: aggregateScoutScore(
          selectQueueMatches(slot.matches, clientStatus.currentQueueId),
          account.horseTiers,
        ),
      }));
  }, [account.horseTiers, clientStatus.currentQueueId, rawSlots, selfTeam]);

  const compTip = useMemo(
    () => buildLobbyCompTip(computedSlots.map((x) => x.slot)),
    [computedSlots],
  );

  const sendCompTip = async () => {
    if (!compTip) return;
    if (clientStatus.phase !== "champ-select") {
      void navigator.clipboard?.writeText(compTip.chatLine);
      pushToast({ tone: "info", title: "未在选人阶段，已复制阵容提示" });
      return;
    }
    const res = await desktopBridge.sendLcuLobbyChat([compTip.chatLine]);
    pushToast({ tone: res.ok ? "success" : "warning", title: res.ok ? "已发送阵容提示到聊天" : res.message });
  };

  const inspectedSlot =
    [...computedSlots, ...enemySlots].find((x) => x.slot.slotId === inspectSlotId) ?? null;
  const augRec = useMemo(
    () => recommendAugmentsForChampion(selectedChampId, augMode),
    [augMode, selectedChampId],
  );
  const champMeta = useMemo(
    () => CHAMPIONS_DB.find((c) => c.id === selectedChampId) ?? CHAMPIONS_DB[0],
    [selectedChampId],
  );

  const sample = mayhem(champMeta.id);
  const hero = augMode === "海克斯大乱斗" ? champMeta.id : undefined;
  const showEnemy = enemy && enemySlots.length > 0;
  const toggleCollapse = () => setCollapsed((v) => !v);

  const hideOverlay = async () => {
    if (!isTauriRuntime()) return;
    // 隐藏悬浮窗时一并清空通知并隐藏通知小窗，避免主窗没了通知还单独贴在桌面上
    const store = useAppStore.getState();
    for (const t of store.toasts) store.dismissToast(t.id);
    await invoke("hide_overlay_toast").catch(() => {});
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().hide();
  };

  const sendReport = async () => {
    const lines = buildTidyLobbyReport(computedSlots, {
      allowedTierIds: new Set(account.prophetConfig.sendTierIds),
      includeSelf: account.prophetConfig.includeSelfHorse,
      teamScope: selfTeam,
      format: account.prophetConfig.lobbyReportFormat,
      queueId: clientStatus.currentQueueId,
    });
    if (lines.length === 0) {
      pushToast({ tone: "warning", title: "暂无可发送队友简报" });
      return;
    }
    if (clientStatus.phase !== "champ-select") {
      void navigator.clipboard?.writeText(lines.join("\n"));
      pushToast({ tone: "info", title: "未进入选人房间，已复制到剪贴板" });
      return;
    }
    const res = await desktopBridge.sendLcuLobbyChat(lines);
    pushToast({ tone: res.ok ? "success" : "warning", title: res.message });
  };

  const queueId = clientStatus.currentQueueId ?? 0;
  const queueKnown = queueId > 0;
  const isHexQueue = isAramHexQueue(queueId) || isArenaQueue(queueId);
  /**
   * 海克斯直接并进攻略页：海斗 / 斗魂一定显示；排位、匹配、极地大乱斗等不显示；
   * 待机时保留海斗/斗魂切换，方便没进对局时先查。
   */
  const showAugments = isHexQueue || !queueKnown;
  const avoidAugments = useMemo(() => {
    const list = [...augRec.traps, ...augRec.cautions.filter((a) => a.overlap)];
    const seen = new Set<string>();
    return list.filter((a) => {
      if (seen.has(a.name)) return false;
      seen.add(a.name);
      return true;
    });
  }, [augRec]);
  const self = rawSlots.find((s) => s.isSelf);
  const selected = clientStatus.phase === "champ-select" && clientStatus.currentChampionId === champMeta.id && clientStatus.currentQueueId !== 1700;
  const lane = self?.championId === champMeta.id ? self.roleLabel : undefined;
  const buildPage = useMemo(() => (<>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1"><ChampionPicker ariaLabel="选择当前英雄查看攻略" value={selectedChampId}
                onChange={setSelectedChampId} className="h-8 text-[12px]" /></div>
              {queueKnown ? (
                <span
                  className="shrink-0 rounded-[8px] bg-[var(--sg-blue-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--sg-blue-deep)]"
                  title="已按当前对局模式自动切换"
                >
                  {isAramHexQueue(queueId) ? "海斗" : isArenaQueue(queueId) ? "斗魂" : "峡谷"}
                </span>
              ) : (
                <SegmentedControl value={buildMode} onChange={(v) => {
                    setBuildMode(v);
                    window.localStorage.setItem("riftkit-play-mode", v === "海斗" ? "sea" : "rift");
                  }}
                  options={[{value:"峡谷",label:"峡谷"}, {value:"海斗",label:"海斗"}]} />
              )}
            </div>
            <LoadoutPanel key={champMeta.id + buildMode + clientStatus.lobbySessionId} hero={champMeta} sea={buildMode === "海斗"} lane={lane} selected={selected} />
            {showAugments ? (
              <div className="rift-aug-block">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold">
                    海克斯推荐{augMode === "斗魂竞技场" ? " · 斗魂" : " · 海斗"}
                  </span>
                  {!queueKnown ? (
                    <SegmentedControl
                      value={augMode}
                      onChange={setAugMode}
                      options={[
                        { value: "海克斯大乱斗", label: "海斗" },
                        { value: "斗魂竞技场", label: "斗魂" },
                      ]}
                    />
                  ) : null}
                </div>
                {augMode === "海克斯大乱斗" && sample && <div className="rift-stat">
                  <b>{haidouHeroTier(sample.win)} · {sample.win.toFixed(2)}%</b><span>{sample.route}</span><BuildLab key={champMeta.id} hero={champMeta.id}/>
                </div>}
                <AugmentGroup hero={hero} label="棱彩" items={augRec.prismatic.slice(0, 2)} />
                <AugmentGroup hero={hero} label="金色" items={augRec.gold.slice(0, 2)} />
                <AugmentGroup hero={hero} label="银色" items={augRec.silver.slice(0, 2)} />
                <AugmentGroup hero={hero} label="避坑" items={avoidAugments} />
              </div>
            ) : null}
  </>), [augMode, augRec, avoidAugments, buildMode, champMeta, clientStatus.lobbySessionId, hero, lane, queueId, queueKnown, sample, selected, selectedChampId, showAugments]);

  return (
    <div className="rift-scroll"><OverlayToastBridge /><div ref={panel} className="rift-panel text-[var(--sg-ink-0)]">
      {/* 顶栏（可拖动） */}
      <header
        data-tauri-drag-region
        className="drag-region flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--sg-divider)] bg-[var(--sg-bg-1)] px-3"
      >
        <div data-tauri-drag-region className="flex min-w-0 items-center gap-2">
          <BrandMark size="sm" />
          <span data-tauri-drag-region className="truncate text-[12px] font-semibold text-[var(--sg-blue)]">
            战局洞察
          </span>
          <StatusPill tone={activeLobby ? "success" : "neutral"} dot>
            {clientStatus.phase === "champ-select" ? "选人中" : activeLobby ? "对局" : "待机"}
          </StatusPill>
        </div>

        <div data-tauri-drag-region="false" className="no-drag flex items-center gap-1">
          <IconButton
            size="sm"
            onClick={() => {
              void refreshLiveLobbyScout();
              pushToast({ tone: "info", title: "已刷新选人/对局快照" });
            }}
            title="刷新实时数据"
            aria-label="刷新实时数据"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton
            size="sm"
            onClick={() => void toggleCollapse()}
            title={collapsed ? "展开浮窗" : "收起成顶条"}
            aria-label={collapsed ? "展开浮窗" : "收起成顶条"}
          >
            {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </IconButton>
          <IconButton
            size="sm"
            onClick={() => void desktopBridge.focusMainWindow()}
            title="回到主界面"
            aria-label="回到主界面"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton size="sm" onClick={() => void hideOverlay()} title="隐藏悬浮窗" aria-label="隐藏悬浮窗">
            <X className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </header>

      {!collapsed ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-2.5">
          {/* 核心分栏 */}
          <div className="flex items-center justify-between gap-2">
            <SegmentedControl
              value={tab}
              onChange={(v) => {
                manualTabRef.current = true;
                setTab(v);
                if (v !== "team") setInspectSlotId(null);
              }}
              options={[
                { value: "team", label: "队伍" },
                { value: "build", label: "攻略" },
              ]}
            />
          </div>

          {/* 选人阶段的「备战席」：两个页签都显示，点头像直接秒换（不等客户端冷却） */}
          <BenchSwapStrip />

          {tab === "team" ? (
            inspectedSlot ? (
              <div className="h-[380px]">
                <RecentMatches key={inspectedSlot.slot.slotId} item={inspectedSlot} onClose={() => setInspectSlotId(null)} />
              </div>
            ) : (
              /* 左侧 1~5 楼队友列表 */
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                {computedSlots.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-[10px] bg-[var(--sg-fill-1)] p-4 text-center">
                    <Users className="h-5 w-5 text-[var(--sg-blue)]" />
                    <div className="text-[12px] font-semibold">
                      {clientStatus.phase === "post-game" ? "本局已结束 · 等待下一局开局" : "选人/对局中展示双方战力"}
                    </div>
                    <div className="text-[11px] text-[var(--sg-ink-2)]">
                      {clientStatus.phase === "post-game"
                        ? "下一局进入选人后自动更新队伍战绩"
                        : "进入选人后自动更新，点击队员可查看近期战绩"}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col gap-1">
                      <div className="flex justify-between items-center gap-2 text-[11px] text-[var(--sg-ink-2)]">
                        <SegmentedControl value={showEnemy ? "enemy" : "ally"} onChange={(v) => setEnemy(v === "enemy")}
                          options={[{ value: "ally", label: "我方" }, ...(enemySlots.length ? [{ value: "enemy", label: "敌方" }] : [])]} />
                        <span>近期胜率 · KDA · 评分</span>
                      </div>
                      {(showEnemy ? enemySlots : computedSlots).map(({ slot, agg }) => (
                        <SlotRow key={slot.slotId} slot={slot} agg={agg} team={showEnemy ? "red" : "blue"}
                          onClick={() => { setInspectSlotId(slot.slotId); }} />
                      ))}
                    </div>
                    {!showEnemy && compTip ? (
                      <div
                        className={`flex items-center justify-between gap-2 rounded-[9px] border px-2.5 py-1.5 text-[11px] ${
                          compTip.tone === "warning"
                            ? "border-amber-500/35 bg-amber-500/10 text-amber-900"
                            : "border-emerald-500/30 bg-emerald-500/10 text-emerald-900"
                        }`}
                      >
                        <span className="min-w-0 truncate font-medium">{compTip.summary}</span>
                        <button
                          type="button"
                          onClick={() => void sendCompTip()}
                          className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-white/85 px-2 py-0.5 text-[10px] font-semibold text-slate-800 shadow-xs transition hover:bg-white"
                        >
                          <Send className="h-2.5 w-2.5" />
                          发送提示
                        </button>
                      </div>
                    ) : null}
                    <div className="flex items-center gap-1.5 pt-1">
                      {clientStatus.phase === "champ-select" && <Button size="sm" variant="primary" className="flex-1" onClick={() => void sendReport()}>
                        <Send className="h-3.5 w-3.5" /> 发送队内战报
                      </Button>}
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          const lines = buildTidyLobbyReport(computedSlots, {
                            allowedTierIds: new Set(account.prophetConfig.sendTierIds),
                            includeSelf: account.prophetConfig.includeSelfHorse,
                            teamScope: selfTeam,
                            format: account.prophetConfig.lobbyReportFormat,
                            queueId: clientStatus.currentQueueId,
                          });
                          void navigator.clipboard?.writeText(lines.join("\n"));
                          pushToast({ tone: "success", title: "已复制战报" });
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" /> 复制
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )
          ) : null}

          <div className="rift-tab" hidden={tab !== "build"}>{buildPage}</div>
          <div className="border-t border-[var(--sg-divider)] pt-2">
            {/* 队伍页底部：自动发送战报；攻略页底部：导入全部装备与符文 */}
            {tab === "team" ? <OverlayReportBar /> : <AutoLoadoutToggle />}
          </div>
        </div>
      ) : null}
      </div>
    </div>
  );
};
