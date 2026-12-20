/**
 * 局内按住计分板键（Tab）时叠加在官方计分板上的原生分层标签，全部画在计分板
 * 面板内部的固定留白带上（不越出面板、不遮挡头像 / 装备 / 召唤师技能）：
 * 1. 每行名字线上的小字：只写「胜率 + KD」，落在玩家 ID 与英雄头像之间的留白带
 *    （左列在 ID 右侧，右列镜像在 ID 左侧）；
 * 2. 每行行首外侧留白：档位称号（如「上等马」）+ 紧跟其内侧的段位小字（如「翡翠 IV」），
 *    与 ID 同一条名字线，敌方行左右镜像；段位按当前队列取（单双 / 灵活 / 其它模式取最高段）。
 *
 * 都由原生分层小窗口（present_hud kind="tab"）绘制，不弹独立窗口。
 *
 * 几何按实机对局截图重新校准（按面板宽度归一化，跨分辨率等比缩放）：
 * 计分板水平居中、宽 1.165H；面板顶 0.220H、底 0.650H；行高（名字线间距）0.0705H、
 * 首行中心 0.31925H（名字线在首行中心上方 0.277×行高 → ≈0.300H）。
 * 行内玩家 ID 在行的上半行、居中于整行内容区上方（ID 中心距外侧边 0.2242×面板宽，
 * 实测 4 字 ID 宽 ≈ 0.0128H/字；头像左缘 ≈ 0.421×面板宽）。
 */
import { aggregateScoutScore, selectQueueMatches } from "@/features/scoring/engine";
import { mayhem } from "@/data/haidouData";
import { formatRankTier, getRankCrestUrl } from "@/data/lolAssets";
import { findSelfPlayer, type LiveGame, type LiveTeam } from "@/features/prophet/liveTactics";
import type { LobbySlotAnalysis } from "@/features/prophet/types";
import type { HorseTierRule } from "@/types/domain";

type TabColor = "gold" | "aqua" | "danger" | "slate" | "ink" | "sub";

export interface TabNotePart {
  text: string;
  color: TabColor;
}

interface HudLabel {
  x: number;
  y: number;
  w: number;
  h: number;
  pixels: string;
}

interface TabGeometry {
  panelLeft: number;
  panelRight: number;
  panelW: number;
  panelTop: number;
  panelBottom: number;
  rowH: number;
  gap: number;
  /** 五行中心（相对游戏画面高度） */
  rows: number[];
}

// 实机校准：面板宽约 16.5 倍行高；面板顶/底与首行名字线比例来自当前版本计分板
const PANEL_W_RATIO = 1.165;
const PANEL_TOP_RATIO = 0.22;
const HEADER_RATIO = 0.064;
const ROW_RATIO = 0.0705;
const PANEL_BOTTOM_RATIO = 0.65;
/**
 * 玩家名在名字线上的对齐锚点（距面板相应外侧边的比例，相对面板宽）：
 * 实机计分板里左列名字右对齐到 0.226（名字右缘固定，长名字向左伸），
 * 右列名字左对齐到 0.304（名字左缘固定，长名字向右伸）——所以左侧简述挨着 0.226 起排、
 * 右侧简述挨着 0.304 向左排，不再用估算字宽去猜名字边界，长 ID 也不会压到简述。
 */
const NAME_ANCHOR_LEFT_RATIO = 0.226;
const NAME_ANCHOR_RIGHT_RATIO = 0.304;
/** 简述再往内让一段：避免压住玩家名字/召唤师 ID（左右列镜像同量让位） */
const NOTE_SHIFT_RATIO = 0.03;
/** 名字线相对行中心的上移量（相对行高；名字在行内上半行） */
const ID_LINE_OFFSET = -0.277;
/** 称号字号相对行高 */
const TIER_FONT_RATIO = 0.22;
/** 名字线内侧留白带的终点（距面板外侧边的比例）：再往内就是英雄头像（左缘 ≈ 0.421 / 右缘 ≈ 0.430 反向），不可越界 */
const INNER_LIMIT_LEFT_RATIO = 0.395;
const INNER_LIMIT_RIGHT_RATIO = 0.415;
/** 行首称号胶囊距面板外侧边的固定留白（相对面板宽） */
const OUTER_PAD_RATIO = 0.012;
/** 行内简述的高度相对行高 */
const NOTE_HEIGHT_RATIO = 0.4;
/** 行首段位徽章字号相对行高（略小于称号胶囊） */
const RANK_FONT_RATIO = 0.2;

const RANK_TIER_ORDER = [
  "IRON",
  "BRONZE",
  "SILVER",
  "GOLD",
  "PLATINUM",
  "EMERALD",
  "DIAMOND",
  "MASTER",
  "GRANDMASTER",
  "CHALLENGER",
];
const RANK_DIV_ORDER: Record<string, number> = { IV: 1, III: 2, II: 3, I: 4 };

/** 段位强弱比较值：大段为主序，小段 IV<I 递增；大师以上不分小段 */
function rankStrength(raw: string): number {
  const [tier = "", div = ""] = raw.trim().toUpperCase().split(/\s+/);
  const tierIdx = RANK_TIER_ORDER.indexOf(tier);
  if (tierIdx < 0) return -1;
  return tierIdx * 10 + (RANK_DIV_ORDER[div] ?? 0);
}

function cleanRankText(raw?: string | null): string | null {
  const text = (raw ?? "").trim();
  if (!text || /未定级|未查询|隐藏|排位活跃/.test(text)) return null;
  return text;
}

interface TabRankSource {
  rankSolo?: string | null;
  rankFlex?: string | null;
  rankTier?: string;
  rankQueried?: boolean;
}

/**
 * Tab 计分板每行展示的段位（已本地化为中文，如「翡翠 IV」）：
 * - 单双排（队列 420）→ 单双段位，未定级显示「未定级」；
 * - 灵活组排（队列 440）→ 灵活段位，未定级显示「未定级」；
 * - 其它模式（匹配 / 大乱斗 / 海斗等）→ 单双与灵活里取最高的段位（同高优先单双）。
 * 未查询 / 隐藏 / 查询失败返回 null；老缓存没有分队列字段时退回 rankTier。
 */
export function tabRankFor(
  source: TabRankSource | undefined,
  queueId: number | null | undefined,
): string | null {
  if (!source || source.rankQueried === false) return null;
  const rawTier = (source.rankTier ?? "").trim();
  if (/未查询|隐藏|排位活跃/.test(rawTier)) return null;
  const solo = cleanRankText(source.rankSolo);
  const flex = cleanRankText(source.rankFlex);
  const legacy = cleanRankText(rawTier);
  const hasQueueFields = source.rankSolo !== undefined || source.rankFlex !== undefined;
  if (queueId === 420) {
    const picked = solo ?? (!hasQueueFields ? legacy : null);
    return picked ? formatRankTier(picked) : formatRankTier("未定级");
  }
  if (queueId === 440) {
    const picked = flex ?? (!hasQueueFields ? legacy : null);
    return picked ? formatRankTier(picked) : formatRankTier("未定级");
  }
  if (solo && flex) return formatRankTier(rankStrength(flex) > rankStrength(solo) ? flex : solo);
  return formatRankTier(solo ?? flex ?? legacy ?? "未定级");
}

export function tabGeometry(width: number, height: number): TabGeometry {
  const panelW = Math.round(height * PANEL_W_RATIO);
  const panelLeft = Math.round((width - panelW) / 2);
  const rowH = height * ROW_RATIO;
  const first = height * (PANEL_TOP_RATIO + HEADER_RATIO + ROW_RATIO / 2);
  const rows = Array.from({ length: 5 }, (_, i) => Math.round(first + i * rowH));
  return {
    panelLeft,
    panelRight: panelLeft + panelW,
    panelW,
    panelTop: Math.round(height * PANEL_TOP_RATIO),
    panelBottom: Math.round(height * PANEL_BOTTOM_RATIO),
    rowH,
    gap: Math.max(8, Math.round(height * 0.008)),
    rows,
  };
}

/** 详细战况框：紧贴计分板下沿、比计分板略窄，高度收在底部技能栏上方。 */
export function tabDetailRect(width: number, height: number) {
  const geo = tabGeometry(width, height);
  const w = Math.round(height * 0.965);
  return {
    x: Math.round((width - w) / 2),
    y: geo.panelBottom - 2,
    w,
    h: Math.max(220, Math.round(height * 0.21)),
  };
}

function tierColor(tier: string): TabColor {
  if (/通天|大腿/.test(tier)) return "gold";
  if (/上等/.test(tier)) return "aqua";
  if (/中等/.test(tier)) return "slate";
  return "danger";
}

interface TabScout {
  tier: string;
  winRate: number;
  kd: number;
}

/**
 * 行外小字：只说「胜率 + KD」（近 N 场综合 KD）。
 * 没有选人期战绩时退回海斗英雄胜率；完全没有数据时给「暂无战绩」而不是空白。
 */
export function tabNoteParts(scout: TabScout | null, heroWin: number | undefined): TabNotePart[] {
  if (scout) {
    const rate = Math.round(scout.winRate);
    const kd = scout.kd > 99.9 ? "99+" : scout.kd.toFixed(1);
    return [
      { text: "胜率 ", color: "sub" },
      { text: `${rate}%`, color: rate >= 50 ? "aqua" : "danger" },
      { text: " · KD ", color: "sub" },
      { text: kd, color: "ink" },
    ];
  }
  if (typeof heroWin === "number" && Number.isFinite(heroWin)) {
    const rate = Math.round(heroWin);
    return [
      { text: "英雄胜率 ", color: "sub" },
      { text: `${rate}%`, color: rate >= 50 ? "aqua" : "danger" },
    ];
  }
  return [{ text: "暂无战绩", color: "sub" }];
}

const NOTE_FONT = '"HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
const GAME_FONT = '"HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", sans-serif';

function encodePixels(canvas: HTMLCanvasElement): string {
  const ctx = canvas.getContext("2d")!;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let raw = "";
  for (let i = 0; i < data.length; i += 8192) raw += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(raw);
}

function measureParts(ctx: CanvasRenderingContext2D, parts: TabNotePart[], size: number): number[] {
  ctx.font = `500 ${size}px ${NOTE_FONT}`;
  return parts.map((p) => ctx.measureText(p.text).width);
}

function fitLastPart(ctx: CanvasRenderingContext2D, parts: TabNotePart[], maxW: number, size: number): TabNotePart[] {
  ctx.font = `500 ${size}px ${NOTE_FONT}`;
  let total = ctx.measureText(parts.map((p) => p.text).join("")).width;
  if (total <= maxW || parts.length === 0) return parts;
  const out = parts.map((p) => ({ ...p }));
  let guard = 0;
  while (total > maxW && guard++ < 40) {
    const last = out[out.length - 1];
    if (last.text.length <= 1) {
      if (out.length > 1) out.pop();
      else break;
    } else {
      last.text = last.text.slice(0, -1);
    }
    total = ctx.measureText(out.map((p) => p.text).join("")).width + ctx.measureText("…").width;
  }
  if (out.length > 0) out[out.length - 1].text += "…";
  return out;
}

/** 按游戏字体量一下玩家 ID 的像素宽（名字线校准用） */
function measureNameWidth(name: string, rowH: number): number {
  const font = Math.max(12, Math.round(rowH * TIER_FONT_RATIO));
  const probe = document.createElement("canvas");
  const ctx = probe.getContext("2d");
  if (!ctx) return name.length * font;
  ctx.font = `600 ${font}px ${GAME_FONT}`;
  return ctx.measureText(name).width;
}

/**
 * 行内简述的位置：玩家名与英雄头像之间的留白带。
 * 左列名字右对齐在 0.226 处，简述从其右缘起向右排；右列名字左对齐在 0.304 处，简述从其左缘起向左排。
 * 位置只由名字锚点决定，不依赖对玩家名字宽度的估算，长 ID 也不会被简述压住。
 */
export function noteSlot(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
): { x: number; y: number; w: number; h: number; align: "left" | "right" } | null {
  const geo = tabGeometry(bounds.width, bounds.height);
  const yCenter = geo.rows[rowIndex];
  if (yCenter === undefined) return null;
  const font = Math.max(12, Math.round(geo.rowH * TIER_FONT_RATIO));
  const gap = Math.max(6, Math.round(font * 0.45));
  const h = Math.max(18, Math.round(geo.rowH * NOTE_HEIGHT_RATIO));
  const y = Math.round(yCenter + geo.rowH * ID_LINE_OFFSET - h / 2);
  if (side === "left") {
    const x = Math.round(geo.panelLeft + geo.panelW * (NAME_ANCHOR_LEFT_RATIO + NOTE_SHIFT_RATIO) + gap);
    const limit = Math.round(geo.panelLeft + geo.panelW * INNER_LIMIT_LEFT_RATIO);
    return { x, y, w: Math.max(0, limit - x), h, align: "left" };
  }
  const right = Math.round(geo.panelRight - geo.panelW * (NAME_ANCHOR_RIGHT_RATIO + NOTE_SHIFT_RATIO) - gap);
  const limit = Math.round(geo.panelRight - geo.panelW * INNER_LIMIT_RIGHT_RATIO);
  return { x: limit, y, w: Math.max(0, right - limit), h, align: "right" };
}

/**
 * 画一条文字注释：透明底 + 深色细描边，落在名字线的行内留白带里。
 * 左列（align=left）从名字右缘向右排；右列（align=right）贴名字左缘向左排。
 */
function tabNote(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  parts: TabNotePart[],
): HudLabel | null {
  const slot = noteSlot(bounds, side, rowIndex);
  if (!slot || parts.length === 0) return null;
  const { h } = slot;
  const startSize = Math.max(11, Math.round(h * 0.5));
  const pad = Math.max(3, Math.round(h * 0.14));
  const maxW = slot.w - pad * 2;
  if (maxW < 24) return null;

  const probe = document.createElement("canvas");
  const measure = probe.getContext("2d")!;
  // 名字特别长时留白带变窄：先逐级缩小字号保证「胜率 · KD」完整显示，实在放不下才截断
  let size = startSize;
  for (; size > 11; size--) {
    measure.font = `500 ${size}px ${NOTE_FONT}`;
    if (measure.measureText(parts.map((p) => p.text).join("")).width <= maxW) break;
  }
  const fitted = fitLastPart(measure, parts, maxW, size);
  const widths = measureParts(measure, fitted, size);
  const total = widths.reduce((a, b) => a + b, 0);
  const w = Math.min(slot.w, Math.ceil(total) + pad * 2);
  const x = slot.align === "left" ? slot.x : slot.x + slot.w - w;
  const y = slot.y;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.font = `500 ${size}px ${NOTE_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  let cx = slot.align === "left" ? pad : w - pad - total;
  const cy = h * 0.52;
  const theme = getComputedStyle(document.documentElement);
  for (let i = 0; i < fitted.length; i++) {
    const color = theme.getPropertyValue(`--hud-${fitted[i].color}`).trim() || theme.getPropertyValue("--hud-ink").trim();
    if (!color) continue;
    // 先描深色边再填字：压在面板底纹上也读得清
    ctx.lineWidth = Math.max(1.5, Math.round(size * 0.16));
    ctx.strokeStyle = "rgba(3, 12, 18, 0.88)";
    ctx.strokeText(fitted[i].text, cx, cy);
    ctx.fillStyle = color;
    ctx.fillText(fitted[i].text, cx, cy);
    cx += widths[i];
  }
  return { x, y, w, h, pixels: encodePixels(canvas) };
}

/**
 * 称号胶囊的位置：每行行首的固定留白（左列贴面板左缘，右列贴右缘），与玩家 ID 同一条名字线；
 * 名字特别长时会往内收，避免压到 ID。
 */
export function tierTagBox(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  nameWidth: number,
  tagWidth: number,
): { x: number; y: number; w: number; h: number } | null {
  const geo = tabGeometry(bounds.width, bounds.height);
  const yCenter = geo.rows[rowIndex];
  if (yCenter === undefined) return null;
  const font = Math.max(12, Math.round(geo.rowH * TIER_FONT_RATIO));
  const padX = Math.max(5, Math.round(font * 0.5));
  const gap = Math.max(5, Math.round(font * 0.4));
  const h = Math.max(18, Math.round(font * 1.5));
  const w = Math.ceil(tagWidth) + padX * 2;
  const y = Math.round(yCenter + geo.rowH * ID_LINE_OFFSET - h / 2);
  const outerPad = Math.max(8, Math.round(geo.panelW * OUTER_PAD_RATIO));
  if (side === "left") {
    const edge = Math.round(geo.panelLeft + outerPad);
    // 左列名字右对齐：名字左缘 = 锚点 - 名字宽
    const nameLeft = Math.round(geo.panelLeft + geo.panelW * NAME_ANCHOR_LEFT_RATIO - nameWidth - gap);
    const x = Math.min(edge, Math.max(geo.panelLeft + 2, nameLeft - w));
    return { x, y, w, h };
  }
  const edge = Math.round(geo.panelRight - outerPad - w);
  // 右列名字左对齐：名字右缘 = 锚点 + 名字宽
  const nameRight = Math.round(geo.panelRight - geo.panelW * NAME_ANCHOR_RIGHT_RATIO + nameWidth + gap);
  const x = Math.max(edge, Math.min(geo.panelRight - 2 - w, nameRight));
  return { x, y, w, h };
}

interface TierTagSpec {
  name: string;
  tier: string;
  tone: TabColor;
}

function tierTagTextWidth(geo: TabGeometry, tier: string): number {
  const font = Math.max(12, Math.round(geo.rowH * TIER_FONT_RATIO));
  const probe = document.createElement("canvas");
  const measure = probe.getContext("2d")!;
  measure.font = `700 ${font}px ${NOTE_FONT}`;
  return Math.ceil(measure.measureText(tier).width);
}

interface RankBadgeParts {
  unranked: boolean;
  /** 中文大段名，如「翡翠」；未定级时为「未定级」 */
  tier: string;
  /** 小段罗马数字（IV / III / II / I），大师及以上为空 */
  division: string;
  crestUrl: string | null;
}

/** 把本地化段位文字拆成「徽章图像 + 小段数字」；未定级 / 无法识别时退回文字样式 */
export function rankBadgeParts(rankText: string): RankBadgeParts {
  const text = rankText.trim();
  const m = /^(黑铁|青铜|白银|黄金|铂金|翡翠|钻石|大师|宗师|王者)\s*(IV|III|II|I)?$/i.exec(text);
  if (!m) return { unranked: true, tier: text || "未定级", division: "", crestUrl: null };
  const tier = m[1];
  return {
    unranked: false,
    tier,
    division: (m[2] ?? "").toUpperCase(),
    crestUrl: getRankCrestUrl(tier),
  };
}

const rankCrestCache = new Map<string, { img: HTMLImageElement; ok: boolean; failed: boolean }>();
const rankCrestWaiters = new Map<string, Set<() => void>>();

/** 加载本地段位徽章 SVG；未就绪时登记回调，加载完成后由调用方触发重绘 */
function drawRankCrest(ctx: CanvasRenderingContext2D, url: string, x: number, y: number, size: number, onReady?: () => void): "ok" | "pending" | "failed" {
  let entry = rankCrestCache.get(url);
  if (!entry) {
    const img = new Image();
    const created = { img, ok: false, failed: false };
    entry = created;
    rankCrestCache.set(url, created);
    img.onload = () => {
      created.ok = true;
      const waiters = rankCrestWaiters.get(url);
      rankCrestWaiters.delete(url);
      if (waiters) for (const fn of waiters) fn();
    };
    img.onerror = () => {
      created.failed = true;
      rankCrestWaiters.delete(url);
    };
    img.src = url;
  }
  if (entry.ok && entry.img.naturalWidth > 0) {
    ctx.drawImage(entry.img, x, y, size, size);
    return "ok";
  }
  if (entry.failed) return "failed";
  if (onReady) {
    let set = rankCrestWaiters.get(url);
    if (!set) {
      set = new Set();
      rankCrestWaiters.set(url, set);
    }
    set.add(onReady);
  }
  return "pending";
}

function rankBadgeHeight(geo: TabGeometry): number {
  const font = Math.max(12, Math.round(geo.rowH * RANK_FONT_RATIO));
  const pillFont = Math.max(12, Math.round(geo.rowH * TIER_FONT_RATIO));
  return Math.max(Math.round(font * 1.5), Math.round(pillFont * 1.5), 20);
}

/**
 * 行首段位徽章的位置：紧跟在档位胶囊内侧（没有胶囊时贴外侧边同一位置），与 ID 同一条名字线；
 * 会撞到玩家 ID 时返回 null（宁可不显示也不压名字）。
 */
export function rankTagBox(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  nameWidth: number,
  pillWidth: number,
  badgeWidth: number,
): { x: number; y: number; w: number; h: number } | null {
  const geo = tabGeometry(bounds.width, bounds.height);
  const yCenter = geo.rows[rowIndex];
  if (yCenter === undefined) return null;
  const font = Math.max(12, Math.round(geo.rowH * RANK_FONT_RATIO));
  const gap = Math.max(5, Math.round(font * 0.4));
  const h = rankBadgeHeight(geo);
  const w = Math.ceil(badgeWidth);
  const y = Math.round(yCenter + geo.rowH * ID_LINE_OFFSET - h / 2);
  const outerPad = Math.max(8, Math.round(geo.panelW * OUTER_PAD_RATIO));
  const offset = pillWidth > 0 ? pillWidth + gap : 0;
  if (side === "left") {
    const x = Math.round(geo.panelLeft + outerPad + offset);
    const nameLeft = Math.round(geo.panelLeft + geo.panelW * NAME_ANCHOR_LEFT_RATIO - nameWidth - gap);
    if (x + w > nameLeft) return null;
    return { x, y, w, h };
  }
  const rightEdge = Math.round(geo.panelRight - outerPad - offset);
  const nameRight = Math.round(geo.panelRight - geo.panelW * NAME_ANCHOR_RIGHT_RATIO + nameWidth + gap);
  const x = rightEdge - w;
  if (x < nameRight) return null;
  return { x, y, w, h };
}

/** 量一段文字在指定字体下的宽度（无 DOM 时按字符数估算） */
function measureTextWidth(text: string, fontSpec: string, fallbackCharW: number): number {
  if (typeof document === "undefined") return Math.ceil(text.length * fallbackCharW);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return Math.ceil(text.length * fallbackCharW);
  ctx.font = fontSpec;
  return Math.ceil(ctx.measureText(text).width);
}

/**
 * 每行行首的段位徽章：深色半透明小胶囊 + 本地段位徽章图像 + 两字段位简称 + 小段罗马数字（如翡翠 IV）。
 * 未定级没有对应徽章图，用浅灰小字显示「未定级」；徽章图异步加载完成后回调重绘。
 */
function rankBadge(
  bounds: { width: number; height: number },
  geo: TabGeometry,
  side: "left" | "right",
  rowIndex: number,
  nameWidth: number,
  pillWidth: number,
  text: string,
  onReady?: () => void,
): HudLabel | null {
  const parts = rankBadgeParts(text);
  const font = Math.max(12, Math.round(geo.rowH * TIER_FONT_RATIO));
  const divFont = Math.max(10, Math.round(font * 0.78));
  const h = rankBadgeHeight(geo);
  const iconSize = Math.round(h * 0.82);
  const padX = Math.max(4, Math.round(font * 0.3));
  const iconGap = Math.max(2, Math.round(font * 0.18));
  const tierW = parts.unranked ? 0 : measureTextWidth(parts.tier, `600 ${divFont}px ${NOTE_FONT}`, divFont);
  const divGap = parts.division ? Math.max(2, Math.round(font * 0.14)) : 0;
  const divW = parts.division ? measureTextWidth(parts.division, `700 ${divFont}px ${NOTE_FONT}`, divFont) : 0;
  const textW = parts.unranked ? measureTextWidth(text, `600 ${font}px ${GAME_FONT}`, font) : 0;
  const width = parts.unranked
    ? textW + padX * 2
    : padX + iconSize + iconGap + tierW + divGap + divW + padX;
  const box = rankTagBox(bounds, side, rowIndex, nameWidth, pillWidth, width);
  if (!box) return null;
  const { w } = box;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const theme = getComputedStyle(document.documentElement);
  const ink = theme.getPropertyValue("--hud-ink").trim();
  const sub = theme.getPropertyValue("--hud-sub").trim() || ink;
  if (!ink) return null;

  const r = Math.max(4, Math.round(h * 0.32));
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, r);
  ctx.fillStyle = "rgba(4, 12, 20, 0.74)";
  ctx.fill();
  ctx.lineWidth = Math.max(1.2, Math.round(h * 0.06));
  ctx.strokeStyle = "rgba(240, 230, 210, 0.3)";
  ctx.stroke();

  if (parts.unranked) {
    ctx.font = `600 ${font}px ${GAME_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = sub;
    ctx.fillText(text, w / 2, h * 0.53);
    return { ...box, pixels: encodePixels(canvas) };
  }

  const ix = padX;
  const iy = Math.round((h - iconSize) / 2);
  const state = drawRankCrest(ctx, parts.crestUrl!, ix, iy, iconSize, onReady);
  if (state === "failed") {
    // 徽章资源缺失时退回文字，不留下空洞
    ctx.font = `600 ${font}px ${GAME_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = ink;
    ctx.fillText(parts.tier, w / 2, h * 0.53);
    return { ...box, pixels: encodePixels(canvas) };
  }
  if (state === "pending") {
    // 加载中的占位：淡淡的圆形底，避免徽章位忽空忽有
    ctx.beginPath();
    ctx.arc(ix + iconSize / 2, h / 2, iconSize * 0.4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(240, 230, 210, 0.16)";
    ctx.fill();
  }
  const tx = ix + iconSize + iconGap;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = ink;
  ctx.font = `600 ${divFont}px ${NOTE_FONT}`;
  ctx.fillText(parts.tier, tx, h * 0.53);
  if (parts.division) {
    ctx.font = `700 ${divFont}px ${NOTE_FONT}`;
    ctx.fillStyle = sub;
    ctx.fillText(parts.division, tx + tierW + divGap, h * 0.53);
  }
  return { ...box, pixels: encodePixels(canvas) };
}

/** 每行行首的称号小胶囊：深色半透明底 + 档位色描边与字色。 */
function tierTag(
  bounds: { width: number; height: number },
  geo: TabGeometry,
  side: "left" | "right",
  rowIndex: number,
  nameWidth: number,
  spec: TierTagSpec,
): HudLabel | null {
  const font = Math.max(12, Math.round(geo.rowH * TIER_FONT_RATIO));
  const tagWidth = tierTagTextWidth(geo, spec.tier);
  const box = tierTagBox(bounds, side, rowIndex, nameWidth, tagWidth);
  if (!box) return null;
  const { w, h } = box;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const theme = getComputedStyle(document.documentElement);
  const color = theme.getPropertyValue(`--hud-${spec.tone}`).trim() || theme.getPropertyValue("--hud-ink").trim();
  if (!color) return null;
  const r = Math.max(4, Math.round(h * 0.32));
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, r);
  ctx.fillStyle = "rgba(4, 12, 20, 0.74)";
  ctx.fill();
  ctx.lineWidth = Math.max(1.2, Math.round(h * 0.06));
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.font = `700 ${font}px ${NOTE_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = color;
  ctx.fillText(spec.tier, w / 2, h * 0.53);
  return { ...box, pixels: encodePixels(canvas) };
}

interface TabLabelOptions {
  slots: LobbySlotAnalysis[];
  queueId: number | null | undefined;
  tiers?: HorseTierRule[];
  mirrored?: boolean;
  /** 段位徽章图像加载完成后回调，触发调用方重绘 */
  onRankIconReady?: () => void;
}

function noteTeam(
  team: LiveTeam,
  side: "left" | "right",
  live: LiveGame,
  opts: TabLabelOptions,
  geo: TabGeometry,
  bounds: { width: number; height: number },
  out: HudLabel[],
) {
  const players = live.players.filter((p) => p.team === team).slice(0, 5);
  players.forEach((p, i) => {
    const slot =
      opts.slots.find((s) => s.championName === p.championCn && s.team === (p.team === "ORDER" ? "blue" : "red")) ??
      opts.slots.find((s) => s.championName === p.championCn);
    let scout: TabScout | null = null;
    if (slot) {
      const agg = aggregateScoutScore(selectQueueMatches(slot.matches, opts.queueId), opts.tiers);
      if (agg.validCount > 0) {
        scout = { tier: agg.tier.label, winRate: agg.winRate, kd: agg.kdaRatio };
      }
    }
    const heroWin = mayhem(p.championName)?.win;
    const parts = tabNoteParts(scout, heroWin);
    const nameWidth = measureNameWidth(p.name, geo.rowH);
    const label = tabNote(bounds, side, i, parts);
    if (label) out.push(label);
    let pillWidth = 0;
    if (scout) {
      pillWidth = tierTagBox(bounds, side, i, nameWidth, tierTagTextWidth(geo, scout.tier))?.w ?? 0;
      const tag = tierTag(bounds, geo, side, i, nameWidth, { name: p.name, tier: scout.tier, tone: tierColor(scout.tier) });
      if (tag) out.push(tag);
    }
    const rankText = tabRankFor(slot, opts.queueId);
    if (rankText) {
      const rank = rankBadge(bounds, geo, side, i, nameWidth, pillWidth, rankText, opts.onRankIconReady);
      if (rank) out.push(rank);
    }
  });
}

/**
 * 计分板两列归属：
 * - 游戏默认开启「记分板使用镜像布局」（`game.cfg` `[HUD] MirroredScoreboard=1`）时，
 *   计分板按己方视角镜像，己方永远在左列、敌方在右列；
 * - 关掉镜像布局（=0）时按固定蓝左红右排：ORDER 在左、CHAOS 在右。
 * （旧实现把 1 当成「己方去右列」，正好和游戏实际相反，导致简述和称号都跑到对面。）
 */
export function tabSidesFor(
  allyTeam: LiveTeam,
  mirrored: boolean,
): { allySide: "left" | "right"; enemySide: "left" | "right" } {
  const allyOnLeft = mirrored || allyTeam === "ORDER";
  return allyOnLeft
    ? { allySide: "left", enemySide: "right" }
    : { allySide: "right", enemySide: "left" };
}

/**
 * 生成整局 10 人的 Tab 注释 + 档位称号（原生 label 列表）。
 * ORDER / CHAOS 各占一列，己方默认在左列（详见 tabSidesFor）。
 */
export function buildTabLabels(
  bounds: { width: number; height: number },
  live: LiveGame,
  opts: TabLabelOptions,
): HudLabel[] {
  const geo = tabGeometry(bounds.width, bounds.height);
  const selfPlayer =
    findSelfPlayer(live) ??
    live.players.find((p) => opts.slots.some((s) => s.isSelf && s.championName === p.championCn));
  const allyTeam: LiveTeam = selfPlayer?.team ?? "ORDER";
  const enemyTeam: LiveTeam = allyTeam === "ORDER" ? "CHAOS" : "ORDER";
  const { allySide, enemySide } = tabSidesFor(allyTeam, Boolean(opts.mirrored));
  const out: HudLabel[] = [];
  noteTeam(allyTeam, allySide, live, opts, geo, bounds, out);
  noteTeam(enemyTeam, enemySide, live, opts, geo, bounds, out);
  return out;
}

/** 供预览中心渲染示例注释（真实几何 + 真实画字函数） */
export function demoNote(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  parts: TabNotePart[],
): HudLabel | null {
  return tabNote(bounds, side, rowIndex, parts);
}

/** 供预览中心渲染示例称号标签（真实几何 + 真实画字函数） */
export function demoTierTag(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  name: string,
  tier: string,
): HudLabel | null {
  const geo = tabGeometry(bounds.width, bounds.height);
  return tierTag(bounds, geo, side, rowIndex, measureNameWidth(name, geo.rowH), {
    name,
    tier,
    tone: tierColor(tier),
  });
}

/** 供预览中心渲染示例段位徽章（真实几何 + 真实画图函数；pillTier 为空时贴外侧边） */
export function demoRankTag(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  name: string,
  pillTier: string,
  rankText: string,
  onIconReady?: () => void,
): HudLabel | null {
  const geo = tabGeometry(bounds.width, bounds.height);
  const nameWidth = measureNameWidth(name, geo.rowH);
  const pillWidth = pillTier
    ? tierTagBox(bounds, side, rowIndex, nameWidth, tierTagTextWidth(geo, pillTier))?.w ?? 0
    : 0;
  return rankBadge(bounds, geo, side, rowIndex, nameWidth, pillWidth, rankText, onIconReady);
}
