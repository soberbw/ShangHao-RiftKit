/**
 * 局内「战况分析」的纯计算层：解析 127.0.0.1:2999 的公开数据，给出胜率预测、
 * 接下来怎么赢的建议与五路对位表。
 *
 * 全部是确定性纯函数，方便单测；估算只基于公开面板（装备估值 / 等级 / 资源事件 /
 * 英雄强度先验），不读取、不猜测任何战争迷雾里的信息。
 */
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { getChampionDisplayName } from "@/data/lolAssets";
import { mayhem } from "@/data/haidouData";
import { resolveSummonerSpell, type LiveSpell } from "@/features/cooldowns/spellMeta";

export type LiveTeam = "ORDER" | "CHAOS";

export interface LivePlayer {
  championName: string;
  championCn: string;
  team: LiveTeam;
  name: string;
  level: number;
  isDead: boolean;
  respawnTimer: number;
  kills: number;
  deaths: number;
  assists: number;
  cs: number;
  goldSpent: number;
  items: string[];
  /** 召唤师技能（Live Client 公开数据里的两项；旧测试/演示数据可能缺省） */
  spells?: LiveSpell[];
}

export interface LiveEvent {
  name: string;
  time: number;
  team: LiveTeam | null;
}

export interface LiveGame {
  gameMode: string;
  gameTime: number;
  /** 当前客户端玩家名（用于判断「己方」是 ORDER 还是 CHAOS） */
  activeName: string;
  /** 当前玩家手头金币（activePlayer.currentGold），出装跟随面板用来算「还差多少金」 */
  activeGold: number;
  players: LivePlayer[];
  events: LiveEvent[];
}

/* ------------------------------ 解析 ------------------------------ */

const num = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const parseTeam = (v: unknown): LiveTeam => (str(v).toUpperCase() === "CHAOS" ? "CHAOS" : "ORDER");

function parsePlayer(raw: unknown): LivePlayer | null {
  const p = obj(raw);
  const championName = str(p.championName);
  if (!championName) return null;
  const scores = obj(p.scores);
  const items = arr(p.items).map((i) => obj(i));
  const goldSpent = items.reduce((sum, it) => sum + num(it.price) * Math.max(1, num(it.count, 1)), 0);
  const rawSpells = obj(p.summonerSpells);
  const spells = [rawSpells.summonerSpellOne, rawSpells.summonerSpellTwo]
    .map((s) => {
      const sp = obj(s);
      return resolveSummonerSpell(sp.rawDisplayName, sp.displayName);
    })
    .filter((s): s is LiveSpell => s !== null);
  return {
    championName,
    championCn: getChampionDisplayName(championName),
    team: parseTeam(p.team),
    name: str(p.riotIdGameName) || str(p.summonerName) || championName,
    level: num(p.level),
    isDead: p.isDead === true,
    respawnTimer: num(p.respawnTimer),
    kills: num(scores.kills),
    deaths: num(scores.deaths),
    assists: num(scores.assists),
    cs: num(scores.creepScore),
    goldSpent,
    items: items.map((it) => str(it.displayName)).filter(Boolean),
    ...(spells.length ? { spells } : {}),
  };
}

/** 击杀者名字（riotId / 召唤师名 / 英雄名）反查所属队伍；查不到就归为中立 */
function teamOfKiller(players: LivePlayer[], killer: string): LiveTeam | null {
  const k = killer.trim().toLowerCase();
  if (!k) return null;
  const head = k.split("#")[0];
  for (const p of players) {
    const name = p.name.toLowerCase();
    if (name === k || name.split("#")[0] === head || p.championName.toLowerCase() === k) {
      return p.team;
    }
  }
  return null;
}

const OBJECTIVE_EVENTS = new Set(["DragonKill", "BaronKill", "HeraldKill", "HordeKill", "TurretKilled"]);

export function parseLiveGame(raw: unknown): LiveGame | null {
  const root = obj(raw);
  const data = obj(root.gameData);
  const players = arr(root.allPlayers)
    .map(parsePlayer)
    .filter((p): p is LivePlayer => p !== null);
  if (players.length === 0) return null;
  const events = arr(obj(root.events).Events)
    .map((e) => obj(e))
    .filter((e) => OBJECTIVE_EVENTS.has(str(e.EventName)))
    .map((e) => ({
      name: str(e.EventName),
      time: num(e.EventTime),
      team: teamOfKiller(players, str(e.KillerName)),
    }));
  const active = obj(root.activePlayer);
  return {
    gameMode: str(data.gameMode) || "CLASSIC",
    gameTime: Math.max(0, num(data.gameTime)),
    activeName: str(active.riotIdGameName) || str(active.summonerName),
    activeGold: Math.max(0, num(active.currentGold)),
    players,
    events,
  };
}

/**
 * 找「当前客户端玩家」。对局数据里 activePlayer 与 allPlayers 的名字格式并不总是完全一致
 * （带不带 #标签、大小写），严格相等会让自定义/海斗里找不到自己；这里按去标签、忽略大小写逐级回退，
 * 单人自定义直接取唯一玩家。
 */
export function findSelfPlayer(live: LiveGame): LivePlayer | null {
  const active = live.activeName.trim().toLowerCase();
  const head = active.split("#")[0];
  if (active) {
    const exact = live.players.find((p) => p.name.trim().toLowerCase() === active);
    if (exact) return exact;
    if (head) {
      const byBase = live.players.find((p) => p.name.trim().toLowerCase().split("#")[0] === head);
      if (byBase) return byBase;
    }
  }
  return live.players.length === 1 ? live.players[0] : null;
}

/* ---------------------------- 胜率预测 ---------------------------- */

export interface OddsEdge {
  /** 已花装备估值差（己方 - 敌方，金） */
  gold: number;
  /** 五人等级和之差 */
  level: number;
  /** 资源事件加权差（小龙/大龙/巢虫/防御塔） */
  objectives: number;
  /** 英雄强度先验差（百分点，仅大乱斗/海斗取数） */
  prior: number;
}

export interface WinOdds {
  ally: number;
  enemy: number;
  edge: OddsEdge;
}

const GOLD_WEIGHT = 3.2; // 每 1000 金装备差 → ±3.2 个百分点
const LEVEL_WEIGHT = 1.2; // 每 1 级等级差
const OBJ_WEIGHT = 2.0; // 每点资源权重
const PRIOR_WEIGHT = 0.9;
const OBJECTIVE_WEIGHTS: Record<string, number> = {
  DragonKill: 3,
  BaronKill: 5,
  HeraldKill: 2,
  HordeKill: 1,
  TurretKilled: 2,
};
const ARAM_LIKE = new Set(["ARAM", "KIWI"]);
/** 没有小龙 / 大龙 / 野区资源的地图（大乱斗 / 海斗 / 斗魂）：攻略与 AI 输出都不能提这些内容 */
const NO_RIFT_MODES = new Set(["ARAM", "KIWI", "CHERRY"]);

export function isRiftMode(game: Pick<LiveGame, "gameMode">): boolean {
  return !NO_RIFT_MODES.has(game.gameMode.toUpperCase());
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 英雄强度先验：仅大乱斗/海斗用海斗胜率，其它模式返回 0（不硬套数据） */
function priorEdge(game: LiveGame, ally: LiveTeam): number {
  if (!ARAM_LIKE.has(game.gameMode.toUpperCase())) return 0;
  const avg = (team: LiveTeam): number | null => {
    const rates = game.players
      .filter((p) => p.team === team)
      .map((p) => mayhem(p.championName)?.win)
      .filter((w): w is number => typeof w === "number" && Number.isFinite(w));
    return rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
  };
  const a = avg(ally);
  const b = avg(ally === "ORDER" ? "CHAOS" : "ORDER");
  if (a === null || b === null) return 0;
  return Math.round((a - b) * 100) / 100;
}

export function estimateWinOdds(game: LiveGame, ally: LiveTeam): WinOdds {
  const enemy: LiveTeam = ally === "ORDER" ? "CHAOS" : "ORDER";
  const sum = (team: LiveTeam, f: (p: LivePlayer) => number) =>
    game.players.filter((p) => p.team === team).reduce((s, p) => s + f(p), 0);

  const gold = sum(ally, (p) => p.goldSpent) - sum(enemy, (p) => p.goldSpent);
  const level = sum(ally, (p) => p.level) - sum(enemy, (p) => p.level);
  const objOf = (team: LiveTeam) =>
    game.events.reduce((s, e) => s + (e.team === team ? OBJECTIVE_WEIGHTS[e.name] ?? 0 : 0), 0);
  const objectives = objOf(ally) - objOf(enemy);
  const prior = priorEdge(game, ally);

  const raw =
    50 +
    (gold / 1000) * GOLD_WEIGHT +
    level * LEVEL_WEIGHT +
    objectives * OBJ_WEIGHT +
    prior * PRIOR_WEIGHT;
  const allyPct = Math.round(clamp(raw, 20, 80));
  return { ally: allyPct, enemy: 100 - allyPct, edge: { gold, level, objectives, prior } };
}

export function formatGold(n: number): string {
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  return `${sign}${Math.abs(Math.round(n)).toLocaleString("zh-CN")}G`;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

/* ---------------------------- 团队状态 ---------------------------- */

export interface TeamStatus {
  kills: number;
  goldSpent: number;
  towers: number;
  dragons: number;
  barons: number;
  alive: number;
  /** 当前阵亡的玩家与剩余复活秒数 */
  dead: Array<{ championCn: string; remaining: number }>;
}

/** 从公开玩家面板与资源事件汇总一方实时状态（存活/复活、资源数、经济） */
export function teamStatus(game: LiveGame, team: LiveTeam): TeamStatus {
  const players = game.players.filter((p) => p.team === team);
  const eventCount = (name: string) => game.events.filter((e) => e.name === name && e.team === team).length;
  return {
    kills: players.reduce((s, p) => s + p.kills, 0),
    goldSpent: players.reduce((s, p) => s + p.goldSpent, 0),
    towers: eventCount("TurretKilled"),
    dragons: eventCount("DragonKill"),
    barons: eventCount("BaronKill"),
    alive: players.filter((p) => !p.isDead).length,
    dead: players
      .filter((p) => p.isDead)
      .map((p) => ({ championCn: p.championCn, remaining: Math.max(0, Math.ceil(p.respawnTimer)) })),
  };
}

/* ---------------------------- 建议 ---------------------------- */

export interface TacticsAdvice {
  summary: string;
  /** 局势口头禅：带点梗的大白话，跟 summary 一起显示在标题旁 */
  vibe: string;
  /** 一句话直接行动建议（基于人数差/资源计时/经济差） */
  call: string;
  /** 再补一句「胜负手 / 别踩的坑」，让建议不止一句口号 */
  tip: string;
  objectives: string[];
  threats: string[];
  items: string[];
  /** 敌方物理/法术构成（按英雄伤害类型粗分，用于出装建议） */
  damage: { ad: number; ap: number; mixed: number };
}

function nextSpawn(game: LiveGame, eventName: string, firstAt: number, respawnGap: number) {
  const kills = game.events.filter((e) => e.name === eventName).map((e) => e.time);
  const last = kills.length ? Math.max(...kills) : null;
  if (last === null) {
    if (game.gameTime < firstAt) return { label: "首个刷新", eta: firstAt - game.gameTime, ready: false };
    return { label: "已刷新", eta: 0, ready: true };
  }
  const next = last + respawnGap;
  return next <= game.gameTime
    ? { label: "已刷新", eta: 0, ready: true }
    : { label: "下次刷新", eta: next - game.gameTime, ready: false };
}

/** 敌方伤害构成：按英雄 damageType 粗分（AD / AP / MIXED） */
export function damageMix(players: LivePlayer[]): { ad: number; ap: number; mixed: number } {
  let ad = 0;
  let ap = 0;
  let mixed = 0;
  for (const p of players) {
    const meta = CHAMPIONS_DB.find((c) => c.name === p.championCn);
    const type = meta?.damageType ?? "MIXED";
    if (type === "AD") ad += 1;
    else if (type === "AP") ap += 1;
    else mixed += 1;
  }
  return { ad, ap, mixed };
}

interface ObjectiveTimer {
  key: "dragon" | "baron";
  label: string;
  /** 已刷新在场 */
  ready: boolean;
  /** 距刷新（或已刷新后的下一轮）剩余秒数；已刷新为 0 */
  eta: number;
  /** 预计刷新时间点（游戏内秒）；已刷新时等于当前游戏时间 */
  at: number;
}

/**
 * 小龙 / 大龙刷新节奏：给战况面板显示「还剩多久刷新」。
 * 大乱斗/海斗/斗魂没有这些资源，是否展示由调用方按模式决定。
 */
export function objectiveTimers(game: LiveGame): ObjectiveTimer[] {
  const dragon = nextSpawn(game, "DragonKill", 300, 300);
  const baron = nextSpawn(game, "BaronKill", 1200, 360);
  const toTimer = (
    key: ObjectiveTimer["key"],
    label: string,
    s: { ready: boolean; eta: number },
  ): ObjectiveTimer => {
    const eta = s.ready ? 0 : Math.max(0, Math.floor(s.eta));
    return { key, label, ready: s.ready, eta, at: game.gameTime + eta };
  };
  return [toTimer("dragon", "小龙", dragon), toTimer("baron", "大龙", baron)];
}

function fmtDead(list: Array<{ championCn: string; remaining: number }>): string {
  return list.map((d) => (d.remaining > 0 ? `${d.championCn} ${d.remaining}s` : d.championCn)).join("、");
}

const kdaText = (p: LivePlayer) => `${p.kills}/${p.deaths}/${p.assists}`;

/** 敌方阵容的定位分布：给「针对出装」第二条补一句对症提醒 */
function enemyArchetypes(enemies: LivePlayer[]) {
  const count: Record<string, number> = { assassin: 0, tank: 0, marksman: 0, mage: 0, fighter: 0, support: 0 };
  for (const p of enemies) {
    const meta = CHAMPIONS_DB.find((c) => c.name === p.championCn);
    if (meta && meta.archetype in count) count[meta.archetype] += 1;
  }
  return count;
}

export function buildAdvice(game: LiveGame, ally: LiveTeam): TacticsAdvice {
  const enemy: LiveTeam = ally === "ORDER" ? "CHAOS" : "ORDER";
  const odds = estimateWinOdds(game, ally);
  const self = teamStatus(game, ally);
  const foe = teamStatus(game, enemy);
  const summary =
    odds.ally >= 55 ? "优势局" : odds.ally >= 52 ? "小优局" : odds.ally >= 48 ? "均势局" : odds.ally >= 45 ? "小劣局" : "劣势局";
  const vibe =
    summary === "优势局"
      ? "稳了，别浪"
      : summary === "小优局"
        ? "小优，别送就行"
        : summary === "均势局"
          ? "五五开，谁上头谁输"
          : summary === "小劣局"
            ? "有点逆风，苟住"
            : "逆风别投，能翻";

  const rift = isRiftMode(game);
  const dragon = nextSpawn(game, "DragonKill", 300, 300);
  const baron = nextSpawn(game, "BaronKill", 1200, 360);
  const dragonSoon = rift && (dragon.ready || dragon.eta <= 45);
  const baronSoon = rift && game.gameTime >= 900 && (baron.ready || baron.eta <= 45);

  const objectives: string[] = [];
  if (rift) {
    objectives.push(
      dragon.ready
        ? "小龙已刷新"
        : `小龙 ${dragon.eta <= 45 ? "即将刷新" : "下次刷新"}：${formatClock(game.gameTime + dragon.eta)}`,
    );
    if (game.gameTime >= 900) {
      objectives.push(
        baron.ready ? "大龙已刷新" : `大龙 ${baron.eta <= 45 ? "即将刷新" : "下次刷新"}：${formatClock(game.gameTime + baron.eta)}`,
      );
    }
  }

  const enemies = game.players.filter((p) => p.team === enemy);
  const allies = game.players.filter((p) => p.team === ally);
  const threatScore = (p: LivePlayer) => (p.kills + p.assists * 0.6) * 1.0 + p.goldSpent / 1000;
  const sortedEnemy = [...enemies].sort((a, b) => threatScore(b) - threatScore(a));
  const sortedAlly = [...allies].sort((a, b) => threatScore(b) - threatScore(a));

  const threats: string[] = [];
  const top = sortedEnemy[0];
  if (top) {
    threats.push(`对面大腿：${top.championCn} ${kdaText(top)}——先集火别让他刷起来`);
  }
  const weak = [...enemies].sort((a, b) => a.goldSpent - b.goldSpent)[0];
  if (weak && weak !== top) {
    const avg = enemies.length ? foe.goldSpent / enemies.length : 0;
    const behind = Math.round((avg - weak.goldSpent) / 100) * 100;
    if (weak.deaths >= 2) {
      threats.push(`对面软柿子：${weak.championCn} ${kdaText(weak)}——逮着揍，别客气`);
    } else if (behind >= 500) {
      threats.push(`对面软柿子：${weak.championCn} ${kdaText(weak)}——穷 ${behind.toLocaleString("zh-CN")}G，揍他！`);
    }
  }
  const carry = sortedAlly[0];
  if (carry) {
    threats.push(`我方大腿：${carry.championCn} ${kdaText(carry)}——抱紧大腿，跟着打`);
  }
  const worstAlly = [...allies].sort((a, b) => b.deaths - a.deaths || a.goldSpent - b.goldSpent)[0];
  if (worstAlly && worstAlly !== carry && worstAlly.deaths >= 3) {
    threats.push(`我方最惨：${worstAlly.championCn} ${kdaText(worstAlly)}——躺 ${worstAlly.deaths} 次，先苟住别送`);
  }

  const mix = damageMix(enemies);
  const items: string[] = [];
  if (enemies.length > 0) {
    if (mix.ap > mix.ad) {
      items.push(`对面法伤多（AP ${mix.ap}）：补魔抗，自然之力 / 水银鞋走起`);
    } else if (mix.ad > mix.ap) {
      items.push(`对面菜刀队（AD ${mix.ad}）：护甲拉满，兰顿 / 反甲安排上`);
    } else {
      items.push("对面物法对半开：补双抗或血量装，别裸堆一边");
    }
    const arch = enemyArchetypes(enemies);
    if (arch.assassin >= 2) {
      items.push("对面刺客成双：后排别落单，早点补保命装留好闪现");
    } else if (arch.tank >= 2) {
      items.push("对面肉成墙：早点出穿透装，别拿小刀刮痧");
    } else if (arch.marksman >= 2) {
      items.push("对面射手多：兰顿 / 反甲 / 冰心，切后排别犹豫");
    } else if (arch.mage >= 2) {
      items.push("对面法师多：水银鞋 + 魔抗装，别站成一排当靶子");
    } else if (arch.assassin === 1) {
      items.push("对面藏着个刺客：脆皮别单走，闪现别乱交");
    } else {
      items.push("别裸憋大件：先补小件过渡，经济别断档");
    }
    // 兜里金币提醒：峡谷能回城补装，大乱斗/海斗/斗魂只能等阵亡或回合间隙买
    const pocket = Math.round(game.activeGold);
    if (rift) {
      if (pocket >= 1300) items.push(`兜里 ${pocket.toLocaleString("zh-CN")}G 了，赶紧回家补大件，别在线上逛街`);
      else if (pocket >= 700) items.push(`兜里 ${pocket.toLocaleString("zh-CN")}G，回家先补个小件，别硬憋大件`);
      else items.push("钱不够就先收线，别为了补装漏兵又掉塔");
    } else if (pocket >= 1300) {
      items.push(`兜里 ${pocket.toLocaleString("zh-CN")}G 别留着过年，能买就赶紧买上`);
    } else {
      items.push("别攒钱过年：该买的装备早点买，别裸装硬刚");
    }
  }

  // 一句话行动建议：人数差 > 资源计时 > 局势（大乱斗/海斗/斗魂没有小龙大龙，只给团战与推进建议）
  const absGold = formatGold(Math.abs(odds.edge.gold)).replace("+", "");
  const ahead = odds.edge.gold >= 0;
  const remain = (s: number) => (s > 0 ? ` ${s}s` : "");
  let call: string;
  if (!rift) {
    if (foe.dead.length >= 2 && self.dead.length + 1 < foe.dead.length) {
      call = `对面躺了 ${foe.dead.length} 个（${fmtDead(foe.dead)}），别客气，趁人数差压塔开团！`;
    } else if (foe.dead.length === 1 && self.dead.length === 0) {
      call = `对面 ${foe.dead[0].championCn} 先躺了${remain(foe.dead[0].remaining)}：抓紧前压推塔，别光顾着清兵。`;
    } else if (self.dead.length >= 2 && foe.dead.length === 0) {
      call = `咱这边躺了 ${self.dead.length} 个（${fmtDead(self.dead)}），先缩塔清线，别葫芦娃救爷爷！`;
    } else if (odds.ally >= 55) {
      const leadText = ahead ? `领先 ${absGold}` : `虽然经济落后 ${absGold}，但等级/资源占优`;
      call = `${leadText}：抱团压进逼团，别浪、别单走、别送温暖！`;
    } else if (odds.ally <= 45) {
      const behindText = !ahead ? `落后 ${absGold}` : `虽然经济领先 ${absGold}，但等级/资源落后`;
      call = `${behindText}：别硬接正面团，缩塔清线等对面浪，抓一个是一个！`;
    } else {
      call = "五五开：跟紧大部队，等对面先手失误再反打，别当第一个冲的。";
    }
  } else if (foe.dead.length >= 2 && self.dead.length + 1 < foe.dead.length) {
    const target = baronSoon ? "大龙" : dragonSoon ? "小龙" : "塔";
    call = `对面躺了 ${foe.dead.length} 个（${fmtDead(foe.dead)}）——别客气，直接开${target}！`;
  } else if (foe.dead.length === 1 && self.dead.length === 0) {
    call = `对面 ${foe.dead[0].championCn} 躺了${remain(foe.dead[0].remaining)}：趁机压线或拿龙，别空手回城。`;
  } else if (self.dead.length >= 2 && foe.dead.length === 0) {
    call = `咱这边躺了 ${self.dead.length} 个（${fmtDead(self.dead)}），先苟住清线，别葫芦娃救爷爷！`;
  } else if (odds.ally >= 55) {
    const next = baronSoon ? "大龙" : dragonSoon ? "小龙" : "防御塔";
    const leadText = ahead ? `领先 ${absGold}` : `虽然经济落后 ${absGold}，但等级/资源占优`;
    call = `${leadText}：逼${next}、抱团推进，别给对面抓单翻盘的机会。`;
  } else if (odds.ally <= 45) {
    const behindText = !ahead ? `落后 ${absGold}` : `虽然经济领先 ${absGold}，但等级/资源落后`;
    call = `${behindText}：别硬刚 5v5，抓单换资源，拖到核心装再打。`;
  } else {
    call = dragonSoon
      ? "小龙马上刷：先推中线再落位，别让对面白嫖。"
      : "均势局：等对面先犯错，谁先上头谁先送。";
  }

  // 胜负手 / 别踩的坑：优先点出最要命的那件事（队友送太多 > 对面大腿太肥 > 资源节奏 > 局势通病）
  const mostDeadAlly = [...allies].sort((a, b) => b.deaths - a.deaths)[0];
  let tip: string;
  if (mostDeadAlly && mostDeadAlly.deaths >= 4) {
    tip = `${mostDeadAlly.championCn} 已经躺了 ${mostDeadAlly.deaths} 次，先稳住别上头——活着才有输出。`;
  } else if (
    top &&
    (top.kills >= 8 || (allies.length > 0 && top.goldSpent - self.goldSpent / allies.length >= 1500))
  ) {
    tip = `${top.championCn} 肥得流油（${kdaText(top)}），团战先集火，别让他收割。`;
  } else if (rift && baronSoon) {
    tip = `大龙${baron.ready ? "已刷新" : ` ${baron.eta}s 后刷`}：先推线做视野，别在龙坑被包饺子。`;
  } else if (rift && dragonSoon) {
    tip = `小龙${dragon.ready ? "已刷新" : ` ${dragon.eta}s 后刷`}：先推中线再落位，别让对面白拿。`;
  } else if (odds.ally >= 55) {
    tip = "优势别浪：抱团走别落单，抓对面失误比硬开团稳。";
  } else if (odds.ally <= 45) {
    tip = "逆风别投：抓对面落单、换资源，一波好团就翻。";
  } else {
    tip = "均势拼失误：技能别乱交，闪现留着反打。";
  }

  return { summary, vibe, call, tip, objectives, threats, items, damage: mix };
}

/* ---------------------------- 五路对位 ---------------------------- */

export interface MatchupRow {
  floor: number;
  ally: LivePlayer | null;
  enemy: LivePlayer | null;
  goldDiff: number;
}

/** 按分路（若有 position）或原始顺序排成 5 路，左右逐位配对 */
export function matchupRows(game: LiveGame, ally: LiveTeam): MatchupRow[] {
  const enemy: LiveTeam = ally === "ORDER" ? "CHAOS" : "ORDER";
  const order = (team: LiveTeam) => game.players.filter((p) => p.team === team);
  const allyPlayers = order(ally);
  const enemyPlayers = order(enemy);
  const rows: MatchupRow[] = [];
  for (let i = 0; i < 5; i++) {
    const a = allyPlayers[i] ?? null;
    const e = enemyPlayers[i] ?? null;
    rows.push({
      floor: i + 1,
      ally: a,
      enemy: e,
      goldDiff: (a?.goldSpent ?? 0) - (e?.goldSpent ?? 0),
    });
  }
  return rows;
}
