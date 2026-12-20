import { describe, expect, it } from "vitest";
import { noteSlot, rankBadgeParts, rankTagBox, tabDetailRect, tabGeometry, tabNoteParts, tabRankFor, tabSidesFor, tierTagBox } from "@/features/augments/tabNotes";

describe("Tab 文字注释几何（按实机对局截图重新校准）", () => {
  it("3840×2160：计分板水平居中，面板宽度/行位与实机比例一致", () => {
    const geo = tabGeometry(3840, 2160);
    expect(geo.panelW).toBe(2516);
    expect(geo.panelLeft).toBe(662);
    expect(geo.panelRight).toBe(3178);
    expect(geo.panelTop).toBe(475);
    expect(geo.panelBottom).toBe(1404);
    expect(geo.rows).toEqual([690, 842, 994, 1146, 1299]);
    // 行距（名字线间距）≈ 0.0705H，明显大于旧标定的 0.058H，最后一行不会再跌到上一行 KDA 上
    expect(geo.rows[4] - geo.rows[0]).toBe(609);
    const detail = tabDetailRect(3840, 2160);
    // 比计分板略窄（0.965H）且水平居中，高度收到 0.21H，避开底部英雄/技能栏
    expect(detail.w).toBe(2084);
    expect(detail.x).toBe(878);
    expect(detail.x + detail.w / 2).toBeCloseTo(1920, 0);
    expect(detail.y).toBe(geo.panelBottom - 2);
    expect(detail.h).toBe(454);
  });

  it.each([
    [1280, 720],
    [1920, 1080],
    [2560, 1440],
    [2560, 1600],
    [3840, 2160],
  ])("%i×%i：行对齐、左右留白足够、长框不超出屏幕", (width, height) => {
    const geo = tabGeometry(width, height);
    expect(geo.rows).toHaveLength(5);
    for (let i = 0; i < 5; i++) {
      // Rust accepts("tab") 的安全带：y ∈ [H/6, 5H/6]
      expect(geo.rows[i]).toBeGreaterThan(height / 6);
      expect(geo.rows[i]).toBeLessThan((height * 5) / 6);
      if (i > 0) expect(geo.rows[i] - geo.rows[i - 1]).toBeGreaterThan(0);
    }
    expect(geo.panelLeft).toBeGreaterThan(40);
    expect(width - geo.panelRight).toBeGreaterThan(40);
    const detail = tabDetailRect(width, height);
    expect(detail.y + detail.h).toBeLessThanOrEqual(height);
    expect(detail.x + detail.w).toBeLessThanOrEqual(width);
  });
});

describe("Tab 名字线简述：只写胜率与 KD", () => {
  it("有选人战绩：胜率 + KD，不再带「我」和档位、近 N 场", () => {
    const parts = tabNoteParts({ tier: "纯大腿", winRate: 58.4, kd: 10.82 }, undefined);
    const text = parts.map((p) => p.text).join("");
    expect(text).toBe("胜率 58% · KD 10.8");
    expect(parts.find((p) => p.text === "58%")?.color).toBe("aqua");
    const low = tabNoteParts({ tier: "下等马", winRate: 41.2, kd: 2.6 }, undefined).map((p) => p.text).join("");
    expect(low).toBe("胜率 41% · KD 2.6");
    expect(tabNoteParts({ tier: "下等马", winRate: 41.2, kd: 2.6 }, undefined).find((p) => p.text === "41%")?.color).toBe("danger");
  });

  it("KD 封顶 99+；没有选人战绩时退回海斗英雄胜率；完全没有数据时给出提示而不是空白", () => {
    expect(tabNoteParts({ tier: "通天代", winRate: 66.6, kd: 128.4 }, undefined).map((p) => p.text).join("")).toBe("胜率 67% · KD 99+");
    const hero = tabNoteParts(null, 52.4).map((p) => p.text).join("");
    expect(hero).toBe("英雄胜率 52%");
    const none = tabNoteParts(null, undefined).map((p) => p.text).join("");
    expect(none).toBe("暂无战绩");
  });
});

describe("计分板行外简述的左右侧", () => {
  it("默认镜像布局（MirroredScoreboard=1）：己方在左、敌方在右，蓝红方都一样", () => {
    // 实机：本机 game.cfg MirroredScoreboard=1，游戏里自己（ORDER）就在左边
    expect(tabSidesFor("ORDER", true)).toEqual({ allySide: "left", enemySide: "right" });
    expect(tabSidesFor("CHAOS", true)).toEqual({ allySide: "left", enemySide: "right" });
  });

  it("关闭镜像布局（=0）：按固定蓝左红右排", () => {
    expect(tabSidesFor("ORDER", false)).toEqual({ allySide: "left", enemySide: "right" });
    expect(tabSidesFor("CHAOS", false)).toEqual({ allySide: "right", enemySide: "left" });
  });
});

describe("计分板名字线简述：落在 ID 与英雄头像之间的固定留白带", () => {
  const bounds = { width: 3840, height: 2160 };

  it("左侧面板：从名字右对齐锚点（0.226 面板宽）再向内让 0.03 面板宽起向右排，止于头像之前，对齐名字线", () => {
    const slot = noteSlot(bounds, "left", 0)!;
    const geo = tabGeometry(bounds.width, bounds.height);
    // 左列名字右对齐到 0.226×面板宽，简述再向内让 0.03×面板宽（避开名字/召唤师 ID），间距 = 字体 34 的 0.45 倍（15）
    expect(slot.x).toBe(Math.round(geo.panelLeft + geo.panelW * (0.226 + 0.03) + 15));
    expect(slot.align).toBe("left");
    // 终点在面板外侧边 0.395×面板宽处，给头像（≈0.421）留出余量
    expect(slot.x + slot.w).toBe(Math.round(geo.panelLeft + geo.panelW * 0.395));
    expect(slot.w).toBeGreaterThanOrEqual(330);
    // 与名字同一条名字线（行中心上方 0.277×行高）
    expect(slot.y).toBe(Math.round(690 - 152.28 * 0.277 - slot.h / 2));
    expect(slot.h).toBe(Math.round(152.28 * 0.4));
  });

  it("右侧面板：贴名字左对齐锚点（0.304 面板宽）再向内让 0.03 面板宽向左排，文字右对齐", () => {
    const left = noteSlot(bounds, "left", 2)!;
    const right = noteSlot(bounds, "right", 2)!;
    const geo = tabGeometry(bounds.width, bounds.height);
    expect(right.align).toBe("right");
    expect(right.x + right.w).toBe(Math.round(geo.panelRight - geo.panelW * (0.304 + 0.03) - 15));
    expect(right.x).toBe(Math.round(geo.panelRight - geo.panelW * 0.415));
    expect(right.y).toBe(left.y);
    expect(right.w).toBeGreaterThanOrEqual(180);
    expect(right.x).toBeGreaterThan(bounds.width / 2);
    expect(right.x + right.w).toBeLessThan(bounds.width);
  });

  it.each([
    [1280, 720],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ])("%i×%i：简述始终留在本列面板内、不越过中线也不压到头像", (width, height) => {
    const b = { width, height };
    const geo = tabGeometry(width, height);
    const mid = width / 2;
    for (let row = 0; row < 5; row++) {
      const left = noteSlot(b, "left", row)!;
      const right = noteSlot(b, "right", row)!;
      expect(left.x).toBeGreaterThan(geo.panelLeft);
      expect(left.x + left.w).toBeLessThanOrEqual(Math.round(geo.panelLeft + geo.panelW * 0.395));
      expect(left.x + left.w).toBeLessThan(mid);
      expect(left.w).toBeGreaterThan(70);
      expect(right.x).toBeGreaterThanOrEqual(Math.round(geo.panelRight - geo.panelW * 0.415));
      expect(right.x).toBeGreaterThan(mid);
      expect(right.w).toBeGreaterThan(50);
      for (const s of [left, right]) {
        expect(s.y).toBeGreaterThan(height / 6);
        expect(s.y + s.h).toBeLessThan((height * 5) / 6);
      }
    }
  });
});

describe("Tab 计分板段位：按队列取单双 / 灵活，其它模式取最高", () => {
  const ranks = {
    rankSolo: "EMERALD IV",
    rankFlex: "PLATINUM II",
    rankTier: "EMERALD IV",
    rankQueried: true,
  };

  it("单双排（420）显示单双段位，灵活组排（440）显示灵活段位", () => {
    expect(tabRankFor(ranks, 420)).toBe("翡翠 IV");
    expect(tabRankFor(ranks, 440)).toBe("铂金 II");
  });

  it("其它模式默认展示最高的段位（先比大段，再比小段；大师以上不分小段）", () => {
    expect(tabRankFor(ranks, 400)).toBe("翡翠 IV");
    expect(tabRankFor({ ...ranks, rankSolo: "GOLD I", rankFlex: "PLATINUM II" }, 2400)).toBe("铂金 II");
    expect(tabRankFor({ rankSolo: "DIAMOND III", rankFlex: "DIAMOND II", rankQueried: true }, 0)).toBe("钻石 II");
    expect(tabRankFor({ rankSolo: "DIAMOND I", rankFlex: "MASTER", rankQueried: true }, 490)).toBe("大师");
  });

  it("该队列未定级显示未定级；未查询 / 隐藏不占位；老缓存退回 rankTier", () => {
    expect(tabRankFor({ rankSolo: null, rankFlex: "DIAMOND II", rankTier: "DIAMOND II", rankQueried: true }, 420)).toBe("未定级");
    expect(tabRankFor({ rankSolo: null, rankFlex: null, rankTier: "未定级", rankQueried: true }, 400)).toBe("未定级");
    expect(tabRankFor({ rankSolo: null, rankFlex: null, rankTier: "未查询", rankQueried: false }, 420)).toBeNull();
    expect(tabRankFor({ rankSolo: null, rankFlex: null, rankTier: "隐藏", rankQueried: false }, 420)).toBeNull();
    expect(tabRankFor({ rankTier: "GOLD II" }, 440)).toBe("黄金 II");
  });
});

describe("计分板行首段位徽章：紧跟称号胶囊内侧，敌方镜像", () => {
  const bounds = { width: 3840, height: 2160 };

  it("段位文字拆成徽章图像 + 小段罗马数字；未定级退回文字", () => {
    expect(rankBadgeParts("翡翠 IV")).toEqual({
      unranked: false,
      tier: "翡翠",
      division: "IV",
      crestUrl: "/lol-assets/ranks/emerald.svg",
    });
    expect(rankBadgeParts("铂金 II")).toMatchObject({ tier: "铂金", division: "II", crestUrl: "/lol-assets/ranks/platinum.svg" });
    expect(rankBadgeParts("大师")).toMatchObject({ tier: "大师", division: "", crestUrl: "/lol-assets/ranks/master.svg" });
    expect(rankBadgeParts("王者")).toMatchObject({ division: "", crestUrl: "/lol-assets/ranks/challenger.svg" });
    const unranked = rankBadgeParts("未定级");
    expect(unranked.unranked).toBe(true);
    expect(unranked.crestUrl).toBeNull();
  });

  it("左侧面板：有胶囊时排在胶囊右侧，无胶囊时贴外侧边", () => {
    const geo = tabGeometry(bounds.width, bounds.height);
    const withPill = rankTagBox(bounds, "left", 0, 112, 112, 84)!;
    expect(withPill.x).toBe(Math.round(geo.panelLeft + geo.panelW * 0.012 + 112 + 12));
    expect(withPill.w).toBe(84);
    expect(withPill.h).toBe(51);
    expect(withPill.y).toBe(Math.round(690 - 152.28 * 0.277 - 25.5));
    const withoutPill = rankTagBox(bounds, "left", 0, 112, 0, 84)!;
    expect(withoutPill.x).toBe(Math.round(geo.panelLeft + geo.panelW * 0.012));
  });

  it("右侧面板镜像：段位徽章在胶囊左侧，位置关于屏幕中线对称", () => {
    const left = rankTagBox(bounds, "left", 2, 112, 112, 84)!;
    const right = rankTagBox(bounds, "right", 2, 112, 112, 84)!;
    expect(right.x + right.w).toBeCloseTo(bounds.width - left.x, -1);
    expect(right.x).toBeGreaterThan(bounds.width / 2);
    expect(right.y).toBe(left.y);
  });

  it("会压到玩家 ID 时宁可不显示", () => {
    expect(rankTagBox(bounds, "left", 0, 768, 112, 84)).toBeNull();
  });
});

describe("计分板行首称号：固定在面板外侧留白，敌方镜像", () => {
  const bounds = { width: 3840, height: 2160 };

  it("左侧面板：称号贴面板左缘的名字线，落在第一行安全位置", () => {
    const box = tierTagBox(bounds, "left", 0, 112, 84)!;
    const geo = tabGeometry(bounds.width, bounds.height);
    // 距面板左缘固定留白 0.012×面板宽
    expect(box.x).toBe(Math.round(geo.panelLeft + geo.panelW * 0.012));
    expect(box.w).toBe(84 + 34);
    expect(box.h).toBe(51);
    // 第一行中心 690，名字线在行中心上方 0.277×行高（152.28）
    expect(box.y).toBe(Math.round(690 - 152.28 * 0.277 - 25.5));
    // 远离屏幕边缘，满足 Rust accepts("tab") 的中段安全带
    expect(box.y).toBeGreaterThan(2160 / 6);
    expect(box.y + box.h).toBeLessThan((2160 * 5) / 6);
  });

  it("左右两侧互为镜像：右半面板称号贴右缘，位置关于屏幕中线对称", () => {
    const left = tierTagBox(bounds, "left", 2, 112, 84)!;
    const right = tierTagBox(bounds, "right", 2, 112, 84)!;
    const center = bounds.width / 2;
    // 左侧 [x, x+w] 关于屏幕中线镜像 ≈ 右侧 [x', x'+w]
    expect(right.x + right.w).toBeCloseTo(2 * center - left.x, -1);
    expect(right.x).toBeGreaterThan(center);
    expect(right.y).toBe(left.y);
    expect(right.w).toBe(left.w);
  });

  it("超长 ID 时称号往内收，不会压到 ID、不跨过中线；各分辨率都留在屏幕内", () => {
    for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1440], [3840, 2160]] as const) {
      const b = { width: w, height: h };
      const g = tabGeometry(w, h);
      const mid = w / 2;
      const left = tierTagBox(b, "left", 4, w * 0.2, h * 0.05)!;
      const right = tierTagBox(b, "right", 4, w * 0.2, h * 0.05)!;
      expect(left.x + left.w).toBeLessThanOrEqual(mid);
      expect(right.x).toBeGreaterThanOrEqual(mid);
      expect(right.x + right.w).toBeLessThanOrEqual(g.panelRight);
      expect(left.x).toBeGreaterThanOrEqual(g.panelLeft);
      expect(left.y).toBeGreaterThanOrEqual(0);
      expect(left.y + left.h).toBeLessThanOrEqual(h);
    }
  });
});
