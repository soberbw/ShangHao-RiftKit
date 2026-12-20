import { describe, expect, it } from "vitest";
import {
  cooldownSecondsFor,
  formatCooldownClock,
  resolveSummonerSpell,
} from "@/features/cooldowns/spellMeta";
import { parseLiveGame } from "@/features/prophet/liveTactics";

describe("敌方召唤师技能计时数据", () => {
  it("识别 rawDisplayName 与中文本地化名称", () => {
    expect(resolveSummonerSpell("GeneratedTip_SummonerSpell_SummonerFlash_DisplayName", "Flash")?.id).toBe(4);
    expect(resolveSummonerSpell("", "闪现")?.id).toBe(4);
    expect(resolveSummonerSpell("SummonerSnowball", "")).toMatchObject({ id: 32, name: "雪球" });
    expect(resolveSummonerSpell("", "雪球")?.id).toBe(32);
    expect(resolveSummonerSpell("SummonerBarrier", "")?.id).toBe(21);
    expect(resolveSummonerSpell("", "引燃")?.id).toBe(14);
    expect(resolveSummonerSpell("", "不存在的技能")).toBeNull();
  });

  it("大乱斗/海斗按召唤师技能急速折算冷却，普通模式用基础值", () => {
    expect(cooldownSecondsFor(300)).toBe(300);
    expect(cooldownSecondsFor(300, "ARAM")).toBe(176);
    expect(cooldownSecondsFor(300, "KIWI")).toBe(176);
    expect(cooldownSecondsFor(40, "KIWI")).toBe(24);
  });

  it("倒计时按 m:ss 显示", () => {
    expect(formatCooldownClock(7)).toBe("0:07");
    expect(formatCooldownClock(65)).toBe("1:05");
    expect(formatCooldownClock(0)).toBe("0:00");
  });

  it("Live Client 的 playerlist 解析出每位玩家两个召唤师技能", () => {
    const raw = {
      gameData: { gameMode: "KIWI", gameTime: 120 },
      activePlayer: { riotIdGameName: "我方A" },
      allPlayers: [
        {
          championName: "Ahri",
          team: "ORDER",
          riotIdGameName: "我方A",
          summonerSpells: {
            summonerSpellOne: { rawDisplayName: "SummonerFlash", displayName: "闪现" },
            summonerSpellTwo: { rawDisplayName: "SummonerSnowball", displayName: "雪球" },
          },
        },
        {
          championName: "Darius",
          team: "CHAOS",
          riotIdGameName: "敌方B",
          summonerSpells: {
            summonerSpellOne: { rawDisplayName: "SummonerFlash", displayName: "闪现" },
            summonerSpellTwo: { rawDisplayName: "SummonerDot", displayName: "引燃" },
          },
        },
      ],
    };
    const live = parseLiveGame(raw);
    expect(live?.players).toHaveLength(2);
    expect(live?.players[0].spells?.map((s) => s.id)).toEqual([4, 32]);
    expect(live?.players[1].spells?.map((s) => s.id)).toEqual([4, 14]);
  });
});
