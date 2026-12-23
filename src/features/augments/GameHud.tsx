import { readRewards } from "./owned";
import { notifyOwned } from "./rewardSync";
import { RecentMatches } from "@/features/prophet/RecentMatches";
import { aggregateScoutScore, selectQueueMatches } from "@/features/scoring/engine";
import { badge, teamBox, teamBoxSolo, teamCard, cardBox, augmentCardBox, augmentCardInfoLabel, skinInfoBox, champSkinInfoLabel, benchBox, benchCornerBox, benchCorner, benchRate, type TeamCardSpec } from "./hudBadge";
import { recentDots } from "./hudText";
import { benchGradeOf, benchToneOf, rateToneOf } from "./benchGrade";
import { buildTabLabels } from "./tabNotes";
import { lobbyCard, lobbySlotAssignments, type LobbyCardScout } from "./lobbyCard";
import { cardInsight, haidouAugmentGrade, haidouHeroTier, mayhem } from "@/data/haidouData";
import { getRuneIconUrl } from "@/data/lolAssets";
import { AUGMENTS_DB, CHAMPIONS_DB } from "@/data/knowledgeBase";
import { championAdviceFor } from "@/data/championAdvice";
import { isAramHexQueue, isArenaQueue } from "@/data/modeLabels";
import { buildPresets } from "./shop";
import { buildRunePresets, pairRunesAndBuilds } from "./loadout";
import { recommendAugmentsForChampion } from "./championAugmentRecommender";
import { parseLiveGame, type LiveGame } from "@/features/prophet/liveTactics";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import { cardLabels } from "./augmentOcrMatch";

type Frame = { x: number; y: number; width: number; height: number; team: boolean; scan: boolean; draft: boolean; tab?: boolean; lobby_card?: boolean; epoch: number; lobby?: string; match_id?: string; generation: number; champion?: number };
type Cards = ReturnType<typeof cardLabels>;
type Spec = Parameters<typeof badge>[0];
/** 后端按住计分板键时推送的状态（同屏显示计分板文字注释 + 下方战况分析长框） */
type TabState = { held: boolean; detail: boolean; scale: number; mirrored: boolean };

function useGameHud() {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [cards, setCards] = useState<Cards>([]);
  const [tab, setTab] = useState<TabState | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let busy = false;
    let key = "";
    let epoch = 0;
    const lastGood = { current: 0 };
    /** 已识别到的卡牌锚点：悬停放大/OCR 轻微抖动时沿用第一次的位置，不让徽章跟着跑 */
    const anchors = new Map<string, { centerX: number; centerY: number }>();
    let lastFrame: Frame | null = null;
    const unsubs = [
      // 隐藏浮层窗口不会跑 App 的初始化副作用：自己订阅状态中心，保证 currentQueueId 等字段实时，
      // 否则 selectQueueMatches 拿不到当前队列会退回全模式战绩（KDA/场次与悬浮窗对不上）。
      desktopBridge.onGameState((snapshot) => useAppStore.getState().applyGameState(snapshot)),
      desktopBridge.onLobbySlots((payload) => useAppStore.getState().applyLobbySlotsEvent(payload)),
      listen<Frame | null>("riftkit://hud-frame", async ({ payload: f }) => {
        const next = JSON.stringify(f);
        if (next !== key) {
          const modeChanged =
            !lastFrame !== !f ||
            (f !== null &&
              lastFrame !== null &&
              (f.draft !== lastFrame.draft ||
                f.scan !== lastFrame.scan ||
                f.tab !== lastFrame.tab ||
                f.lobby_card !== lastFrame.lobby_card ||
                f.generation !== lastFrame.generation ||
                f.lobby !== lastFrame.lobby));
          epoch++;
          key = next;
          // 只有模式变了才丢弃已识别的卡牌/锚点；窗口位置或尺寸小幅变化时保留，避免闪一下
          if (modeChanged) {
            setCards([]);
            lastGood.current = 0;
            anchors.clear();
          }
          lastFrame = f;
          setFrame(f);
          if (f?.draft && modeChanged) void useAppStore.getState().restoreLobbySlots();
        }
        if (!f?.scan || busy) return;
        const token = epoch;
        busy = true;
        try {
          const started = performance.now();
          const capture = await desktopBridge.ocrCaptureRegion(f.x + f.width * 0.14, f.y + f.height * (f.draft ? 0.36 : 0.31),
            f.width * 0.72, f.height * 0.36, [f.x, f.y, f.width, f.height]);
          const hero = f.champion || undefined;
          if (token === epoch) {
            if (performance.now() - started > 2000) { setCards([]); return; }
            const rawCards = f.draft || hero ? cardLabels(capture, hero, f.draft) : [];
            if (rawCards.length >= 3) {
              // 整组识别齐全时清理旧锚点，防止重随/换牌后旧坐标残留
              const rawNames = new Set(rawCards.map((c) => (f.draft ? "d:" : "g:") + c.name));
              for (const k of anchors.keys()) {
                if (!rawNames.has(k)) anchors.delete(k);
              }
            }
            const nextCards = rawCards.map((card) => {
              const key = (f.draft ? "d:" : "g:") + card.name;
              const frozen = anchors.get(key);
              if (frozen) return { ...card, ...frozen };
              anchors.set(key, { centerX: card.centerX, centerY: card.centerY });
              return card;
            });
            if (!f.draft) {
              // 局内悬停卡牌放大会让 OCR 偶发少识别一张/读不到字：短时间内沿用上一组稳定结果，避免徽章闪烁
              if (nextCards.length === 0 && lastGood.current > 0 && performance.now() - lastGood.current < 1600) {
                return;
              }
              if (nextCards.length > 0) lastGood.current = performance.now();
              setCards((prev) => {
                if (nextCards.length === 0) return [];
                if (prev.length >= nextCards.length) return nextCards;
                // 少了某张卡：只更新识别到的槽位，保留上一组里其余槽位，直到整组消失
                const kept = prev.filter((p) => !nextCards.some((n) => n.name === p.name || Math.abs(n.centerX - p.centerX) < 0.14));
                const merged = [...nextCards, ...kept];
                return merged.length <= 4 ? merged.sort((a, b) => a.centerX - b.centerX) : nextCards;
              });
            } else {
              setCards(nextCards);
            }
            if (!f.draft && hero && f.match_id && !nextCards.length && capture.available) {
              notifyOwned({hero,match:f.match_id,generation:f.generation,rewards:readRewards(capture.lines)});
            }
          }
        } catch {
          if (token === epoch) setCards([]);
        } finally {
          busy = false;
        }
      }),
      listen<TabState>("riftkit://tab-state", ({ payload }) => setTab(payload)),
    ];
    void useAppStore.getState().refreshClientStatus().catch(() => {});
    return () => {
      epoch++;
      for (const off of unsubs) void off.then((fn) => fn());
    };
  }, []);
  return { frame, cards, tab };
}

export function AugmentOverlay() {
  const { frame, cards, tab } = useGameHud();
  // 不再按 epoch 整块重挂载：换帧时保留备战席/队友/皮肤缓存的 React 状态，避免每帧重置导致浮层慢半拍
  return frame ? <GameHud frame={frame} cards={cards} tab={tab} /> : null;
}

function GameHud({ frame, cards, tab }: { frame: Frame; cards: Cards; tab: TabState | null }) {
  const slots = useAppStore(s => s.liveLobbySlots);
  const queueId = useAppStore(s => s.clientStatus.currentQueueId);
  const account = useAppStore(getActiveAccount);
  const tabBadgesEnabled = useAppStore((s) => s.hudHotkeys.tabBadgesEnabled);
  const tiers = account.horseTiers;
  const session = useAppStore(s => s.slotsSessionId);
  const own = slots.find(s => s.isSelf)?.team ?? "blue";
  const [floor, setFloor] = useState<number | null>(null);
  /** 选人备战席：「可用」栏当前英雄 id；以及自己是否已锁定英雄（锁定后客户端进入皮肤展示页） */
  const [bench, setBench] = useState<{ ids: number[]; lockedChamp: number }>({ ids: [], lockedChamp: 0 });
  /** 局内公开对局数据（按住 Tab 时才轮询） */
  const [live, setLive] = useState<LiveGame | null>(null);
  /** 客户端匹配大厅：全部成员近期战绩（大厅五格卡槽战绩卡用） */
  const [lobbyScout, setLobbyScout] = useState<LobbyCardScout | null>(null);
  /** 选人皮肤说明里的符文/海克斯图标加载完成后触发一次重绘 */
  const [skinIconTick, setSkinIconTick] = useState(0);
  /** Tab 计分板段位徽章图像加载完成后触发一次重绘 */
  const [rankIconTick, setRankIconTick] = useState(0);
  const isLobby = Boolean(frame.lobby_card);
  const tabHeld = !frame.draft && Boolean(tab?.held);
  const showTeam = frame.draft && frame.team && !cards.length && (!frame.lobby || session === frame.lobby);
  const soloAlly =
    showTeam &&
    slots.filter((s) => s.team === own && s.floorIndex >= 1 && s.floorIndex <= 5 && !s.isAnonymous).length === 1;
  const rows = showTeam ? slots
    .filter(s => s.team === own && s.floorIndex >= 1 && s.floorIndex <= 5 && !s.isAnonymous)
    .map(slot => ({ slot, agg: aggregateScoutScore(selectQueueMatches(slot.matches, queueId), tiers) }))
    .filter(r => r.agg.validCount > 0) : [];
  const inspecting = rows.find(r => r.slot.floorIndex === floor);

  // 锁定英雄进入皮肤展示页：英雄简要说明浮层（玩法 / 层级·胜率 / 高选取率海克斯或主推符文）
  const skinLabel = useMemo(() => {
    if (!frame.draft || !frame.team || !bench.lockedChamp || cards.length) return null;
    const champ = CHAMPIONS_DB.find((c) => c.id === bench.lockedChamp);
    if (!champ) return null;
    // 海斗 / 斗魂都不选符文；队列未知时（选人刚开始/活动队列）用攻略页最近选择的模式兜底
    const storedMode = typeof window !== "undefined" ? window.localStorage.getItem("riftkit-play-mode") : null;
    const preferSea = isAramHexQueue(queueId) || isArenaQueue(queueId) || (!queueId && storedMode === "sea");
    // 海克斯大乱斗里没有符文：海斗/斗魂只显示海克斯推荐，不出现「主推符文」
    const builds = buildPresets(champ, preferSea).filter((b) => b.isSea === preferSea);
    const savedId = account.championLoadouts?.[champ.id]?.buildId;
    const style = builds.find((b) => b.id === savedId) ?? builds[0];
    const sample = mayhem(champ.id);
    const winRate = sample?.win;
    const tier = typeof winRate === "number" ? haidouHeroTier(winRate) : champ.tier;
    let picksLabel = "主推符文";
    let picks: Array<{ name: string; iconUrl: string | null }>;
    if (preferSea) {
      // 海克斯模式只展示海克斯卡牌（图标 + 名称），不出现符文
      picksLabel = "高选取率海克斯";
      const names = style?.coreAugments?.slice(0, 3) ?? [];
      const findAugmentIcon = (name: string) =>
        AUGMENTS_DB.find((a) => a.name === name)?.iconUrl ??
        AUGMENTS_DB.find((a) => a.name.includes(name) || name.includes(a.name))?.iconUrl ??
        null;
      if (names.length) {
        picks = names.map((name) => ({ name, iconUrl: findAugmentIcon(name) }));
      } else {
        const rec = recommendAugmentsForChampion(champ.id);
        picks = [...rec.prismatic, ...rec.gold, ...rec.silver]
          .slice(0, 3)
          .map((a) => ({ name: a.name, iconUrl: a.iconUrl ?? null }));
      }
    } else {
      const runePlans = buildRunePresets(champ);
      const savedRuneId = account.championLoadouts?.[champ.id]?.runeId;
      const pairing = pairRunesAndBuilds(
        champ,
        runePlans,
        builds.filter((b) => !b.isSea),
      );
      const pairedRuneId = style ? pairing.runeForBuild(style.id) : null;
      // 优先用玩家保存的符文；没保存时跟着当前出装配对的符文，避免展示的符文和出装错位
      const plan =
        runePlans.find((r) => r.id === savedRuneId) ??
        runePlans.find((r) => r.id === pairedRuneId) ??
        runePlans[0];
      picks = plan
        ? plan.runes.slice(0, 3).map((r) => ({ name: r.name, iconUrl: getRuneIconUrl(r.id) }))
        : [];
    }
    // 只给这个英雄的通用对局建议：出装每局都在变，「玩法：XX出装 / 核心装」没有参考价值
    return champSkinInfoLabel({
      ...skinInfoBox(frame),
      tier,
      winRate,
      picksLabel,
      picks,
      advice: championAdviceFor(champ, preferSea),
      onIconReady: () => setSkinIconTick((tick) => tick + 1),
    });
  }, [frame, bench.lockedChamp, cards.length, queueId, account.championLoadouts, skinIconTick]);

  // 客户端匹配大厅：拉取全部成员近期战绩（进入大厅/换大厅时立即拉，停留期间 5 秒刷新一次）。
  // 单次超时 / 瞬时读不到沿用上一份数据，不要整排卡片突然消失或变「暂无战绩」。
  useEffect(() => {
    if (!isLobby) {
      // 短暂切帧不立刻清空；离开大厅一会儿后才丢弃，避免再进来时挂着上一局的旧卡片
      const clearTimer = window.setTimeout(() => setLobbyScout(null), 2000);
      return () => window.clearTimeout(clearTimer);
    }
    let alive = true;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await invoke<LobbyCardScout | null>("lobby_card_scout");
        if (!alive || !res || !Array.isArray(res.members)) return;
        setLobbyScout((prev) => {
          if (!prev || prev.members.length === 0) return res;
          // 某个队友这次没拿到战绩时沿用上一份，别让他的卡片突然变空
          const members = res.members.map((m) => {
            if (m.matches && m.matches.length > 0) return m;
            const old = prev.members.find((p) => p.puuid && p.puuid === m.puuid);
            return old && old.matches?.length ? { ...m, matches: old.matches } : m;
          });
          return { ...res, members };
        });
      } catch {
        // 保持上一份
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [isLobby, frame.lobby]);

  // 选人期间轮询备战席（10 格「可用」英雄）并记录自己是否已锁定，其它阶段清空
  // 400ms 一次 + 英雄变化立即拉，保证锁定后皮肤说明和备战席胜率第一时间出现
  useEffect(() => {
    if (!frame.draft) { setBench({ ids: [], lockedChamp: 0 }); return; }
    let alive = true;
    const load = async () => {
      try {
        const snap = await desktopBridge.getDraftSnapshot();
        if (!alive) return;
        const selfCard = (snap.alliedTeam ?? []).find((c) => c.isSelf);
        setBench({
          ids: (snap.bench ?? []).map((b) => b.championId).filter((id) => id > 0).slice(0, 10),
          lockedChamp: selfCard?.locked && selfCard.championId > 0 ? selfCard.championId : 0,
        });
      } catch {
        // 单次读取失败不影响下一次轮询
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 400);
    return () => { alive = false; window.clearInterval(timer); };
  }, [frame.draft, frame.champion]);

  // 进局后提前预热公开对局数据并缓存：按住 Tab 时直接秒出，不再临时现拉数据、现画 30 张图
  useEffect(() => {
    if (frame.draft || !frame.tab) { setLive(null); return; }
    let alive = true;
    void useAppStore.getState().restoreLobbySlots().catch(() => {});
    const load = async () => {
      try {
        const parsed = parseLiveGame(await desktopBridge.liveGameData());
        if (alive && parsed) setLive(parsed);
      } catch {
        // 单次失败不影响下一次轮询
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden && (!live || tabHeld)) void load();
    }, 2500);
    return () => { alive = false; window.clearInterval(timer); };
  }, [frame.draft, frame.tab, tabHeld, Boolean(live)]);

  const tabPlayersKey = live
    ? live.players.map((p) => `${p.team}:${p.championName}:${p.name}`).join("|")
    : "";
  const liveRef = useRef<LiveGame | null>(null);
  liveRef.current = live;

  const tabLabels = useMemo(
    () => (tabBadgesEnabled && !frame.draft && frame.tab && tabPlayersKey && liveRef.current
      ? buildTabLabels(frame, liveRef.current, {
          slots, queueId, tiers, mirrored: Boolean(tab?.mirrored),
          onRankIconReady: () => setRankIconTick((tick) => tick + 1),
        })
      : []),
    [tabBadgesEnabled, frame.draft, frame.tab, frame.width, frame.height, tabPlayersKey, slots, queueId, tiers, tab?.mirrored, rankIconTick],
  );

  // 客户端匹配大厅：五格卡槽玩家卡牌下方的战绩卡（胜率 / KD / 最近几场红绿点）
  const lobby = useMemo(() => {
    if (!frame.lobby_card || !lobbyScout) return null;
    const members = (lobbyScout.members ?? []).slice(0, 5);
    if (!members.length) return null;
    const selfIndex = members.findIndex((m) => m.isSelf);
    const slots = lobbySlotAssignments(members.length, selfIndex);
    const labels: Array<ReturnType<typeof lobbyCard>> = [];
    const sig: string[] = [];
    members.forEach((member, i) => {
      const slot = slots[i];
      if (slot === undefined || slot < 0) return;
      const pool = selectQueueMatches(member.matches ?? [], lobbyScout.queueId);
      const agg = aggregateScoutScore(pool, tiers);
      if (agg.validCount <= 0) {
        // 自己没数据也显示「暂无近期战绩」；好友没有可查战绩就不占位，避免整排空卡
        if (!member.isSelf) return;
        labels.push(lobbyCard(frame, null, slot));
        sig.push(`${slot}:none`);
        return;
      }
      const dots = recentDots(pool, 5);
      labels.push(lobbyCard(frame, { winRate: agg.winRate, kd: agg.kdaRatio, dots }, slot));
      sig.push(
        `${slot}:${Math.round(agg.winRate)}|${agg.kdaRatio.toFixed(1)}|${dots.map((d) => (d ? 1 : 0)).join("")}`,
      );
    });
    if (!labels.length) return null;
    return { labels, sig: sig.join(";") };
  }, [frame, lobbyScout, tiers]);

  useEffect(() => {
    if (!showTeam) { setFloor(null); return; }
    const off = listen<number>("riftkit://portrait", e => setFloor(prev => prev === e.payload ? null : e.payload));
    return () => { void off.then(fn => fn()); };
  }, [showTeam]);
  const previous = useRef("");
  const lastDraw = useRef(0);
  /**
   * 选人阶段短暂收到半成品阵容（只剩 1~2 个人）时沿用上一批徽章：
   * 直接收起再逐个弹出来视觉上就是一整片闪烁。
   */
  const draftHold = useRef<{ epoch: number; at: number; count: number }>({ epoch: -1, at: 0, count: 0 });
  useLayoutEffect(() => {
    // 备战席：参考用户给的图——头像左上角档位角标 + 头像下方小胜率（绿/红二分）。
    // 两个元素是分离的原生 label，各画各的 canvas，都落在顶部安全带内。
    type Corner = Parameters<typeof benchCorner>[0];
    type Rate = Parameters<typeof benchRate>[0];
    const benchCorners: Corner[] = [];
    const benchRates: Rate[] = [];
    // 不再限制队列 ID：自定义/训练等有备战席的模式，只要读到「可用」英雄就贴；
    // 备战席数据来自当前选人会话本身，不依赖旧大厅槽位，也不受锁定英雄后皮肤说明浮层影响
    if (frame.draft && frame.team && bench.ids.length > 0) {
      bench.ids.forEach((id, i) => {
        const sample = mayhem(id);
        if (!sample || typeof sample.win !== "number") return;
        const rate = sample.win;
        benchCorners.push({ ...benchCornerBox(frame, i), grade: benchGradeOf(rate), color: benchToneOf(rate) });
        benchRates.push({ ...benchBox(frame, i), rate, color: rateToneOf(rate) });
      });
    }
    const benchSpecs = [...benchCorners, ...benchRates];

    // 选人界面队友卡片：档位 + 胜率 / 最近 5 场红绿点 + KDA（或本英雄场次）
    const teamCards: TeamCardSpec[] = rows.map(({slot,agg}) => ({
      ...(soloAlly ? teamBoxSolo(frame) : teamBox(frame, slot.floorIndex)),
      tone: toneOfTier(agg.tier.label),
      games: agg.validCount,
      rate: agg.winRate + "%",
      dots: recentDots(slot.matches, 5),
      kda: agg.kdaRatio > 99.9 ? "99+" : agg.kdaRatio.toFixed(1),
    }));

    const cardSpecs: Spec[] = cards.map((m,i) => {
      const box = cardBox(frame, cards, i);
      // 档位：避坑 > 按需/待核 > 选人 T 级 > 海克斯 S/A/B/C；不再出现孤零零的「—」
      const grade = m.trap ? "避坑" : m.caution ?? m.tier ?? m.grade;
      const color = m.trap ? "danger" : grade && ["S","T1"].includes(grade) ? "gold" : "aqua";
      const rate = typeof m.winRate === "number" && Number.isFinite(m.winRate) ? m.winRate.toFixed(1)+"%" : null;
      const pick = typeof m.pick === "number" && Number.isFinite(m.pick) ? m.pick.toFixed(1)+"%" : null;
      // 选人英雄牌面只说「T 级 + 胜率」；局内海克斯：英雄样本够就「档位 + 胜率 + 选取率」，
      // 样本不足退回全英雄均值时明确标注口径且不显示会误导的选取率
      const first = frame.draft
        ? `${grade ?? "暂无"} · 胜率 ${rate ?? "暂无样本"}`
        : rate === null
          ? "暂无样本"
          : m.route === "全英雄均值"
            ? `${grade ?? "暂无评级"} · 全英雄胜率 ${rate}`
            : `${grade ?? "待核"} · 胜率 ${rate}${pick ? ` · 选取 ${pick}` : ""}`;
      return { ...box, color, first };
    });

    // 局内海克斯三选一：只保留卡内下方的分隔线 + 大号评级 + 选取率 + 小字提示，
    // 不再在卡片正上方叠一层说明框（会和卡面描述/边框打架）；选人牌面（draft）仍用原徽章
    const augSpecs = frame.draft
      ? []
      : cards.flatMap((m, i) => {
          const box = augmentCardBox(frame, cards, i);
          if (!box) return [];
          const heroId = frame.champion || 0;
          const heroWin = heroId ? mayhem(heroId)?.win : undefined;
          const reason = heroId
            ? (cardInsight(heroId, m.name).reason ?? "").replace(/<[^>]+>/g, "").trim() || undefined
            : undefined;
          const derived = m.grade ?? (typeof m.winRate === "number" ? haidouAugmentGrade(m.winRate) : undefined);
          const grade = m.trap ? "C" : (derived ?? "C");
          const color = m.trap
            ? "danger"
            : grade === "S"
              ? "gold"
              : grade === "A"
                ? "danger"
                : grade === "B"
                  ? "aqua"
                  : "slate";
          const pickText =
            typeof m.pick === "number" && Number.isFinite(m.pick)
              ? `选取率 ${m.pick.toFixed(2)}%`
              : "选取率 —";
          const delta =
            typeof m.winRate === "number" && typeof heroWin === "number" ? m.winRate - heroWin : undefined;
          const note = m.trap
            ? "避坑：本英雄胜率明显偏低"
            : m.caution
              ? `按需选择${reason ? "：" + reason : ""}`
              : reason
                ? reason
                : delta !== undefined
                  ? delta >= 3
                    ? "本英雄强势强化，优先考虑"
                    : delta <= -3
                      ? "低于本英雄平均，谨慎选择"
                      : "强度均衡，按阵容选择"
                  : "暂无足够样本";
          return [{ id: `${i}:${m.name}`, box, grade, color, pickText, note }];
        });

    const lobbyLabels = lobby?.labels ?? [];
    const skinSig = skinLabel
      ? `${skinLabel.w}x${skinLabel.h}:${skinLabel.pixels.length}:${skinLabel.pixels.slice(-32)}`
      : "";
    // 选人页：队友战绩条 + 备战席角标/胜率 + 锁定英雄后的皮肤说明浮层同屏共存（draft 组合批次）
    const kind = inspecting ? "history"
      : tabHeld ? "tab"
      : frame.lobby_card ? (lobbyLabels.length ? "lobby" : "clear")
      : cards.length ? "cards"
      : frame.draft && (skinLabel || teamCards.length > 0 || benchSpecs.length > 0) ? "draft"
      : "clear";
    const tabSig = tabHeld
      ? tabLabels.map((l) => `${l.x},${l.y},${l.w},${l.h},${pixelsSig(l.pixels)}`).join(";")
      : "";
    const augSig = augSpecs.map((s) => [s.id, s.grade, s.color, s.pickText, s.note]);
    const key = JSON.stringify([frame.epoch, kind, cardSpecs, augSig, teamCards, benchCorners, benchRates, tabSig, skinSig, lobby?.sig ?? ""]);
    const draftCount = teamCards.length + benchCorners.length + benchRates.length + (skinLabel ? 1 : 0);
    const now = performance.now();
    const held = draftHold.current;
    if (
      frame.draft &&
      held.epoch === frame.epoch &&
      held.count > 0 &&
      ((kind === "clear" && now - held.at < 1500) ||
        (kind === "draft" && draftCount > 0 && draftCount < held.count && now - held.at < 1200))
    ) {
      // 半成品推送：先保留已经上屏的徽章，等完整阵容回来再更新
      return;
    }
    if (previous.current === key) {
      if (kind !== "cards") return;
      // 同样的三选一内容只续期，不销毁重建原生窗口，避免周期性闪一下
      void invoke("present_hud", {epoch:frame.epoch,kind:"renew",labels:[]}).catch(() => { previous.current = ""; });
      return;
    }
    if (kind === "draft" && draftCount > 0) {
      draftHold.current = { epoch: frame.epoch, at: now, count: draftCount };
    }
    lastDraw.current = performance.now();
    previous.current = key;
    const labels = kind === "draft"
      ? [
          ...teamCards.map(teamCard),
          ...benchCorners.map(benchCorner),
          ...benchRates.map(benchRate),
          ...(skinLabel ? [skinLabel] : []),
        ]
      : kind === "cards"
        ? frame.draft
          ? cardSpecs.map(badge)
          : augSpecs.map((s) =>
              augmentCardInfoLabel({
                x: s.box.info.x,
                y: s.box.info.y,
                w: s.box.info.w,
                h: s.box.info.h,
                grade: s.grade,
                color: s.color,
                pickText: s.pickText,
                note: s.note,
              }),
            )
        : kind === "tab"
          ? tabLabels
          : kind === "lobby"
            ? lobbyLabels
            : [];
    void invoke("present_hud", { epoch: frame.epoch, kind, labels }).catch(() => { previous.current = ""; });
  });
  return inspecting ? <div className="rk-draft-history">
    <RecentMatches key={inspecting.slot.slotId} item={inspecting} onClose={() => setFloor(null)} />
  </div> : null;
}

/** 标签位图摘要：抽样哈希，段位徽章图加载完成后内容变化也能触发重绘 */
function pixelsSig(pixels: string): string {
  let h = 2166136261;
  for (let i = 0; i < pixels.length; i += 53) h = Math.imul(h ^ pixels.charCodeAt(i), 16777619);
  return `${pixels.length}:${(h >>> 0).toString(36)}`;
}

/** 马力档位 → 附着条强调色（对齐原型的 gold / 默认 aqua / danger / 中性 slate） */
function toneOfTier(label: string): TeamCardSpec["tone"] {
  if (/通天|大腿/.test(label)) return "gold";
  if (/上等/.test(label)) return "aqua";
  if (/中等/.test(label)) return "slate";
  return "danger";
}
