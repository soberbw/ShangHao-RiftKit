import { describe, expect, it } from "vitest";
import { CHAMPIONS_DB, ITEMS_DB, resolveItemIdByName } from "@/data/knowledgeBase";
import { buildPresets, shopBlocks } from "@/features/augments/shop";
import { modeRecommendation } from "@/features/recommendations/modeRecommendations";

const ITEM_BY_NAME = new Map(ITEMS_DB.map((i) => [i.name, i]));
const SUPPORT_ITEMS = new Set([
  "月石再生器",
  "炽热香炉",
  "帝国指令",
  "舒瑞娅的战歌",
  "流水法杖",
  "黎明核心",
  "救赎",
  "米凯尔的祝福",
  "骑士之誓",
  "基克的聚合",
  "钢铁烈阳之匣",
  "班德尔音管",
  "歌之权冠",
  "海力亚的回响",
]);
const HYBRID_ANCHORS = new Set(["鬼索的狂暴之刃", "斯塔缇克电刃", "海克斯科技枪刃"]);

type ItemKind = "boot" | "ap" | "ad" | "hybrid" | "support" | "onhit" | "tank" | "missing";

function kindOf(name: string): ItemKind {
  const it = ITEM_BY_NAME.get(name);
  if (!it) return "missing";
  if (it.tier === "鞋类" || it.tags.includes("鞋类")) return "boot";
  if (SUPPORT_ITEMS.has(name)) return "support";
  const s = it.stats ?? "";
  const ap = s.includes("法术强度");
  const ad =
    s.includes("攻击力") || s.includes("暴击几率") || s.includes("穿甲") || s.includes("护甲穿透");
  if (ap && ad) return "hybrid";
  if (ap) return "ap";
  if (ad) return "ad";
  if (s.includes("攻击速度")) return "onhit";
  return "tank";
}

function isBootName(name: string) {
  return kindOf(name) === "boot";
}

describe("全英雄峡谷出装合理性巡检", () => {
  it("每套峡谷出装都是 6 件可解析、不重复、单鞋、同流派不混搭的成装", () => {
    const violations: string[] = [];
    for (const champ of CHAMPIONS_DB) {
      const rec = modeRecommendation(champ, "ranked");
      const ids = new Set<string>();
      if (rec.builds.length === 0) violations.push(`${champ.name}: 没有任何峡谷出装`);
      for (const build of rec.builds) {
        const label = `${champ.name}/${build.title ?? build.label}`;
        if (build.isSea) violations.push(`${label}: 排位出装不应是海斗流派`);
        if (ids.has(build.id)) violations.push(`${label}: 重复 id ${build.id}`);
        ids.add(build.id);

        const items = build.items;
        if (items.length !== 6) violations.push(`${label}: 不是 6 件 (${items.length})`);
        if (new Set(items).size !== items.length) violations.push(`${label}: 含重复装备`);
        for (const name of items) {
          if (kindOf(name) === "missing") violations.push(`${label}: 未知装备 ${name}`);
          if (!resolveItemIdByName(name)) violations.push(`${label}: 无法解析商店 id ${name}`);
        }

        const boots = items.filter(isBootName);
        if (boots.length !== 1) violations.push(`${label}: 鞋数量 ${boots.length}`);

        const kinds = items.map(kindOf);
        const core = kinds.slice(0, 3);
        const rest = kinds.slice(3);
        const apCore = core.filter((k) => k === "ap").length;
        const adCore = core.filter((k) => k === "ad").length;
        const hasHybridAnchor = items.slice(0, 3).some((n) => HYBRID_ANCHORS.has(n));

        if (apCore >= 2 && adCore === 0) {
          if (rest.includes("ad")) violations.push(`${label}: AP 核心混入纯 AD 补装 (${items.join(" / ")})`);
          if (boots.includes("狂战士胫甲")) violations.push(`${label}: AP 出装带狂战士胫甲`);
        }
        if (adCore >= 2 && apCore === 0 && !hasHybridAnchor) {
          if (rest.includes("ap")) violations.push(`${label}: AD 核心混入纯 AP 补装 (${items.join(" / ")})`);
          if (boots.includes("法师之靴")) violations.push(`${label}: AD 出装带法师之靴`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("卡特琳娜峡谷有 AP / AD 两套独立流派，互不串装备", () => {
    const kata = CHAMPIONS_DB.find((c) => c.id === 55)!;
    const rec = modeRecommendation(kata, "ranked");
    expect(rec.builds).toHaveLength(2);

    const presets = buildPresets(kata, false).filter((p) => !p.isSea);
    const ap = presets.find((p) => p.tag === "AP")!;
    const ad = presets.find((p) => p.tag === "AD")!;
    expect(ap).toBeTruthy();
    expect(ad).toBeTruthy();
    expect(ap.title).toContain("AP");
    expect(ad.title).toContain("AD");

    // AP 套：巫妖/影焰/中娅 + 法师之靴 + 帽子/虚空之杖，不含任何 AD 成装
    expect(ap.items).toContain("巫妖之祸");
    expect(ap.items).toContain("法师之靴");
    expect(ap.items.some((n) => ["海妖杀手", "破败王者之刃", "界弓", "死亡之舞", "挺进破坏者"].includes(n))).toBe(false);
    // AD 套：海妖/破败/界弓 + 狂战士胫甲，不含法师/影焰/帽子等 AP 装
    expect(ad.items).toContain("海妖杀手");
    expect(ad.items).toContain("破败王者之刃");
    expect(ad.items).toContain("狂战士胫甲");
    expect(ad.items.some((n) => ["巫妖之祸", "影焰", "中娅沙漏", "灭世者的死亡之帽", "虚空之杖", "法师之靴"].includes(n))).toBe(false);
    // 两套至少有 3 件不同
    const shared = ap.items.filter((n) => ad.items.includes(n));
    expect(shared.length).toBeLessThanOrEqual(3);

    // 导入商店时选中 AD 流派能正确置顶
    const blocks = shopBlocks(kata, ad.id, false);
    expect(blocks.some((b) => b.type.includes("AD 特效流"))).toBe(true);
  });

  it("每套峡谷流派都能正常解析成商店导入项（不抛未知装备）", () => {
    const broken: string[] = [];
    for (const champ of CHAMPIONS_DB) {
      const canyon = buildPresets(champ, false).filter((p) => !p.isSea);
      if (canyon.length === 0) {
        broken.push(`${champ.name}: 没有峡谷流派`);
        continue;
      }
      try {
        const blocks = shopBlocks(champ, canyon[0].id, false);
        if (!blocks.some((b) => b.type.includes(canyon[0].title ?? canyon[0].label))) {
          broken.push(`${champ.name}: 首个流派未置顶`);
        }
      } catch (e) {
        broken.push(`${champ.name}: ${String(e)}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("伤害类型与主出装不矛盾（奇亚娜已修正为 AD）", () => {
    const qiyana = CHAMPIONS_DB.find((c) => c.id === 246)!;
    expect(qiyana.damageType).toBe("AD");
    for (const champ of CHAMPIONS_DB) {
      const first = modeRecommendation(champ, "ranked").builds[0];
      if (!first) continue;
      const kinds = first.items.map(kindOf);
      const ap = kinds.filter((k) => k === "ap").length;
      const ad = kinds.filter((k) => k === "ad").length;
      if (ap >= 3 && ad === 0) expect(champ.damageType, champ.name).not.toBe("AD");
      if (ad >= 3 && ap === 0) expect(champ.damageType, champ.name).not.toBe("AP");
    }
  });
});
