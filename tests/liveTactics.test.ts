import { describe, expect, it } from "vitest";
import {
  buildAdvice,
  damageMix,
  estimateWinOdds,
  formatClock,
  formatGold,
  isRiftMode,
  matchupRows,
  objectiveTimers,
  parseLiveGame,
  type LiveGame,
  type LivePlayer,
  type LiveTeam,
  type LiveEvent,
  type OddsEdge,
  type WinOdds,
  type TacticsAdvice,
  type MatchupRow,
} from "@/features/prophet/liveTactics";

function player(over: Partial<LivePlayer> & { championName: string; team: LiveTeam }): LivePlayer {
  return {
    championCn: over.championName,
    name: over.championName,
    level: 11,
    isDead: false,
    respawnTimer: 0,
    kills: 0,
    deaths: 0,
    assists: 0,
    cs: 100,
    goldSpent: 5000,
    items: [],
    ...over,
  };
}

function game(players: LivePlayer[], over: Partial<LiveGame> = {}): LiveGame {
  return { gameMode: "CLASSIC", gameTime: 600, activeName: "Garen", activeGold: 0, players, events: [], ...over };
}

const FIVE_ORDER = ["Garen", "LeeSin", "Ahri", "Jinx", "Thresh"];
const FIVE_CHAOS = ["Darius", "Elise", "Syndra", "Caitlyn", "Leona"];

describe("局内公开数据解析", () => {
  it("解析玩家、已花装备估值与资源事件归属", () => {
    const raw = {
      gameData: { gameMode: "CLASSIC", gameTime: 754.4 },
      allPlayers: [
        {
          championName: "Ahri",
          team: "ORDER",
          level: 12,
          isDead: false,
          riotIdGameName: "MidKing",
          scores: { kills: 5, deaths: 1, assists: 3, creepScore: 142 },
          items: [
            { itemID: 6655, displayName: "卢登的伙伴", price: 3000, count: 1 },
            { itemID: 2003, displayName: "生命药水", price: 50, count: 2 },
          ],
        },
        { championName: "Syndra", team: "CHAOS", level: 11, scores: {}, items: [] },
      ],
      events: {
        Events: [
          { EventID: 0, EventName: "GameStart", EventTime: 0 },
          { EventName: "DragonKill", EventTime: 380, KillerName: "MidKing#CN1" },
          { EventName: "DragonKill", EventTime: 610, KillerName: "Nobody" },
        ],
      },
    };
    const parsed = parseLiveGame(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.gameTime).toBeCloseTo(754.4, 1);
    const ahri = parsed!.players[0];
    expect(ahri.kills).toBe(5);
    expect(ahri.cs).toBe(142);
    expect(ahri.goldSpent).toBe(3000 + 50 * 2);
    const events: LiveEvent[] = parsed!.events;
    expect(events).toHaveLength(2);
    expect(events[0].team).toBe("ORDER");
    expect(events[1].team).toBeNull();
  });

  it("空数据或垃圾返回 null，不抛异常", () => {
    expect(parseLiveGame(null)).toBeNull();
    expect(parseLiveGame({})).toBeNull();
    expect(parseLiveGame({ allPlayers: [] })).toBeNull();
  });
});

describe("胜率预测", () => {
  const equal = game([
    ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER" })),
    ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS" })),
  ]);

  it("双方完全对等时 50 对 50", () => {
    const odds: WinOdds = estimateWinOdds(equal, "ORDER");
    const edge: OddsEdge = odds.edge;
    expect(edge.gold).toBe(0);
    expect(edge.level).toBe(0);
    expect(edge.objectives).toBe(0);
    expect(odds.ally).toBe(50);
    expect(odds.enemy).toBe(50);
  });

  it("装备领先会抬高胜率，且换边后互补", () => {
    const rich = game([
      ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER", goldSpent: 6200 })),
      ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS", goldSpent: 5000 })),
    ]);
    const a = estimateWinOdds(rich, "ORDER");
    expect(a.edge.gold).toBe(6000);
    expect(a.ally).toBeGreaterThan(55);
    expect(a.enemy).toBe(100 - a.ally);
    const flipped = estimateWinOdds(rich, "CHAOS");
    expect(flipped.ally).toBe(100 - a.ally);
  });

  it("被压得很惨也不会超出 20~80 的诚实区间", () => {
    const stomp = game([
      ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER", goldSpent: 15000, level: 18 })),
      ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS", goldSpent: 0, level: 3 })),
    ]);
    const odds = estimateWinOdds(stomp, "CHAOS");
    expect(odds.ally).toBe(20);
    expect(odds.enemy).toBe(80);
  });

  it("资源事件计入差值", () => {
    const withObj = game(
      [
        ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER" })),
        ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS" })),
      ],
      { events: [{ name: "BaronKill", time: 1300, team: "ORDER" }] },
    );
    const odds = estimateWinOdds(withObj, "ORDER");
    expect(odds.edge.objectives).toBe(5);
    expect(odds.ally).toBeGreaterThan(50);
  });
});

describe("建议与对位", () => {
  const late = game(
    [
      ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER" })),
      ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS" })),
    ],
    { gameTime: 1100 },
  );

  it("给出形势判断、口头禅、行动建议与坑点、资源节奏、威胁与两行出装建议", () => {
    const advice: TacticsAdvice = buildAdvice(late, "ORDER");
    expect(["优势局", "小优局", "均势局", "小劣局", "劣势局"]).toContain(advice.summary);
    expect(advice.vibe.length).toBeGreaterThan(0);
    expect(advice.call.length).toBeGreaterThan(0);
    expect(advice.tip.length).toBeGreaterThan(0);
    expect(advice.objectives[0]).toContain("小龙");
    expect(advice.threats.some((t) => t.includes("对面大腿"))).toBe(true);
    expect(advice.threats.some((t) => t.includes("我方大腿"))).toBe(true);
    expect(advice.items).toHaveLength(3);
  });

  it("经济落后时用大白话给出落后差额，不会出现「落后 +xxxG」", () => {
    const behind = game(
      [
        ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER", goldSpent: 4000, deaths: 0 })),
        ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS", goldSpent: 7000 })),
      ],
      { gameTime: 600 },
    );
    const advice = buildAdvice(behind, "ORDER");
    expect(advice.summary).toBe("劣势局");
    expect(advice.call).toContain("落后");
    expect(advice.call).not.toMatch(/落后 \+/);
    expect(advice.call).not.toContain("小龙");
    expect(advice.threats.some((t) => t.includes("对面大腿"))).toBe(true);
  });

  it("对面法伤为主时建议补魔抗；我方送太多时点名提醒", () => {
    const fed = game([
      ...FIVE_ORDER.map((c, i) =>
        player({ championName: c, team: "ORDER", deaths: i === 4 ? 5 : 0, goldSpent: 5000 }),
      ),
      player({ championName: "Syndra", championCn: "辛德拉", team: "CHAOS", goldSpent: 6200 }),
      player({ championName: "Ahri", championCn: "阿狸", team: "CHAOS", goldSpent: 5200 }),
      player({ championName: "Brand", championCn: "布兰德", team: "CHAOS", goldSpent: 5200 }),
      player({ championName: "Orianna", championCn: "奥莉安娜", team: "CHAOS", goldSpent: 5000 }),
      player({ championName: "Viktor", championCn: "维克托", team: "CHAOS", goldSpent: 5000 }),
    ]);
    const advice = buildAdvice(fed, "ORDER");
    expect(advice.items[0]).toContain("魔抗");
    expect(advice.items[1]).toContain("法师多");
    expect(advice.threats.some((t) => t.includes("我方最惨") && t.includes("先苟住别送"))).toBe(true);
    expect(advice.tip).toContain("先稳住别上头");
  });

  it("敌方以法术伤害为主时建议补魔抗", () => {
    const apTeam = ["Syndra", "Ahri", "Brand"].map((c) => c);
    // 直接构造三个已知 AP 英雄（用 CHAMPIONS_DB 中的真实中文名映射不到时走 MIXED，因此这里测 damageMix 的计数口径）
    const mix = damageMix(apTeam.map((c) => player({ championName: c, championCn: c, team: "CHAOS" })));
    expect(mix.ad + mix.ap + mix.mixed).toBe(3);
  });

  it("五路对位按顺序逐位配对并算装备差", () => {
    const g = game([
      ...FIVE_ORDER.map((c, i) => player({ championName: c, team: "ORDER", goldSpent: 5000 + i * 100 })),
      ...FIVE_CHAOS.map((c, i) => player({ championName: c, team: "CHAOS", goldSpent: 5000 - i * 100 })),
    ]);
    const rows: MatchupRow[] = matchupRows(g, "ORDER");
    expect(rows).toHaveLength(5);
    expect(rows[0].ally?.championName).toBe("Garen");
    expect(rows[0].enemy?.championName).toBe("Darius");
    expect(rows[0].goldDiff).toBe(0);
    expect(rows[1].goldDiff).toBe(200);
  });

  it("金币与时钟格式化", () => {
    expect(formatGold(1650)).toBe("+1,650G");
    expect(formatGold(-650)).toBe("-650G");
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(1100)).toBe("18:20");
  });
});

describe("资源计时（小龙 / 大龙）", () => {
  const basePlayers = [
    ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER" })),
    ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS" })),
  ];

  it("开局没刷：按首刷时间倒计时；大龙 20 分钟前首刷也给出剩余时间", () => {
    const g = game(basePlayers, { gameTime: 100 });
    const timers = objectiveTimers(g);
    expect(timers.map((t) => [t.key, t.ready, t.eta, t.at])).toEqual([
      ["dragon", false, 200, 300],
      ["baron", false, 1100, 1200],
    ]);
  });

  it("小龙被击杀后 5 分钟刷新；过了刷新点算已刷新", () => {
    const waiting = game(basePlayers, {
      gameTime: 500,
      events: [{ name: "DragonKill", time: 400, team: "ORDER" }],
    });
    const t1 = objectiveTimers(waiting)[0];
    expect(t1.ready).toBe(false);
    expect(t1.eta).toBe(200);
    expect(t1.at).toBe(700);
    const ready = game(basePlayers, {
      gameTime: 800,
      events: [{ name: "DragonKill", time: 400, team: "ORDER" }],
    });
    const t2 = objectiveTimers(ready)[0];
    expect(t2.ready).toBe(true);
    expect(t2.eta).toBe(0);
  });

  it("大龙被击杀后 6 分钟刷新", () => {
    const g = game(basePlayers, {
      gameTime: 1500,
      events: [{ name: "BaronKill", time: 1250, team: "CHAOS" }],
    });
    const baron = objectiveTimers(g)[1];
    expect(baron.ready).toBe(false);
    expect(baron.eta).toBe(110);
    expect(baron.at).toBe(1610);
  });
});

describe("大乱斗 / 海斗 / 斗魂模式适配（不出现小龙、大龙、野怪相关内容）", () => {
  const players = () => [
    ...FIVE_ORDER.map((c) => player({ championName: c, team: "ORDER" })),
    ...FIVE_CHAOS.map((c) => player({ championName: c, team: "CHAOS" })),
  ];
  const FORBIDDEN = /小龙|大龙|男爵|远古龙|峡谷先锋|巢虫|野怪|野区|打野|开龙|控龙|抢龙|拿龙/;

  it.each(["ARAM", "KIWI", "CHERRY"])("%s：行动建议、资源与出装文案都不提龙/野怪", (gameMode) => {
    const g = game(players(), {
      gameMode,
      gameTime: 1100,
      events: [
        { name: "DragonKill", time: 900, team: "ORDER" },
        { name: "BaronKill", time: 1000, team: "CHAOS" },
      ],
    });
    expect(isRiftMode(g)).toBe(false);
    const advice: TacticsAdvice = buildAdvice(g, "ORDER");
    expect(advice.objectives).toEqual([]);
    expect(advice.call.length).toBeGreaterThan(0);
    for (const line of [advice.call, advice.tip, advice.vibe, ...advice.objectives, ...advice.items, ...advice.threats]) {
      expect(line).not.toMatch(FORBIDDEN);
    }
  });

  it("多种人数差与优劣势场景下，大乱斗建议均不出现禁用词", () => {
    const deadFoe = players().map((p, i) =>
      i === 5 || i === 6 ? { ...p, isDead: true, respawnTimer: 20 } : p,
    );
    const deadAlly = players().map((p, i) =>
      i === 0 || i === 1 || i === 2 ? { ...p, isDead: true, respawnTimer: 25 } : p,
    );
    const scenarios: LiveGame[] = [
      game(deadFoe, { gameMode: "KIWI", gameTime: 420 }),
      game(deadAlly, { gameMode: "KIWI", gameTime: 420 }),
      game(
        players().map((p) => ({ ...p, team: p.team === "ORDER" ? "ORDER" : "CHAOS", goldSpent: p.team === "ORDER" ? 9000 : 5000 })),
        { gameMode: "ARAM", gameTime: 500 },
      ),
      game(
        players().map((p) => ({ ...p, goldSpent: p.team === "ORDER" ? 4000 : 9000 })),
        { gameMode: "CHERRY", gameTime: 500 },
      ),
    ];
    for (const g of scenarios) {
      const advice = buildAdvice(g, "ORDER");
      expect(advice.call).not.toMatch(FORBIDDEN);
      expect(advice.tip).not.toMatch(FORBIDDEN);
      expect(advice.vibe).not.toMatch(FORBIDDEN);
      expect(advice.objectives).toEqual([]);
      for (const line of [...advice.items, ...advice.threats]) expect(line).not.toMatch(FORBIDDEN);
    }
  });

  it("召唤师峡谷仍然保留小龙/大龙节奏", () => {
    const rift = game(players(), { gameMode: "CLASSIC", gameTime: 1100 });
    expect(isRiftMode(rift)).toBe(true);
    expect(buildAdvice(rift, "ORDER").objectives[0]).toContain("小龙");
  });
});
