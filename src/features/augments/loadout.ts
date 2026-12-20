import type { ChampionMeta } from "@/types/domain";
import { ITEMS_DB, RUNES_DB } from "@/data/knowledgeBase";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";
import {
  buildPresets,
  ITEM_SET_TITLE,
  shopBlocks,
  type BuildPreset,
} from "./shop";

const secondary: Record<string, string[]> = {
  精密: ["凯旋", "传说：急速"],
  主宰: ["血之滋味", "终极猎人"],
  巫术: ["法力流系带", "超然"],
  坚决: ["骸骨镀层", "过度生长"],
  启迪: ["神奇之鞋", "星界洞悉"],
};

interface RuneSpec {
  id: string;
  label?: string;
  styleTag?: string;
  primaryTree: string;
  secondaryTree: string;
  keystone: string;
  subRunes: string[];
  secondaryRunes?: string[];
  shards: string[];
}

interface CompiledRunePlan {
  id: string;
  label: string;
  styleTag?: string;
  primaryTree: string;
  secondaryTree: string;
  keystone: string;
  subRunes: string[];
  primary: number;
  secondary: number;
  runes: Array<(typeof RUNES_DB)[number]>;
  perks: number[];
  shardText: string;
}

function compileRuneSpec(spec: RuneSpec): CompiledRunePlan | null {
  const main = [spec.keystone, ...spec.subRunes].map((name, slot) =>
    RUNES_DB.find((a) => a.name === name && a.tree === spec.primaryTree && a.slotIndex === slot),
  );
  const customSub = spec.secondaryRunes?.length === 2
    ? spec.secondaryRunes.map((name) =>
        RUNES_DB.find((a) => a.name === name && a.tree === spec.secondaryTree && !a.isKeystone),
      )
    : null;
  const sub =
    customSub &&
    customSub.length === 2 &&
    !customSub.some((a) => !a) &&
    customSub[0]?.slotIndex !== customSub[1]?.slotIndex
      ? customSub
      : secondary[spec.secondaryTree]?.map((name) =>
          RUNES_DB.find((a) => a.name === name && a.tree === spec.secondaryTree && !a.isKeystone),
        );
  if (
    main.length !== 4 ||
    main.some((a) => !a) ||
    !sub ||
    sub.length !== 2 ||
    sub.some((a) => !a) ||
    sub[0]?.slotIndex === sub[1]?.slotIndex ||
    spec.primaryTree === spec.secondaryTree
  ) {
    return null;
  }
  const runes = [...main, ...sub].map((rune) => rune!);
  const shards = [
    spec.shards[0] === "攻速" ? 5005 : spec.shards[0] === "技能急速" ? 5007 : 5008,
    spec.shards[1] === "适应之力" ? 5008 : spec.shards[1] === "移动速度" ? 5010 : 5001,
    spec.shards[2] === "固定生命" ? 5011 : spec.shards[2] === "韧性" ? 5013 : 5001,
  ];
  return {
    id: spec.id,
    label: spec.label ?? `${spec.primaryTree} · ${spec.keystone}`,
    styleTag: spec.styleTag,
    primaryTree: spec.primaryTree,
    secondaryTree: spec.secondaryTree,
    keystone: spec.keystone,
    subRunes: spec.subRunes,
    primary: runes[0].treeId,
    secondary: runes[4].treeId,
    runes,
    perks: [...runes.map((a) => a.id), ...shards],
    shardText: [spec.shards[0], shards[1] === 5008 ? "适应之力" : "成长生命", spec.shards[2]].join(" · "),
  };
}

/** 个性化多流派符文页（只收录玩法截然不同的备选基石，如卡特电刑 vs 征服者） */
const CURATED_ALT_RUNES: Record<number, Omit<RuneSpec, "id">[]> = {
  55: [
    {
      label: "精密 · 征服者（AD / 持续收割）",
      styleTag: "持续收割",
      primaryTree: "精密",
      keystone: "征服者",
      subRunes: ["凯旋", "传说：欢欣", "坚毅不倒"],
      secondaryTree: "主宰",
      shards: ["攻速", "适应之力", "固定生命"],
    },
    {
      label: "主宰 · 电刑（AP 爆发）",
      styleTag: "AP 爆发",
      primaryTree: "主宰",
      keystone: "电刑",
      subRunes: ["猛然冲击", "可怖纪念品", "无情猎手"],
      secondaryTree: "精密",
      shards: ["适应之力", "适应之力", "固定生命"],
    },
  ],
  145: [
    {
      label: "精密 · 致命节奏（特效走A）",
      styleTag: "持续输出",
      primaryTree: "精密",
      keystone: "致命节奏",
      subRunes: ["气定神闲", "传说：血统", "砍倒"],
      secondaryTree: "启迪",
      shards: ["攻速", "适应之力", "固定生命"],
    },
    {
      label: "巫术 · 奥术彗星（AP Poke）",
      styleTag: "AP 消耗",
      primaryTree: "巫术",
      keystone: "奥术彗星",
      subRunes: ["法力流系带", "超然", "焦灼"],
      secondaryTree: "启迪",
      shards: ["技能急速", "适应之力", "固定生命"],
    },
  ],
  64: [
    {
      label: "主宰 · 电刑（穿甲爆发）",
      styleTag: "穿甲爆发",
      primaryTree: "主宰",
      keystone: "电刑",
      subRunes: ["猛然冲击", "可怖纪念品", "终极猎人"],
      secondaryTree: "精密",
      shards: ["适应之力", "适应之力", "固定生命"],
    },
  ],
  54: [
    {
      label: "巫术 · 奥术彗星（AP 核爆）",
      styleTag: "AP 核爆",
      primaryTree: "巫术",
      keystone: "奥术彗星",
      subRunes: ["法力流系带", "超然", "焦灼"],
      secondaryTree: "启迪",
      shards: ["技能急速", "适应之力", "固定生命"],
    },
  ],
  103: [
    {
      label: "启迪 · 先攻（发育消耗）",
      styleTag: "先攻发育",
      primaryTree: "启迪",
      keystone: "先攻",
      subRunes: ["神奇之鞋", "饼干配送", "星界洞悉"],
      secondaryTree: "巫术",
      shards: ["技能急速", "适应之力", "固定生命"],
    },
  ],
  110: [
    {
      label: "巫术 · 奥术彗星（穿甲 Q 消耗）",
      styleTag: "穿甲消耗",
      primaryTree: "巫术",
      keystone: "奥术彗星",
      subRunes: ["法力流系带", "超然", "焦灼"],
      secondaryTree: "启迪",
      shards: ["适应之力", "适应之力", "固定生命"],
    },
  ],
  81: [
    {
      label: "精密 · 强攻（对拼爆发）",
      styleTag: "对拼爆发",
      primaryTree: "精密",
      keystone: "强攻",
      subRunes: ["气定神闲", "传说：急速", "恩赐解脱"],
      secondaryTree: "启迪",
      shards: ["攻速", "适应之力", "固定生命"],
    },
    {
      label: "巫术 · 奥术彗星（AP 消耗）",
      styleTag: "AP 消耗",
      primaryTree: "巫术",
      keystone: "奥术彗星",
      subRunes: ["法力流系带", "超然", "焦灼"],
      secondaryTree: "启迪",
      shards: ["技能急速", "适应之力", "固定生命"],
    },
  ],
  96: [
    {
      label: "巫术 · 奥术彗星（AP 消耗）",
      styleTag: "AP 消耗",
      primaryTree: "巫术",
      keystone: "奥术彗星",
      subRunes: ["法力流系带", "超然", "焦灼"],
      secondaryTree: "启迪",
      shards: ["技能急速", "适应之力", "固定生命"],
    },
  ],
  24: [
    {
      label: "主宰 · 电刑（AP 爆发）",
      styleTag: "AP 爆发",
      primaryTree: "主宰",
      keystone: "电刑",
      subRunes: ["猛然冲击", "可怖纪念品", "终极猎人"],
      secondaryTree: "精密",
      shards: ["适应之力", "适应之力", "固定生命"],
    },
  ],
  57: [
    {
      label: "巫术 · 奥术彗星（AP 消耗）",
      styleTag: "AP 消耗",
      primaryTree: "巫术",
      keystone: "奥术彗星",
      subRunes: ["法力流系带", "超然", "焦灼"],
      secondaryTree: "启迪",
      shards: ["技能急速", "适应之力", "固定生命"],
    },
  ],
  157: [
    {
      label: "精密 · 征服者（拉扯持续）",
      styleTag: "持续对拼",
      primaryTree: "精密",
      keystone: "征服者",
      subRunes: ["凯旋", "传说：欢欣", "坚毅不倒"],
      secondaryTree: "坚决",
      shards: ["攻速", "适应之力", "固定生命"],
    },
  ],
  777: [
    {
      label: "精密 · 征服者（长线换血）",
      styleTag: "持续对拼",
      primaryTree: "精密",
      keystone: "征服者",
      subRunes: ["凯旋", "传说：欢欣", "坚毅不倒"],
      secondaryTree: "坚决",
      shards: ["攻速", "适应之力", "固定生命"],
    },
  ],
  99: [
    {
      label: "巫术 · 召唤：艾黎（护盾保排）",
      styleTag: "保排消耗",
      primaryTree: "巫术",
      keystone: "召唤：艾黎",
      subRunes: ["法力流系带", "超然", "焦灼"],
      secondaryTree: "坚决",
      shards: ["技能急速", "适应之力", "固定生命"],
    },
  ],
};

function fallbackAltSpecForChampion(champ: ChampionMeta): Omit<RuneSpec, "id"> | null {
  const k = champ.recommendedRunes.keystone;
  switch (champ.archetype) {
    case "mage":
      return k === "电刑" || k === "黑暗收割"
        ? {
            label: "巫术 · 奥术彗星（持续消耗）",
            styleTag: "持续消耗",
            primaryTree: "巫术",
            keystone: "奥术彗星",
            subRunes: ["法力流系带", "超然", "焦灼"],
            secondaryTree: "启迪",
            shards: ["技能急速", "适应之力", "固定生命"],
          }
        : {
            label: "主宰 · 电刑（单体爆发）",
            styleTag: "爆发",
            primaryTree: "主宰",
            keystone: "电刑",
            subRunes: ["血之滋味", "可怖纪念品", "终极猎人"],
            secondaryTree: "巫术",
            shards: ["适应之力", "适应之力", "固定生命"],
          };
    case "assassin":
      return k === "征服者"
        ? {
            label: "主宰 · 电刑（瞬秒爆发）",
            styleTag: "爆发",
            primaryTree: "主宰",
            keystone: "电刑",
            subRunes: ["猛然冲击", "可怖纪念品", "终极猎人"],
            secondaryTree: "精密",
            shards: ["适应之力", "适应之力", "固定生命"],
          }
        : {
            label: "精密 · 征服者（拉扯收割）",
            styleTag: "持续",
            primaryTree: "精密",
            keystone: "征服者",
            subRunes: ["凯旋", "传说：急速", "坚毅不倒"],
            secondaryTree: "主宰",
            shards: ["攻速", "适应之力", "固定生命"],
          };
    case "marksman":
      return k === "致命节奏"
        ? {
            label: "精密 · 强攻（前期抢线）",
            styleTag: "爆发",
            primaryTree: "精密",
            keystone: "强攻",
            subRunes: ["气定神闲", "传说：血统", "恩赐解脱"],
            secondaryTree: "启迪",
            shards: ["攻速", "适应之力", "固定生命"],
          }
        : {
            label: "精密 · 致命节奏（团战走A）",
            styleTag: "持续",
            primaryTree: "精密",
            keystone: "致命节奏",
            subRunes: ["气定神闲", "传说：欢欣", "砍倒"],
            secondaryTree: "启迪",
            shards: ["攻速", "适应之力", "固定生命"],
          };
    case "fighter":
      return k === "征服者"
        ? {
            label: "坚决 · 不灭之握（线上换血）",
            styleTag: "坦度换血",
            primaryTree: "坚决",
            keystone: "不灭之握",
            subRunes: ["爆破", "骸骨镀层", "过度生长"],
            secondaryTree: "精密",
            shards: ["攻速", "适应之力", "固定生命"],
          }
        : {
            label: "精密 · 征服者（长线拼杀）",
            styleTag: "持续输出",
            primaryTree: "精密",
            keystone: "征服者",
            subRunes: ["凯旋", "传说：欢欣", "坚毅不倒"],
            secondaryTree: "坚决",
            shards: ["攻速", "适应之力", "固定生命"],
          };
    case "tank":
      return k === "余震"
        ? {
            label: "坚决 · 不灭之握（对线续航）",
            styleTag: "续航",
            primaryTree: "坚决",
            keystone: "不灭之握",
            subRunes: ["护盾猛击", "骸骨镀层", "过度生长"],
            secondaryTree: "启迪",
            shards: ["技能急速", "成长生命", "固定生命"],
          }
        : {
            label: "坚决 · 余震（先手开团）",
            styleTag: "开团坦度",
            primaryTree: "坚决",
            keystone: "余震",
            subRunes: ["生命源泉", "骸骨镀层", "坚定"],
            secondaryTree: "启迪",
            shards: ["技能急速", "成长生命", "固定生命"],
          };
    case "support":
      return k === "守护者" || k === "余震"
        ? {
            label: "巫术 · 召唤：艾黎（消耗保排）",
            styleTag: "消耗",
            primaryTree: "巫术",
            keystone: "召唤：艾黎",
            subRunes: ["法力流系带", "超然", "焦灼"],
            secondaryTree: "坚决",
            shards: ["技能急速", "适应之力", "固定生命"],
          }
        : {
            label: "坚决 · 守护者（稳健反手）",
            styleTag: "保排",
            primaryTree: "坚决",
            keystone: "守护者",
            subRunes: ["生命源泉", "骸骨镀层", "复苏"],
            secondaryTree: "启迪",
            shards: ["技能急速", "成长生命", "固定生命"],
          };
  }
}

/** 同基石符文合并（例如两套电刑只会保留 1 套「电刑」），只保留流派真正不同的基石页 */
export function dedupeRunePresetsByKeystone(specs: RuneSpec[]): CompiledRunePlan[] {
  const seenKeystones = new Set<string>();
  const compiled: CompiledRunePlan[] = [];
  for (const spec of specs) {
    const key = spec.keystone.trim();
    if (seenKeystones.has(key)) continue;
    const plan = compileRuneSpec(spec);
    if (!plan) continue;
    seenKeystones.add(key);
    compiled.push(plan);
  }
  return compiled;
}

export function buildRunePresets(champ: ChampionMeta): CompiledRunePlan[] {
  const r = champ.recommendedRunes;
  const specs: RuneSpec[] = [
    {
      id: "rune-main",
      label: `${r.primaryTree} · ${r.keystone}`,
      styleTag: "主推",
      primaryTree: r.primaryTree,
      secondaryTree: r.secondaryTree,
      keystone: r.keystone,
      subRunes: r.subRunes,
      secondaryRunes: r.secondaryRunes,
      shards: r.shards,
    },
  ];
  const curated = CURATED_ALT_RUNES[champ.id] ?? [];
  curated.forEach((alt, idx) => {
    specs.push({ id: `rune-alt-${idx}`, ...alt });
  });
  const genericAlt = fallbackAltSpecForChampion(champ);
  if (genericAlt) {
    specs.push({ id: "rune-archetype", ...genericAlt });
  }
  return dedupeRunePresetsByKeystone(specs);
}

export function buildRunes(hero: ChampionMeta) {
  return buildRunePresets(hero)[0] ?? null;
}

export function spellPair(hero: ChampionMeta, role?: string, sea = false) {
  if (sea) return [4, ["tank", "fighter", "assassin"].includes(hero.archetype) ? 32 : 21];
  const lane = !role || role === "FLEX" ? hero.roles[0] : role;
  const other =
    lane === "JUNGLE"
      ? 11
      : lane === "ADC"
        ? 21
        : lane === "SUPPORT"
          ? hero.archetype === "support"
            ? 3
            : 14
          : lane === "TOP"
            ? 12
            : hero.archetype === "assassin"
              ? 14
              : 12;
  return [4, other];
}

export async function importRunes(
  hero: ChampionMeta,
  options?: { allowOutsideChampSelect?: boolean; plan?: CompiledRunePlan },
): Promise<boolean> {
  const notify = useAppStore.getState().pushToast;
  if (!isTauriRuntime()) {
    notify({ tone: "info", title: "浏览器预览无法写入客户端" });
    return false;
  }
  const plan = options?.plan ?? buildRunes(hero);
  if (!plan) {
    notify({ tone: "warning", title: `${hero.name} 暂无完整推荐符文` });
    return false;
  }
  try {
    await desktopBridge.applyRunes(
      hero.id,
      plan.primary,
      plan.secondary,
      plan.perks,
      options?.allowOutsideChampSelect ?? false,
    );
    notify({
      tone: "success",
      title: `已导入 ${hero.name} 符文页`,
      detail: `${plan.label}（RiftKit · 赛前配置）`,
    });
    return true;
  } catch (error) {
    notify({ tone: "warning", title: "导入符文失败", detail: String(error) });
    return false;
  }
}

// ---------------------------------------------------------------------------
// 符文 ↔ 出装流派 双向联动
//
// 以前两者基本各选各的：切出装只是用几个正则碰运气匹配符文，绝大多数「常规出装」根本匹配不到，
// 切符文也完全不会动出装。这里按「伤害类型 + 打法风格」给符文页和流派打同一套标签，
// 再做双向配对：切出装时若当前符文不属于这套流派就跟着换（电刑↔AP 爆发、征服者↔AD 特效/战士）；
// 切符文时若当前出装不属于这套符文就跟着换；同流派内（比如只是换分路但出装风格一致）保持不动。
// ---------------------------------------------------------------------------

type LoadoutDamage = "AP" | "AD" | "TANK" | "SUPPORT" | "MIXED";

interface LoadoutStyle {
  damage: LoadoutDamage;
  /** 穿甲 */
  lethality: boolean;
  /** 特效/攻速/暴击类普攻输出 */
  attack: boolean;
  /** 爆发（电刑/法刺/秒杀等） */
  burst: boolean;
  /** 远程消耗/Poke */
  poke: boolean;
  /** 坦克/半肉/前排 */
  tank: boolean;
  /** 辅助/保排 */
  support: boolean;
  /** 战士/持续作战 */
  fighter: boolean;
  /** 流派粗粒度签名：只取「伤害类型 + 明确的打法关键词」，用来判断是不是同一类流派 */
  key: string;
}

const ITEM_TAG_MAP: Map<string, string[]> = new Map(
  ITEMS_DB.map((item) => [item.name, item.tags ?? []]),
);

function itemCounts(items: string[] | undefined) {
  const counts = { ap: 0, ad: 0, tank: 0, attack: 0, support: 0 };
  for (const raw of items ?? []) {
    const name = raw.replace(/\s*[xX×]\s*\d+$/, "");
    const tags = ITEM_TAG_MAP.get(name) ?? [];
    if (tags.some((t) => t.includes("法术强度"))) counts.ap += 1;
    if (tags.some((t) => t.includes("攻击力"))) counts.ad += 1;
    if (tags.some((t) => /生命|护甲|魔抗/.test(t))) counts.tank += 1;
    if (tags.some((t) => /攻速|暴击|攻击特效/.test(t))) counts.attack += 1;
    if (tags.some((t) => /治疗和护盾|护盾|光环/.test(t))) counts.support += 1;
  }
  return counts;
}

function isGenericBuildTag(tag: string): boolean {
  return /^(峡谷|大乱斗|海斗|常规|通用参考|本地精选)$/.test(tag.trim()) || /OP\.GG/i.test(tag);
}

function styleKeyOf(
  damage: LoadoutDamage,
  flags: { lethality: boolean; attackText: boolean; burst: boolean; poke: boolean; tank: boolean; support: boolean; fighter: boolean },
): string {
  return [
    damage,
    flags.lethality ? "L" : "",
    flags.attackText ? "A" : "",
    flags.burst ? "B" : "",
    flags.poke ? "P" : "",
    flags.tank ? "T" : "",
    flags.support ? "S" : "",
    flags.fighter ? "F" : "",
  ].join("|");
}

function buildStyleOf(
  build: { label: string; tag?: string; title?: string; summary?: string; isSea?: boolean; items?: string[] },
  champ: ChampionMeta,
): LoadoutStyle {
  const label = build.label.replace(/^(?:峡谷|极地大乱斗|海斗)\s*·\s*/, "");
  const tag = build.tag && !isGenericBuildTag(build.tag) ? build.tag : "";
  const text = `${build.title ?? ""} ${label} ${tag}`.trim();
  const support = /辅助|软辅|保排|护盾|治疗/.test(text);
  const tank = /坦克|半肉|前排|坦度|重装|肉盾/.test(text);
  const lethality = /穿甲/.test(text);
  const poke = /Poke|消耗|远程/i.test(text);
  const burst = /爆发|法刺|秒杀|核爆|法爆|刺客/.test(text);
  const attackText = /特效|走A|攻速|暴击|持续输出/.test(text);
  const fighter = /战士|半肉|重装|持续/.test(text);
  const explicitAp = /\bAP\b|法爆|法刺|法核|法坦|法术/i.test(text);
  const explicitAd = /\bAD\b|物理|射手|穿甲/i.test(text) || attackText;
  const counts = itemCounts(build.items);

  let damage: LoadoutDamage;
  if (support) {
    // 辅助位流派按装备判断实际伤害类型：软辅/法辅是 AP，硬辅是坦克，AD 辅助是 AD
    if (counts.ap >= 2 && counts.ap >= counts.tank) damage = "AP";
    else if (counts.tank >= 3) damage = "TANK";
    else if (counts.ad >= 2) damage = "AD";
    else damage = "SUPPORT";
  } else if (explicitAp && !explicitAd) damage = "AP";
  else if (explicitAd && !explicitAp) damage = "AD";
  else if (tank) damage = "TANK";
  else if (counts.support >= 2 && counts.ap <= 1 && counts.ad <= 1 && counts.tank < 3) damage = "SUPPORT";
  else if (counts.ap >= 2 && counts.ad <= 1) damage = "AP";
  else if (counts.ad >= 2 && counts.ap <= 1) damage = "AD";
  else if (counts.tank >= 3 && counts.ap <= 1 && counts.ad <= 1) damage = "TANK";
  else damage = champ.damageType === "AP" ? "AP" : champ.damageType === "AD" ? "AD" : "MIXED";

  const tanky = tank || damage === "TANK" || counts.tank >= 3;
  const supporty = support || damage === "SUPPORT";
  return {
    damage,
    lethality,
    attack: attackText || counts.attack >= 2,
    burst,
    poke,
    tank: tanky,
    support: supporty,
    fighter,
    // 签名只用「伤害类型 + 标题/标签里明确的打法词」：同一分路的多套出装不会被装备小差异拆成不同流派
    key: styleKeyOf(damage, {
      lethality,
      attackText,
      burst,
      poke,
      tank,
      support,
      fighter,
    }),
  };
}

function runeStyleOf(plan: CompiledRunePlan, champ: ChampionMeta): LoadoutStyle {
  const text = `${plan.label} ${plan.styleTag ?? ""} ${plan.keystone}`;
  const keystone = plan.keystone;
  const lethality =
    /穿甲/.test(text) || (/穿甲/.test(plan.styleTag ?? "") && /电刑/.test(keystone));
  const support = /保排|软辅|辅助/.test(text);
  const tank = /坦度|开团|续航|坦克|重装/.test(text);
  const poke =
    /Poke|消耗|远程/i.test(text) ||
    /奥术彗星|冥火之触|风暴掠袭者的狂涌|先攻/.test(keystone);
  const burst =
    /爆发|法刺|核爆|法爆|秒杀/.test(text) || /电刑|黑暗收割|丛刃/.test(keystone);
  const attackText =
    /特效|走A|攻速|暴击/.test(text) || /致命节奏|强攻|迅捷步法/.test(keystone);
  const fighter = /持续|对拼|换血|战士/.test(text) || keystone === "征服者";

  let damage: LoadoutDamage;
  if (lethality) damage = "AD";
  else if (/\bAP\b|法爆|核爆|法刺|法术|AP 消耗|AP 爆发/i.test(text)) damage = "AP";
  else if (/\bAD\b|物理|持续收割/i.test(text)) damage = "AD";
  else if (support) damage = "SUPPORT";
  else if (tank || /不灭之握|余震|冰川增幅/.test(keystone)) damage = "TANK";
  else if (keystone === "守护者") damage = "SUPPORT";
  else if (keystone === "召唤：艾黎") damage = champ.archetype === "support" ? "SUPPORT" : "AP";
  else if (/电刑|黑暗收割|奥术彗星|冥火之触|风暴掠袭者的狂涌|先攻/.test(keystone)) {
    damage = champ.damageType === "AD" ? "AD" : "AP";
  } else {
    // 征服者 / 致命节奏 / 强攻 / 丛刃 / 迅捷步法 等攻击系：按英雄主伤害走，混伤保留 MIXED 由出装决定
    damage = champ.damageType === "AP" ? "AP" : champ.damageType === "AD" ? "AD" : "MIXED";
  }

  const flags = {
    lethality,
    attackText,
    burst,
    poke,
    tank: tank || /不灭之握|余震|冰川增幅/.test(keystone),
    support: support || damage === "SUPPORT",
    fighter,
  };
  return {
    damage,
    lethality,
    attack: attackText,
    burst,
    poke,
    tank: flags.tank,
    support: flags.support,
    fighter,
    key: styleKeyOf(damage, flags),
  };
}

function styleScore(rune: LoadoutStyle, build: LoadoutStyle, supportChampion = false): number {
  let score = 0;
  // 伤害类型：同类最匹配，跨 AP/AD 直接判冲突；其余组合（AP↔坦克/辅助等）保持弱匹配
  if (rune.damage === "MIXED") {
    score += build.damage === "MIXED" ? 6 : build.attack ? 4 : 1;
  } else if (rune.damage === build.damage) {
    score += 6;
  } else if (build.damage === "MIXED") {
    score += 2;
  } else if (
    (rune.damage === "AP" && build.damage === "AD") ||
    (rune.damage === "AD" && build.damage === "AP")
  ) {
    score -= 4;
  } else if (rune.damage === "TANK" && build.damage === "AD" && build.tank) {
    // 不灭/余震这类坦克符文配半肉战士装（上单常规出装）也算强匹配
    score += 3;
  } else {
    score += 2;
  }

  if (rune.lethality && build.lethality) score += 5;
  if (rune.burst && build.burst) score += 2;
  // 黑暗收割 / 电刑这类爆发系 AD 符文更贴刺客穿甲流
  if (rune.burst && rune.damage === "AD" && build.lethality) score += 2;
  if (rune.poke && build.poke) score += 2;
  if (rune.attack && build.attack) score += 2;
  if (rune.tank && build.tank) score += 3;
  if (rune.support && build.support) score += 5;
  if (rune.fighter && build.fighter) score += 1;
  // 同伤害类型的辅助位出装，只有辅助向符文或辅助英雄的符文才优先，避免把中单/上单的出装带偏
  if (
    build.support &&
    !rune.support &&
    !supportChampion &&
    rune.damage === build.damage
  ) {
    score -= 3;
  }
  return score;
}

function championRoleWord(role: string | undefined, words: Record<string, string>): string {
  if (!role) return "";
  if (role === "MIDDLE") return words.MID;
  if (role === "BOTTOM") return words.ADC;
  if (role === "UTILITY") return words.SUPPORT;
  return words[role] ?? "";
}

interface RuneBuildPairing {
  /** 选了这套出装时配套的符文页 id；没有明显对应（如海斗 / 全不匹配）返回 null */
  runeForBuild(buildId: string): string | null;
  /** 选了这套符文时配套的出装流派 id；没有明显对应返回 null */
  buildForRune(runeId: string): string | null;
  /** 这套符文与这套出装是否属于同一流派（切过去后不需要再联动切换） */
  fits(runeId: string, buildId: string): boolean;
}

/**
 * 为某个英雄建立符文页 ↔ 出装流派 的双向配对。
 * 只在同一模式（峡谷）的流派里配对；海斗流派不参与。
 */
export function pairRunesAndBuilds(
  champ: ChampionMeta,
  runePlans: CompiledRunePlan[],
  builds: BuildPreset[],
): RuneBuildPairing {
  const canyonBuilds = builds.filter((b) => !b.isSea);
  if (runePlans.length === 0 || canyonBuilds.length === 0) {
    return { runeForBuild: () => null, buildForRune: () => null, fits: () => false };
  }
  const runeStyles = runePlans.map((plan) => runeStyleOf(plan, champ));
  const buildStyles = canyonBuilds.map((build) => buildStyleOf(build, champ));
  const roleWord: Record<string, string> = {
    TOP: "上单",
    JUNGLE: "打野",
    MID: "中单",
    ADC: "下路",
    SUPPORT: "辅助",
  };
  const mainRoleWord = championRoleWord(champ.roles[0], roleWord);
  const isMainRoleBuild = canyonBuilds.map((build) => {
    if (!mainRoleWord) return false;
    const title = `${build.title ?? ""} ${build.label}`;
    return title.includes(mainRoleWord);
  });
  const supportChampion = champ.archetype === "support";
  const scoreAt = (r: number, b: number) =>
    styleScore(runeStyles[r], buildStyles[b], supportChampion);
  const buildIndex = new Map(canyonBuilds.map((b, i) => [b.id, i]));
  const runeIndex = new Map(runePlans.map((r, i) => [r.id, i]));

  // 每套符文的最高分（及其对应出装签名 / 最佳出装）、每套出装的最高分
  const runePeak = runePlans.map((_, r) => {
    let best = 0;
    let bestBuildIdx = -1;
    for (let b = 0; b < canyonBuilds.length; b++) {
      const s = scoreAt(r, b);
      const betterTie =
        s === best &&
        s > 0 &&
        bestBuildIdx >= 0 &&
        isMainRoleBuild[b] &&
        !isMainRoleBuild[bestBuildIdx];
      if (s > best || betterTie) {
        best = s;
        bestBuildIdx = b;
      }
    }
    return {
      score: best,
      buildIdx: bestBuildIdx,
      key: bestBuildIdx >= 0 ? buildStyles[bestBuildIdx].key : "",
    };
  });
  const buildPeak = canyonBuilds.map((_, b) => {
    let best = 0;
    let bestRuneIdx = -1;
    for (let r = 0; r < runePlans.length; r++) {
      const s = scoreAt(r, b);
      if (s > best) {
        best = s;
        bestRuneIdx = r;
      }
    }
    return { score: best, runeIdx: bestRuneIdx };
  });

  return {
    runeForBuild(buildId) {
      const b = buildIndex.get(buildId);
      if (b === undefined) return null;
      const peak = buildPeak[b];
      return peak.runeIdx >= 0 ? runePlans[peak.runeIdx].id : null;
    },
    buildForRune(runeId) {
      const r = runeIndex.get(runeId);
      if (r === undefined) return null;
      const peak = runePeak[r];
      return peak.buildIdx >= 0 ? canyonBuilds[peak.buildIdx].id : null;
    },
    fits(runeId, buildId) {
      const r = runeIndex.get(runeId);
      const b = buildIndex.get(buildId);
      if (r === undefined || b === undefined) return false;
      const score = scoreAt(r, b);
      if (score <= 0) return false;
      const rp = runePeak[r];
      const bp = buildPeak[b];
      // 同一流派签名（换分路但出装风格一致）保持不动；
      // 或这套符文本来就是这套出装的最佳符文 / 这套出装本来就是这套符文的最佳出装
      return (
        buildStyles[b].key === rp.key ||
        score === rp.score ||
        bp.runeIdx === r ||
        rp.buildIdx === b
      );
    },
  };
}

/**
 * 解析「选人自动导入」要写入的配装与符文：
 * - 海斗只导海斗流派（无符文），保存的峡谷流派不会被误判为有效；
 * - 峡谷优先用保存的流派与符文，但若两者已错配（旧数据/手动改过），按双向联动规则把符文换成
 *   与这套出装配套的那一套；只保存了符文没保存出装时，出装跟着符文走；
 * - 什么都没保存时，用默认首套出装 + 与它配套的符文。
 */
export function resolveAutoLoadout(
  hero: ChampionMeta,
  saved: { buildId?: string; runeId?: string } | undefined,
  preferSea: boolean,
): { preferSea: boolean; buildPresetId?: string; runePlan?: CompiledRunePlan } {
  const modeBuilds = buildPresets(hero, preferSea).filter((b) => b.isSea === preferSea);
  const savedBuildId =
    saved?.buildId && modeBuilds.some((b) => b.id === saved.buildId) ? saved.buildId : undefined;
  if (preferSea) {
    return { preferSea: true, buildPresetId: savedBuildId, runePlan: undefined };
  }
  const runePlans = buildRunePresets(hero);
  const pairing = pairRunesAndBuilds(hero, runePlans, modeBuilds);
  const findRune = (id: string | null | undefined) =>
    id ? runePlans.find((r) => r.id === id) : undefined;
  const savedRune = findRune(saved?.runeId);
  const buildPresetId =
    savedBuildId ?? (savedRune ? (pairing.buildForRune(savedRune.id) ?? undefined) : undefined);
  let runePlan: CompiledRunePlan | undefined;
  if (buildPresetId) {
    runePlan =
      savedRune && pairing.fits(savedRune.id, buildPresetId)
        ? savedRune
        : findRune(pairing.runeForBuild(buildPresetId));
  }
  if (!runePlan) {
    runePlan = savedRune;
    if (!runePlan) {
      const fallbackBuild = buildPresetId ?? modeBuilds[0]?.id;
      runePlan =
        (fallbackBuild ? findRune(pairing.runeForBuild(fallbackBuild)) : undefined) ??
        buildRunes(hero) ??
        undefined;
    }
  }
  return { preferSea: false, buildPresetId, runePlan };
}

export async function importLoadout(
  hero: ChampionMeta,
  options?: {
    allowOutsideChampSelect?: boolean;
    silentPrefix?: string;
    runePlan?: CompiledRunePlan;
    buildPresetId?: string;
    preferSea?: boolean;
  },
): Promise<{ ok: boolean; detail: string }> {
  const notify = useAppStore.getState().pushToast;
  if (!isTauriRuntime()) {
    notify({ tone: "info", title: "浏览器预览无法写入客户端" });
    return { ok: false, detail: "浏览器预览无法写入客户端" };
  }
  const results: string[] = [];
  let hasError = false;
  try {
    const res = await desktopBridge.applyItemSet(
      ITEM_SET_TITLE,
      hero.id,
      shopBlocks(champOrHero(hero), options?.buildPresetId, options?.preferSea ?? false),
    );
    if (res) {
      results.push("全流派配装已导入");
    } else {
      hasError = true;
      results.push("装备未确认");
    }
  } catch (error) {
    hasError = true;
    results.push("装备失败：" + String(error));
  }
  // 海斗不需要选择符文：preferSea 时不写入符文页，只导入流派配装
  const plan = options?.runePlan ?? buildRunes(hero);
  if (!options?.preferSea && plan) {
    try {
      await desktopBridge.applyRunes(
        hero.id,
        plan.primary,
        plan.secondary,
        plan.perks,
        options?.allowOutsideChampSelect ?? false,
      );
      results.push(`${plan.keystone}符文已启用`);
    } catch (error) {
      hasError = true;
      results.push("符文失败：" + String(error));
    }
  }
  const detail = results.join(" · ");
  notify({
    tone: hasError ? "warning" : "success",
    title: `${options?.silentPrefix ?? "已应用"}「${hero.name}」配置`,
    detail,
  });
  return { ok: !hasError, detail };
}

function champOrHero(hero: ChampionMeta): ChampionMeta {
  return hero;
}
