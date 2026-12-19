import { describe, expect, it } from "vitest";
import {
  aiSituationKey,
  buildTacticsAiFacts,
  NON_RIFT_FORBIDDEN,
  parseTacticsAiLines,
  tacticsModeLabel,
} from "@/features/prophet/tacticsAi";
import type { LiveGame, LivePlayer, LiveTeam } from "@/features/prophet/liveTactics";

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
    cs: 80,
    goldSpent: 5000,
    items: ["卢登的伙伴"],
    ...over,
  };
}

function makeGame(gameMode: string, over: Partial<LiveGame> = {}): LiveGame {
  const order = ["Garen", "LeeSin", "Ahri", "Jinx", "Thresh"].map((c) =>
    player({ championName: c, team: "ORDER", kills: c === "Ahri" ? 5 : 1, assists: c === "Ahri" ? 4 : 0 }),
  );
  const chaos = ["Darius", "Elise", "Syndra", "Caitlyn", "Leona"].map((c) =>
    player({ championName: c, team: "CHAOS", kills: c === "Syndra" ? 4 : 1, goldSpent: 5200 }),
  );
  return { gameMode, gameTime: 620, activeName: "Ahri", activeGold: 800, players: [...order, ...chaos], events: [], ...over };
}

describe("局内战况 AI：事实拼装与模式适配", () => {
  it("模式名映射", () => {
    expect(tacticsModeLabel({ gameMode: "KIWI" })).toContain("海克斯");
    expect(tacticsModeLabel({ gameMode: "ARAM" })).toContain("大乱斗");
    expect(tacticsModeLabel({ gameMode: "CHERRY" })).toContain("斗魂");
    expect(tacticsModeLabel({ gameMode: "CLASSIC" })).toContain("峡谷");
  });

  it("大乱斗/海斗/斗魂的事实里不出现小龙、大龙、野怪、打野", () => {
    for (const mode of ["ARAM", "KIWI", "CHERRY"]) {
      const g = makeGame(mode, {
        events: [
          { name: "DragonKill", time: 400, team: "ORDER" },
          { name: "BaronKill", time: 500, team: "CHAOS" },
        ],
      });
      const facts = buildTacticsAiFacts(g, "ORDER", { summary: "均势局", call: "抱团推进" });
      expect(facts).toContain(tacticsModeLabel(g));
      for (const word of NON_RIFT_FORBIDDEN) expect(facts).not.toContain(word);
      expect(facts).not.toMatch(/小龙|大龙|野怪|打野/);
    }
  });

  it("召唤师峡谷事实保留小龙、大龙与核心信息", () => {
    const g = makeGame("CLASSIC", {
      events: [
        { name: "DragonKill", time: 400, team: "ORDER" },
        { name: "BaronKill", time: 500, team: "CHAOS" },
      ],
    });
    const facts = buildTacticsAiFacts(g, "ORDER", { summary: "小优局", call: "逼大龙", tip: "别浪别上头" });
    expect(facts).toContain("小龙 1:0");
    expect(facts).toContain("大龙 0:1");
    expect(facts).toContain("玩家本人");
    expect(facts).toContain("对面大腿");
    expect(facts).toContain("别浪别上头");
  });

  it("局势指纹在关键数据变化时变化，平常 1 秒刷新保持不变", () => {
    const a = makeGame("KIWI");
    const b = makeGame("KIWI", { gameTime: 629 });
    expect(aiSituationKey(a, "ORDER")).toBe(aiSituationKey(b, "ORDER"));
    const c = makeGame("KIWI", {
      players: a.players.map((p, i) => (i === 0 ? { ...p, kills: 3 } : p)),
    });
    expect(aiSituationKey(a, "ORDER")).not.toBe(aiSituationKey(c, "ORDER"));
  });
});

describe("局内战况 AI：输出解析", () => {
  it("解析严格 JSON，最多取 3 条并截断过长句子", () => {
    const raw = '{"lines":["先手开团集火对方中单，别让辛德拉轻松消耗后排","下一件补自然之力，站位靠后等对面先交技能","留着闪现别乱交，防对面刺客绕后切你","第四条不需要"]}';
    const lines = parseTacticsAiLines(raw, true);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("先手开团集火对方中单，别让辛德拉轻松消耗后排");
    expect(lines[1]).toBe("下一件补自然之力，站位靠后等对面先交技能");
    expect(lines[2]).toBe("留着闪现别乱交，防对面刺客绕后切你");
    const long = parseTacticsAiLines(`{"lines":["${"一".repeat(40)}"]}`, true);
    expect(Array.from(long[0])).toHaveLength(26);
    expect(long[0].endsWith("…")).toBe(true);
  });

  it("带代码块或纯文本时也能解析", () => {
    const fenced = '```json\n{"lines":["补护甲装再接团","别追残血，先保后排"]}\n```';
    expect(parseTacticsAiLines(fenced, true)).toEqual(["补护甲装再接团", "别追残血，先保后排"]);
    expect(parseTacticsAiLines("1. 推塔压进\n2. 留技能反打", true)).toEqual(["推塔压进", "留技能反打"]);
    expect(parseTacticsAiLines("", true)).toEqual([]);
  });

  it("大乱斗/海斗模式过滤掉提到小龙、大龙、野怪的句子，峡谷模式保留", () => {
    const raw = '{"lines":["拿小龙后逼大龙团","先手开团打对面后排"]}';
    expect(parseTacticsAiLines(raw, false)).toEqual(["先手开团打对面后排"]);
    expect(parseTacticsAiLines(raw, true)).toHaveLength(2);
    const jungle = '{"lines":["打野去抓下路","控龙扩大优势"]}';
    expect(parseTacticsAiLines(jungle, false)).toEqual([]);
  });
});
