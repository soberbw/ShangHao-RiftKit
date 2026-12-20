import { expect, it } from "vitest";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import {
  buildRunePresets,
  buildRunes,
  dedupeRunePresetsByKeystone,
  pairRunesAndBuilds,
  spellPair,
} from "@/features/augments/loadout";
import {
  buildPresets,
  dedupeBuildPresets,
  ITEM_SET_TITLE,
  shopBlocks,
  suggestComplementaryBuild,
} from "@/features/augments/shop";
import { DEFAULT_ACCOUNT_CONFIG, normalizeAccount } from "@/stores/slices/automationSlice";
import { existsSync } from "node:fs";

it("全部英雄可组装两个不同符文系、九个槽位和有效技能图标", () => {
  for (const hero of CHAMPIONS_DB) {
    const plan = buildRunes(hero);
    expect(plan, hero.name).toBeTruthy();
    expect(plan?.perks).toHaveLength(9);
    expect(plan?.primary).not.toBe(plan?.secondary);
    for (const perk of plan!.runes) expect(existsSync("public/lol-assets/runes/" + perk.id + ".webp"), perk.name).toBe(true);
    for (const id of [...spellPair(hero), ...spellPair(hero, "", true)]) expect(existsSync("public/lol-assets/spells/" + id + ".webp")).toBe(true);
    expect(spellPair(hero, "JUNGLE")).toEqual([4, 11]);
  }
});

it("全部英雄的多套符文与多套出装方案均可合法装配且不重复", () => {
  for (const hero of CHAMPIONS_DB) {
    const runePlans = buildRunePresets(hero);
    expect(runePlans.length, hero.name).toBeGreaterThanOrEqual(1);
    const keystones = runePlans.map((r) => r.keystone);
    expect(new Set(keystones).size, hero.name).toBe(keystones.length);
    for (const rp of runePlans) {
      expect(rp.perks).toHaveLength(9);
      expect(rp.primary).not.toBe(rp.secondary);
      for (const perk of rp.runes) {
        expect(existsSync("public/lol-assets/runes/" + perk.id + ".webp"), `${hero.name}-${perk.name}`).toBe(true);
      }
    }

    const builds = buildPresets(hero);
    expect(builds.length, hero.name).toBeGreaterThanOrEqual(1);
    for (const bp of builds) {
      expect(bp.items.length, `${hero.name}-${bp.label}`).toBeGreaterThanOrEqual(1);
      expect(bp.items.length, `${hero.name}-${bp.label}`).toBeLessThanOrEqual(6);
      const blocks = shopBlocks(hero, bp.id);
      expect(blocks.length, `${hero.name}-${bp.label}`).toBeGreaterThanOrEqual(1);
    }
  }
});

it("同名基石符文（如多套电刑）会自动合并，卡特保留电刑与征服者及 AD/AP 分支", () => {
  const merged = dedupeRunePresetsByKeystone([
    {
      id: "elec-1",
      primaryTree: "主宰",
      keystone: "电刑",
      subRunes: ["血之滋味", "可怖纪念品", "终极猎人"],
      secondaryTree: "巫术",
      shards: ["适应之力", "适应之力", "固定生命"],
    },
    {
      id: "elec-2",
      primaryTree: "主宰",
      keystone: "电刑",
      subRunes: ["猛然冲击", "可怖纪念品", "无情猎手"],
      secondaryTree: "精密",
      shards: ["适应之力", "适应之力", "固定生命"],
    },
    {
      id: "conq",
      primaryTree: "精密",
      keystone: "征服者",
      subRunes: ["凯旋", "传说：欢欣", "坚毅不倒"],
      secondaryTree: "主宰",
      shards: ["攻速", "适应之力", "固定生命"],
    },
  ]);
  expect(merged.map((m) => m.keystone)).toEqual(["电刑", "征服者"]);

  const dedupedBuilds = dedupeBuildPresets([
    {
      id: "a",
      label: "法爆A",
      tag: "AP",
      items: ["巫妖之祸", "纳什之牙", "影焰", "灭世者的死亡之帽", "中娅沙漏", "法师之靴"],
      isSea: false,
    },
    {
      id: "b",
      label: "法爆B（重复）",
      tag: "AP",
      items: ["巫妖之祸", "纳什之牙", "影焰", "灭世者的死亡之帽", "中娅沙漏", "明朗之靴"],
      isSea: false,
    },
    {
      id: "c",
      label: "AD流",
      tag: "AD",
      items: ["破败王者之刃", "海妖杀手", "智慧末刃", "界弓", "死亡之舞", "铁板靴"],
      isSea: false,
    },
  ]);
  expect(dedupedBuilds.map((b) => b.id)).toEqual(["a", "c"]);

  const kata = CHAMPIONS_DB.find((c) => c.id === 55);
  expect(kata).toBeTruthy();
  const kataRunes = buildRunePresets(kata!).map((r) => r.keystone);
  expect(kataRunes).toContain("电刑");
  expect(kataRunes).toContain("征服者");
  const kataBuildTags = buildPresets(kata!).map((b) => b.tag);
  expect(kataBuildTags).toContain("AD");
});

it("自动导入出装与符文默认关闭，避免未授权修改玩家赛前配置", () => {
  expect(DEFAULT_ACCOUNT_CONFIG.prophetConfig.autoApplyLoadout).toBe(false);
});

it("峡谷出门装置顶；海斗不再有出门装，只按流派列成装大件且不串模式", () => {
  const kata = CHAMPIONS_DB.find((c) => c.id === 55)!;
  const presets = buildPresets(kata);
  const adPreset = presets.find((p) => !p.isSea && p.tag === "AD")!;
  const otherCanyon = presets.find((p) => !p.isSea && p.id !== adPreset.id)!;
  expect(adPreset).toBeTruthy();
  expect(otherCanyon).toBeTruthy();

  // 1. 排位/峡谷：第一栏永远是带英雄名的出门装，第二栏为选中流派，且只导峡谷流派
  const blocks = shopBlocks(kata, adPreset.id);
  // 商店配装方案页名称与软件名完全一致：上号·峡谷工具箱
  expect(ITEM_SET_TITLE).toBe("上号·峡谷工具箱");
  expect(blocks[0].type).toBe(`★ ${kata.name} · 出门装`);
  expect(blocks[1].type).toBe(`★ ${adPreset.label}`);
  expect(blocks.some((b) => b.type === otherCanyon.label)).toBe(true);
  expect(blocks.some((b) => /海斗/.test(b.type))).toBe(false);

  // 2. 海斗：不再有出门装栏，第一栏直接是选中流派的大件；也不混入峡谷流派
  const corki = CHAMPIONS_DB.find((c) => c.id === 42)!;
  const seaPresets = buildPresets(corki, true).filter((p) => p.isSea);
  const seaBlocks = shopBlocks(corki, seaPresets[0].id, true);
  expect(seaBlocks[0].type).toBe(`★ ${corki.name} · ${seaPresets[0].label}`);
  expect(seaBlocks.some((b) => /海斗出门|出门装/.test(b.type))).toBe(false);
  expect(seaBlocks.some((b) => /^峡谷/.test(b.type))).toBe(false);
  const starterIds = new Set(["2003", "2031", "1028", "3184", "3177", "3112", "2051", "1055", "1054"]);
  expect(seaBlocks.every((b) => b.items.every((it) => !starterIds.has(it.id)))).toBe(true);

  const runePlans = buildRunePresets(kata);
  const pairing = pairRunesAndBuilds(
    kata,
    runePlans,
    presets.filter((p) => !p.isSea),
  );
  expect(runePlans.find((r) => r.id === pairing.runeForBuild(adPreset.id))?.keystone).toBe("征服者");
  const apPreset = presets.find((p) => !p.isSea && p.tag === "AP")!;
  expect(runePlans.find((r) => r.id === pairing.runeForBuild(apPreset.id))?.keystone).toBe("电刑");
});

it("符文与出装双向联动：电刑配 AP 爆发、征服者配 AD 输出，任意一侧切换都会带上配套的另一侧", () => {
  const kata = CHAMPIONS_DB.find((c) => c.id === 55)!;
  const runes = buildRunePresets(kata);
  const builds = buildPresets(kata, false).filter((b) => !b.isSea);
  const pairing = pairRunesAndBuilds(kata, runes, builds);
  const elec = runes.find((r) => r.keystone === "电刑")!;
  const conq = runes.find((r) => r.keystone === "征服者")!;
  const apBuild = builds.find((b) => b.tag === "AP")!;
  const adBuild = builds.find((b) => b.tag === "AD")!;

  // 切出装 → 符文跟着换
  expect(pairing.runeForBuild(apBuild.id)).toBe(elec.id);
  expect(pairing.runeForBuild(adBuild.id)).toBe(conq.id);
  // 切符文 → 出装跟着换
  expect(pairing.buildForRune(elec.id)).toBe(apBuild.id);
  expect(pairing.buildForRune(conq.id)).toBe(adBuild.id);
  // 本来配套的不动，错配的才联动
  expect(pairing.fits(elec.id, apBuild.id)).toBe(true);
  expect(pairing.fits(conq.id, adBuild.id)).toBe(true);
  expect(pairing.fits(elec.id, adBuild.id)).toBe(false);
  expect(pairing.fits(conq.id, apBuild.id)).toBe(false);

  // 盲僧：电刑配穿甲爆发，征服者配战士常规
  const lee = CHAMPIONS_DB.find((c) => c.id === 64)!;
  const leeRunes = buildRunePresets(lee);
  const leeBuilds = buildPresets(lee, false).filter((b) => !b.isSea);
  const leePair = pairRunesAndBuilds(lee, leeRunes, leeBuilds);
  const lethality = leeBuilds.find((b) => /穿甲/.test(`${b.title ?? ""} ${b.label} ${b.tag}`));
  const leeElec = leeRunes.find((r) => r.keystone === "电刑");
  expect(lethality).toBeTruthy();
  expect(leeElec).toBeTruthy();
  expect(leePair.runeForBuild(lethality!.id)).toBe(leeElec!.id);
  expect(leePair.buildForRune(leeElec!.id)).toBe(lethality!.id);

  // 每套峡谷出装都有配套符文，且配对结果自身自洽（fits 为真）
  for (const hero of CHAMPIONS_DB) {
    const heroRunes = buildRunePresets(hero);
    const heroBuilds = buildPresets(hero, false).filter((b) => !b.isSea);
    if (!heroBuilds.length) continue;
    const heroPair = pairRunesAndBuilds(hero, heroRunes, heroBuilds);
    for (const build of heroBuilds) {
      const runeId = heroPair.runeForBuild(build.id);
      expect(runeId, `${hero.name}-${build.title ?? build.label}`).toBeTruthy();
      if (runeId) expect(heroPair.fits(runeId, build.id), `${hero.name}-${build.title ?? build.label}`).toBe(true);
    }
    for (const rune of heroRunes) {
      const buildId = heroPair.buildForRune(rune.id);
      if (buildId) expect(heroPair.fits(rune.id, buildId), `${hero.name}-${rune.keystone}`).toBe(true);
    }
  }
});

it("阵容伤害失衡时会建议互补流派，且能记住并归一化每个英雄的首选流派", () => {
  const kata = CHAMPIONS_DB.find((c) => c.id === 55)!;
  const presets = buildPresets(kata);
  const apPreset = presets.find((p) => !p.isSea && p.tag === "AP")!;
  const adPreset = presets.find((p) => !p.isSea && p.tag === "AD")!;
  const suggestion = suggestComplementaryBuild(
    ["AP", "AP", "AP", "AP", "MIXED"],
    presets,
    apPreset.id,
  );
  expect(suggestion?.preset.id).toBe(adPreset.id);
  expect(suggestComplementaryBuild(["AD", "AP", "AD", "AP", "MIXED"], presets, apPreset.id)).toBeNull();

  const normalized = normalizeAccount({
    championLoadouts: {
      55: { buildId: "kata-ad", runeId: "rune-alt-0" },
      [-1]: { buildId: "bad" },
    },
  });
  expect(normalized.championLoadouts?.[55]).toEqual({ buildId: "kata-ad", runeId: "rune-alt-0" });
  expect(normalized.championLoadouts?.[-1]).toBeUndefined();
});
