/**
 * 局内「战况分析」的 AI 实时建议：把当前公开对局数据压成一段简短事实交给用户自配的大模型，
 * 只取回 2 条立刻可执行的短建议。纯函数放在这里，方便单测。
 *
 * 非召唤师峡谷模式（大乱斗 / 海斗 / 斗魂）没有小龙、大龙、野怪与打野，事实与输出都禁止出现这些内容。
 */
import {
  damageMix,
  findSelfPlayer,
  formatClock,
  formatGold,
  isRiftMode,
  teamStatus,
  type LiveGame,
  type LivePlayer,
  type LiveTeam,
} from "./liveTactics";

/** 大乱斗/海斗/斗魂里不能出现的词（模型偶尔不听话时前端兜底过滤） */
export const NON_RIFT_FORBIDDEN = [
  "小龙",
  "大龙",
  "男爵",
  "纳什",
  "远古龙",
  "龙魂",
  "峡谷先锋",
  "巢虫",
  "野怪",
  "野区",
  "打野",
  "开龙",
  "控龙",
  "抢龙",
  "拿龙",
  "龙坑",
  "惩戒",
  "河道蟹",
];

export function tacticsModeLabel(game: Pick<LiveGame, "gameMode">): string {
  const mode = game.gameMode.toUpperCase();
  if (mode === "KIWI") return "海克斯大乱斗（海斗）";
  if (mode === "ARAM") return "极地大乱斗";
  if (mode === "CHERRY") return "斗魂竞技场";
  if (mode === "CLASSIC") return "召唤师峡谷";
  if (mode === "PRACTICE") return "训练模式";
  return mode || "未知模式";
}

const sumOf = (game: LiveGame, team: LiveTeam, pick: (p: LivePlayer) => number) =>
  game.players.filter((p) => p.team === team).reduce((sum, p) => sum + pick(p), 0);

/** 局势指纹：用于节流（30 秒一段 + 人头/经济/存活/阵容变化时才重新请求模型） */
export function aiSituationKey(game: LiveGame, ally: LiveTeam): string {
  const enemy: LiveTeam = ally === "ORDER" ? "CHAOS" : "ORDER";
  const kills = `${sumOf(game, ally, (p) => p.kills)}:${sumOf(game, enemy, (p) => p.kills)}`;
  const goldBucket = Math.round((sumOf(game, ally, (p) => p.goldSpent) - sumOf(game, enemy, (p) => p.goldSpent)) / 500);
  const alive = `${game.players.filter((p) => p.team === ally && !p.isDead).length}:${game.players.filter((p) => p.team === enemy && !p.isDead).length}`;
  const lineup = game.players.map((p) => p.championName).join(",");
  return [game.gameMode.toUpperCase(), Math.floor(game.gameTime / 30), kills, goldBucket, alive, lineup].join("|");
}

function playerBrief(p: LivePlayer, withItems: boolean): string {
  const kda = `${p.kills}/${p.deaths}/${p.assists}`;
  const items = p.items.filter(Boolean).slice(-3).join("、");
  return withItems && items ? `${p.championCn}（${kda}，${items}）` : `${p.championCn}（${kda}）`;
}

/** 把当前对局压成给模型的简短事实（非峡谷模式绝不提小龙/大龙/野怪/打野） */
export function buildTacticsAiFacts(
  game: LiveGame,
  ally: LiveTeam,
  advice: { summary: string; call: string; tip?: string },
): string {
  const enemy: LiveTeam = ally === "ORDER" ? "CHAOS" : "ORDER";
  const rift = isRiftMode(game);
  const self = teamStatus(game, ally);
  const foe = teamStatus(game, enemy);
  const goldDiff = sumOf(game, ally, (p) => p.goldSpent) - sumOf(game, enemy, (p) => p.goldSpent);
  const levelDiff = sumOf(game, ally, (p) => p.level) - sumOf(game, enemy, (p) => p.level);
  const allies = game.players.filter((p) => p.team === ally);
  const enemies = game.players.filter((p) => p.team === enemy);
  const me = findSelfPlayer(game);
  const enemyCore = [...enemies].sort((a, b) => b.kills + b.assists * 0.5 + b.goldSpent / 1000 - (a.kills + a.assists * 0.5 + a.goldSpent / 1000))[0];
  const allyCore = [...allies].sort((a, b) => b.kills + b.assists * 0.5 + b.goldSpent / 1000 - (a.kills + a.assists * 0.5 + a.goldSpent / 1000))[0];

  const lines: string[] = [
    `模式：${tacticsModeLabel(game)}`,
    `时间：${formatClock(game.gameTime)}；人头 ${self.kills}:${foe.kills}；装备估值差 ${formatGold(goldDiff)}；等级差 ${levelDiff > 0 ? "+" : ""}${levelDiff}；存活 ${self.alive}:${foe.alive}`,
  ];
  lines.push(
    rift
      ? `小龙 ${self.dragons}:${foe.dragons}；大龙 ${self.barons}:${foe.barons}；推塔 ${self.towers}:${foe.towers}`
      : `推塔 ${self.towers}:${foe.towers}`,
  );
  const deadParts: string[] = [];
  if (self.dead.length) deadParts.push(`我方 ${self.dead.map((d) => `${d.championCn}${d.remaining > 0 ? ` ${d.remaining}s` : ""}`).join("、")}`);
  if (foe.dead.length) deadParts.push(`敌方 ${foe.dead.map((d) => `${d.championCn}${d.remaining > 0 ? ` ${d.remaining}s` : ""}`).join("、")}`);
  if (deadParts.length) lines.push(`阵亡：${deadParts.join("；")}`);
  lines.push(`我方阵容：${allies.map((p) => p.championCn).join("、")}`);
  lines.push(`敌方阵容：${enemies.map((p) => p.championCn).join("、")}`);
  const mix = damageMix(enemies);
  lines.push(`敌方伤害构成：AD ${mix.ad} / AP ${mix.ap} / 混合 ${mix.mixed}`);
  if (me) lines.push(`玩家本人：${playerBrief(me, true)}`);
  if (allyCore && allyCore !== me) lines.push(`我方大腿：${playerBrief(allyCore, false)}`);
  const allyTilted = [...allies].sort((a, b) => b.deaths - a.deaths)[0];
  if (allyTilted && allyTilted !== me && allyTilted !== allyCore && allyTilted.deaths >= 3) {
    lines.push(`我方送得最多：${playerBrief(allyTilted, false)}`);
  }
  if (enemyCore) lines.push(`对面大腿：${playerBrief(enemyCore, true)}`);
  lines.push(`系统判断：${advice.summary}；${advice.call}${advice.tip ? `；${advice.tip}` : ""}`);
  return lines.join("\n");
}

/** 解析模型输出：严格 JSON {"lines":[...]}，解析失败时退回按行拆分；非峡谷模式过滤禁词 */
export function parseTacticsAiLines(raw: string, rift: boolean, maxLines = 3, maxChars = 26): string[] {
  const text = (raw ?? "").trim();
  if (!text) return [];
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  let candidates: string[] = [];
  const readJson = (input: string) => {
    try {
      const parsed: unknown = JSON.parse(input);
      const obj = parsed && typeof parsed === "object" ? (parsed as { lines?: unknown }) : null;
      const list = Array.isArray(parsed) ? parsed : Array.isArray(obj?.lines) ? obj!.lines : [];
      candidates = list.filter((x): x is string => typeof x === "string").map((x) => x.trim());
    } catch {
      // ignore
    }
  };
  readJson(cleaned);
  if (!candidates.length) {
    const block = /\{[\s\S]*\}/.exec(cleaned);
    if (block) readJson(block[0]);
  }
  if (!candidates.length) {
    candidates = cleaned
      .split(/\r?\n+/)
      .map((line) => line.replace(/^[\s\-•·*\d.、)）]+/, "").trim())
      .filter(Boolean);
  }
  const out: string[] = [];
  for (const item of candidates) {
    let line = item
      .replace(/^["'“”`]+|["'“”`]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line) continue;
    if (!rift && NON_RIFT_FORBIDDEN.some((word) => line.includes(word))) continue;
    if (Array.from(line).length > maxChars) {
      line = Array.from(line).slice(0, maxChars - 1).join("") + "…";
    }
    out.push(line);
    if (out.length >= maxLines) break;
  }
  return out;
}
