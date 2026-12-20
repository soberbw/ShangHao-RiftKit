/**
 * 同步 Data Dragon 全量召唤师峡谷装备数据与图标。
 *
 * 用法：node scripts/sync_items.mjs
 *
 * 产出：
 *   - src/data/generatedItems.ts      全量商店可见装备元数据
 *   - public/lol-assets/items/*.png   全量装备图标
 *
 * 数据源：Riot Data Dragon（公开静态元数据），与 docs/DATA_SOURCES.md 一致。
 */
import fs from "node:fs";
import path from "node:path";

const DDRAGON_VER = "16.24.1";
const ROOT = path.resolve(import.meta.dirname, "..");
const ICON_OUT = path.join(ROOT, "public", "lol-assets", "items");
const DATA_OUT = path.join(ROOT, "src", "data", "generatedItems.ts");

/** Data Dragon 内部 tag → 中文标签 */
const TAG_LABELS = {
  Health: "生命",
  AbilityHaste: "技能急速",
  Damage: "攻击力",
  SpellDamage: "法术强度",
  CooldownReduction: "冷却缩减",
  ManaRegen: "法力回复",
  NonbootsMovement: "移速",
  Armor: "护甲",
  Mana: "法力",
  AttackSpeed: "攻速",
  SpellBlock: "魔抗",
  OnHit: "攻击特效",
  HealthRegen: "生命回复",
  Lane: "对线",
  ArmorPenetration: "护甲穿透",
  Active: "主动",
  CriticalStrike: "暴击",
  Boots: "鞋类",
  LifeSteal: "吸血",
  Tenacity: "韧性",
  SpellVamp: "法术吸血",
  MagicPenetration: "法术穿透",
  Consumable: "消耗品",
  Vision: "视野",
  MagicResist: "魔法抗性",
  GoldPer: "金币收入",
  Jungle: "打野",
  Aura: "光环",
  Slow: "减速",
  Stealth: "潜行",
};

/**
 * Data Dragon stats 键 → 中文名。
 * 只收录本次数据中实际出现过的键，未收录的一律原样输出键名，不臆造翻译。
 */
const STAT_LABELS = {
  FlatHPPoolMod: { label: "生命值", percent: false },
  FlatMagicDamageMod: { label: "法术强度", percent: false },
  FlatPhysicalDamageMod: { label: "攻击力", percent: false },
  FlatArmorMod: { label: "护甲", percent: false },
  FlatMPPoolMod: { label: "法力值", percent: false },
  FlatSpellBlockMod: { label: "魔法抗性", percent: false },
  PercentAttackSpeedMod: { label: "攻击速度", percent: true },
  PercentMovementSpeedMod: { label: "移动速度", percent: true },
  FlatMovementSpeedMod: { label: "移动速度", percent: false },
  FlatCritChanceMod: { label: "暴击几率", percent: true },
  PercentLifeStealMod: { label: "生命偷取", percent: true },
  FlatHPRegenMod: { label: "生命回复", percent: false },
};

function classifyTier(item) {
  const tags = item.tags ?? [];
  if (tags.includes("Boots")) return "鞋类";
  if (tags.includes("Consumable")) return "消耗品";
  if (tags.includes("Jungle")) return "打野";
  if (tags.includes("Lane")) return "对线";
  const total = item.gold?.total ?? 0;
  if (total >= 2500) return "传说";
  if (total >= 1000) return "进阶";
  return "基础";
}

function formatStats(stats) {
  const parts = [];
  for (const [key, raw] of Object.entries(stats ?? {})) {
    if (!raw) continue;
    const meta = STAT_LABELS[key];
    if (!meta) {
      parts.push(`${key} ${raw}`);
      continue;
    }
    const value = meta.percent ? `${Math.round(raw * 100)}%` : `${raw}`;
    parts.push(`+${value} ${meta.label}`);
  }
  return parts.join(" · ");
}

/** 把 Data Dragon 的 HTML 描述压成可读纯文本 */
function stripHtml(html) {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n· ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();
}

/**
 * 从描述 HTML 的 <stats> 块提取属性行。
 * 16.24 的 stats 对象不含技能急速等字段，只有 <stats> 块是完整的，
 * 因此以它为准，stats 对象仅作兜底。
 */
function extractStatsFromHtml(html) {
  if (!html) return [];
  const block = html.match(/<stats>([\s\S]*?)<\/stats>/i);
  if (!block) return [];
  return block[1]
    .split(/<br\s*\/?>/i)
    .map((seg) => stripHtml(seg).replace(/\s+/g, ""))
    .filter((seg) => seg.length > 0);
}

/** 去掉 <stats> 块，只保留被动/主动效果文本 */
function extractEffectText(html) {
  if (!html) return "";
  return stripHtml(html.replace(/<stats>[\s\S]*?<\/stats>/i, ""));
}

const TIER_RANK = { 传说: 0, 进阶: 1, 基础: 2, 鞋类: 3, 打野: 4, 对线: 5, 消耗品: 6 };

/** 把 Data Dragon 的 tag 列表映射成中文并去重（部分装备原始 tag 会重复） */
function mapTags(rawTags) {
  const seen = new Set();
  const out = [];
  for (const tag of rawTags ?? []) {
    const label = TAG_LABELS[tag] ?? tag;
    if (seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
}

async function fetchJson(url) {
  if (process.env.RIFTKIT_DATA_CACHE) {
    const key = path.basename(new URL(url).pathname, ".json");
    return JSON.parse(fs.readFileSync(path.join(process.env.RIFTKIT_DATA_CACHE, key === "zh_cn" ? "arena" : key), "utf8"));
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`请求失败 ${res.status}: ${url}`);
  return res.json();
}

async function downloadFile(url, dest) {
  // 已存在就不重复下载，避免每次同步都拉 279 张图
  try {
    if (fs.existsSync(dest) && fs.statSync(dest).size > 200) return true;
  } catch {
    // 忽略并走正常下载
  }
  try {
    const res = await fetch(url);
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 200) return false;
    fs.writeFileSync(dest, buf);
    return true;
  } catch {
    return false;
  }
}

async function batchRun(tasks, concurrency) {
  let idx = 0;
  const results = new Array(tasks.length);
  async function worker() {
    while (idx < tasks.length) {
      const cur = idx++;
      results[cur] = await tasks[cur]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  return results;
}

async function main() {
  const url = `https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VER}/data/zh_CN/item.json`;
  console.log(`拉取 ${url}`);
  const itemJson = await fetchJson(url);
  const all = Object.entries(itemJson.data);

  // 三种资料库分类：经典（峡谷 map 11）、大乱斗（map 12）、斗魂（map 30）
  const MODE_DEFS = [
    { key: "classic", map: "11" },
    { key: "aram", map: "12" },
    { key: "arena", map: "30" },
  ];
  const availableIn = (info, map) => info.maps?.[map] === true && info.gold && info.gold.total > 0;
  const allMap = new Map(all.map(([idStr, info]) => [Number(idStr), info]));

  // 同一分类内同名装备（如峡谷版无尽之刃 3031 与大乱斗专属版 773031）只保留一份：
  // 优先选「不是峡谷原版」的模式专属版本（77xxxx / 22xxxx），再按 id 从大到小兜底。
  const idModes = new Map();
  for (const { key, map } of MODE_DEFS) {
    const byName = new Map();
    for (const [idStr, info] of all) {
      if (!availableIn(info, map)) continue;
      const prev = byName.get(info.name);
      // 经典优先基础 ID（1000~6999），避免 32xxxxx / 66xxxx 等模式变体顶替正常装备；
      // 大乱斗/斗魂优先选不属于峡谷原版的模式专属版本（77xxxx / 22xxxx）
      const rankOf = ([sid, sinfo]) =>
        key === "classic" ? -Number(sid) : sinfo.maps?.["11"] === true ? 0 : 1;
      if (
        !prev ||
        rankOf([idStr, info]) > rankOf(prev) ||
        (rankOf([idStr, info]) === rankOf(prev) && Number(idStr) > Number(prev[0]))
      ) {
        byName.set(info.name, [idStr, info]);
      }
    }
    for (const [idStr] of byName.values()) {
      if (!idModes.has(idStr)) idModes.set(idStr, []);
      idModes.get(idStr).push(key);
    }
  }
  const unionIds = [...idModes.keys()].map(Number);
  const idInUnion = new Set(unionIds);
  console.log(
    `item.json 共 ${all.length} 条；三套资料库合计 ${unionIds.length} 件（` +
      MODE_DEFS.map(({ key }) => `${key}=${[...idModes.values()].filter((m) => m.includes(key)).length}`).join(" / ") +
      "）",
  );

  fs.mkdirSync(ICON_OUT, { recursive: true });
  const downloadTasks = [];
  for (const id of unionIds) {
    const dest = path.join(ICON_OUT, `${id}.png`);
    downloadTasks.push(() =>
      downloadFile(`https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VER}/img/item/${id}.png`, dest),
    );
  }
  const dlResults = await batchRun(downloadTasks, 16);
  const okCount = dlResults.filter(Boolean).length;
  console.log(`图标下载 ${okCount}/${unionIds.length}`);

  const items = unionIds
    .map((id) => {
      const info = allMap.get(id);
      const statsFromHtml = extractStatsFromHtml(info.description);
      return {
        id,
        name: info.name,
        tier: classifyTier(info),
        modes: idModes.get(String(id)),
        gold: info.gold.total,
        baseGold: info.gold.base ?? 0,
        sellGold: info.gold.sell ?? 0,
        tags: mapTags(info.tags),
        stats: statsFromHtml.length > 0 ? statsFromHtml.join(" · ") : formatStats(info.stats),
        from: (info.from ?? []).map(Number).filter((x) => idInUnion.has(x)),
        into: (info.into ?? []).map(Number).filter((x) => idInUnion.has(x)),
        plaintext: info.plaintext ?? "",
        description: extractEffectText(info.description),
      };
    })
    // 传说/进阶优先，同层按价格从高到低，保证打开百科第一眼看到的是成装
    .sort((a, b) => {
      const tierDiff = (TIER_RANK[a.tier] ?? 9) - (TIER_RANK[b.tier] ?? 9);
      if (tierDiff !== 0) return tierDiff;
      return b.gold - a.gold || a.id - b.id;
    });

  const header = `// Auto-generated from Riot Data Dragon ${DDRAGON_VER} zh_CN item.json
// 数据源：https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VER}/data/zh_CN/item.json
// 收录范围：经典（map 11）/ 大乱斗（map 12）/ 斗魂（map 30）三套资料库装备；同分类内同名只保留模式对应版本
export interface GeneratedItemMeta {
  id: number;
  name: string;
  tier: "基础" | "进阶" | "传说" | "鞋类" | "消耗品" | "打野" | "对线";
  modes: ("classic" | "aram" | "arena")[];
  gold: number;
  baseGold: number;
  sellGold: number;
  tags: string[];
  stats: string;
  from: number[];
  into: number[];
  plaintext: string;
  description: string;
}

export const GENERATED_ITEMS_DB: GeneratedItemMeta[] = `;

  fs.writeFileSync(DATA_OUT, `${header}${JSON.stringify(items, null, 2)};\n`, "utf8");
  console.log(`已写入 ${path.relative(ROOT, DATA_OUT)}（${items.length} 件）`);

  const missing = unionIds
    .map((id) => String(id))
    .filter((idStr) => !dlResults[unionIds.findIndex((x) => String(x) === idStr)]);
  if (missing.length > 0) {
    console.log(`图标缺失 ${missing.length} 个：${missing.slice(0, 20).join(", ")}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
