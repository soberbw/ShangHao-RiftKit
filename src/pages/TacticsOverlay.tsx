import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { getActiveAccount, readPersistedProfile, useAppStore } from "@/stores/appStore";
import { useOverlayCanvas } from "@/lib/overlayScale";
import { aggregateScoutScore, selectQueueMatches } from "@/features/scoring/engine";
import {
  buildAdvice,
  estimateWinOdds,
  findSelfPlayer,
  formatClock,
  formatGold,
  isRiftMode,
  objectiveTimers,
  parseLiveGame,
  teamStatus,
  type LiveGame,
  type LivePlayer,
  type LiveTeam,
} from "@/features/prophet/liveTactics";
import { isLoopbackEndpoint } from "@/features/ai/modelPresets";
import { aiSituationKey, buildTacticsAiFacts, parseTacticsAiLines } from "@/features/prophet/tacticsAi";

/** 设计稿尺寸 = 1080p 下战况洞察条（0.965H × 0.088H）的 CSS 尺寸，再整体 zoom 铺满实际窗口 */
const DESIGN_W = 1042;
const DESIGN_H = 95;

/** 演示用 AI 建议（预览中心 ?mode=tactics-overlay&demo=1） */
const DEMO_AI_LINES = [
  "对面打野在梦游，趁现在压塔开团",
];

interface ScoutInfo {
  tier: string;
  color: string;
  winRate: number;
  kd: number;
  score: number;
}

/**
 * 局内按住 Tab 的「战况分析」：
 * 紧贴官方计分板下沿、比计分板略窄的长框（位置/尺寸由 hud.rs place_tactics 负责），
 * 像计分板延伸出来的下半截；与计分板上的名字线注释（原生分层文字）同屏出现。
 *
 * 可见状态与对局数据都由本页轮询，不依赖事件是否恰好送达（隐藏 WebView 偶发漏事件时
 * 以前会停在一片空白）。数据由后端进局后预热，正常 1 秒内就是现成的。
 *
 * 内容：胜率预测 + 实时差值与资源、现在怎么打、重点人物、针对出装、
 * 小龙/大龙刷新倒计时、选手成色（选人前侦察：谁是大腿/软肋）、五路对位（含选人前胜率与「我」标记）。
 */
export const TacticsOverlay = ({ demo = false }: { demo?: boolean } = {}) => {
  const [live, setLive] = useState<LiveGame | null>(null);
  const [view, setView] = useState<{ show: boolean }>({ show: demo });
  const slots = useAppStore((s) => s.liveLobbySlots);
  const tiers = useAppStore(getActiveAccount).horseTiers;
  const clientQueueId = useAppStore((s) => s.clientStatus.currentQueueId);
  const canvas = useOverlayCanvas(DESIGN_H, DESIGN_W);
  /** 战况面板的 AI 实时建议（只有用户配置了模型 API 才请求与展示） */
  const [aiCfg, setAiCfg] = useState({ endpoint: "", model: "" });
  const [aiKeyReady, setAiKeyReady] = useState(false);
  const [aiLines, setAiLines] = useState<string[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const aiRef = useRef({ key: "", at: 0, inFlight: false, mode: "" });

  useEffect(() => {
    if (demo) {
      void import("@/dev/demoPanels").then(({ DEMO_LIVE_RAW, buildDemoScoutSlots }) => {
        const parsed = parseLiveGame(DEMO_LIVE_RAW);
        if (parsed) setLive(parsed);
        useAppStore.setState({ liveLobbySlots: buildDemoScoutSlots() });
      });
      return;
    }
    if (!isTauriRuntime()) return;
    let alive = true;
    let shown = false;
    const applyShow = (show: boolean) => {
      setView((prev) => (prev.show === show ? prev : { show }));
      if (show && !shown) void useAppStore.getState().restoreLobbySlots().catch(() => {});
      shown = show;
    };
    const unsubs = [
      listen<unknown>("riftkit://live-game", ({ payload }) => {
        if (!alive) return;
        const parsed = parseLiveGame(payload);
        if (parsed) setLive(parsed);
      }),
      listen<{ show: boolean }>("riftkit://tactics-show", ({ payload }) => {
        if (alive) applyShow(Boolean(payload.show));
      }),
      // 独立隐藏窗口同样要自己订阅状态中心，否则 currentQueueId 为空会把各模式战绩混在一起算
      desktopBridge.onGameState((snapshot) => useAppStore.getState().applyGameState(snapshot)),
      desktopBridge.onLobbySlots((payload) => useAppStore.getState().applyLobbySlotsEvent(payload)),
    ];
    void useAppStore.getState().refreshClientStatus().catch(() => {});
    void useAppStore.getState().restoreLobbySlots().catch(() => {});
    // 轮询可见状态：即使 show 事件在 WebView 就绪前发出也不丢
    const timer = window.setInterval(() => {
      void invoke<boolean>("tactics_state")
        .then((show) => { if (alive) applyShow(Boolean(show)); })
        .catch(() => {});
    }, 150);
    return () => {
      alive = false;
      window.clearInterval(timer);
      for (const off of unsubs) void off.then((fn) => fn());
    };
  }, [demo]);

  // 内容渲染完成后通知后端立即显示窗口：Rust 收到 tactics_ready 才 SetWindowPos 显示，
  // 避免窗口先亮出来、React 过一帧才画出内容造成的空白/卡顿感。
  useLayoutEffect(() => {
    if (demo || !view.show) return;
    let cancelled = false;
    const raf = window.requestAnimationFrame(() => {
      if (!cancelled) void invoke("tactics_ready").catch(() => {});
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [demo, view.show]);

  // 可见时直接拉公开对局数据（1s 一次，保持时间/人头/复活倒计时新鲜）
  useEffect(() => {
    if (demo || !view.show) return;
    let alive = true;
    const load = async () => {
      try {
        const parsed = parseLiveGame(await desktopBridge.liveGameData());
        if (alive && parsed) setLive(parsed);
      } catch {
        // 单次失败不影响下一次轮询
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [demo, view.show]);

  // 浮层窗口启动时就预建了：每次打开面板时重新读一次落盘配置，主窗口刚保存的 AI 设置也能生效
  useEffect(() => {
    const fresh = readPersistedProfile().aiReview;
    const next = { endpoint: (fresh?.endpoint ?? "").trim(), model: (fresh?.model ?? "").trim() };
    setAiCfg((prev) => (prev.endpoint === next.endpoint && prev.model === next.model ? prev : next));
  }, [view.show]);

  useEffect(() => {
    if (demo || !isTauriRuntime()) return;
    let alive = true;
    const check = () => {
      void desktopBridge
        .getAiKeyStatus("user_ai_provider")
        .then((s) => {
          if (alive) setAiKeyReady(Boolean(s.configured));
        })
        .catch(() => {});
    };
    check();
    const timer = window.setInterval(() => {
      if (view.show) check();
    }, 4000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [demo, view.show]);

  const aiConfigured = Boolean(aiCfg.endpoint && aiCfg.model && (isLoopbackEndpoint(aiCfg.endpoint) || aiKeyReady));
  /** 预览中心 demo 也展示 AI 区块；真实对局仅在配置了模型 API 时展示 */
  const aiVisible = demo || aiConfigured;

  // AI 实时建议：进局后在后台节流预取（30 秒一段局势变化才请求），打开面板时立刻有结果；
  // 面板打开且结果偏旧时再补一次刷新。请求不阻塞界面，失败保持上一条或静默。
  useEffect(() => {
    if (demo) {
      setAiLines(live ? DEMO_AI_LINES : []);
      setAiLoading(false);
      return;
    }
    if (!aiConfigured) {
      setAiLines([]);
      setAiLoading(false);
      aiRef.current = { key: "", at: 0, inFlight: false, mode: "" };
      return;
    }
    if (!live) return;
    const ally = findSelfPlayer(live)?.team ?? "ORDER";
    const key = aiSituationKey(live, ally);
    const now = Date.now();
    const state = aiRef.current;
    if (state.inFlight) return;
    const stale = view.show && now - state.at > 10000;
    if (!stale && (key === state.key || now - state.at < 12000)) return;
    if (now - state.at < 5000) return;
    state.inFlight = true;
    state.key = key;
    state.at = now;
    if (state.mode !== live.gameMode) {
      state.mode = live.gameMode;
      setAiLines([]);
    }
    setAiLoading(true);
    const rift = isRiftMode(live);
    const advice = buildAdvice(live, ally);
    const facts = buildTacticsAiFacts(live, ally, { summary: advice.summary, call: advice.call, tip: advice.tip });
    void desktopBridge.analyzeLiveTactics(aiCfg.endpoint, aiCfg.model, facts).then((res) => {
      state.inFlight = false;
      if (res.ok && res.content) {
        const lines = parseTacticsAiLines(res.content, rift);
        setAiLines(lines);
      }
      setAiLoading(false);
    });
  }, [live, view.show, aiConfigured, aiCfg.endpoint, aiCfg.model, demo]);

  const gameMode = live?.gameMode.toUpperCase() ?? "";
  const modeQueue =
    gameMode === "KIWI" ? 2400 : gameMode === "ARAM" ? 450 : gameMode === "CHERRY" ? 1700 : (clientQueueId ?? null);

  // 选人前的侦察结果（大厅广播过来的 10 人槽位）：按「阵营:英雄名」索引，用于「选手成色」与对位行胜率。
  // 局内槽位会随实时数据每秒刷新（数组引用一直变），这里用侦察数据的指纹做依赖，避免每秒重算 10 人评分。
  const scoutSig = slots
    .map((s) => {
      const m = s.matches;
      return `${s.team}|${s.championName}|${s.isAnonymous ? 1 : 0}|${s.isSelf ? 1 : 0}|${m.length}|${m
        .slice(0, 5)
        .map((x) => `${x.win ? 1 : 0}${x.kills}.${x.deaths}.${x.assists}`)
        .join("")}`;
    })
    .join("~");
  const scoutMap = useMemo(() => {
    const map = new Map<string, ScoutInfo>();
    for (const slot of slots) {
      if (slot.isAnonymous || slot.matches.length === 0) continue;
      const agg = aggregateScoutScore(selectQueueMatches(slot.matches, modeQueue), tiers);
      if (agg.validCount <= 0) continue;
      const side = slot.team === "blue" ? "ally" : "enemy";
      map.set(`${side}:${slot.championName}`, {
        tier: agg.tier.label,
        color: agg.tier.color,
        winRate: agg.winRate,
        kd: agg.kdaRatio,
        score: agg.adjustedScore,
      });
    }
    return map;
  }, [scoutSig, tiers, modeQueue]);

  if (!view.show) return null;

  if (!live) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--hud-base)] text-[13px] text-[var(--hud-sub)]">
        对局数据同步中…
      </div>
    );
  }

  const selfPlayer = findSelfPlayer(live);
  const allyTeam: LiveTeam = selfPlayer?.team ?? "ORDER";
  const enemyTeam: LiveTeam = allyTeam === "ORDER" ? "CHAOS" : "ORDER";
  const odds = estimateWinOdds(live, allyTeam);
  const advice = buildAdvice(live, allyTeam);
  const self = teamStatus(live, allyTeam);
  const foe = teamStatus(live, enemyTeam);
  const summaryTone =
    advice.summary === "优势局" || advice.summary === "小优局"
      ? "text-[var(--hud-aqua)]"
      : advice.summary === "均势局"
        ? "text-[var(--hud-ink)]"
        : "text-[var(--hud-danger)]";

  // 资源计时：只给召唤师峡谷类地图（大乱斗/海斗/斗魂没有小龙大龙）
  const isRift = isRiftMode(live);
  const baronSeen = live.events.some((e) => e.name === "BaronKill");
  const shownTimers = isRift
    ? objectiveTimers(live).filter((t) => t.key === "dragon" || live.gameTime >= 900 || baronSeen)
    : [];
  const nextObj = shownTimers[0] ?? null;

  // 选人前侦察 + 局内重点盯防对象：只挑最关键的 1 个敌方大腿
  const enemyScouts = live.players
    .filter((p) => p.team === enemyTeam)
    .map((p) => ({ p, s: scoutMap.get(`enemy:${p.championCn}`) }))
    .filter((x): x is { p: LivePlayer; s: ScoutInfo } => Boolean(x.s));
  const bestEnemy = [...enemyScouts].sort((a, b) => b.s.score - a.s.score)[0] ?? null;
  const topCarryEnemy = [...live.players]
    .filter((p) => p.team === enemyTeam)
    .sort((a, b) => b.kills * 2 + b.assists - (a.kills * 2 + a.assists))[0];
  const focusEnemyText = bestEnemy
    ? `${bestEnemy.p.championCn} · ${bestEnemy.s.tier} ${Math.round(bestEnemy.s.winRate)}%`
    : topCarryEnemy
      ? `${topCarryEnemy.championCn} ${topCarryEnemy.kills}/${topCarryEnemy.deaths}/${topCarryEnemy.assists}`
      : "";

  const mainCall = aiVisible && aiLines.length > 0 ? aiLines[0] : advice.call;
  const subTip = aiVisible && aiLines.length > 1 ? aiLines[1] : advice.tip;
  const itemHint = advice.items.slice(0, 2).join(" · ");
  const goldDiffText = formatGold(odds.edge.gold);
  const goldTone = odds.edge.gold >= 0 ? "text-[var(--hud-aqua)]" : "text-[var(--hud-danger)]";
  const dmgTotal = Math.max(1, advice.damage.ad + advice.damage.ap + advice.damage.mixed);
  const adPct = Math.round((advice.damage.ad / dmgTotal) * 100);
  const apPct = Math.round((advice.damage.ap / dmgTotal) * 100);
  const mixPct = Math.max(0, 100 - adPct - apPct);

  return (
    <div
      className="h-screen w-screen select-none overflow-hidden bg-[var(--hud-base)]"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        style={{ zoom: canvas.zoom, width: canvas.width, height: DESIGN_H }}
        className="flex flex-col justify-between overflow-hidden rounded-[8px] border border-[var(--hud-gold)]/28 bg-[var(--hud-start)] px-3 py-1.5 text-[var(--hud-ink)]"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--hud-divider)] pb-1">
          <span className={`shrink-0 rounded-[4px] bg-[var(--hud-end)] px-1.5 py-0.5 text-[11px] font-bold ${summaryTone}`}>
            {advice.summary}
          </span>
          <div className="flex shrink-0 items-center gap-1.5 text-[10.5px]">
            <span className="font-semibold tabular-nums text-[var(--hud-aqua)]">己方 {odds.ally}%</span>
            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[var(--hud-divider)]">
              <div className="h-full rounded-full bg-[var(--hud-aqua)]" style={{ width: `${odds.ally}%` }} />
            </div>
            <span className="font-semibold tabular-nums text-[var(--hud-danger)]">{odds.enemy}% 敌方</span>
          </div>
          <span className="h-3.5 w-px shrink-0 bg-[var(--hud-divider)]" />
          <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] tabular-nums">
            <span className="rounded-[4px] bg-[var(--hud-end)] px-1.5 py-0.5 text-[var(--hud-sub)]">
              人头 <b className="text-[var(--hud-ink)]">{self.kills}:{foe.kills}</b>
            </span>
            <span className="rounded-[4px] bg-[var(--hud-end)] px-1.5 py-0.5 text-[var(--hud-sub)]">
              经济差 <b className={goldTone}>{goldDiffText}</b>
            </span>
            <span className="rounded-[4px] bg-[var(--hud-end)] px-1.5 py-0.5 text-[var(--hud-sub)]">
              推塔 <b className="text-[var(--hud-ink)]">{self.towers}:{foe.towers}</b>
            </span>
            {nextObj ? (
              <span className="rounded-[4px] bg-[var(--hud-end)] px-1.5 py-0.5 text-[var(--hud-gold)]">
                {nextObj.key === "dragon" ? "下条小龙" : "下条大龙"} {nextObj.ready ? "已刷新" : formatClock(nextObj.eta)}
              </span>
            ) : null}
          </div>
          {focusEnemyText ? (
            <div className="ml-auto flex min-w-0 items-center gap-1.5 text-[10.5px]">
              <span className="shrink-0 rounded-[4px] bg-[var(--hud-danger)]/15 px-1.5 py-0.5 font-semibold text-[var(--hud-danger)]">
                重点盯防
              </span>
              <span className="max-w-[180px] truncate font-medium text-[var(--hud-ink)]">{focusEnemyText}</span>
            </div>
          ) : null}
        </header>

        <div className="mt-1 grid min-h-0 flex-1 grid-cols-[1.2fr_1fr] gap-2.5">
          <div className="flex min-w-0 flex-col justify-center rounded-[6px] bg-[var(--hud-end)] px-2.5 py-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 text-[10px] font-bold text-[var(--hud-gold)]">
                {aiVisible ? (aiLoading && aiLines.length === 0 ? "AI 分析中" : "AI 战术") : "这波怎么打"}
              </span>
              <span className="truncate text-[11.5px] font-semibold text-[var(--hud-ink)]">{mainCall}</span>
            </div>
            {subTip ? (
              <p className="mt-0.5 truncate text-[10px] text-[var(--hud-sub)]">{subTip}</p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col justify-center rounded-[6px] bg-[var(--hud-end)] px-2.5 py-1">
            <div className="flex items-center justify-between gap-2">
              <span className="shrink-0 text-[10px] font-bold text-[var(--hud-gold)]">针对出装</span>
              <div className="flex items-center gap-1.5 text-[9.5px] tabular-nums text-[var(--hud-sub)]">
                <span>AD {advice.damage.ad} · AP {advice.damage.ap}</span>
                <div className="flex h-1.5 w-14 overflow-hidden rounded-full bg-[var(--hud-divider)]">
                  <div className="bg-[var(--hud-danger)]" style={{ width: `${adPct}%` }} />
                  <div className="bg-[var(--hud-aqua)]" style={{ width: `${apPct}%` }} />
                  <div className="bg-[var(--hud-gold)]" style={{ width: `${mixPct}%` }} />
                </div>
              </div>
            </div>
            <p className="mt-0.5 truncate text-[10.5px] font-medium text-[var(--hud-ink)]">
              {itemHint || "按常规核心路线补足输出与保命装"}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
