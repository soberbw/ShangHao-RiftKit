import { describe, expect, it } from "vitest";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { reconcileInGameSlots } from "@/features/prophet/liveRoster";
import type { LobbySlotAnalysis } from "@/features/prophet/types";

const idOf = (key: string) => CHAMPIONS_DB.find((c) => c.key === key)?.id ?? 0;

function slot(team: "blue" | "red", floor: number, key: string, name: string): LobbySlotAnalysis {
  return {
    slotId: `${team}-${floor}`,
    floorIndex: floor,
    team,
    puuid: `${team}-${floor}-puuid`,
    displayName: name,
    isAnonymous: false,
    isSelf: false,
    championId: idOf(key),
    championName: key,
    roleLabel: "FLEX",
    rankTier: "未查询",
    damageType: "MIXED",
    matches: [],
  };
}

describe("对局中实时阵容补全", () => {
  it("敌方只有 4 人时从 live allPlayers 补到 5v5，并保留原槽位数据", () => {
    const slots = [
      slot("blue", 1, "Ahri", "我#00001"),
      slot("blue", 2, "Garen", "队友二#00002"),
      slot("blue", 3, "LeeSin", "队友三#00003"),
      slot("blue", 4, "Jinx", "队友四#00004"),
      slot("blue", 5, "Thresh", "队友五#00005"),
      slot("red", 1, "Darius", "对手一#10001"),
      slot("red", 2, "Syndra", "对手二#10002"),
      slot("red", 3, "Caitlyn", "对手三#10003"),
      slot("red", 4, "Leona", "对手四#10004"),
    ];
    const live = {
      activePlayer: { riotIdGameName: "我" },
      allPlayers: [
        { championName: "Ahri", team: "ORDER", level: 13, riotId: "我#00001", scores: { kills: 6, deaths: 2, assists: 7 } },
        { championName: "Garen", team: "ORDER", level: 12, riotId: "队友二#00002", scores: { kills: 3, deaths: 3, assists: 4 } },
        { championName: "LeeSin", team: "ORDER", level: 11, riotId: "队友三#00003", scores: { kills: 2, deaths: 4, assists: 9 } },
        { championName: "Jinx", team: "ORDER", level: 12, riotId: "队友四#00004", scores: { kills: 7, deaths: 3, assists: 5 } },
        { championName: "Thresh", team: "ORDER", level: 10, riotId: "队友五#00005", scores: { kills: 1, deaths: 4, assists: 11 } },
        { championName: "Darius", team: "CHAOS", level: 13, riotId: "对手一#10001", scores: { kills: 8, deaths: 2, assists: 3 } },
        { championName: "Syndra", team: "CHAOS", level: 12, riotId: "对手二#10002", scores: { kills: 4, deaths: 3, assists: 6 } },
        { championName: "Caitlyn", team: "CHAOS", level: 12, riotId: "对手三#10003", scores: { kills: 5, deaths: 2, assists: 4 } },
        { championName: "Leona", team: "CHAOS", level: 10, riotId: "对手四#10004", scores: { kills: 1, deaths: 5, assists: 8 } },
        { championName: "Kaisa", team: "CHAOS", level: 11, isDead: true, respawnTimer: 18.2, riotId: "对手五#10005", scores: { kills: 3, deaths: 5, assists: 4 } },
      ],
    };
    const out = reconcileInGameSlots(slots, live);
    expect(out.filter((s) => s.team === "blue")).toHaveLength(5);
    const red = out.filter((s) => s.team === "red");
    expect(red).toHaveLength(5);
    expect(red.map((s) => s.floorIndex)).toEqual([1, 2, 3, 4, 5]);
    const added = red.find((s) => s.championName !== undefined && s.displayName.includes("对手五"));
    expect(added).toBeTruthy();
    expect(added!.championId).toBe(idOf("Kaisa"));
    expect(added!.live).toMatchObject({ level: 11, kills: 3, deaths: 5, assists: 4, dead: true, respawn: 19 });
    // 原有蓝方槽位保留 puuid / 匹配数据
    const blue = out.filter((s) => s.team === "blue");
    expect(blue[0].puuid).toBe("blue-1-puuid");
    expect(blue[0].displayName).toBe("我#00001");
  });

  it("实时数据为空时保持原列表不变", () => {
    const slots = [slot("blue", 1, "Ahri", "A")];
    expect(reconcileInGameSlots(slots, null)).toBe(slots);
    expect(reconcileInGameSlots(slots, { allPlayers: [] })).toBe(slots);
  });
});

describe("对局中实时阵容校准：国服实时接口返回英雄称号时不重复添人", () => {
  const baseSlots = (): LobbySlotAnalysis[] => {
    const names = [
      ["圣锤之毅", "三民村小丸子 #82257"],
      ["恶魔小丑", "不进女色 #86813"],
      ["北地之怒", "普罗克拉斯提斯 #19118"],
      ["武器大师", "o桥豆麻袋o #71496"],
      ["爆破鬼才", "雾亦心 #43814"],
    ];
    return [
      ...names.map(([title, name], i) => ({
        ...slot("blue", i + 1, CHAMPIONS_DB.find((c) => c.title === title)?.key ?? "Ahri", name),
        championName: CHAMPIONS_DB.find((c) => c.title === title)?.name ?? "阿狸",
        puuid: `blue-${i + 1}-puuid`,
        matches: [
          {
            championId: 0,
            championName: CHAMPIONS_DB.find((c) => c.title === title)?.name ?? "阿狸",
            role: "FLEX",
            mode: "KIWI",
            win: true,
            kills: 3,
            deaths: 2,
            assists: 5,
            durationSec: 900,
            playedAt: "",
            queueId: 2400,
          } as unknown as LobbySlotAnalysis["matches"][number],
        ],
      })),
      ...names.map(([title], i) => ({
        ...slot("red", i + 1, CHAMPIONS_DB.find((c) => c.title === title)?.key ?? "Ahri", `敌方${i + 1} #1000${i}`),
        championName: `敌方${i + 1}`,
        puuid: `red-${i + 1}-puuid`,
      })),
    ];
  };

  it("实时数据里 championName 是「圣锤之毅」这类称号：仍按玩家名匹配原槽位，10 人不再翻倍成 20 人", () => {
    const slots = baseSlots();
    const livePlayers = [
      ...["圣锤之毅", "恶魔小丑", "北地之怒", "武器大师", "爆破鬼才"].map((cn, i) => ({
        championName: cn,
        team: "ORDER",
        level: 8,
        riotId: `${["三民村小丸子", "不进女色", "普罗克拉斯提斯", "o桥豆麻袋o", "雾亦心"][i]}#${[82257, 86813, 19118, 71496, 43814][i]}`,
        scores: { kills: 1, deaths: 4, assists: 7 },
      })),
      ...["圣锤之毅", "恶魔小丑", "北地之怒", "武器大师", "爆破鬼才"].map((cn, i) => ({
        championName: cn,
        team: "CHAOS",
        level: 8,
        riotId: `敌方${i + 1}#1000${i}`,
        scores: { kills: 2, deaths: 3, assists: 1 },
      })),
    ];
    const live = { activePlayer: { riotIdGameName: "不进女色" }, allPlayers: livePlayers };
    const out = reconcileInGameSlots(slots, live);
    expect(out.filter((s) => s.team === "blue")).toHaveLength(5);
    expect(out.filter((s) => s.team === "red")).toHaveLength(5);
    // 名字不再重复，保留下来的槽位带着原来的近期战绩和段位数据
    const blueNames = out.filter((s) => s.team === "blue").map((s) => s.displayName.replace(/\s+/g, ""));
    expect(new Set(blueNames).size).toBe(5);
    const poppy = out.find((s) => s.team === "blue" && s.displayName.includes("三民村小丸子"))!;
    expect(poppy.championName).toBe("波比");
    expect(poppy.matches).toHaveLength(1);
    expect(poppy.puuid).toBe("blue-1-puuid");
    expect(poppy.live).toMatchObject({ level: 8, kills: 1, deaths: 4, assists: 7 });
  });

  it("英雄名完全认不出时也能按玩家名匹配；无法匹配的残留槽位不会让每队超过 5 人", () => {
    const slots = baseSlots();
    const livePlayers = ["三民村小丸子#82257", "不进女色#86813"].map((name) => ({
      championName: "未知英雄名",
      team: "ORDER",
      level: 8,
      riotId: name,
      scores: { kills: 0, deaths: 1, assists: 0 },
    }));
    const live = { activePlayer: { riotIdGameName: "不进女色" }, allPlayers: livePlayers };
    const out = reconcileInGameSlots(slots, live);
    const blue = out.filter((s) => s.team === "blue");
    expect(blue).toHaveLength(5);
    expect(blue.filter((s) => s.displayName.includes("三民村小丸子"))).toHaveLength(1);
    expect(blue.filter((s) => s.displayName.includes("不进女色"))).toHaveLength(1);
    expect(out.filter((s) => s.team === "red")).toHaveLength(5);
  });
});
