import { resolveItemIdByName } from "@/data/knowledgeBase";
import { roleLabel } from "@/data/roleLabels";
import snapshot from "@/data/generatedMayhem.json";
import { desktopBridge } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";
import type { ChampionMeta } from "@/types/domain";
import { canyonGrade, canyonSummary, haidouStylesForHero, type StyleGrade } from "./buildStyles";

const seaIds: Record<string, number> = snapshot.shop;

export interface BuildPreset {
  id: string;
  label: string;
  tag: string;
  items: string[];
  isSea: boolean;
  /** 流派评级（SSS / SS / S / A / B / C） */
  grade?: StyleGrade;
  /** 流派名称（不带模式前缀，如「虚幻武器法坦流」） */
  title?: string;
  /** 一句话玩法说明 */
  summary?: string;
  /** 完整玩法说明（含锻体优先度等） */
  brief?: string;
  /** 核心海克斯名称（海斗流派） */
  coreAugments?: string[];
  /** 核心出装（只含核心装，最多 6 件） */
  coreItems?: string[];
}

/**
 * 人工精选的峡谷备选流派：只给没有逐分路 OP.GG 数据的精编英雄使用。
 * 有 roleBuilds 的英雄直接用 OP.GG 分路/多流派数据（含同分路多套），不再叠这里的老方案。
 */
const CURATED_ALT_BUILDS: Record<
  number,
  Array<{ id: string; label: string; tag: string; items: string[] }>
> = {
  145: [
    {
      id: "kaisa-ap",
      label: "AP 远程 Poke 流",
      tag: "AP",
      items: ["卢登的回声", "魔宗", "纳什之牙", "影焰", "灭世者的死亡之帽", "法师之靴"],
    },
  ],
  64: [
    {
      id: "leesin-lethality",
      label: "穿甲爆发秒杀流",
      tag: "穿甲",
      items: ["幽梦之灵", "星蚀", "夜之锋刃", "赛瑞尔达的怨恨", "守护天使", "明朗之靴"],
    },
  ],
  103: [
    {
      id: "ahri-burst",
      label: "高爆法刺秒人流",
      tag: "爆发",
      items: ["残疫", "巫妖之祸", "影焰", "灭世者的死亡之帽", "中娅沙漏", "法师之靴"],
    },
  ],
};

function resolveItemId(name: string, isSea: boolean): number {
  const base = name.replace(/\s*[xX×]\s*\d+$/, "");
  return (isSea ? seaIds[base] ?? resolveItemIdByName(base) : resolveItemIdByName(base)) ?? 0;
}

/** 合并重复出装方案：同一模式下如果 6 件装里已有 >= 5 件相同，则合并保留更具代表性的一套 */
export function dedupeBuildPresets(presets: BuildPreset[]): BuildPreset[] {
  const kept: BuildPreset[] = [];
  for (const preset of presets) {
    const clean = preset.items.filter((name) => Boolean(resolveItemId(name, preset.isSea))).slice(0, 6);
    if (clean.length === 0) continue;
    const baseSet = new Set(clean.map((n) => n.replace(/\s*[xX×]\s*\d+$/, "")));
    const dup = kept.some((existing) => {
      if (existing.isSea !== preset.isSea) return false;
      if (existing.label === preset.label) return true;
      const otherSet = new Set(existing.items.map((n) => n.replace(/\s*[xX×]\s*\d+$/, "")));
      let overlap = 0;
      for (const item of baseSet) {
        if (otherSet.has(item)) overlap += 1;
      }
      const threshold = Math.max(1, Math.min(baseSet.size, otherSet.size) - 1);
      return overlap >= threshold && Math.abs(baseSet.size - otherSet.size) <= 1;
    });
    if (!dup) {
      kept.push({ ...preset, items: clean });
    }
  }
  return kept;
}

/**
 * 为任意英雄汇总可供选择的出装方案（海斗 16.24 实测 / 虎牙流派 / 峡谷常规 / 特色双修方案），
 * 并自动合并高度重复的出装方案，每套直接以「最多 6 枚核心装备图标」呈现。
 */
export function buildPresets(champ: ChampionMeta, preferSea = false): BuildPreset[] {
  const seaList: BuildPreset[] = haidouStylesForHero(champ.id).map((style) => ({
    id: style.id,
    label: `海斗 · ${style.title}`,
    tag: "海斗",
    items: style.items,
    isSea: true,
    grade: style.grade,
    title: style.title,
    summary: style.summary,
    brief: style.brief,
    coreAugments: style.coreAugments,
    coreItems: style.coreItems,
  }));
  const seaPresets = dedupeBuildPresets(seaList);

  // 峡谷流派：有逐分路 OP.GG 数据的英雄按分路（以及同分路的 AP/AD 等不同流派）展开，
  // 每套都由同一流派的 3 件核心 + 适配的鞋 + 同流派补装组成；精编英雄回退到人工精选 + 备选。
  const roleEntries = (champ.roleBuilds ?? []).filter(
    (r) => Array.isArray(r.core) && r.core.length >= 3,
  );
  let srList: BuildPreset[];
  if (roleEntries.length > 0) {
    srList = roleEntries.map((r, idx) => {
      const items = [...(r.core ?? []), ...(r.situational ?? [])].filter(Boolean).slice(0, 6);
      const base = roleLabel(r.role);
      const title = r.variantLabel ? `${base} ${r.variantLabel}` : `${base}常规出装`;
      const tag = r.variantLabel
        ? r.variantLabel.startsWith("AP")
          ? "AP"
          : r.variantLabel.includes("AD")
            ? "AD"
            : r.variantLabel.includes("坦克")
              ? "坦克"
              : r.variantLabel.includes("辅助")
                ? "辅助"
                : r.variantLabel.includes("混伤")
                  ? "混伤"
                  : "常规"
        : r.region === "KR"
          ? "OP.GG 翡翠+"
          : "OP.GG Global";
      return {
        id: r.variantKey
          ? `opgg-${r.role.toLowerCase()}-${r.variantKey}`
          : `opgg-${r.role.toLowerCase()}`,
        label: `峡谷 · ${title}`,
        tag,
        items,
        isSea: false,
        grade: canyonGrade(champ, idx === 0),
        title,
        summary: canyonSummary(champ, title),
        brief: `走「${title}」路线，优先凑齐：${items.join("、")}。`,
        coreAugments: [],
        coreItems: items,
      };
    });
  } else {
    const { core, situational } = champ.recommendedBuilds;
    const srCoreItems = [...core, ...situational].slice(0, 6);
    const fallbackList: BuildPreset[] = [
      {
        id: "sr-core",
        label: "峡谷 · 常规六神",
        tag: "常规",
        items: srCoreItems,
        isSea: false,
        grade: canyonGrade(champ, true),
        title: "常规六神",
        summary: canyonSummary(champ, "常规六神"),
        brief: `出门装：${champ.recommendedBuilds.starter.join("、") || "按局势"}；核心装：${srCoreItems.join("、")}。`,
        coreAugments: [],
        coreItems: srCoreItems,
      },
    ];
    const curated = CURATED_ALT_BUILDS[champ.id] ?? [];
    for (const alt of curated) {
      fallbackList.push({
        id: alt.id,
        label: `峡谷 · ${alt.label}`,
        tag: alt.tag,
        items: alt.items.slice(0, 6),
        isSea: false,
        grade: canyonGrade(champ, false),
        title: alt.label,
        summary: canyonSummary(champ, alt.label),
        brief: `走「${alt.label}」路线，优先出齐：${alt.items.slice(0, 6).join("、")}。`,
        coreAugments: [],
        coreItems: alt.items.slice(0, 6),
      });
    }
    srList = dedupeBuildPresets(fallbackList);
  }

  return preferSea ? [...seaPresets, ...srList] : [...srList, ...seaPresets];
}

export function suggestComplementaryBuild(
  allyDamageTypes: Array<"AD" | "AP" | "MIXED">,
  presets: BuildPreset[],
  currentBuildId?: string,
): { preset: BuildPreset; reason: string } | null {
  if (allyDamageTypes.length < 3 || presets.length <= 1) return null;
  let ad = 0;
  let ap = 0;
  for (const dt of allyDamageTypes) {
    if (dt === "AD") ad++;
    else if (dt === "AP") ap++;
  }
  const apShare = ap / allyDamageTypes.length;
  const adShare = ad / allyDamageTypes.length;
  if (apShare >= 0.65) {
    const adPreset = presets.find((p) => /\bAD\b|穿甲|暴击|特效/i.test(`${p.label} ${p.tag}`));
    if (adPreset && adPreset.id !== currentBuildId) {
      return {
        preset: adPreset,
        reason: `队伍法伤偏高（${Math.round(apShare * 100)}%），可切「${adPreset.label}」补足伤害`,
      };
    }
  }
  if (adShare >= 0.65) {
    const apPreset = presets.find((p) => /\bAP\b|法爆|核爆|消耗/i.test(`${p.label} ${p.tag}`));
    if (apPreset && apPreset.id !== currentBuildId) {
      return {
        preset: apPreset,
        reason: `队伍物伤偏高（${Math.round(adShare * 100)}%），可切「${apPreset.label}」补足法伤`,
      };
    }
  }
  return null;
}

export function shopBlocks(
  champ: ChampionMeta,
  selectedPresetId?: string,
  preferSea = false,
) {
  // 海斗页面只导海斗流派（纯大件），峡谷页面只导峡谷流派，互不串场
  const presets = buildPresets(champ, preferSea).filter((p) => p.isSea === preferSea);
  // 选中的流派排在第一栏；若传进来的 id 不属于当前模式（例如跨模式保留了旧选择），退回该模式默认首个流派
  const picked = (selectedPresetId ? presets.find((p) => p.id === selectedPresetId) : undefined) ?? presets[0];

  const toShopItems = (names: string[], isSea: boolean) =>
    names.map((name) => {
      const [, base, qty] = name.match(/^(.*?)(?:\s*[xX×]\s*(\d+))?$/)!;
      const id = resolveItemId(base, isSea);
      if (!id) throw new Error("未知装备 " + base);
      return { id: String(id), count: Number(qty ?? 1) };
    });

  const blocks: Array<{ type: string; items: Array<{ id: string; count: number }> }> = [];
  // 海斗不再导入任何小件出门装，直接按流派列成装大件；峡谷保留出门装置顶
  const starterNames = preferSea ? [] : champ.recommendedBuilds.starter;
  const starterItems = starterNames.length ? toShopItems(starterNames, false) : [];

  if (starterItems.length > 0) {
    blocks.push({
      type: `★ ${champ.name} · 出门装`,
      items: starterItems,
    });
  }
  const others = picked ? presets.filter((p) => p.id !== picked.id) : presets;
  if (picked) {
    blocks.push({
      type: starterItems.length > 0 ? `★ ${picked.label}` : `★ ${champ.name} · ${picked.label}`,
      items: toShopItems(picked.items, picked.isSea),
    });
  }
  if (picked && others.length) {
    // 选中流派与「其他流派」之间留出明显空行（客户端里空 items 的栏只显示栏标题，形成空白间隔）
    blocks.push({ type: " ", items: [] });
    blocks.push({ type: " ", items: [] });
    blocks.push({ type: "── 其他流派装备（备选）──", items: [] });
  }
  for (const preset of others) {
    blocks.push({
      type: preset.label,
      items: toShopItems(preset.items, preset.isSea),
    });
  }
  return blocks.filter((b) => b.items.length > 0 || b.type === " " || b.type.startsWith("── 其他流派"));
}

/** 写入游戏客户端商店的配装方案页名称（与软件名保持一致；底层已按 champion_id 隔离，无需再拼接英雄名） */
export const ITEM_SET_TITLE = "上号·峡谷工具箱";

export async function importShop(
  champ: ChampionMeta,
  selectedPresetId?: string,
  preferSea = false,
) {
  const notify = useAppStore.getState().pushToast;
  const picked = buildPresets(champ, preferSea).find((p) => p.id === selectedPresetId);
  try {
    const result = await desktopBridge.applyItemSet(
      ITEM_SET_TITLE,
      champ.id,
      shopBlocks(champ, selectedPresetId, preferSea),
    );
    if (result) {
      notify({
        tone: "success",
        title: picked ? `已导入 ${champ.name} 全流派配装` : "已导入全流派配装",
        detail: `${picked ? `首选：${picked.label} · ` : ""}商店 → ${result.title}`,
      });
    } else {
      notify({ tone: "info", title: "浏览器预览无法写入客户端" });
    }
  } catch (error) {
    notify({ tone: "warning", title: "未确认配装写入", detail: String(error) });
  }
}
