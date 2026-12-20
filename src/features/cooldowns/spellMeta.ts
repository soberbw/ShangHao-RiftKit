/**
 * 敌方召唤师技能冷却计时用的元数据：识别技能、图标、基础冷却。
 * 只依赖 127.0.0.1:2999 公开的玩家列表，不读内存、不注入客户端。
 */
export interface LiveSpell {
  /** Data Dragon 召唤师技能 ID（4=闪现 32=雪球 …） */
  id: number;
  /** 中文名 */
  name: string;
  /** 基础冷却（秒），按大乱斗/海斗的召唤师技能急速折算前的标准值 */
  baseCooldown: number;
}

interface SpellDef {
  id: number;
  name: string;
  cd: number;
  /** 在 rawDisplayName / displayName 里出现的关键字（统一转小写匹配） */
  keywords: string[];
}

const SPELL_DEFS: SpellDef[] = [
  { id: 4, name: "闪现", cd: 300, keywords: ["summonerflash", "flash", "闪现"] },
  { id: 32, name: "雪球", cd: 40, keywords: ["snowball", "markdash", "summermark", "summoner_snowball", "雪球", "标记"] },
  { id: 21, name: "屏障", cd: 180, keywords: ["barrier", "屏障"] },
  { id: 14, name: "引燃", cd: 180, keywords: ["ignite", "summonerdot", "引燃", "点燃"] },
  { id: 7, name: "治疗术", cd: 240, keywords: ["heal", "治疗"] },
  { id: 3, name: "虚弱", cd: 210, keywords: ["exhaust", "虚弱"] },
  { id: 6, name: "幽灵疾步", cd: 210, keywords: ["haste", "ghost", "疾跑", "幽灵"] },
  { id: 12, name: "传送", cd: 360, keywords: ["teleport", "传送"] },
  { id: 1, name: "净化", cd: 210, keywords: ["boost", "cleanse", "净化"] },
  { id: 11, name: "惩戒", cd: 15, keywords: ["smite", "惩戒"] },
  { id: 13, name: "清晰术", cd: 240, keywords: ["clarity", "清晰"] },
];

const ARAM_LIKE = new Set(["ARAM", "KIWI"]);

/** 从 Live Client 的 summonerSpellOne/Two 里解析技能（兼容本地化 displayName 与 rawDisplayName） */
export function resolveSummonerSpell(rawDisplayName: unknown, displayName: unknown): LiveSpell | null {
  const text = `${typeof rawDisplayName === "string" ? rawDisplayName : ""} ${
    typeof displayName === "string" ? displayName : ""
  }`.toLowerCase();
  if (!text.trim()) return null;
  const def = SPELL_DEFS.find((d) => d.keywords.some((k) => text.includes(k)));
  if (!def) return null;
  return { id: def.id, name: def.name, baseCooldown: def.cd };
}

/**
 * 实际冷却秒数。大乱斗/海斗自带约 +70 召唤师技能急速（冷却 ÷ 1.7），
 * 不折算的话闪现会从 176 秒拖到 300 秒，提醒就完全晚了。
 */
export function cooldownSecondsFor(baseCooldown: number, gameMode?: string | null): number {
  const mode = (gameMode ?? "").toUpperCase();
  const factor = ARAM_LIKE.has(mode) ? 1.7 : 1;
  return Math.max(1, Math.round(baseCooldown / factor));
}

/** 冷却显示：m:ss，例如 0:07 / 1:45 */
export function formatCooldownClock(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
