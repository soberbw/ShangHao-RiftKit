import { describe, expect, it } from "vitest";
import { kdaTone, kdaToneClass, kdaToneHint, matchTags } from "@/features/prophet/matchDisplay";
import type { MatchParticipantStats } from "@/types/domain";

const base = (patch: Partial<MatchParticipantStats> = {}): MatchParticipantStats => ({
  puuid: "p",
  summonerName: "A",
  tag: "CN",
  teamId: 100,
  championId: 103,
  championName: "阿狸",
  role: "MID",
  archetype: "mage",
  mode: "ranked_solo",
  win: true,
  durationSec: 1800,
  kills: 3,
  deaths: 4,
  assists: 5,
  cs: 150,
  gold: 9000,
  damageDealt: 15000,
  damageTaken: 15000,
  visionScore: 15,
  teamKills: 20,
  teamDamage: 40000,
  items: [],
  summonerSpells: [4, 14],
  keystoneRune: 8112,
  playedAt: "2026-12-18T00:00:00Z",
  ...patch,
});

describe("单局战绩标注与 KDA 高亮", () => {
  it("只标有含金量的多杀：四杀/五杀，双杀与三杀不再标注", () => {
    expect(matchTags(base({ multiKillMax: 1 })).map((t) => t.label)).toEqual([]);
    expect(matchTags(base({ multiKillMax: 2 })).map((t) => t.label)).toEqual([]);
    expect(matchTags(base({ multiKillMax: 3 })).map((t) => t.label)).toEqual([]);
    expect(matchTags(base({ multiKillMax: 4 })).map((t) => t.label)).toEqual(["四杀"]);
    expect(matchTags(base({ multiKillMax: 5 })).map((t) => t.label)).toEqual(["五杀"]);
  });

  it("一血不再标注", () => {
    expect(matchTags(base({ firstBlood: true })).map((t) => t.label)).toEqual([]);
    expect(matchTags(base({ firstBlood: true, multiKillMax: 4 })).map((t) => t.label)).toEqual(["四杀"]);
  });

  it("最高输出：仅 highestDamage 为 true 时标注，排在 MVP 之后、超神/多杀之前", () => {
    const only = matchTags(base({ highestDamage: true }));
    expect(only.map((t) => [t.label, t.tone])).toEqual([["最高输出", "amber"]]);
    expect(only[0].hint).toContain("全场最高");
    expect(matchTags(base({ highestDamage: false })).map((t) => t.label)).toEqual([]);
    expect(
      matchTags(base({ mvp: true, highestDamage: true, killingSpreeMax: 9, multiKillMax: 5 })).map(
        (t) => t.label,
      ),
    ).toEqual(["MVP", "最高输出", "超神", "五杀"]);
    expect(
      matchTags(base({ svp: true, highestDamage: true, multiKillMax: 4 })).map((t) => t.label),
    ).toEqual(["SVP", "最高输出", "四杀"]);
  });

  it("超神：最长连杀 ≥8 才标，旧缓存缺失/null 不标", () => {
    expect(matchTags(base({ killingSpreeMax: 7 })).map((t) => t.label)).toEqual([]);
    expect(matchTags(base({ killingSpreeMax: 8 })).map((t) => t.label)).toEqual(["超神"]);
    expect(matchTags(base({ killingSpreeMax: null })).map((t) => t.label)).toEqual([]);
  });

  it("MVP 为金色、SVP 为银色，按 MVP → 超神 → 多杀 顺序标注，MVP 与 SVP 不同时出现", () => {
    const mvp = matchTags(base({ mvp: true, svp: true, firstBlood: true }));
    expect(mvp.map((t) => t.label)).toEqual(["MVP"]);
    expect(mvp[0].tone).toBe("gold");
    expect(mvp[0].hint).toContain("定位系数");

    expect(
      matchTags(base({ mvp: true, killingSpreeMax: 9, multiKillMax: 4, firstBlood: true })).map((t) => t.label),
    ).toEqual(["MVP", "超神", "四杀"]);
    expect(matchTags(base({ mvp: true, killingSpreeMax: 8, multiKillMax: 5 })).map((t) => t.label)).toEqual([
      "MVP",
      "超神",
      "五杀",
    ]);

    // 双杀 / 三杀 / 一血不再追加徽章
    const svp = matchTags(base({ svp: true, multiKillMax: 3, firstBlood: true }));
    expect(svp.map((t) => t.label)).toEqual(["SVP"]);
    expect(svp[0].tone).toBe("silver");
    expect(svp[0].hint).toContain("定位系数");
  });

  it("KDA 字色：红色 = 击杀全队第一 + 死亡全队最少 + 助攻全队最多（三项队内第一）", () => {
    // 三项全队第一才标红
    expect(kdaTone(base({ teamKdaBest: true, kills: 12, deaths: 3, assists: 8 }))).toBe("hot");
    expect(kdaToneClass(base({ teamKdaBest: true }))).toBe("rk-kda-hot");
    expect(kdaToneHint(base({ teamKdaBest: true }))).toContain("全队第一");
    // 没有队内三项第一标记时，高击杀也不再按旧门槛标红
    expect(kdaTone(base({ kills: 25, deaths: 12, assists: 32 }))).toBe("normal");
    expect(kdaTone(base({ kills: 12, deaths: 11, assists: 44 }))).toBe("normal");
    expect(kdaTone(base({ kills: 17, deaths: 13, assists: 33 }))).toBe("normal");
    expect(kdaTone(base({ kills: 15, deaths: 6, assists: 10 }))).toBe("normal");
    // 金色：只死 1 次 / 零阵亡；蓝色：高 KDA
    expect(kdaTone(base({ kills: 3, deaths: 1, assists: 6 }))).toBe("clean");
    expect(kdaTone(base({ kills: 4, deaths: 0, assists: 8 }))).toBe("clean");
    expect(kdaTone(base({ kills: 12, deaths: 0, assists: 5 }))).toBe("clean");
    expect(kdaToneHint(base({ kills: 4, deaths: 0, assists: 8 }))).toContain("零阵亡");
    expect(kdaToneHint(base({ kills: 3, deaths: 1, assists: 6 }))).toContain("1 次");
    // 数据太少时不给颜色（0 杀 0 死 2 助不算「只死一次」的高光）
    expect(kdaTone(base({ kills: 0, deaths: 0, assists: 2 }))).toBe("normal");
    expect(kdaTone(base({ kills: 5, deaths: 2, assists: 7 }))).toBe("good");
    expect(kdaToneClass(base({ kills: 25, deaths: 5, assists: 5 }))).toBe("");
    expect(kdaToneClass(base({ kills: 1, deaths: 0, assists: 2 }))).toBe("");
    // 击杀多但阵亡也多：不变色，但悬停能看到字色规则，知道为什么没标
    expect(kdaTone(base({ kills: 18, deaths: 9, assists: 19 }))).toBe("normal");
    expect(kdaToneHint(base({ kills: 18, deaths: 9, assists: 19 }))).toContain("KDA 字色");
  });
});
