import { expect, it } from "vitest";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import {
  buildRunePresets,
  pairRunesAndBuilds,
  resolveAutoLoadout,
} from "@/features/augments/loadout";
import { buildPresets } from "@/features/augments/shop";

it("海斗自动导入只取海斗流派且不写符文，旧峡谷流派不会误判为有效", () => {
  const kata = CHAMPIONS_DB.find((c) => c.id === 55)!;
  const sea = buildPresets(kata, true).filter((b) => b.isSea);
  expect(sea.length).toBeGreaterThan(0);
  const seaSaved = resolveAutoLoadout(kata, { buildId: sea[0].id, runeId: "rune-main" }, true);
  expect(seaSaved.preferSea).toBe(true);
  expect(seaSaved.buildPresetId).toBe(sea[0].id);
  expect(seaSaved.runePlan).toBeUndefined();

  const canyonBuild = buildPresets(kata, false).find((b) => !b.isSea)!;
  const mismatch = resolveAutoLoadout(kata, { buildId: canyonBuild.id, runeId: "rune-main" }, true);
  expect(mismatch.buildPresetId).toBeUndefined();
  expect(mismatch.runePlan).toBeUndefined();
});

it("峡谷自动导入：保存的出装与符文错配时，符文跟出装一起换成配套流派", () => {
  const kata = CHAMPIONS_DB.find((c) => c.id === 55)!;
  const builds = buildPresets(kata, false).filter((b) => !b.isSea);
  const runes = buildRunePresets(kata);
  const pairing = pairRunesAndBuilds(kata, runes, builds);
  const adBuild = builds.find((b) => b.id === "opgg-mid-onhit") ?? builds[0];
  const pairedRune = pairing.runeForBuild(adBuild.id)!;
  expect(pairedRune).toBeTruthy();
  const otherRune = runes.find((r) => r.id !== pairedRune)!;

  // 错配的旧保存：以出装为准，符文换成配套的
  const fixed = resolveAutoLoadout(kata, { buildId: adBuild.id, runeId: otherRune.id }, false);
  expect(fixed.preferSea).toBe(false);
  expect(fixed.buildPresetId).toBe(adBuild.id);
  expect(fixed.runePlan?.id).toBe(pairedRune);
  expect(pairing.fits(fixed.runePlan!.id, fixed.buildPresetId!)).toBe(true);

  // 本来就配套的保持用户选择
  const kept = resolveAutoLoadout(kata, { buildId: adBuild.id, runeId: pairedRune }, false);
  expect(kept.runePlan?.id).toBe(pairedRune);

  // 只保存了符文：出装按配对跟着符文走
  const runeOnly = resolveAutoLoadout(kata, { runeId: pairedRune }, false);
  expect(runeOnly.buildPresetId).toBe(pairing.buildForRune(pairedRune) ?? undefined);
  expect(runeOnly.runePlan?.id).toBe(pairedRune);

  // 全新英雄：默认首套出装 + 配套符文
  const fresh = resolveAutoLoadout(kata, undefined, false);
  expect(fresh.buildPresetId).toBeUndefined();
  expect(fresh.runePlan?.id).toBe(pairing.runeForBuild(builds[0].id));
});
