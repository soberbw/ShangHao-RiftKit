import { describe, expect, it } from "vitest";
import { championAdviceFor } from "@/data/championAdvice";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";

describe("选人皮肤说明 · 英雄对局建议", () => {
  it("海斗/大乱斗建议不出现对线、补刀、单带等峡谷话术", () => {
    for (const hero of CHAMPIONS_DB) {
      const advice = championAdviceFor(hero, true);
      expect(advice.length).toBeGreaterThan(10);
      expect(advice).not.toMatch(/对线|补刀|补兵|单带|6级R支援/);
    }
  });

  it("崔斯特的海斗建议讲黄牌与团战，不再讲对线", () => {
    const tf = CHAMPIONS_DB.find((c) => c.key === "TwistedFate");
    expect(tf).toBeTruthy();
    const advice = championAdviceFor(tf!, true);
    expect(advice).toContain("黄牌");
    expect(advice).not.toContain("对线");
    // 峡谷模式仍保留原来的对线建议
    expect(championAdviceFor(tf!, false)).toMatch(/对线|6级/);
  });
});
