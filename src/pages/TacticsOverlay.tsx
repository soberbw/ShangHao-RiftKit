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
  matchupRows,
  objectiveTimers,
  parseLiveGame,
  teamStatus,
  type LiveGame,
  type LivePlayer,
  type LiveTeam,
} from "@/features/prophet/liveTactics";
import { isLoopbackEndpoint } from "@/features/ai/modelPresets";
import { aiSituationKey, buildTacticsAiFacts, parseTacticsAiLines } from "@/features/prophet/tacticsAi";

/** 设计稿尺寸 = 1080p 下浮窗（0.965H × 0.21H）的 CSS 尺寸，再整体 zoom 铺满实际窗口 */
const DESIGN_W = 1042;
const DESIGN_H = 227;

/** 演示用 AI 建议（预览中心 ?mode=tactics-overlay&demo=1） */
const DEMO_AI_LINES = [
  "对面打野在梦游，趁现在压塔开团",
  "后排别扎堆，防辛德拉一套推三个",
  "下一件先补魔抗，别被秒成渣",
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
    }, 250);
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
    let raf1 = 0;
    let raf2 = 0;
    const ack = () => {
      if (!cancelled) void invoke("tactics_ready").catch(() => {});
    };
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(ack);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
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
  const rows = matchupRows(live, allyTeam);
  const self = teamStatus(live, allyTeam);
  const foe = teamStatus(live, enemyTeam);
  const summaryTone =
    advice.summary === "优势局" || advice.summary === "小优局"
      ? "text-[var(--hud-aqua)]"
      : advice.summary === "均势局"
        ? "text-[var(--hud-ink)]"
        : "text-[var(--hud-danger)]";

  // 资源计时：只给召唤师峡谷类地图（大乱斗/海斗/斗魂没有小龙大龙，也不出现任何相关字样）
  const isRift = isRiftMode(live);
  const baronSeen = live.events.some((e) => e.name === "BaronKill");
  const shownTimers = isRift
    ? objectiveTimers(live).filter((t) => t.key === "dragon" || live.gameTime >= 900 || baronSeen)
    : [];

  // 选手成色：从选人前侦察里挑敌方最强 / 敌方最弱 / 我方最强
  const scoutOf = (p: LivePlayer | null, side: "ally" | "enemy") =>
    p ? scoutMap.get(`${side}:${p.championCn}`) ?? null : null;
  const allyScouts = live.players
    .filter((p) => p.team === allyTeam)
    .map((p) => ({ p, s: scoutMap.get(`ally:${p.championCn}`) }))
    .filter((x): x is { p: LivePlayer; s: ScoutInfo } => Boolean(x.s));
  const enemyScouts = live.players
    .filter((p) => p.team === enemyTeam)
    .map((p) => ({ p, s: scoutMap.get(`enemy:${p.championCn}`) }))
    .filter((x): x is { p: LivePlayer; s: ScoutInfo } => Boolean(x.s));
  const sortedEnemy = [...enemyScouts].sort((a, b) => b.s.score - a.s.score);
  const bestEnemy = sortedEnemy[0] ?? null;
  const worstEnemy = sortedEnemy.length >= 2 ? sortedEnemy[sortedEnemy.length - 1] : null;
  const bestAlly = [...allyScouts].sort((a, b) => b.s.score - a.s.score)[0] ?? null;
  const hasScout = Boolean(bestEnemy || bestAlly);

  const chip = (label: string, value: string, tone = "text-[var(--hud-ink)]", key?: string) => (
    <div key={key} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] bg-[var(--hud-end)] px-1.5 py-0.5">
      <span className="text-[10px] text-[var(--hud-sub)]">{label}</span>
      <span className={`text-[12px] font-semibold tabular-nums ${tone}`}>{value}</span>
    </div>
  );

  const scoutRow = (tag: string, tagCls: string, item: { p: LivePlayer; s: ScoutInfo }) => (
    <li key={tag} className="flex items-baseline gap-1.5 truncate">
      <span className={`shrink-0 text-[9.5px] font-bold ${tagCls}`}>{tag}</span>
      <span className="truncate">
        <span className="font-medium text-[var(--hud-ink)]">{item.p.championCn}</span>
        <span className="mx-1 text-[var(--hud-sub)]">·</span>
        <span className="font-semibold" style={{ color: item.s.color }}>{item.s.tier}</span>
        <span className="ml-1 tabular-nums text-[var(--hud-sub)]">
          {Math.round(item.s.winRate)}% · KD {item.s.kd > 99.9 ? "99+" : item.s.kd.toFixed(1)}
        </span>
      </span>
    </li>
  );

  const rowLine2 = (p: LivePlayer | null, side: "ally" | "enemy") => {
    if (!p) return "";
    if (p.isDead) return `阵亡 ${Math.ceil(p.respawnTimer)}s · ${p.kills}/${p.deaths}/${p.assists}`;
    const base = `${p.kills}/${p.deaths}/${p.assists} · ${p.cs} 刀`;
    const scout = scoutOf(p, side);
    return scout ? `${base} · ${Math.round(scout.winRate)}%` : base;
  };

  const visibleRows = rows.some((r) => r.ally || r.enemy) ? rows.filter((r) => r.ally || r.enemy) : rows;

  return (
    <div
      className="h-screen w-screen select-none overflow-hidden bg-[var(--hud-base)]"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        style={{ zoom: canvas.zoom, width: canvas.width, height: DESIGN_H }}
        className="flex flex-col overflow-hidden border-2 border-t-0 border-[var(--hud-divider)] bg-[var(--hud-start)] px-3 py-1.5 text-[var(--hud-ink)]"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--hud-divider)] pb-1">
          <span className="shrink-0 text-[14.5px] font-bold text-[var(--hud-gold)]">战况分析</span>
          <span className={`shrink-0 text-[12px] font-semibold ${summaryTone}`}>{advice.summary}</span>
          <span className="max-w-[130px] shrink-0 truncate text-[10.5px] text-[var(--hud-sub)]">{advice.vibe}</span>
          <span className="mr-1 shrink-0 text-[10.5px] tabular-nums text-[var(--hud-sub)]">{formatClock(live.gameTime)}</span>
          <div className="flex min-w-0 items-center gap-1 overflow-hidden">
            {chip("人头", `${self.kills} : ${foe.kills}`)}
            {chip("经济差", formatGold(odds.edge.gold), odds.edge.gold >= 0 ? "text-[var(--hud-aqua)]" : "text-[var(--hud-danger)]")}
            {chip("等级差", `${odds.edge.level > 0 ? "+" : ""}${odds.edge.level}`, odds.edge.level >= 0 ? "text-[var(--hud-aqua)]" : "text-[var(--hud-danger)]")}
            {chip("存活", `${self.alive} : ${foe.alive}`, self.alive >= foe.alive ? "text-[var(--hud-ink)]" : "text-[var(--hud-danger)]")}
            {isRift ? chip("小龙", `${self.dragons} : ${foe.dragons}`) : null}
            {isRift && self.barons + foe.barons > 0 ? chip("大龙", `${self.barons} : ${foe.barons}`) : null}
            {chip("推塔", `${self.towers} : ${foe.towers}`)}
            {shownTimers.map((t) =>
              chip(
                t.key === "dragon" ? "下条小龙" : "下条大龙",
                t.ready ? "已刷新" : formatClock(t.eta),
                t.ready ? "text-[var(--hud-aqua)]" : t.eta <= 45 ? "text-[var(--hud-gold)]" : "text-[var(--hud-ink)]",
                t.key,
              ),
            )}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px]">
            <span className="font-semibold text-[var(--hud-aqua)]">己方 {odds.ally}%</span>
            <div className="h-2 w-16 overflow-hidden rounded-full bg-[var(--hud-divider)]">
              <div className="h-full rounded-full bg-[var(--hud-gold)]" style={{ width: `${odds.ally}%` }} />
            </div>
            <span className="font-semibold text-[var(--hud-danger)]">敌方 {odds.enemy}%</span>
          </div>
        </header>

        <div className="mt-1 grid min-h-0 flex-1 grid-cols-[1.06fr_0.98fr_1.12fr] gap-2.5">
          <div className="flex min-h-0 flex-col gap-1.5">
            <section className="shrink-0 rounded-[7px] border border-[var(--hud-gold)]/45 bg-[var(--hud-end)] px-2.5 py-1">
              <div className="mb-0.5 flex items-center justify-between gap-2 leading-[13px]">
                <span className="text-[10.5px] font-semibold tracking-wide text-[var(--hud-gold)]">这波怎么打</span>
                {aiVisible ? (
                  <span className="inline-flex items-center rounded-[4px] bg-[var(--hud-aqua)]/15 px-1 text-[8.5px] font-bold leading-[13px] text-[var(--hud-aqua)]">
                    AI 支招
                  </span>
                ) : null}
              </div>
              <p className="text-[12px] font-semibold leading-[16px] text-[var(--hud-ink)]">{advice.call}</p>
              <p className="text-[10.5px] leading-[14px] text-[var(--hud-sub)]">{advice.tip}</p>
              {aiVisible && aiLines.length > 0 ? (
                <ul className="mt-0.5 border-t border-[var(--hud-divider)] pt-0.5 text-[11px] leading-[14px] text-[var(--hud-aqua)]">
                  {aiLines.map((line, idx) => (
                    <li key={`${idx}-${line}`} className="truncate">
                      · {line}
                    </li>
                  ))}
                </ul>
              ) : aiVisible && aiLoading ? (
                <div className="mt-0.5 text-[10px] leading-[13px] text-[var(--hud-sub)]">AI 正在掐指一算…</div>
              ) : null}
            </section>
            <section className="shrink-0 rounded-[7px] bg-[var(--hud-end)] px-2.5 py-1">
              <div className="mb-0.5 flex items-center justify-between gap-2 leading-[13px]">
                <span className="shrink-0 text-[10.5px] font-semibold tracking-wide text-[var(--hud-gold)]">针对出装</span>
                <span className="shrink-0 text-[9.5px] text-[var(--hud-sub)]">
                  AD {advice.damage.ad} · AP {advice.damage.ap} · 混合 {advice.damage.mixed}
                </span>
              </div>
              <ul className="text-[11px] leading-[14px]">
                {advice.items.map((line) => (
                  <li key={line}>· {line}</li>
                ))}
              </ul>
            </section>
          </div>

          <div className="flex min-h-0 flex-col gap-1.5 overflow-hidden">
            <section className="min-h-0 flex-1 overflow-hidden rounded-[7px] bg-[var(--hud-end)] px-2.5 py-1.5">
              <div className="mb-0.5 text-[10.5px] font-semibold tracking-wide text-[var(--hud-gold)]">重点人物</div>
              <ul className="space-y-0.5 text-[11px] leading-[14px]">
                {advice.threats.map((line) => (
                  <li key={line}>· {line}</li>
                ))}
              </ul>
            </section>
            {hasScout ? (
              <section className="shrink-0 rounded-[7px] bg-[var(--hud-end)] px-2.5 py-1">
                <div className="mb-0.5 flex shrink-0 items-center justify-between">
                  <span className="text-[10.5px] font-semibold tracking-wide text-[var(--hud-gold)]">选手成色</span>
                  <span className="text-[9px] text-[var(--hud-sub)]">参考选人前战绩</span>
                </div>
                <ul className="space-y-0.5 text-[10.5px] leading-[14px]">
                  {bestEnemy ? scoutRow("对面大腿", "text-[var(--hud-danger)]", bestEnemy) : null}
                  {worstEnemy ? scoutRow("对面最菜", "text-[var(--hud-aqua)]", worstEnemy) : null}
                  {bestAlly ? scoutRow("我方大腿", "text-[var(--hud-gold)]", bestAlly) : null}
                </ul>
              </section>
            ) : null}
          </div>

          <section className="min-h-0 overflow-hidden rounded-[7px] bg-[var(--hud-end)] px-2 py-1">
            <div className="mb-0.5 flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-semibold tracking-wide text-[var(--hud-gold)]">五路对位</span>
              {hasScout ? <span className="text-[9px] text-[var(--hud-sub)]">行尾为选人前胜率</span> : null}
            </div>
            <div className="space-y-[1px]">
              {visibleRows.map((r, idx) => {
                const isSelfRow = Boolean(r.ally && selfPlayer && r.ally === selfPlayer);
                return (
                  <div
                    key={r.floor}
                    className={`grid grid-cols-[13px_1fr_48px_1fr] items-center gap-1 rounded-[5px] px-1.5 text-[11px] ${
                      isSelfRow ? "tactics-self-row" : idx % 2 === 1 ? "bg-[var(--hud-start)]" : ""
                    }`}
                  >
                    <span className="text-[10px] text-[var(--hud-sub)]">{r.floor}</span>
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-1">
                        <span
                          className={`truncate font-medium leading-[14px] ${
                            r.ally?.isDead ? "text-[var(--hud-sub)] line-through" : "text-[var(--hud-aqua)]"
                          }`}
                        >
                          {r.ally ? `${r.ally.championCn} · Lv${r.ally.level}` : "—"}
                        </span>
                        {isSelfRow ? (
                          <span className="shrink-0 rounded-[3px] bg-[var(--hud-aqua)]/20 px-1 text-[8.5px] font-bold leading-[11px] text-[var(--hud-aqua)]">
                            我
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate text-[9.5px] leading-[12px] text-[var(--hud-sub)]">
                        {rowLine2(r.ally, "ally")}
                      </div>
                    </div>
                    <span
                      className={`text-center text-[10.5px] tabular-nums ${
                        r.goldDiff >= 0 ? "text-[var(--hud-aqua)]" : "text-[var(--hud-danger)]"
                      }`}
                    >
                      {formatGold(r.goldDiff)}
                    </span>
                    <div className="min-w-0 text-right">
                      <div
                        className={`truncate font-medium leading-[14px] ${
                          r.enemy?.isDead ? "text-[var(--hud-sub)] line-through" : "text-[var(--hud-danger)]"
                        }`}
                      >
                        {r.enemy ? `${r.enemy.championCn} · Lv${r.enemy.level}` : "—"}
                      </div>
                      <div className="truncate text-[9.5px] leading-[12px] text-[var(--hud-sub)]">
                        {rowLine2(r.enemy, "enemy")}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
