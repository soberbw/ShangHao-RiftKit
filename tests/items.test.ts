import { describe, expect, it } from "vitest";
import {
  CHAMPIONS_DB,
  getItemModes,
  ITEMS_DB,
  ITEM_MODE_ORDER,
  resolveItemIdByName,
} from "@/data/knowledgeBase";
import { resolveItemId } from "@/data/lolAssets";

describe("装备静态库完整性", () => {
  it("覆盖经典 / 大乱斗 / 斗魂三套资料库装备", () => {
    // Data Dragon 16.24.1 同分类内同名去重后：经典 248 · 大乱斗 284 · 斗魂 204（并集 609 件）
    expect(ITEMS_DB.length).toBe(609);
    const counts = Object.fromEntries(
      ITEM_MODE_ORDER.map((mode) => [
        mode,
        ITEMS_DB.filter((item) => getItemModes(item).includes(mode)).length,
      ]),
    );
    expect(counts).toEqual({ classic: 248, aram: 284, arena: 204 });
    // 每个分类内不出现同名重复项
    for (const mode of ITEM_MODE_ORDER) {
      const names = ITEMS_DB.filter((item) => getItemModes(item).includes(mode)).map((item) => item.name);
      expect(new Set(names).size).toBe(names.length);
    }
    // 同名装备（经典 / 大乱斗 / 斗魂版本 ID 不同）按名称解析时始终优先经典版本
    expect(resolveItemIdByName("无尽之刃")).toBe(3031);
    expect(resolveItemIdByName("心之钢")).toBe(3084);
  });

  it("每件装备都有唯一 ID、名称与售价", () => {
    const ids = new Set<number>();
    for (const item of ITEMS_DB) {
      expect(item.id).toBeGreaterThan(0);
      expect(item.name.length).toBeGreaterThan(0);
      expect(item.gold).toBeGreaterThan(0);
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
    }
  });

  it("合成配件与可合成目标都指向库内装备", () => {
    const validIds = new Set(ITEMS_DB.map((i) => i.id));
    for (const item of ITEMS_DB) {
      for (const partId of item.buildsFrom) {
        expect(validIds.has(partId)).toBe(true);
      }
      for (const nextId of item.buildsInto) {
        expect(validIds.has(nextId)).toBe(true);
      }
    }
  });

  it("全部 173 位英雄的推荐出装都能解析为真实装备", () => {
    const unresolved: string[] = [];
    for (const champ of CHAMPIONS_DB) {
      const { starter, core, situational } = champ.recommendedBuilds;
      for (const name of [...starter, ...core, ...situational]) {
        if (resolveItemId(name) === null) {
          unresolved.push(`${champ.name}: ${name}`);
        }
      }
    }
    expect(unresolved).toEqual([]);
  });
});
