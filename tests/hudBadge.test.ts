import { describe, expect, it } from "vitest";
import {
  augmentCardBox,
  benchBox,
  benchCornerBox,
  cardBox,
  skinInfoBox,
  teamBox,
  teamBoxSolo,
} from "@/features/augments/hudBadge";

describe("选人提示的物理像素边界", () => {
  it.each([[1280,720],[1600,900],[1920,1080],[2400,1350],[2560,1440],[3840,2160]])("%i × %i 不压头像或下一楼", (width,height) => {
    for(let floor=1; floor<=5; floor++) {
      const bounds={width,height,draft:true};
      const r=teamBox(bounds,floor);
      expect(r.x).toBeGreaterThan(width*.09);
      expect(r.x+r.w).toBeLessThan(width*.24);
      expect(r.h).toBeLessThanOrEqual(height/20);
      expect(r.y+r.h).toBeLessThan(teamBox(bounds,floor+1).y);
      expect(r.y+floor*0+r.h).toBeLessThan(height*.7);
    }
  });
  it("2400×1350 实机：五楼战绩条按名字行距 0.111H 排布，一楼不再偏低", () => {
    const bounds = { width: 2400, height: 1350, draft: true };
    const ys = [1, 2, 3, 4, 5].map((floor) => teamBox(bounds, floor).y);
    // 一楼起点 0.2135H ≈ 288px（旧版 0.218H=294 偏高），每楼步进约 0.111H≈150px
    expect(ys[0]).toBe(288);
    for (let i = 1; i < ys.length; i++) {
      expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(148);
      expect(ys[i] - ys[i - 1]).toBeLessThanOrEqual(151);
    }
    for (let i = 0; i < ys.length; i++) {
      const r = teamBox(bounds, i + 1);
      // 战绩条高度 46px，底边仍在下一楼名字行之前，不压名字
      expect(ys[i]).toBeLessThanOrEqual(288 + i * 150 + 1);
      expect(r.h).toBe(46);
    }
  });
  it.each([[1280,720],[1920,1080],[2400,1350],[3840,2160]])("单人自定义 %i × %i 战绩条夹在名字下方与金线之间、不挡头像/名字/底线", (width,height) => {
    const r=teamBoxSolo({width,height});
    // 头像右缘≈0.080W、名字左缘≈0.084W：左缘对齐名字，让开头像
    expect(r.x).toBeGreaterThan(width*.081);
    expect(r.x).toBeLessThan(width*.095);
    // 玩家名底≈0.4275H、下方金线≈0.465H：整条必须落在两者之间
    expect(r.y).toBeGreaterThan(height*.428);
    expect(r.y+r.h).toBeLessThan(height*.465);
    expect(r.x+r.w).toBeLessThanOrEqual(width*.26);
    expect(r.h).toBeLessThanOrEqual(height/20);
    expect(r.y+r.h).toBeLessThanOrEqual(height*.5);
  });
  it.each([720,1080,1440,2160])("局内 %i 徽章按固定槽位对齐卡牌，三选一/四选一都居中不重叠",height=>{
    const width=Math.round(height*16/9);
    const three=[.26,.5,.74].map((centerX)=>({centerX,centerY:.7}));
    const a=three.map((_,i)=>cardBox({width,height,draft:false},three,i));
    expect(new Set(a.map(r=>r.y)).size).toBe(1);
    expect(a[0].x+a[0].w/2).toBeCloseTo(width/2-0.345*height,0);
    expect(a[1].x+a[1].w/2).toBeCloseTo(width/2,0);
    expect(a[2].x+a[2].w/2).toBeCloseTo(width/2+0.345*height,0);
    for(let i=0;i<2;i++) expect(a[i].x+a[i].w).toBeLessThan(a[i+1].x);
    // 四选一模式：四张卡间距更宽，徽章落在对应四个槽位
    const four=[.12,.37,.63,.88].map((centerX)=>({centerX,centerY:.7}));
    const b=four.map((_,i)=>cardBox({width,height,draft:false},four,i));
    expect(b[0].x+b[0].w/2).toBeCloseTo(width/2-1.5*0.324*height,0);
    expect(b[3].x+b[3].w/2).toBeCloseTo(width/2+1.5*0.324*height,0);
    for(let i=0;i<3;i++) expect(b[i].x+b[i].w).toBeLessThan(b[i+1].x);
  });
  it.each([720,1080,1440,2160])("两张牌 %i 各落一个徽章在两张牌正下方，不再挤到中间只剩一个",height=>{
    const width=Math.round(height*16/9);
    // 两张牌以屏幕中心对称、中心距 0.304H；换算成 OCR 的 centerX（0..1 相对 72% 取景框）
    const offset=0.5*0.304*height;
    const centerX=(x:number)=>(x/width-0.14)/0.72;
    const two=[{centerX:centerX(width/2-offset),centerY:.5},{centerX:centerX(width/2+offset),centerY:.5}];
    const rows=two.map((_,i)=>cardBox({width,height,draft:true},two,i));
    expect(rows[0].x+rows[0].w/2).toBeCloseTo(width/2-offset,0);
    expect(rows[1].x+rows[1].w/2).toBeCloseTo(width/2+offset,0);
    expect(rows[0].x+rows[0].w).toBeLessThan(rows[1].x);
    const leftAndCenter=[{centerX:centerX(width/2-0.345*height),centerY:.5},{centerX:centerX(width/2),centerY:.5}];
    const mid=leftAndCenter.map((_,i)=>cardBox({width,height,draft:false},leftAndCenter,i));
    expect(mid[0].x+mid[0].w/2).toBeCloseTo(width/2-0.345*height,0);
    expect(mid[1].x+mid[1].w/2).toBeCloseTo(width/2,0);
    expect(mid[0].x+mid[0].w).toBeLessThan(mid[1].x);
  });
  it("强化卡标签各自独立",()=>{
    const cards=[.2,.5,.8].map(centerX=>({centerX,centerY:.5}));
    const labels=cards.map((_,i)=>cardBox({width:1920,height:1080,draft:false},cards,i));
    expect(labels[0].x+labels[0].w).toBeLessThan(labels[1].x);
    expect(labels[1].x+labels[1].w).toBeLessThan(labels[2].x);
    expect(labels[1].x+labels[1].w/2).toBeCloseTo(960,0);
  });
  it.each([720,1080,1440,2160])("备战席 %i 档位角标贴头像左上角、与实机槽位对齐且互不重叠", height=>{
    const width=Math.round(height*16/9);
    // 2400×1350 客户端窗口实测：首格左 0.2705W、槽宽 92/1350H、间距 107/1350H、顶 23/1350H、槽高 90/1350H
    const slotW=height*92/1350;
    const pitch=height*107/1350;
    const left=width*0.2705;
    const top=height*23/1350;
    const slotH=height*90/1350;
    const boxes=Array.from({length:10},(_,i)=>benchCornerBox({width,height,draft:true},i));
    for(let i=0;i<boxes.length;i++){
      const b=boxes[i];
      expect(b.x).toBeGreaterThanOrEqual(left+i*pitch);
      expect(b.x+b.w).toBeLessThanOrEqual(left+i*pitch+slotW+1);
      expect(b.y).toBeGreaterThanOrEqual(top);
      expect(b.y+b.h).toBeLessThanOrEqual(top+slotH);
      expect(b.w).toBeLessThanOrEqual(height/20);
      expect(b.h).toBeLessThanOrEqual(height/20);
      if(i<9) expect(b.x+b.w).toBeLessThan(boxes[i+1].x);
    }
  });
  it.each([720,1080,1440,2160])("备战席 %i 胜率在槽位正下方、与槽同宽、不越出上沿安全带", height=>{
    const width=Math.round(height*16/9);
    const slotW=height*92/1350;
    const pitch=height*107/1350;
    const left=width*0.2705;
    const top=height*23/1350;
    const slotH=height*90/1350;
    const boxes=Array.from({length:10},(_,i)=>benchBox({width,height,draft:true},i));
    for(let i=0;i<10;i++){
      const b=boxes[i];
      expect(b.x).toBeGreaterThanOrEqual(left+i*pitch-1.5);
      expect(b.x+b.w).toBeLessThanOrEqual(left+i*pitch+slotW+1.5);
      expect(b.y).toBeGreaterThan(top+slotH);
      expect(b.y+b.h).toBeLessThanOrEqual(height*0.18);
      expect(b.h).toBeLessThanOrEqual(height/20);
      if(i<9) expect(boxes[i].x+boxes[i].w).toBeLessThan(boxes[i+1].x);
    }
    expect(Math.abs(boxes[0].x-left)).toBeLessThanOrEqual(1.5);
  });
  it.each([720,1080,1440,2160])("选人三选一 %i 徽章收在卡片正下方、不超出卡距", height=>{
    const width=Math.round(height*16/9);
    const cards=[.2,.5,.8].map(centerX=>({centerX,centerY:.5}));
    // 相邻卡中心距（与 cardBox 内 space 的口径一致：宽度先乘 .72 再乘归一化间距）
    const gap=width*.72*(cards[1].centerX-cards[0].centerX);
    const rows=cards.map((_,i)=>cardBox({width,height,draft:true},cards,i));
    for(const r of rows){
      expect(r.w).toBeLessThanOrEqual(Math.floor(gap*0.85));
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x+r.w).toBeLessThanOrEqual(width);
    }
    expect(rows[0].x+rows[0].w).toBeLessThan(rows[1].x);
    expect(rows[1].x+rows[1].w).toBeLessThan(rows[2].x);
    // 收窄后仍然以对应卡片中心为中心
    expect(rows[1].x+rows[1].w/2).toBeCloseTo(width*(.14+.5*.72),0);
  });


});

describe("选人三选一徽章固定槽位对齐", () => {
  it("OCR 文字中心偏移/长短不同时，徽章仍居中在每张卡牌正下方", () => {
    const width = 2400, height = 1350;
    // 实测牌面：三张卡中心在 width/2 ± 0.304H；OCR 中心常向中间偏（这里故意造偏差）
    const drifted = [
      { centerX: 0.306, centerY: 0.5 },
      { centerX: 0.513, centerY: 0.5 },
      { centerX: 0.670, centerY: 0.5 },
    ];
    const rows = drifted.map((_, i) => cardBox({ width, height, draft: true }, drifted, i));
    const expected = [width / 2 - 0.304 * height, width / 2, width / 2 + 0.304 * height];
    rows.forEach((r, i) => {
      expect(r.x + r.w / 2).toBeCloseTo(expected[i], 0);
    });
    // 相邻徽章互不重叠
    expect(rows[0].x + rows[0].w).toBeLessThan(rows[1].x);
    expect(rows[1].x + rows[1].w).toBeLessThan(rows[2].x);
  });
});

describe("局内强化三选一（对局画面）徽章槽位", () => {
  it("三张大卡按 0.345H 间距居中，两侧徽章落在各自卡牌正中而非向中间挤", () => {
    const width = 3840, height = 2160;
    const cards = [{ centerX: 0.25, centerY: 0.5 }, { centerX: 0.5, centerY: 0.5 }, { centerX: 0.75, centerY: 0.5 }];
    const rows = cards.map((_, i) => cardBox({ width, height, draft: false }, cards, i));
    rows.forEach((r, i) => {
      expect(r.x + r.w / 2).toBeCloseTo(width / 2 + (i - 1) * 0.345 * height, 0);
    });
    expect(rows[0].x + rows[0].w).toBeLessThan(rows[1].x);
    expect(rows[1].x + rows[1].w).toBeLessThan(rows[2].x);
  });

  it("徽章比旧版略往下移、框体略加高，与上方插画和下方标题的留白更均衡", () => {
    for (const [width, height] of [[1920, 1080], [2560, 1440], [3840, 2160]] as const) {
      const cards = [{ centerX: 0.25, centerY: 0.5 }, { centerX: 0.5, centerY: 0.5 }, { centerX: 0.75, centerY: 0.5 }];
      const row = cardBox({ width, height, draft: false }, cards, 0);
      const titleCenter = height * (0.31 + 0.5 * 0.36);
      // 标题上方 0.050H（旧版 0.058H，整体下移 0.008H）
      expect(row.y).toBe(Math.round(titleCenter - height * 0.050));
      // 高度 0.036H（旧版 0.032H，封顶 72），上下内边距更宽松
      expect(row.h).toBe(Math.min(72, Math.round(height * 0.036)));
      // 底边与标题中心仍保留间距，不压标题文字
      expect(titleCenter - (row.y + row.h)).toBeGreaterThan(height * 0.011);
      expect(row.y).toBeGreaterThan(height * 0.4);
    }
  });
});

describe("局内海克斯三选一：只保留卡内评级块（不再有卡上说明框）", () => {
  const resolutions: Array<[number, number]> = [
    [1280, 720],
    [1600, 900],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ];

  it.each(resolutions)("%i × %i 三张卡：信息块落在卡片中轴下方，全部通过 hud.rs 安全带", (width, height) => {
    const cards = [
      { centerX: 0.2, centerY: 0.5 },
      { centerX: 0.5, centerY: 0.5 },
      { centerX: 0.8, centerY: 0.5 },
    ];
    const boxes = cards.map((_, i) => augmentCardBox({ width, height, draft: false }, cards, i)!);
    expect(boxes.every(Boolean)).toBe(true);
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      // 卡宽不超过屏宽 1/3、层高不超过屏高 1/5
      const part = b.info;
      expect(part.w).toBeLessThanOrEqual(width / 3);
      expect(part.h).toBeLessThanOrEqual(height / 5);
      expect(part.y).toBeGreaterThanOrEqual(Math.ceil(height / 12));
      expect(part.y + part.h).toBeLessThanOrEqual((height * 92) / 100);
      expect(part.x).toBeGreaterThanOrEqual(width / 12);
      expect(part.x + part.w).toBeLessThanOrEqual((width * 11) / 12);
      // 不再生成卡上说明框
      expect("tip" in b).toBe(false);
      if (i > 0) expect(boxes[i - 1].info.x + boxes[i - 1].info.w).toBeLessThan(b.info.x);
    }
  });

  it("四选一按四个槽位排列，互不重叠且全部落在合法范围", () => {
    const width = 2560;
    const height = 1440;
    const cards = [0.12, 0.37, 0.63, 0.88].map((centerX) => ({ centerX, centerY: 0.5 }));
    const boxes = cards.map((_, i) => augmentCardBox({ width, height, draft: false }, cards, i)!);
    for (let i = 0; i < boxes.length; i++) {
      expect(boxes[i].info.x).toBeGreaterThanOrEqual(width / 12);
      expect(boxes[i].info.x + boxes[i].info.w).toBeLessThanOrEqual((width * 11) / 12);
      if (i > 0) expect(boxes[i - 1].info.x + boxes[i - 1].info.w).toBeLessThan(boxes[i].info.x);
    }
  });

  it("识别中心偏上时 Info 仍落在安全带内，第四张返回 null", () => {
    const width = 1920;
    const height = 1080;
    const cards = [
      { centerX: 0.25, centerY: 0.05 },
      { centerX: 0.5, centerY: 0.05 },
      { centerX: 0.75, centerY: 0.05 },
    ];
    for (let i = 0; i < cards.length; i++) {
      const b = augmentCardBox({ width, height, draft: false }, cards, i)!;
      expect(b.info.y).toBeGreaterThanOrEqual(Math.ceil(height / 12));
      expect(b.info.y + b.info.h).toBeLessThanOrEqual((height * 92) / 100);
    }
    expect(augmentCardBox({ width, height, draft: false }, cards, 3)).toBeNull();
  });

  it("三张卡 OCR 识别中心靠太近时，仍强制一对一分槽、绝不叠在一起", () => {
    const cards = [
      { centerX: 0.41, centerY: 0.2 },
      { centerX: 0.49, centerY: 0.2 },
      { centerX: 0.56, centerY: 0.2 },
    ];
    const xs = cards.map((_, i) => augmentCardBox({ width: 1920, height: 1080, draft: false }, cards, i)!.info.x);
    expect(new Set(xs).size).toBe(3);
    expect(xs[0]).toBeLessThan(xs[1]);
    expect(xs[1]).toBeLessThan(xs[2]);
  });
});

describe("选人皮肤展示区英雄说明浮层", () => {
  it.each([[1280, 720], [1600, 900], [1920, 1080], [2560, 1440], [3840, 2160]] as const)(
    "%i × %i 居中且不越出 hud.rs 的皮肤区安全带",
    (width, height) => {
      const box = skinInfoBox({ width, height });
      expect(Math.abs(box.x * 2 + box.w - width)).toBeLessThanOrEqual(1);
      expect(box.y).toBeGreaterThanOrEqual(height / 3);
      expect(box.y + box.h).toBeLessThanOrEqual((height * 4) / 5);
      expect(box.x).toBeGreaterThanOrEqual(width / 6);
      expect(box.x + box.w).toBeLessThanOrEqual((width * 5) / 6);
      expect(box.w).toBeLessThanOrEqual(width / 2);
      expect(box.h).toBeLessThanOrEqual(height / 5);
      expect(box.h).toBeGreaterThanOrEqual(96);
      expect(box.w).toBeGreaterThanOrEqual(360);
    },
  );
});
