import { describe, expect, it } from "vitest";
import {
  aggregatePlayerScore,
  isScoreComparable,
  normalizeLaneRole,
  SCORING_RULE_VERSION,
  scoreSingleMatch,
} from "@/features/scoring/engine";
import type { MatchParticipantStats } from "@/types/domain";

const baseMatch: MatchParticipantStats = {
  puuid: "u1",
  summonerName: "Test",
  tag: "1001",
  teamId: 100,
  championId: 103,
  championName: "阿狸",
  role: "MID",
  archetype: "mage",
  mode: "ranked_solo",
  win: true,
  durationSec: 1800,
  kills: 8,
  deaths: 3,
  assists: 10,
  cs: 210,
  gold: 13800,
  damageDealt: 28000,
  damageTaken: 15000,
  healingDone: 2500,
  shieldDone: 0,
  ccScore: 22,
  visionScore: 28,
  teamKills: 28,
  teamDamage: 98000,
  items: [],
  summonerSpells: [4, 14],
  keystoneRune: 8112,
  playedAt: "2026-12-07",
};

describe("评分引擎确定性与边界处理", () => {
  it("同输入同版本输出完全确定", () => {
    const r1 = scoreSingleMatch(baseMatch);
    const r2 = scoreSingleMatch(baseMatch);
    expect(r1).toEqual(r2);
    expect(r1.score).toBeGreaterThan(560);
    expect(r1.score).toBeLessThanOrEqual(999);
  });

  it("0 死亡不产生除零或 NaN，且辅助高助攻高视野获得合理高分", () => {
    const supportZeroDeath: MatchParticipantStats = {
      ...baseMatch,
      championId: 412,
      championName: "锤石",
      role: "SUPPORT",
      archetype: "support",
      kills: 1,
      deaths: 0,
      assists: 22,
      cs: 35,
      gold: 9200,
      damageDealt: 7800,
      damageTaken: 21000,
      shieldDone: 9200,
      ccScore: 46,
      visionScore: 72,
    };
    const res = scoreSingleMatch(supportZeroDeath);
    expect(Number.isFinite(res.score)).toBe(true);
    expect(res.score).toBeGreaterThan(650);
  });

  it("短局与重开保护不给出极端低分", () => {
    const remake: MatchParticipantStats = {
      ...baseMatch,
      durationSec: 180,
      kills: 0,
      deaths: 2,
      assists: 0,
      win: false,
    };
    const res = scoreSingleMatch(remake);
    expect(res.isShortGame).toBe(true);
    expect(res.score).toBe(500);
  });

  it("全是短局时不再用 60 分冒充真实水平", () => {
    const remakeA: MatchParticipantStats = { ...baseMatch, durationSec: 180, win: true };
    const remakeB: MatchParticipantStats = { ...baseMatch, durationSec: 120, win: false };
    const agg = aggregatePlayerScore([remakeA, remakeB]);
    expect(agg.validCount).toBe(0);
    expect(agg.excludedShortCount).toBe(2);
    expect(agg.tier.id).toBe("insufficient");
    // 胜率仍然按真实胜负给出，不因短局保护而丢掉
    expect(agg.winRate).toBe(50);
  });

  it("短局被排除但有效场次照常计入", () => {
    const remake: MatchParticipantStats = { ...baseMatch, durationSec: 180 };
    const agg = aggregatePlayerScore([baseMatch, remake]);
    expect(agg.sampleCount).toBe(2);
    expect(agg.validCount).toBe(1);
    expect(agg.excludedShortCount).toBe(1);
  });

  it("缺失字段会被记下来，供界面解释分数来源", () => {
    const res = scoreSingleMatch({ ...baseMatch, teamKills: 0, teamDamage: 0 });
    expect(res.missingFields).toContain("队内总击杀");
    expect(res.missingFields).toContain("队内总伤害");
  });

  it("缺团队字段时重归一并降低可信度，空数组不评级", () => {
    const missingTeam = scoreSingleMatch({ ...baseMatch, teamKills: 0, teamDamage: 0 });
    expect(Number.isFinite(missingTeam.score)).toBe(true);
    expect(missingTeam.confidence).toBeLessThan(0.7);

    const emptyAgg = aggregatePlayerScore([]);
    expect(emptyAgg.sampleCount).toBe(0);
    expect(emptyAgg.tier.id).toBe("nodata");
  });

  it("LCU 原始位置字符串归一后不再退化成最低分", () => {
    // 回归：LCU 返回 middle/bottom/utility，直接大写会查不到权重表，
    // composite 变 NaN 并被 clamp 成 15 分（表现为「数据再好也判最低档」）
    expect(normalizeLaneRole("middle")).toBe("MID");
    expect(normalizeLaneRole("BOTTOM")).toBe("ADC");
    expect(normalizeLaneRole("utility")).toBe("SUPPORT");
    expect(normalizeLaneRole("top")).toBe("TOP");
    expect(normalizeLaneRole("jungle")).toBe("JUNGLE");
    expect(normalizeLaneRole("")).toBe("FLEX");
    expect(normalizeLaneRole(undefined)).toBe("FLEX");

    for (const raw of ["middle", "bottom", "utility", "garbage"]) {
      const res = scoreSingleMatch({
        ...baseMatch,
        role: raw as MatchParticipantStats["role"],
      });
      expect(Number.isFinite(res.score)).toBe(true);
      expect(res.score).toBeGreaterThan(150);
    }
  });

  it("大乱斗不按补刀与视野评价：cs 为 0 也不会被系统性压低分段", () => {
    const aram = {
      ...baseMatch,
      mode: "aram" as const,
      cs: 0,
      visionScore: 0,
      durationSec: 1200,
      kills: 12,
      deaths: 6,
      assists: 24,
      teamKills: 55,
      damageDealt: 42000,
      teamDamage: 150000,
    };
    const aramScore = scoreSingleMatch(aram);
    // 若沿用排位权重，cs=0/vision=0 会把分数压到中低段
    expect(aramScore.score).toBeGreaterThan(560);

    // 同样数据放到排位，经济权重生效，分数应低于大乱斗口径
    const rankedSameStats = scoreSingleMatch({ ...aram, mode: "ranked_solo" as const });
    expect(aramScore.score).toBeGreaterThan(rankedSameStats.score);
  });

  it("一血、双杀、三杀不再作为评分高光展示，四杀/五杀才加团战收割分", () => {
    const noExtra = scoreSingleMatch({ ...baseMatch, firstBlood: true, multiKillMax: 3 });
    expect(noExtra.breakdown.some((b) => b.label === "一血突破")).toBe(false);
    expect(noExtra.breakdown.some((b) => b.label === "团战收割")).toBe(false);

    const quadra = scoreSingleMatch({ ...baseMatch, multiKillMax: 4 });
    const penta = scoreSingleMatch({ ...baseMatch, multiKillMax: 5 });
    expect(quadra.breakdown.find((b) => b.label === "团战收割")?.delta).toBe(20);
    expect(penta.breakdown.find((b) => b.label === "团战收割")?.delta).toBe(40);
    expect(quadra.score).toBeGreaterThan(noExtra.score);
  });

  it("评分带规则版本，跨版本不可直接比较；KD 按 WeGame (K+A)/D×3 口径计算", () => {
    const res = scoreSingleMatch(baseMatch);
    expect(res.ruleVersion).toBe(SCORING_RULE_VERSION);
    expect(isScoreComparable(res.ruleVersion, SCORING_RULE_VERSION)).toBe(true);
    expect(isScoreComparable(res.ruleVersion, "sh-lol-score-v2.0.0")).toBe(false);

    const agg = aggregatePlayerScore([baseMatch]);
    const expectedKd = Number(
      (((baseMatch.kills + baseMatch.assists) / Math.max(1, baseMatch.deaths)) * 3).toFixed(1),
    );
    expect(agg.kdaRatio).toBe(expectedKd);
  });
});
