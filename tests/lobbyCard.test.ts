import { describe, expect, it } from "vitest";
import { lobbyCardBox, lobbySlotAssignments } from "@/features/augments/lobbyCard";

describe("大厅战绩卡几何（按 1920×1080 实机大厅五格卡槽标定）", () => {
  it("1920×1080：正中卡槽落点不变，落在徽章下沿与底座上沿之间", () => {
    const box = lobbyCardBox(1920, 1080);
    expect(box).toEqual({ x: 647, y: 710, w: 300, h: 91 });
    // 卡牌列中心 0.41536W；徽章下沿 ~705、底座上沿 ~806，卡面中心 755.5 居中
    expect(Math.abs(box.x + box.w / 2 - 797.5)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.h / 2 - 755.5)).toBeLessThanOrEqual(1);
  });

  it("五格卡槽等距 300px 排开、纵向对齐", () => {
    const centers = [0, 1, 2, 3, 4].map((slot) => {
      const box = lobbyCardBox(1920, 1080, slot);
      return box.x + box.w / 2;
    });
    centers.forEach((center, i) => {
      expect(Math.abs(center - (797.5 + (i - 2) * 300))).toBeLessThanOrEqual(1);
    });
    for (let slot = 0; slot < 5; slot++) {
      expect(lobbyCardBox(1920, 1080, slot).y).toBe(710);
    }
  });

  it.each([
    [1280, 720],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ])("%i×%i：五个卡槽都留在屏幕内且满足 Rust 校验区域", (width, height) => {
    for (let slot = 0; slot < 5; slot++) {
      const box = lobbyCardBox(width, height, slot);
      // 纵向中心与 0.6995H 对齐（±1px 取整误差）
      expect(Math.abs(box.y + box.h / 2 - height * 0.6995)).toBeLessThanOrEqual(1);
      // 高宽比保持 300:91，不会随窗口比例变形
      expect(box.w / box.h).toBeCloseTo(3.3, 1);
      // Rust accepts("lobby")：W/50..5/6W、0.6H..0.8H、w<=W/5、h<=H/10
      expect(box.x).toBeGreaterThanOrEqual(width / 50);
      expect(box.x + box.w).toBeLessThanOrEqual((width * 5) / 6);
      expect(box.y).toBeGreaterThanOrEqual(height * 0.6);
      expect(box.y + box.h).toBeLessThanOrEqual(height * 0.8);
      expect(box.w).toBeLessThanOrEqual(width / 5);
      expect(box.h).toBeLessThanOrEqual(height / 10);
    }
  });
});

describe("大厅五格卡槽成员分配", () => {
  it("自己固定居中，好友按顺序向两侧排开", () => {
    expect(lobbySlotAssignments(1, 0)).toEqual([2]);
    // 两人房：好友在左、自己在正中（与实机截图一致），与成员数组里谁先谁后无关
    expect(lobbySlotAssignments(2, 1)).toEqual([1, 2]);
    expect(lobbySlotAssignments(2, 0)).toEqual([2, 1]);
    expect(lobbySlotAssignments(3, 1)).toEqual([1, 2, 3]);
    expect(lobbySlotAssignments(4, 0)).toEqual([2, 1, 3, 0]);
    expect(lobbySlotAssignments(5, 4)).toEqual([1, 3, 0, 4, 2]);
    expect(lobbySlotAssignments(5, 2)).toEqual([1, 3, 2, 0, 4]);
  });

  it("没有自己时按人数居中排布；超过 5 人只取前 5 个", () => {
    expect(lobbySlotAssignments(0, -1)).toEqual([]);
    expect(lobbySlotAssignments(2, -1)).toEqual([1, 2]);
    expect(lobbySlotAssignments(3, -1)).toEqual([1, 2, 3]);
    expect(lobbySlotAssignments(5, -1)).toEqual([0, 1, 2, 3, 4]);
    expect(lobbySlotAssignments(7, -1)).toEqual([0, 1, 2, 3, 4]);
  });
});
