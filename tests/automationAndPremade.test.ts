import { describe, expect, it } from "vitest";
import {
  resolveSafeBanTarget,
  resolveSafePickTarget,
} from "@/features/automation/pickBanGuard";
import { buildTidyLobbyReport } from "@/features/prophet/chatReportFormatter";
import { detectPremadeGroups } from "@/features/prophet/premadeDetector";
import type { LobbySlotAnalysis } from "@/features/prophet/types";
import { recommendAugmentsForChampion } from "@/features/augments/championAugmentRecommender";
import { matchChampionSearch, SELECTABLE_CHAMPIONS } from "@/data/lolAssets";
import { aggregatePlayerScore } from "@/features/scoring/engine";
import { automationRules, DEFAULT_ACCOUNT_CONFIG } from "@/stores/slices/automationSlice";
import type { MatchParticipantStats } from "@/types/domain";

/** 测试专用fixture：5 个己方席位，1 楼是本人、5 楼匿名 */
function buildFixtureSlot(floorIndex: number, opts: { isSelf?: boolean; isAnonymous?: boolean } = {}): LobbySlotAnalysis {
  const playedAt = "2026-12-07";
  const match: MatchParticipantStats = {
    puuid: `puuid-${floorIndex}`,
    summonerName: `测试${floorIndex}号`,
    tag: "CN",
    teamId: 100,
    championId: 103,
    championName: "阿狸",
    role: "MID",
    archetype: "mage",
    mode: "ranked_solo",
    win: true,
    durationSec: 1800,
    kills: 6,
    deaths: 3,
    assists: 9,
    cs: 200,
    gold: 13000,
    damageDealt: 26000,
    damageTaken: 15000,
    healingDone: 2000,
    shieldDone: 0,
    ccScore: 20,
    visionScore: 26,
    teamKills: 26,
    teamDamage: 95000,
    items: [],
    summonerSpells: [4, 14],
    keystoneRune: 8112,
    playedAt,
  };
  return {
    slotId: `b${floorIndex}`,
    floorIndex,
    team: "blue",
    puuid: `puuid-${floorIndex}`,
    displayName: `测试${floorIndex}号#CN`,
    isAnonymous: Boolean(opts.isAnonymous),
    isSelf: Boolean(opts.isSelf),
    championId: 103,
    championName: "阿狸",
    roleLabel: "MID",
    rankTier: "未查询",
    damageType: "AP",
    summonerSpells: [4, 14],
    keystoneRune: 8112,
    matches: [match],
  };
}

const FIXTURE_SLOTS: LobbySlotAnalysis[] = [
  buildFixtureSlot(1, { isSelf: true }),
  buildFixtureSlot(2),
  buildFixtureSlot(3),
  buildFixtureSlot(4),
  buildFixtureSlot(5, { isAnonymous: true }),
];

describe("Phase 3 实战自动化决策、开黑识别与战报排版测试", () => {
  it("防误 Ban 保护：自动跳过队友预选英雄并选取下一个安全目标", () => {
    const res = resolveSafeBanTarget({
      banCandidates: [777, 157, 238],
      allyHoverChampionIds: [777],
      unavailableChampionIds: [157],
    });
    expect(res.action).toBe("ban");
    expect(res.championId).toBe(238);
  });

  it("所有 Ban 目标均被队友预选时安全跳过绝不误 Ban", () => {
    const res = resolveSafeBanTarget({
      banCandidates: [103],
      allyHoverChampionIds: [103],
      unavailableChampionIds: [],
    });
    expect(res.action).toBe("skip");
    expect(res.championId).toBeNull();
    expect(res.reason).toContain("跳过");
  });

  it("1-3 顺位选人池按优先级避让已被占英雄", () => {
    const pick = resolveSafePickTarget({
      pickPriorityIds: [103, 777, 145],
      unavailableChampionIds: [103],
    });
    expect(pick.action).toBe("pick");
    expect(pick.championId).toBe(777);
  });

  it("识别共同对局开黑小队并高亮上号语音队友", () => {
    const map = detectPremadeGroups(
      [
        { slotId: "p1", displayName: "甲#1", team: "blue", recentCoPlayers: ["乙#2"] },
        { slotId: "p2", displayName: "乙#2", team: "blue", recentCoPlayers: ["甲#1"] },
        { slotId: "p3", displayName: "丙#3", team: "blue", recentCoPlayers: [] },
      ],
      ["甲#1"],
    );
    expect(map.get("p1")?.duoGroup).toBeDefined();
    expect(map.get("p1")?.duoGroup).toBe(map.get("p2")?.duoGroup);
    expect(map.get("p1")?.isShangHaoMate).toBe(true);
    expect(map.get("p3")?.duoGroup).toBeUndefined();
  });

  it("生成整齐 1楼~5楼 战报并尊重自身过滤设置", () => {
    const computed = FIXTURE_SLOTS.map((slot) => ({
      slot,
      agg: aggregatePlayerScore(slot.matches),
    }));
    const lines = buildTidyLobbyReport(computed, {
      allowedTierIds: new Set(["tongtian", "xiaodai", "shang", "zhong", "xia", "niuma"]),
      includeSelf: false,
      teamScope: "blue",
    });
    // 默认「五字概括」：1号位是自己(isSelf=true)，5号位匿名，因此输出表头 + 2/3/4楼各 1 行共 4 行
    expect(lines.length).toBe(4);
    expect(lines[1]).toMatch(/^2楼: \S+ [\u4e00-\u9fa5]{5} \| 胜率/);
    expect(lines[2]).toMatch(/^3楼: /);
    for (const line of lines.slice(1)) {
      expect(line).toContain("胜率");
      expect(line).toContain("KD ");
      expect(line).not.toMatch(/上单|打野|中单|下路|辅助/);
    }

    // 显式选择「极简单行」仍按紧凑单行输出
    const standard = buildTidyLobbyReport(computed, {
      allowedTierIds: new Set(["tongtian", "xiaodai", "shang", "zhong", "xia", "niuma"]),
      includeSelf: false,
      teamScope: "blue",
      format: { preset: "standard" },
    });
    expect(standard[1]).toMatch(/^2楼｜战力 /);
    expect(standard[2]).toMatch(/^3楼｜战力 /);

    // 旧「双行战绩」配置已删除，回落为默认五字概括（不再输出第二行近期战绩）
    const legacyDetail = buildTidyLobbyReport(computed, {
      allowedTierIds: new Set(["tongtian", "xiaodai", "shang", "zhong", "xia", "niuma"]),
      includeSelf: false,
      teamScope: "blue",
      format: { preset: "detail" } as never,
    });
    expect(legacyDetail).toEqual(lines);
  });

  it("支持按英雄名字、称号、英文与常见外号检索全量英雄列表", () => {
    const findKeys = (q: string) =>
      SELECTABLE_CHAMPIONS.filter((c) => matchChampionSearch(c, q)).map((c) => c.key);

    expect(findKeys("快乐风男")).toContain("Yasuo");
    expect(findKeys("托儿索")).toContain("Yasuo");
    expect(findKeys("瞎子")).toContain("LeeSin");
    expect(findKeys("诺手")).toContain("Darius");
    expect(findKeys("亚恒")).toContain("Zaahen");

    // 同音字与模糊音 / 全拼搜索
    expect(findKeys("压锁")).toContain("Yasuo");
    expect(findKeys("接丝")).toContain("Jayce");
    expect(findKeys("虾子")).toContain("LeeSin");
    expect(findKeys("懦手")).toContain("Darius");
    expect(findKeys("按你")).toContain("Annie");
    expect(findKeys("夏")).toContain("Xayah");
    expect(findKeys("盲生")).toContain("LeeSin");
    expect(findKeys("卡杀丁")).toContain("Kassadin");
    expect(findKeys("金克斯")).toContain("Jinx");
    expect(findKeys("yasuo")).toContain("Yasuo");
    expect(findKeys("nuoshou")).toContain("Darius");
  });

  it("为任意英雄返回海克斯大乱斗三阶强化推荐", () => {
    for (const cid of [103, 122, 222, 904]) {
      const rec = recommendAugmentsForChampion(cid, "海克斯大乱斗");
      expect(rec.prismatic.length).toBeGreaterThan(0);
      expect(rec.gold.length).toBeGreaterThan(0);
      expect(rec.silver.length).toBeGreaterThan(0);
    }
  });

  it("automationRules 默认保留排位全局通用禁选、支持分路跟随通用与过滤腾空槽位(0)", () => {
    const rules = automationRules(
      { ...DEFAULT_ACCOUNT_CONFIG.prophetConfig, autoPick: true, autoBan: true, autoBanPriorityIds: [777, 0, 238] },
      {
        ...DEFAULT_ACCOUNT_CONFIG.lanePresets,
        TOP: { primary: [122], backup: [], bans: [], autoPick: false, inheritPick: true, customBan: false },
        MID: { primary: [103], backup: [0, 777], bans: [], autoPick: true, inheritPick: false, customBan: false },
        ADC: { primary: [145], backup: [], bans: [53, 0], autoPick: true, inheritPick: false, customBan: true, autoBan: true },
      },
    );
    expect(rules.banCandidates).toEqual([777, 238]);
    // TOP 选人设为跟随通用时，不传 autoPick 以继承「匹配/通用」
    expect(rules.lanePresets.TOP.autoPick).toBeUndefined();
    expect(rules.lanePresets.MID.backup).toEqual([777]);
    expect(rules.lanePresets.MID.autoPick).toBe(true);
    // MID 未开启本路单独禁选，不传 autoBan 字段以使 Rust 端继承全局禁选
    expect(rules.lanePresets.MID.autoBan).toBeUndefined();
    // ADC 开启本路单独禁选，传出独立开关并过滤掉腾空的 0
    expect(rules.lanePresets.ADC.autoBan).toBe(true);
    expect(rules.lanePresets.ADC.bans).toEqual([53]);
  });
});
