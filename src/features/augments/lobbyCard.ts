/**
 * 客户端「匹配大厅」玩家卡牌（头像 / 名字 / 称号 / 三个徽章）下方的战绩卡：
 * 左侧胜率、中间 KD、右侧最近几场红绿点。五个卡槽各一张：自己固定居中，好友依次排在两侧。
 *
 * 位置按 1920×1080 实机大厅截图标定：
 * - 横向：五格卡槽等距 300px（0.15625W），正中槽中心 0.41536W（slot=2），
 *   其余槽位中心 = 中心 + (slot - 2) * 0.15625W；
 * - 纵向：居中于三枚徽章下沿（0.653H）与段位底座上沿（0.746H）之间的空隙（中心 0.6995H）。
 * 画布比内容略大，四边做羽化淡出、不画硬边框与实心底，融进卡牌深紫底色不割裂。
 * 由原生分层窗口（present_hud kind="lobby"）显示，穿透、不抢焦点。
 */
import type { MatchParticipantStats } from "@/types/domain";

interface LobbyCardScoutMember {
  puuid?: string;
  summonerId?: number | null;
  displayName?: string;
  isSelf?: boolean;
  matches: MatchParticipantStats[];
}

export interface LobbyCardScout {
  queueId: number | null;
  members: LobbyCardScoutMember[];
}

interface LobbyCardData {
  winRate: number;
  kd: number;
  dots: boolean[];
}

interface LobbyCardLabel {
  x: number;
  y: number;
  w: number;
  h: number;
  pixels: string;
}

/** 大厅五格卡槽：正中槽（index=2）是自己的默认位置，左右各两个槽 */
const LOBBY_SLOT_COUNT = 5;
const CARD_CENTER_X = 0.41536;
const SLOT_PITCH = 0.15625;
const CARD_CENTER_Y = 0.6995;
const CARD_W = 0.156;
/** 设计基准（1920×1080 下的画布像素），所有尺寸按 h 等比缩放 */
const BASE_W = 300;
const BASE_H = 91;

/**
 * 把大厅成员映射到五格卡槽（返回每个成员对应的槽位下标 0..4）：
 * 自己固定居中（2 号槽），好友按成员顺序依次填左侧近槽、右侧近槽、左侧远槽、右侧远槽；
 * 没有自己时按人数居中排布。超过 5 人只取前 5 个。
 */
export function lobbySlotAssignments(count: number, selfIndex: number): number[] {
  const n = Math.max(0, Math.min(LOBBY_SLOT_COUNT, count));
  const slots = new Array<number>(n).fill(-1);
  if (n === 0) return slots;
  if (selfIndex >= 0 && selfIndex < n) {
    const order = [2, 1, 3, 0, 4];
    const indices = Array.from({ length: n }, (_, i) => i).sort((a, b) =>
      a === selfIndex ? -1 : b === selfIndex ? 1 : a - b,
    );
    indices.forEach((memberIdx, k) => {
      slots[memberIdx] = order[k];
    });
    return slots;
  }
  const start = Math.floor((LOBBY_SLOT_COUNT - n) / 2);
  for (let i = 0; i < n; i++) slots[i] = start + i;
  return slots;
}

export function lobbyCardBox(width: number, height: number, slot = 2) {
  const w = Math.max(180, Math.round(width * CARD_W));
  const h = Math.max(56, Math.round((w * BASE_H) / BASE_W));
  const centerX = width * (CARD_CENTER_X + (slot - 2) * SLOT_PITCH);
  const x = Math.round(centerX - w / 2);
  const y = Math.round(height * CARD_CENTER_Y - h / 2);
  return { x, y, w, h };
}

/**
 * 画单张大厅战绩卡：三栏均分居中（胜率 / KD / 最近 N 场红绿点）。
 * 背景为四边羽化的半透明暗色渐变，没有描边；data 为 null 时显示「暂无近期战绩」。
 */
export function lobbyCard(
  bounds: { width: number; height: number },
  data: LobbyCardData | null,
  slot = 2,
): LobbyCardLabel {
  const { x, y, w, h } = lobbyCardBox(bounds.width, bounds.height, slot);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const theme = getComputedStyle(document.documentElement);
  const ink = (token: string) => theme.getPropertyValue(`--hud-${token}`).trim();
  const font = (weight: number, size: number) =>
    `${weight} ${size}px "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif`;
  const s = h / BASE_H;

  // 底：深色曜石渐变，左右两侧渐变到全透明（不留硬边）
  const bg = ctx.createLinearGradient(0, 0, w, 0);
  bg.addColorStop(0, "rgba(9, 13, 20, 0)");
  bg.addColorStop(0.12, "rgba(9, 13, 20, 0.42)");
  bg.addColorStop(0.28, "rgba(11, 16, 24, 0.72)");
  bg.addColorStop(0.5, "rgba(14, 19, 28, 0.8)");
  bg.addColorStop(0.72, "rgba(11, 16, 24, 0.72)");
  bg.addColorStop(0.88, "rgba(9, 13, 20, 0.42)");
  bg.addColorStop(1, "rgba(9, 13, 20, 0)");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // 顶部一缕极细香槟金微光：居中淡出，提升卡槽质感
  const hairline = ctx.createLinearGradient(0, 0, w, 0);
  hairline.addColorStop(0.15, "rgba(214, 182, 118, 0)");
  hairline.addColorStop(0.5, "rgba(214, 182, 118, 0.28)");
  hairline.addColorStop(0.85, "rgba(214, 182, 118, 0)");
  ctx.fillStyle = hairline;
  ctx.fillRect(0, Math.round(h * 0.16), w, Math.max(1, Math.round(s)));

  // 上下再羽化一次：四边一起淡出，像卡牌自带的一层柔光暗角
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  const vfade = ctx.createLinearGradient(0, 0, 0, h);
  vfade.addColorStop(0, "rgba(0, 0, 0, 1)");
  vfade.addColorStop(0.2, "rgba(0, 0, 0, 0)");
  vfade.addColorStop(0.8, "rgba(0, 0, 0, 0)");
  vfade.addColorStop(1, "rgba(0, 0, 0, 1)");
  ctx.fillStyle = vfade;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  if (!data) {
    ctx.font = font(600, Math.max(12, Math.round(15 * s)));
    ctx.fillStyle = ink("sub");
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = Math.max(2, Math.round(4 * s));
    ctx.fillText("暂无近期战绩", w / 2, h * 0.52);
    ctx.shadowBlur = 0;
  } else {
    const padX = Math.round(w * 0.08);
    const colW = (w - padX * 2) / 3;
    const centers = [0, 1, 2].map((i) => padX + colW * (i + 0.5));
    const labelSize = Math.max(10, Math.round(11.5 * s));
    const valueSize = Math.max(13, Math.round(23 * s));
    const labelY = Math.round(h * 0.34);
    const valueY = Math.round(h * 0.63);

    // 两条竖向分隔线：香槟金极细渐变，上下淡出
    const divTop = Math.round(h * 0.24);
    const divBottom = Math.round(h * 0.78);
    const divFade = ctx.createLinearGradient(0, divTop, 0, divBottom);
    divFade.addColorStop(0, "rgba(214, 182, 118, 0)");
    divFade.addColorStop(0.5, "rgba(214, 182, 118, 0.26)");
    divFade.addColorStop(1, "rgba(214, 182, 118, 0)");
    ctx.save();
    ctx.strokeStyle = divFade;
    ctx.lineWidth = Math.max(1, Math.round(s));
    for (let i = 1; i <= 2; i++) {
      const dx = Math.round(padX + colW * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(dx, divTop);
      ctx.lineTo(dx, divBottom);
      ctx.stroke();
    }
    ctx.restore();

    // 文字统一加一点柔和暗影，压在卡牌渐变上也清晰
    ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
    ctx.shadowBlur = Math.max(2, Math.round(4 * s));
    ctx.shadowOffsetY = Math.max(1, Math.round(s));

    // 左栏：胜率
    ctx.font = font(500, labelSize);
    ctx.fillStyle = ink("sub");
    ctx.fillText("胜率", centers[0], labelY);
    const rate = Math.round(data.winRate);
    ctx.font = font(800, valueSize);
    ctx.fillStyle = rate >= 50 ? ink("aqua") : ink("danger");
    ctx.fillText(`${rate}%`, centers[0], valueY);

    // 中栏：KD（高 KD 用香槟金点缀）
    ctx.font = font(500, labelSize);
    ctx.fillStyle = ink("sub");
    ctx.fillText("KD", centers[1], labelY);
    const kdText = data.kd > 99.9 ? "99+" : data.kd.toFixed(1);
    ctx.font = font(800, valueSize);
    ctx.fillStyle = data.kd >= 5 ? ink("gold") : ink("ink");
    ctx.fillText(kdText, centers[1], valueY);

    // 右栏：最近几场胜负（精简竖向微胶囊：胜=高翡翠条，负=低珊瑚条）
    ctx.font = font(500, labelSize);
    ctx.fillStyle = ink("sub");
    ctx.fillText(data.dots.length > 0 ? `近 ${data.dots.length} 场` : "最近战绩", centers[2], labelY);
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    if (data.dots.length > 0) {
      const barW = Math.max(4, Math.round(6 * s));
      const winH = Math.max(10, Math.round(16 * s));
      const lossH = Math.max(6, Math.round(10 * s));
      const gap = Math.max(barW + 3, Math.round(11 * s));
      const r = Math.max(2, Math.round(barW * 0.45));
      let cx = Math.round(centers[2] - ((data.dots.length - 1) * gap) / 2);
      for (const win of data.dots) {
        const bh = win ? winH : lossH;
        ctx.beginPath();
        ctx.roundRect(cx - barW / 2, valueY - bh / 2, barW, bh, r);
        ctx.fillStyle = win ? ink("aqua") : ink("danger");
        ctx.fill();
        cx += gap;
      }
    }
  }

  const pixels = ctx.getImageData(0, 0, w, h).data;
  let raw = "";
  for (let i = 0; i < pixels.length; i += 8192) raw += String.fromCharCode(...pixels.subarray(i, i + 8192));
  return { x, y, w, h, pixels: btoa(raw) };
}
