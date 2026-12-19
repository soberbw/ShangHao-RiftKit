import { describe, expect, it } from "vitest";
import { buildPlayerOverview } from "@/features/prophet/playerOverview";
import type { MatchParticipantStats } from "@/types/domain";

const m = (patch: Partial<MatchParticipantStats> = {}): MatchParticipantStats => ({
  puuid: "p",
  summonerName: "A",
  tag: "CN",
  teamId: 100,
  championId: 103,
  championName: "阿狸",
  role: "MID",
  archetype: "mage",
  mode: "aram_hex",
  win: true,
  durationSec: 1200,
  kills: 5,
  deaths: 3,
  assists: 8,
  cs: 0,
  gold: 10000,
  damageDealt: 20000,
  damageTaken: 12000,
  visionScore: 10,
  teamKills: 20,
  teamDamage: 60000,
  items: [],
  summonerSpells: [4, 14],
  keystoneRune: 8112,
  playedAt: "2026-12-18T00:00:00Z",
  ...patch,
});

describe("战绩总览聚合（常玩模式 / 常玩英雄 / 总胜率 / MVP·SVP）", () => {
  it("空样本返回空总览", () => {
    const o = buildPlayerOverview([]);
    expect(o.sample).toBe(0);
    expect(o.winRate).toBeNull();
    expect(o.topMode).toBeNull();
    expect(o.topChampions).toEqual([]);
  });

  it("常玩模式按场次最多统计，并给出该模式场次与胜率", () => {
    const o = buildPlayerOverview([
      m({ mode: "aram_hex", win: true }),
      m({ mode: "aram_hex", win: false }),
      m({ mode: "aram_hex", win: true }),
      m({ mode: "aram", win: true }),
      m({ mode: "ranked_solo", win: false }),
    ]);
    expect(o.topMode).toEqual({ id: "aram_hex", title: "常玩海斗", count: 3, winRate: 67 });
    expect(o.sample).toBe(5);
    expect(o.wins).toBe(3);
    expect(o.winRate).toBe(60);
  });

  it("常玩英雄取场次最多前 3 个，并列时最近出现优先，英雄名兜底解析", () => {
    const o = buildPlayerOverview([
      m({ championId: 103, championName: "阿狸" }),
      m({ championId: 105, championName: "菲兹" }),
      m({ championId: 103, championName: "阿狸" }),
      m({ championId: 25, championName: "英雄#25" }),
      m({ championId: 119, championName: "德莱文" }),
      m({ championId: 105, championName: "菲兹" }),
      m({ championId: 25, championName: "英雄#25" }),
    ]);
    expect(o.topChampions.map((c) => [c.championId, c.championName, c.count])).toEqual([
      [103, "阿狸", 2],
      [105, "菲兹", 2],
      [25, "莫甘娜", 2],
    ]);
  });

  it("统计 MVP / SVP 次数与一位小数总胜率", () => {
    const o = buildPlayerOverview([
      m({ win: true, mvp: true }),
      m({ win: true, mvp: true }),
      m({ win: false, svp: true }),
      m({ win: false }),
      m({ win: true }),
      m({ win: true }),
      m({ win: true }),
    ]);
    expect(o.mvp).toBe(2);
    expect(o.svp).toBe(1);
    expect(o.mvpSvp).toBe(3);
    expect(o.winRate).toBe(71.4);
  });

  it("常玩模式标签覆盖大乱斗 / 单双排 / 灵活组排 / 匹配 / 斗魂 / 无限火力", () => {
    const titles = (["aram", "ranked_solo", "ranked_flex", "normal", "arena", "urf"] as const).map(
      (mode) => buildPlayerOverview([m({ mode })]).topMode?.title,
    );
    expect(titles).toEqual([
      "常玩大乱斗",
      "常玩单双排",
      "常玩灵活组排",
      "常玩匹配",
      "常玩斗魂",
      "常玩无限火力",
    ]);
  });
});
