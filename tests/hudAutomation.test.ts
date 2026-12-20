import { describe, expect, it } from "vitest";
import { HAIDOU_AUGMENT_STATS } from "@/data/generatedHaidou";
import { cardLabels } from "@/features/augments/augmentOcrMatch";
import { automationRules, DEFAULT_ACCOUNT_CONFIG, normalizeAccount } from "@/stores/slices/automationSlice";
import { useAppStore } from "@/stores/appStore";

describe("对局提示和自动选禁", () => {
  const names = Object.keys(HAIDOU_AUGMENT_STATS).slice(0, 4);
  const line = (i: number, centerX: number, centerY = 0.45) => ({ text: names[i], centerX, centerY });
  const capture = (...lines: ReturnType<typeof line>[]) => ({ lines, available: true, text: "", width: 1280, height: 360, message: "" });

  it("按实际横坐标排列，中间重抽不影响左右", () => {
    for (const middle of [1, 3]) {
      const hits = cardLabels(capture(line(2, .83), line(0, .17), line(middle, .5), line(3, .1, .9)));
      expect(hits.map((h) => h.name)).toEqual([names[0], names[middle], names[2]]);
    }
  });
  it("单个、重复和错行文字不亮起，部分识别不移动卡位", () => {
    expect(cardLabels(capture(line(0, .2)))).toEqual([]);
    expect(cardLabels(capture(line(1,.2),line(1,.7)))).toEqual([]);
    expect(cardLabels(capture(line(1,.2),line(2,.7,.8)))).toEqual([]);
    expect(cardLabels(capture(line(2,.85),line(1,.15))).map((m) => m.centerX)).toEqual([.15,.85]);
    expect(cardLabels(capture())).toEqual([]);
  });
  it("旧单选字段不被默认列表覆盖，新列表去重且不追加旧值", () => {
    const cfg = { ...DEFAULT_ACCOUNT_CONFIG.prophetConfig, autoPickChampionId: 33, autoBanChampionId: 32,
      autoPickPriorityIds: [], autoBanPriorityIds: [111,111,0,82] };
    const rules = automationRules(normalizeAccount({prophetConfig:cfg}).prophetConfig);
    expect(rules.pickCandidates).toEqual([33]);
    expect(rules.banCandidates).toEqual([111,82]);
  });
  it("拒绝上局和延迟到达的阵容", () => {
    const prev = useAppStore.getState();
    try {
      prev.setClientStatus({ ...prev.clientStatus, phase: "champ-select", lobbySessionId: "game-2" });
      prev.applyLobbySlotsEvent({ sessionId: "game-2", version: 8, slots: [] });
      prev.applyLobbySlotsEvent({ sessionId: null, version: 7, slots: [] });
      expect(useAppStore.getState().slotsSessionId).toBe("game-2");
      prev.applyLobbySlotsEvent({ sessionId: "game-1", version: 9, slots: [{} as never] });
      expect(useAppStore.getState().slotsVersion).toBe(8);
    } finally { useAppStore.setState(prev); }
  });

  it("同一场次的渐进阵容只合并不缩小，换场次才整表替换", () => {
    const prev = useAppStore.getState();
    try {
      const slot = (slotId: string, floorIndex: number, championId: number) =>
        ({ slotId, floorIndex, championId, team: "blue", matches: [] }) as never;
      const base = Math.max(prev.slotsVersion, 100);
      prev.setClientStatus({ ...prev.clientStatus, phase: "champ-select", lobbySessionId: "game-3" });
      prev.applyLobbySlotsEvent({
        sessionId: "game-3",
        version: base + 1,
        slots: [slot("b1", 1, 1), slot("b2", 2, 2), slot("b3", 3, 3)],
      });
      // 下一轮侦查最先只回来 1 个席位：另外 2 个不能消失
      prev.applyLobbySlotsEvent({ sessionId: "game-3", version: base + 2, slots: [slot("b1", 1, 99)] });
      let slots = useAppStore.getState().liveLobbySlots;
      expect(slots.map((s) => s.slotId)).toEqual(["b1", "b2", "b3"]);
      expect(slots[0].championId).toBe(99);
      // 新席位追加在末尾
      prev.applyLobbySlotsEvent({ sessionId: "game-3", version: base + 3, slots: [slot("b4", 4, 4)] });
      slots = useAppStore.getState().liveLobbySlots;
      expect(slots.map((s) => s.slotId)).toEqual(["b1", "b2", "b3", "b4"]);
      // 换局后整表替换，不混入上一场的人
      prev.setClientStatus({ ...prev.clientStatus, lobbySessionId: "game-4" });
      prev.applyLobbySlotsEvent({ sessionId: "game-4", version: base + 4, slots: [slot("b1", 1, 7)] });
      expect(useAppStore.getState().liveLobbySlots.map((s) => s.slotId)).toEqual(["b1"]);
    } finally { useAppStore.setState(prev); }
  });
});
