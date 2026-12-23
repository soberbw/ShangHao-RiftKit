import { INLINE_AUGMENT_ICONS } from "@/data/augmentIconInline";
import { INLINE_RUNE_ICONS } from "@/data/runeIconInline";

type Bounds = { width:number; height:number; draft:boolean };
type Anchor = { centerX:number; centerY:number };
type Spec = {x:number; y:number; w:number; h:number; first:string; color:string};

// 物理像素布局，避开头像、换位按钮、召唤师技能和下一行的分割线。
// 单行战绩条：近 N 场胜率 / 近 5 场红绿点 / KDA，字号跟游戏内文字比例走（1350p 约 46px 高、20px 大字）。
// 纵坐标按 2400×1350 实机标定：客户端每楼名字行距约 0.111H（之前用 0.108H，越往下越贴近名字，
// 一楼反而明显偏低），起点从 0.218H 上提到 0.2135H，五楼战绩条统一落在名字下方约 6px 处，不挡名字。
export function teamBox({width,height}:Bounds, floor:number) {
  return {x:Math.round(width*.1),y:Math.round(height*(.2135+(floor-1)*.111)),
    w:Math.min(460,Math.round(width*.137)),h:Math.min(64,Math.round(height*.034))};
}

/**
 * 徽章相对「卡中心距」的收窄比例。
 *
 * space 量的是相邻两张卡「中心到中心」的距离（含卡间缝隙），直接拿它当徽章宽度
 * 会让徽章比卡片本体还宽、左右探出卡框。收窄到 0.82 后徽章落在卡片正下方边框内，
 * 相邻徽章之间也留出呼吸缝。选人三选一与局内强化三选一共用同一比例。
 */
const CARD_BADGE_RATIO = 0.74;
/** 三选一卡片的固定中心间距（归一化到 72% 取景宽）。整个取景宽里三张卡均匀排布时恒为 0.235。 */
const CARD_SLOT_SPACING = 0.235;

/**
 * 顶部「可用」备战席实机标定（2400×1350 客户端窗口）：
 * 首格左 0.2705W、槽宽 92、间距 107、顶 23、槽高 90（均随 H 等比缩放）。
 */
const BENCH_LEFT = 0.2705;
const BENCH_SLOT_W = 92 / 1350;
const BENCH_PITCH = 107 / 1350;
const BENCH_TOP = 23 / 1350;
const BENCH_H = 90 / 1350;

function benchLayout(width: number, height: number) {
  const slotW = height * BENCH_SLOT_W;
  const pitch = height * BENCH_PITCH;
  return { slotW, pitch, left: width * BENCH_LEFT, top: height * BENCH_TOP, slotH: height * BENCH_H };
}

/**
 * 选人顶部「可用」备战席（10 格）每格头像正下方的小胜率条。
 * 位置与游戏内实际槽位对齐：槽底下方 3px，宽度与槽同宽。
 */
export function benchBox({ width, height }: Bounds, index: number) {
  const g = benchLayout(width, height);
  const w = Math.max(44, Math.round(g.slotW));
  const h = Math.max(18, Math.round(height * 0.026));
  const x = Math.round(g.left + index * g.pitch + (g.slotW - w) / 2);
  const y = Math.round(g.top + g.slotH + height * 0.007);
  return { x, y, w, h };
}

/**
 * 备战席每格头像左上角的档位角标（T1~T5）。
 * 压在槽位左上角，尺寸随分辨率缩放且不超过安全高度。
 */
export function benchCornerBox({ width, height }: Bounds, index: number) {
  const g = benchLayout(width, height);
  const size = Math.max(16, Math.round(g.slotW * 0.42));
  const x = Math.round(g.left + index * g.pitch + 2);
  const y = Math.round(g.top + 2);
  return { x, y, w: size, h: size };
}

/**
 * 单人自定义（队伍里只有自己）时，自己的战绩条放在左侧「英雄名 + 玩家名」与下方金色分割线之间：
 * 2400×1350 实测：头像右缘≈0.080W、名字左缘≈0.084W、玩家名底≈0.4275H、下方金线≈0.465H。
 * 左右与名字左缘对齐（让开头像并留出呼吸缝），纵向居中在名字底线与金线之间，底边不压线。
 */
export function teamBoxSolo({ width, height }: { width: number; height: number }) {
  const w = Math.min(460, Math.round(width * 0.172));
  const h = Math.min(46, Math.max(22, Math.round(height * 0.0295)));
  const bandTop = height * 0.4275;
  const bandBottom = height * 0.465;
  const y = Math.round((bandTop + bandBottom) / 2 - h / 2);
  return { x: Math.round(width * 0.084), y, w, h };
}

/**
 * 三选一/四选一卡片中心间距（相对屏高）。
 * - 选人牌面（客户端窗口）：三张 0.304H、四张 0.324H；
 * - 局内强化选牌（对局画面）：三张大卡实测 0.345H（中间卡居中，两侧卡比选人牌面更靠外），四张 0.324H。
 */
const DRAFT_CARD_STEP_3 = 0.304;
const DRAFT_CARD_STEP_4 = 0.324;
const INGAME_CARD_STEP_3 = 0.345;
const INGAME_CARD_STEP_4 = 0.324;

/**
 * 为识别到的 1~4 张卡牌分配互不重叠的固定槽位下标（0..count-1）：
 * 即使两张卡 OCR 中心坐标靠近同一个槽位，也强制 1 对 1 分配，绝不叠在一起。
 */
function assignCardSlots(bounds: Bounds, cards: Anchor[], draft: boolean): number[] {
  // 局内海克斯三选一固定为 3 槽位（仅 4 张时切 4 槽位）；
  // 绝不能在 OCR 漏掉 1 张时退化成 2 槽位，否则两张卡的提示会歪到三张卡之间的缝隙里。
  // 选人阶段（draft=true）确实存在只有 2 张牌的情况，保留 2 槽位居中。
  const count = cards.length >= 4 ? 4 : draft && cards.length === 2 ? 2 : 3;
  const step = count === 4
    ? (draft ? DRAFT_CARD_STEP_4 : INGAME_CARD_STEP_4)
    : (draft ? DRAFT_CARD_STEP_3 : INGAME_CARD_STEP_3);
  const centers = Array.from({ length: count }, (_, i) => bounds.width / 2 + (i - (count - 1) / 2) * step * bounds.height);
  const order = cards.map((c, idx) => ({ idx, x: bounds.width * (0.14 + c.centerX * 0.72) }));
  order.sort((a, b) => a.x - b.x);
  const assigned = new Array<number>(cards.length).fill(0);
  if (order.length === count) {
    order.forEach((item, slot) => { assigned[item.idx] = slot; });
    return assigned;
  }
  const used = new Set<number>();
  for (const item of order) {
    let slot = 0;
    let best = Infinity;
    centers.forEach((cx, i) => {
      if (used.has(i)) return;
      const d = Math.abs(item.x - cx);
      if (d < best) { best = d; slot = i; }
    });
    used.add(slot);
    assigned[item.idx] = slot;
  }
  return assigned;
}

export function cardBox({width,height,draft}:Bounds,cards:Anchor[],index:number) {
  // 固定按三张卡的标准间距算宽度：OCR 偶尔只识别到 2 张或框抖动时宽度也不会忽长忽短
  const rawW=Math.min(560,Math.max(120,Math.floor(width*.72*CARD_SLOT_SPACING*CARD_BADGE_RATIO)-6));
  const w=rawW%2?rawW-1:rawW; // 偶数宽保证以卡片中心为轴对称，不出现 0.5px 偏移
  const h=Math.min(72,Math.round(height*.036));
  const count=cards.length>=4?4:draft&&cards.length===2?2:3;
  const step=count===4
    ? (draft ? DRAFT_CARD_STEP_4 : INGAME_CARD_STEP_4)
    : (draft ? DRAFT_CARD_STEP_3 : INGAME_CARD_STEP_3);
  const centers=Array.from({length:count},(_,i)=>width/2+(i-(count-1)/2)*step*height);
  const slots=assignCardSlots({width,height,draft},cards,draft);
  const slot=slots[index]??0;
  const x=Math.round(centers[slot]-w/2);
  if (!draft) {
    // 局内强化：纵向贴在卡内标题上方（比旧位置略往下移、框体略加高，与标题和插画的留白更均衡）
    const titleY=.31+Math.min(...cards.map(m=>m.centerY))*.36;
    return {
      x,
      y:Math.round(height*(titleY-.050)),
      w,h,
    };
  }
  // 选人牌面：所有卡用同一行基准 Y，OCR 单个字框抖动也不会让底部标签高低不齐
  const draftCenterY=cards.reduce((sum,m)=>sum+m.centerY,0)/cards.length;
  const baseY=Math.round(height*(.412+draftCenterY*.36));
  // 往下让开卡牌底边框/选中光效（悬停放大后的位置也够），不再压在边框线上
  const y=baseY+Math.round(h*1.35);
  return {x, y, w, h};
}

/** 按宽度截断文本并加省略号（canvas 的 maxWidth 会挤压字形，不好看） */
function fitText(ctx:CanvasRenderingContext2D,text:string,maxW:number):string {
  if(maxW<=0) return "";
  if(ctx.measureText(text).width<=maxW) return text;
  let lo=0,hi=text.length;
  while(lo<hi){
    const mid=Math.ceil((lo+hi)/2);
    if(ctx.measureText(text.slice(0,mid)+"…").width<=maxW) lo=mid; else hi=mid-1;
  }
  return lo<=0?"":text.slice(0,lo)+"…";
}

export interface TeamCardSpec {
  x:number; y:number; w:number; h:number;
  tone:"gold"|"aqua"|"slate"|"danger";
  /** 近期样本场数 */
  games:number;
  /** 近期胜率，例如 "36.7%" */
  rate:string;
  /** 最近几场胜负（true=胜）；按时间倒序，最多 5 个 */
  dots:boolean[];
  /** KDA 文本，例如 "10.8" */
  kda:string;
}

/**
 * 选人界面左侧的队友卡片：近 N 场胜率（左）· 最近 5 场红绿点（中）· KDA（右）。
 * 三块横向均分整个卡片宽度，不再显示「上等马/大腿」这类文字标签。
 */
export function teamCard({x,y,w,h,tone,games,rate,dots,kda}:TeamCardSpec) {
  const canvas=document.createElement("canvas");
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext("2d")!;
  const theme=getComputedStyle(document.documentElement);
  const ink=(t:string)=>theme.getPropertyValue("--hud-"+t).trim();
  const toneColor=ink(tone)||ink("aqua");
  const font=(weight:number,size:number)=>`${weight} ${size}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;

  // 底：深曜石玻璃渐变 + 顶部极细香槟金微光，左右两侧羽化到全透明
  const bg=ctx.createLinearGradient(0,0,w,0);
  bg.addColorStop(0,"rgba(9,13,20,0)");
  bg.addColorStop(.06,"rgba(9,13,20,.62)");
  bg.addColorStop(.16,"rgba(11,16,24,.88)");
  bg.addColorStop(.5,"rgba(14,19,28,.92)");
  bg.addColorStop(.84,"rgba(11,16,24,.88)");
  bg.addColorStop(.94,"rgba(9,13,20,.62)");
  bg.addColorStop(1,"rgba(9,13,20,0)");
  ctx.fillStyle=bg; ctx.fillRect(0,0,w,h);

  // 左侧档位微光指示条 + 柔和色晕
  ctx.save();
  ctx.globalCompositeOperation="source-atop";
  const glow=ctx.createLinearGradient(0,0,w*.26,0);
  glow.addColorStop(0,hexToRgba(toneColor,.28));
  glow.addColorStop(.5,hexToRgba(toneColor,.08));
  glow.addColorStop(1,hexToRgba(toneColor,0));
  ctx.fillStyle=glow; ctx.fillRect(0,0,w*.26,h);
  const topLine=ctx.createLinearGradient(0,0,w,0);
  topLine.addColorStop(.08,"rgba(214,182,118,0)");
  topLine.addColorStop(.5,"rgba(214,182,118,.26)");
  topLine.addColorStop(.92,"rgba(214,182,118,0)");
  ctx.fillStyle=topLine; ctx.fillRect(0,0,w,1);
  ctx.restore();

  // 上下再做一次淡出，四边一起羽化，像游戏 UI 自带的柔和暗角
  ctx.save();
  ctx.globalCompositeOperation="destination-out";
  const vfade=ctx.createLinearGradient(0,0,0,h);
  vfade.addColorStop(0,"rgba(0,0,0,.85)");
  vfade.addColorStop(.14,"rgba(0,0,0,0)");
  vfade.addColorStop(.86,"rgba(0,0,0,0)");
  vfade.addColorStop(1,"rgba(0,0,0,.85)");
  ctx.fillStyle=vfade; ctx.fillRect(0,0,w,h);
  ctx.restore();

  // 左侧精致竖向指示线（替代整块色雾）
  const barX=Math.max(4,Math.round(w*.045));
  const barGrad=ctx.createLinearGradient(0,h*.22,0,h*.78);
  barGrad.addColorStop(0,hexToRgba(toneColor,0));
  barGrad.addColorStop(.5,toneColor);
  barGrad.addColorStop(1,hexToRgba(toneColor,0));
  ctx.fillStyle=barGrad;
  ctx.fillRect(barX,Math.round(h*.22),Math.max(2,Math.round(h*.055)),Math.round(h*.56));

  const padX=Math.max(12,Math.round(w*.085));
  const big=Math.max(12,Math.round(h*.44));
  const small=Math.max(9,Math.round(h*.28));
  const gap=Math.max(4,Math.round(h*.11));
  const cy=Math.round(h*.52);
  ctx.textBaseline="middle";
  ctx.shadowColor="rgba(0,0,0,.55)";
  ctx.shadowBlur=Math.max(2,Math.round(h*.12));
  ctx.shadowOffsetY=1;

  // 左：近 N 场 + 胜率
  ctx.textAlign="left";
  ctx.font=font(500,small);
  ctx.fillStyle=ink("sub");
  const label=`近 ${games} 场`;
  ctx.fillText(label,padX,cy);
  const labelEnd=padX+ctx.measureText(label).width;
  const rateNum=Number.parseFloat(rate);
  ctx.font=font(800,big);
  ctx.fillStyle=Number.isFinite(rateNum)&&rateNum>=50?ink("aqua"):ink("danger");
  const rateX=labelEnd+gap;
  ctx.fillText(rate,rateX,cy);
  const leftEnd=rateX+ctx.measureText(rate).width;

  // 右：KDA + 数值（高 KDA 香槟金点亮）
  ctx.textAlign="right";
  const kdaNum=Number.parseFloat(kda);
  ctx.font=font(800,big);
  ctx.fillStyle=Number.isFinite(kdaNum)&&kdaNum>=5?ink("gold"):ink("ink");
  ctx.fillText(kda,w-padX,cy);
  const kdaW=ctx.measureText(kda).width;
  const kdaLabelX=w-padX-kdaW-gap;
  ctx.font=font(500,small);
  ctx.fillStyle=ink("sub");
  ctx.fillText("KDA",kdaLabelX,cy);
  const rightStart=kdaLabelX-ctx.measureText("KDA").width;

  // 中：最近 5 场竖向微胶囊，与大厅战绩卡保持统一语言
  const barW=Math.max(3,Math.round(h*.11));
  const winH=Math.max(8,Math.round(h*.36));
  const lossH=Math.max(5,Math.round(h*.22));
  const dotGap=Math.max(barW+2,Math.round(h*.26));
  const dotR=Math.max(1.5,barW*.45);
  const mid=(leftEnd+rightStart)/2;
  let cx=Math.round(mid-((dots.length-1)*dotGap)/2);
  ctx.shadowBlur=0;
  ctx.shadowOffsetY=0;
  for(const win of dots){
    const bh=win?winH:lossH;
    ctx.beginPath(); ctx.roundRect(cx-barW/2,cy-bh/2,barW,bh,dotR);
    ctx.fillStyle=win?ink("aqua"):ink("danger");
    ctx.fill();
    cx+=dotGap;
  }
  ctx.shadowColor="transparent";
  ctx.shadowBlur=0;
  ctx.shadowOffsetY=0;

  const data=ctx.getImageData(0,0,w,h).data;
  let raw="";
  for(let i=0;i<data.length;i+=8192) raw+=String.fromCharCode(...data.subarray(i,i+8192));
  return {x,y,w,h,pixels:btoa(raw)};
}

// 画完再交给 Windows 显示，WebView 无需先显示空白帧。
function hexToRgba(hex: string, alpha: number): string {
  let h = hex.trim().replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = Number.parseInt(h.slice(0, 6), 16);
  const fn = "rgb" + "a";
  if (!Number.isFinite(n) || h.length < 6) return `${fn}(6, 22, 32, ${alpha})`;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `${fn}(${r}, ${g}, ${b}, ${alpha})`;
}

// 画完再交给 Windows 显示，WebView 无需先显示空白帧。
// 宽度按文字自适应（不再整条铺满卡宽，避免压到卡牌紫色边框），左右边缘羽化淡出。
export function badge({x,y,w,h,first,color}:Spec) {
  const theme=getComputedStyle(document.documentElement);
  const ink=(token:string)=>theme.getPropertyValue("--hud-"+token).trim();
  const probe=document.createElement("canvas").getContext("2d")!;
  const pad=Math.max(8,Math.round(h*.38));
  const split=first.indexOf(" · ");
  const head=split>0?first.slice(0,split):first;
  const tail=split>0?first.slice(split):"";
  const font=(size:number)=>`700 ${size}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;
  let size=Math.max(12,Math.round(h*.5));
  const maxText=Math.max(24,w-pad*2);
  for(;size>=10;size--){
    probe.font=font(size);
    const tw=probe.measureText(head).width+probe.measureText(tail).width;
    if(tw<=maxText) break;
  }
  size=Math.max(10,size);
  probe.font=font(size);
  let headText=head;
  let tailText=tail;
  let totalW=probe.measureText(headText).width+probe.measureText(tailText).width;
  if(totalW>maxText&&tailText){
    const room=Math.max(12,maxText-probe.measureText(headText).width);
    tailText=fitText(probe,tailText,room);
    totalW=probe.measureText(headText).width+probe.measureText(tailText).width;
  }else if(totalW>maxText){
    headText=fitText(probe,headText,maxText);
    tailText="";
    totalW=probe.measureText(headText).width;
  }
  const aw=Math.min(w,Math.max(40,Math.ceil(totalW)+pad*2));
  const ax=x+Math.round((w-aw)/2);

  const canvas=document.createElement("canvas");
  canvas.width=aw;
  canvas.height=h;
  const ctx=canvas.getContext("2d")!;
  const r=Math.max(4,Math.round(h*.3));

  // 完整的圆角框：深曜石底 + 极细香槟金微光边，像贴在牌面下的精致铭牌
  ctx.beginPath();
  ctx.roundRect(.5,.5,aw-1,h-1,r);
  const fill=ctx.createLinearGradient(0,0,0,h);
  fill.addColorStop(0,"rgba(11, 16, 24, 0.94)");
  fill.addColorStop(1,"rgba(18, 24, 35, 0.92)");
  ctx.fillStyle=fill;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle="rgba(255, 255, 255, 0.06)";
  ctx.fillRect(0,0,aw,1);
  ctx.restore();
  ctx.strokeStyle="rgba(214, 182, 118, 0.32)";
  ctx.lineWidth=1;
  ctx.beginPath();
  ctx.roundRect(.5,.5,aw-1,h-1,r);
  ctx.stroke();

  ctx.font=font(size);
  ctx.textBaseline="middle";
  ctx.textAlign="left";
  let tx=Math.round((aw-totalW)/2);
  ctx.fillStyle=ink(color)||ink("aqua");
  ctx.fillText(headText,tx,h*.53);
  tx+=ctx.measureText(headText).width;
  if(tailText){
    ctx.fillStyle=ink("ink");
    ctx.fillText(tailText,tx,h*.53);
  }
  const data=ctx.getImageData(0,0,aw,h).data;
  let raw="";
  for(let i=0;i<data.length;i+=8192) raw+=String.fromCharCode(...data.subarray(i,i+8192));
  return {x:ax,y,w:aw,h,pixels:btoa(raw)};
}

/**
 * 局内海克斯三选一的信息卡几何：
 * info：卡片内部下方（分隔线 + 大号评级 ‹S› + 选取率 + 小字提示）。
 * 位置按卡片宽度比例推算，卡片中心与现有固定槽位一致，OCR 只负责认领是哪张卡。
 * infoY 从 0.415 下移到 0.45：卡面描述较长时（如「王冠之重」）分隔线不会再压到描述最后一行。
 */
export function augmentCardBox(bounds: Bounds, cards: Anchor[], index: number) {
  const c = cards[index];
  if (!c) return null;
  const count = cards.length >= 4 ? 4 : 3;
  const step = count === 4 ? INGAME_CARD_STEP_4 : INGAME_CARD_STEP_3;
  const centers = Array.from({ length: count }, (_, i) => bounds.width / 2 + (i - (count - 1) / 2) * step * bounds.height);
  const slots = assignCardSlots(bounds, cards, false);
  const slot = slots[index] ?? 0;
  const cx = centers[slot];
  const cardW = Math.round(Math.min(620, Math.max(150, step * bounds.height * 0.846))) & ~1;
  const titleY = 0.31 + Math.min(...cards.map((m) => m.centerY)) * 0.36;
  const centerY = titleY * bounds.height;
  const boxX = Math.round(cx - cardW / 2);
  const infoY = Math.round(centerY + cardW * 0.45);
  const infoH = Math.round(cardW * 0.36);
  return {
    cardW,
    info: { x: boxX, y: infoY, w: cardW, h: infoH },
  };
}

function encodeCanvas(canvas: HTMLCanvasElement): string {
  const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
  let raw = "";
  for (let i = 0; i < data.length; i += 8192) raw += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(raw);
}

export function augmentCardInfoLabel(spec: {
  x: number; y: number; w: number; h: number;
  grade: string; color: string; pickText: string; note: string;
}) {
  const { x, y, w, h, grade, color, pickText, note } = spec;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const theme = getComputedStyle(document.documentElement);
  const ink = (t: string) => theme.getPropertyValue("--hud-" + t).trim();
  const font = (px: number, weight = 600) =>
    `${weight} ${px}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;
  const accent = ink(color) || ink("gold");

  // 香槟金渐变细分隔线
  const lineGrad = ctx.createLinearGradient(Math.round(w * 0.13), 0, Math.round(w * 0.87), 0);
  lineGrad.addColorStop(0, "rgba(214, 182, 118, 0)");
  lineGrad.addColorStop(0.5, "rgba(214, 182, 118, 0.48)");
  lineGrad.addColorStop(1, "rgba(214, 182, 118, 0)");
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = Math.max(1, Math.round(w * 0.0035));
  ctx.beginPath();
  ctx.moveTo(Math.round(w * 0.13), Math.round(h * 0.055));
  ctx.lineTo(Math.round(w * 0.87), Math.round(h * 0.055));
  ctx.stroke();

  // 大号评级：‹ S ›
  const gradeSize = Math.round(w * 0.132);
  ctx.font = font(gradeSize, 800);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = accent;
  ctx.shadowBlur = gradeSize * 0.42;
  ctx.fillStyle = accent;
  ctx.fillText(`‹${grade}›`, w / 2, Math.round(h * 0.36));
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;

  // 选取率
  const pickSize = Math.max(10, Math.round(w * 0.054));
  ctx.font = font(pickSize, 600);
  ctx.fillStyle = ink("ink");
  ctx.fillText(fitText(ctx, pickText, w * 0.82), w / 2, Math.round(h * 0.655));

  // 最次要的一行小字提示
  const noteSize = Math.max(9, Math.round(w * 0.042));
  ctx.font = font(noteSize, 500);
  ctx.fillStyle = ink("sub") || ink("slate");
  ctx.fillText(fitText(ctx, note, w * 0.88), w / 2, Math.round(h * 0.86));
  return { x, y, w, h, pixels: encodeCanvas(canvas) };
}

/** 皮肤说明里的符文 / 海克斯小图标缓存：本地图片异步加载完成后触发重绘 */
type HudIconWaiter = () => void;
interface HudIconEntry {
  img: HTMLImageElement;
  ok: boolean;
  failed: boolean;
  waiters: Set<HudIconWaiter>;
}
const hudIconCache = new Map<string, HudIconEntry>();

/** 画 16~24px 圆角图标；图片未就绪时先画占位底框并登记回调 */
function drawHudIcon(
  ctx: CanvasRenderingContext2D,
  url: string | null,
  x: number,
  y: number,
  size: number,
  radius: number,
  onReady?: () => void,
  fallbackText?: string,
): boolean {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.fillStyle = "rgba(8, 18, 30, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(240, 230, 210, 0.28)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
  const drawFallback = () => {
    const ch = Array.from((fallbackText ?? "").trim())[0];
    if (!ch) return;
    ctx.save();
    ctx.fillStyle = "rgba(240, 230, 210, 0.92)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${Math.max(10, Math.round(size * 0.5))}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;
    ctx.fillText(ch, x + size / 2, y + size * 0.54);
    ctx.restore();
  };
  // 海克斯 / 符文图标优先用内联 data URL：隐藏 WebView 里异步加载 /lol-assets 很慢或偶发失败时
  // 画布会停在占位空框里等很久；内联后不依赖资源服务，点开英雄说明立即可见。
  const resolved = url ? (INLINE_AUGMENT_ICONS[url] ?? INLINE_RUNE_ICONS[url] ?? url) : null;
  if (!resolved) {
    drawFallback();
    return false;
  }
  let entry = hudIconCache.get(resolved);
  if (entry?.failed) {
    // 上一次加载失败：允许重新加载一次，不把失败状态死死缓存住
    hudIconCache.delete(resolved);
    entry = undefined;
  }
  if (!entry) {
    const img = new Image();
    const created: HudIconEntry = { img, ok: false, failed: false, waiters: new Set() };
    entry = created;
    hudIconCache.set(resolved, created);
    img.onload = () => {
      created.ok = true;
      for (const fn of created.waiters) fn();
      created.waiters.clear();
    };
    img.onerror = () => {
      created.failed = true;
      const waiters = [...created.waiters];
      created.waiters.clear();
      for (const fn of waiters) fn();
    };
    img.src = resolved;
  }
  if (!entry.ok || entry.img.naturalWidth <= 0) {
    if (entry.failed) {
      drawFallback();
    } else if (onReady) {
      entry.waiters.add(onReady);
    }
    return false;
  }
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.clip();
  ctx.drawImage(entry.img, x, y, size, size);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + 0.5, y + 0.5, size - 1, size - 1, radius);
  ctx.strokeStyle = "rgba(240, 230, 210, 0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
  return true;
}

/** 按宽度完整换行（不截断、不加省略号）；中文标点不落在行首，避免出现「、斯特拉克」这种断行 */
const NO_LINE_START = "，。、；：！？）》」』】”’…—·";
function wrapFullLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const ch of Array.from(text)) {
    const fits = ctx.measureText(cur + ch).width <= maxW;
    if (fits || (cur && NO_LINE_START.includes(ch))) {
      cur += ch;
      continue;
    }
    if (cur.trim()) lines.push(cur.trim());
    cur = ch.trimStart();
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.length ? lines : [""];
}

/**
 * 均衡换行：末行太短（只剩一两个字 + 标点）时，把上一行末尾的字挪下来，
 * 让各行长度尽量接近，避免出现「刷新技 / 能。」这种孤字尾巴。
 */
function wrapBalancedLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxLines: number,
): string[] {
  const greedy = wrapFullLines(ctx, text, maxW);
  if (greedy.length <= 1 || greedy.length > maxLines) return greedy;
  const lastW = ctx.measureText(greedy[greedy.length - 1]).width;
  if (lastW >= maxW * 0.5) return greedy;
  let best = greedy;
  let bestMin = Math.min(...greedy.map((line) => ctx.measureText(line).width));
  const floor = Math.max(1, maxW * 0.42);
  for (let target = maxW - 6; target >= floor; target -= 6) {
    const lines = wrapFullLines(ctx, text, target);
    if (lines.length !== greedy.length) continue;
    const minW = Math.min(...lines.map((line) => ctx.measureText(line).width));
    if (minW > bestMin + 0.5) {
      bestMin = minW;
      best = lines;
    }
  }
  return best;
}

/** 在 maxLines 行内完整放下整段文字：从 startSize 逐级缩小字号，必要时用最小字号多占一行，绝不截断 */
function fitWrappedBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxLines: number,
  fontAt: (size: number) => string,
  startSize: number,
  minSize: number,
): { size: number; lines: string[] } {
  for (let size = Math.max(minSize, startSize); size >= minSize; size--) {
    ctx.font = fontAt(size);
    const lines = wrapBalancedLines(ctx, text, maxW, maxLines);
    if (lines.length <= maxLines) return { size, lines };
  }
  ctx.font = fontAt(minSize);
  return { size: minSize, lines: wrapBalancedLines(ctx, text, maxW, maxLines) };
}

/**
 * 选人皮肤展示区的英雄简要说明浮层（参考对局助手在皮肤名两侧的提示布局，并做了更易读的底板）：
 * 左侧「T 级 · 胜率 + 英雄通用对局建议」，右侧「高选取率海克斯（或主推符文）」逐项带图标。
 * 固定居中于皮肤名上方区域。
 */
export function skinInfoBox(bounds: { width: number; height: number }) {
  // 按屏幕宽度等比放大（上限受 hud.rs 单层 w<=1100 / h<=256 约束），2K~4K 字号都保持一致比例
  const w = Math.min(1100, Math.max(420, Math.round(bounds.width * 0.42)));
  const h = Math.min(230, Math.max(112, Math.round(w * 0.2)));
  return {
    x: Math.round((bounds.width - w) / 2),
    y: Math.round(bounds.height * 0.49),
    w,
    h,
  };
}

export function champSkinInfoLabel(spec: {
  x: number; y: number; w: number; h: number;
  tier: string;
  winRate?: number;
  picksLabel: string;
  picks: Array<{ name: string; iconUrl?: string | null }>;
  /** 这个英雄的通用对局建议（不绑定出装） */
  advice?: string;
  /** 图标异步加载完成后回调，触发调用方重绘 */
  onIconReady?: () => void;
}) {
  const { x, y, w, h, tier, winRate, picksLabel, picks, advice, onIconReady } = spec;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const theme = getComputedStyle(document.documentElement);
  const ink = (t: string) => theme.getPropertyValue("--hud-" + t).trim();
  const font = (px: number, weight = 500) =>
    `${weight} ${px}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;
  const pad = Math.max(10, Math.round(h * 0.105));
  const r = Math.max(8, Math.round(h * 0.11));

  // 深曜石磨砂底板 + 细香槟金描边：压在任意英雄原画上都高级且读得清
  ctx.beginPath();
  ctx.roundRect(1, 1, w - 2, h - 2, r);
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "rgba(9, 13, 20, 0.84)");
  bg.addColorStop(1, "rgba(16, 22, 32, 0.78)");
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(214, 182, 118, 0.28)";
  ctx.stroke();

  // 左列略宽一点，保证长的一句话简介也能完整放下
  const mid = Math.round(w * 0.545);
  const gap = Math.max(10, Math.round(w * 0.016));
  const leftRight = mid - gap;
  const rightLeft = mid + gap;
  const leftW = leftRight - pad;
  const rightW = w - rightLeft - pad;

  // 中间细分隔线（上下淡出）
  const divGrad = ctx.createLinearGradient(0, pad, 0, h - pad);
  divGrad.addColorStop(0, "rgba(214, 182, 118, 0)");
  divGrad.addColorStop(0.5, "rgba(214, 182, 118, 0.24)");
  divGrad.addColorStop(1, "rgba(214, 182, 118, 0)");
  ctx.strokeStyle = divGrad;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(mid, pad);
  ctx.lineTo(mid, h - pad);
  ctx.stroke();

  // 左列（右对齐）：T 级 · 胜率（简洁概括）+ 对局建议（不绑定出装、不讲「玩法/层级/核心装」）
  const headSize = Math.max(14, Math.round(h * 0.17));
  const labelSize = Math.max(9, Math.round(h * 0.085));
  const adviceSize = Math.max(12, Math.round(h * 0.09));
  const leftX = leftRight;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.font = font(headSize, 800);
  const tierColor = tier === "T1" ? ink("gold") : tier === "T2" ? ink("aqua") : ink("ink");
  const rateText =
    typeof winRate === "number" && Number.isFinite(winRate)
      ? `${tier} · 胜率 ${winRate.toFixed(2)}%`
      : tier;
  ctx.fillStyle = tierColor;
  ctx.fillText(fitText(ctx, rateText, leftW), leftX, Math.round(h * 0.23));
  if (advice) {
    ctx.font = font(labelSize, 600);
    ctx.fillStyle = ink("aqua");
    ctx.fillText("对局建议", leftX, Math.round(h * 0.45));
    // 预留一个字的余量，给行尾标点「悬挂」用，避免文字顶到左边框
    const adviceMaxW = Math.max(60, leftW - Math.ceil(adviceSize * 1.1) - 2);
    const fitted = fitWrappedBlock(ctx, advice, adviceMaxW, 3, (size) => font(size, 500), adviceSize, 10);
    ctx.font = font(fitted.size, 500);
    ctx.fillStyle = ink("ink");
    const lineH = Math.round(fitted.size * 1.28);
    const blockCenter = Math.round(h * 0.74);
    const startY = blockCenter - ((fitted.lines.length - 1) * lineH) / 2;
    fitted.lines.forEach((line, i) => ctx.fillText(line, leftX, Math.round(startY + i * lineH)));
  }

  // 右列（左对齐）：高选取率海克斯 / 主推符文 —— 每项一行，图标 + 名字
  const headerSize = Math.max(9, Math.round(h * 0.085));
  ctx.textAlign = "left";
  ctx.font = font(headerSize, 600);
  ctx.fillStyle = ink("aqua");
  ctx.fillText(fitText(ctx, picksLabel, rightW), rightLeft, Math.round(h * 0.17));
  const items = picks.filter((p) => p && p.name).slice(0, 3);
  const rowsTop = Math.round(h * 0.29);
  if (items.length > 0) {
    const rowH = (h - rowsTop - pad) / items.length;
    const iconSize = Math.max(14, Math.min(Math.round(h * 0.155), Math.round(rowH * 0.78)));
    const iconGap = Math.max(6, Math.round(h * 0.05));
    const pickSize = Math.max(10, Math.min(Math.round(h * 0.11), Math.round(rowH * 0.55)));
    const textX = rightLeft + iconSize + iconGap;
    const textMaxW = Math.max(20, rightLeft + rightW - textX);
    items.forEach((item, i) => {
      const cy = Math.round(rowsTop + rowH * (i + 0.5));
      drawHudIcon(
        ctx,
        item.iconUrl ?? null,
        rightLeft,
        Math.round(cy - iconSize / 2),
        iconSize,
        Math.max(4, Math.round(iconSize * 0.24)),
        onIconReady,
        item.name,
      );
      ctx.font = font(pickSize, 600);
      ctx.fillStyle = ink("ink");
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(fitText(ctx, item.name, textMaxW), textX, cy);
    });
  } else {
    ctx.font = font(Math.max(10, Math.round(h * 0.1)), 600);
    ctx.fillStyle = ink("ink");
    ctx.fillText("暂无数据", rightLeft, Math.round(h * 0.56));
  }
  return { x, y, w, h, pixels: encodeCanvas(canvas) };
}

/**
 * 备战席头像左上角档位角标：深曜石哑光底 + 档位色细边与字色，精致耐看。
 */
export function benchCorner({x,y,w,h,grade,color}:{x:number;y:number;w:number;h:number;grade:string;color:string}) {
  const canvas=document.createElement("canvas");
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext("2d")!;
  const theme=getComputedStyle(document.documentElement);
  const ink=(t:string)=>theme.getPropertyValue("--hud-"+t).trim();
  const r=Math.max(4,Math.round(h*.26));
  const base=ink(color)||ink("aqua");
  ctx.beginPath(); ctx.roundRect(.5,.5,w-1,h-1,r);
  ctx.fillStyle="rgba(10,14,22,.92)"; ctx.fill();
  ctx.lineWidth=1;
  ctx.strokeStyle=hexToRgba(base,.72); ctx.stroke();
  ctx.fillStyle=base;
  ctx.textAlign="center"; ctx.textBaseline="middle";
  ctx.font=`800 ${Math.round(h*(grade.length>1?.52:.64))}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;
  ctx.fillText(grade,w*.5,h*.54,w*.9);
  const data=ctx.getImageData(0,0,w,h).data;
  let raw="";
  for(let i=0;i<data.length;i+=8192) raw+=String.fromCharCode(...data.subarray(i,i+8192));
  return {x,y,w,h,pixels:btoa(raw)};
}

/**
 * 备战席头像下方的胜率：深曜石小胶囊 + 细微边线 + 清晰胜率数字。
 */
export function benchRate({x,y,w,h,rate,color}:{x:number;y:number;w:number;h:number;rate:number;color:string}) {
  const canvas=document.createElement("canvas");
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext("2d")!;
  const theme=getComputedStyle(document.documentElement);
  const ink=(t:string)=>theme.getPropertyValue("--hud-"+t).trim();
  const r=Math.max(4,Math.round(h*.32));
  ctx.beginPath(); ctx.roundRect(.5,.5,w-1,h-1,r);
  ctx.fillStyle="rgba(10,14,22,.84)"; ctx.fill();
  ctx.lineWidth=1;
  ctx.strokeStyle="rgba(214,182,118,.2)"; ctx.stroke();
  ctx.textAlign="center"; ctx.textBaseline="middle";
  const text=rate.toFixed(1)+"%";
  const font=(size:number)=>`700 ${size}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;
  let size=Math.max(11,Math.round(h*.66));
  for(;size>9;size--){
    ctx.font=font(size);
    if(ctx.measureText(text).width<=w*.88) break;
  }
  ctx.font=font(size);
  ctx.fillStyle=ink(color)||ink("aqua");
  ctx.fillText(text,w*.5,h*.54);
  const data=ctx.getImageData(0,0,w,h).data;
  let raw="";
  for(let i=0;i<data.length;i+=8192) raw+=String.fromCharCode(...data.subarray(i,i+8192));
  return {x,y,w,h,pixels:btoa(raw)};
}
