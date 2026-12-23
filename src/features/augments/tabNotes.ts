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
 * 实机核实：左列玩家名在头像与 KDA 之间（约 0.16~0.28），右侧留白带在装备上方（0.301~0.418）；
 * 右列名字左对齐到 0.304，简述紧贴名字左侧（落在 KDA 上方），不压名字。
 */
const NAME_ANCHOR_LEFT_RATIO = 0.255;
const NAME_ANCHOR_RIGHT_RATIO = 0.304;
/**
 * 简述相对名字锚点的让位（距面板外侧边的比例，相对面板宽）：
 * - 左列放在 0.301~0.418 装备上方留白带，避开左侧玩家 ID；
 * - 右列紧贴名字左侧（只留 gap 与内边距），落在名字前的 KDA 上方。
 */
const NOTE_SHIFT_LEFT_RATIO = 0.046;
const NOTE_SHIFT_RIGHT_RATIO = 0;
/** 名字线相对行中心的上移量（相对行高；名字在行内上半行） */
const ID_LINE_OFFSET = -0.277;
/** 称号字号相对行高 */
const TIER_FONT_RATIO = 0.175;
/** 名字线内侧留白带的终点（距面板外侧边的比例），不可越过头像/中线 */
const INNER_LIMIT_LEFT_RATIO = 0.418;
const INNER_LIMIT_RIGHT_RATIO = 0.43;
/** 行内「段位 + 档位」徽章区起点（头像右缘之后、玩家 ID 之前，相对面板宽） */
const TAG_BAND_START_LEFT_RATIO = 0.184;
/** 右列计分板同样是「英雄头像 → KDA 留白 → 玩家 ID」，起点在右半面板 0.625 处（名字左侧） */
const TAG_BAND_START_RIGHT_RATIO = 0.625;
/** 行内简述的高度相对行高 */
const NOTE_HEIGHT_RATIO = 0.4;
/** 段位徽章字号相对行高（略小于称号胶囊） */
const RANK_FONT_RATIO = 0.165;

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
 * 统一显示玩家主段位——单双排优先，单双未定级才回退灵活组排（与选人页 / 客户端资料口径一致）。
 * 之前按当前队列取（灵活组排显示灵活段位），会出现「客户端里是翡翠 IV、Tab 里却显示灵活铂金 I」
 * 的错位，尤其是主玩单双的玩家会以为段位查错了。
 * 未查询 / 隐藏 / 查询失败返回 null；老缓存没有分队列字段时退回 rankTier。
 */
export function tabRankFor(
  source: TabRankSource | undefined,
  _queueId?: number | null,
): string | null {
  if (!source || source.rankQueried === false) return null;
  const rawTier = (source.rankTier ?? "").trim();
  if (/未查询|隐藏|排位活跃/.test(rawTier)) return null;
  const solo = cleanRankText(source.rankSolo);
  const flex = cleanRankText(source.rankFlex);
  const legacy = cleanRankText(rawTier);
  const hasQueueFields = source.rankSolo !== undefined || source.rankFlex !== undefined;
  const picked = solo ?? flex ?? (!hasQueueFields ? legacy : null);
  return formatRankTier(picked ?? "未定级");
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

/** 战况洞察条：紧跟计分板下方（0.665H），高度 0.088H，停在底部 Buff 状态栏上方不遮挡。 */
export function tabDetailRect(width: number, height: number) {
  tabGeometry(width, height);
  const w = Math.round(height * 0.965);
  return {
    x: Math.round((width - w) / 2),
    y: Math.round(height * 0.665),
    w,
    h: Math.max(84, Math.round(height * 0.088)),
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
    const x = Math.round(geo.panelLeft + geo.panelW * (NAME_ANCHOR_LEFT_RATIO + NOTE_SHIFT_LEFT_RATIO) + gap);
    const limit = Math.round(geo.panelLeft + geo.panelW * INNER_LIMIT_LEFT_RATIO);
    return { x, y, w: Math.max(0, limit - x), h, align: "left" };
  }
  const right = Math.round(geo.panelRight - geo.panelW * (NAME_ANCHOR_RIGHT_RATIO + NOTE_SHIFT_RIGHT_RATIO) - gap);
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
  const startSize = Math.max(10, Math.round(h * 0.5));
  const pad = Math.max(3, Math.round(h * 0.14));
  const maxW = slot.w - pad * 2;
  if (maxW < 24) return null;

  const probe = document.createElement("canvas");
  const measure = probe.getContext("2d")!;
  // 字号固定按行高算，左右两列 / 10 行全部一致；不再按文本宽度自动缩小（以前右侧留白带窄，
  // 每行缩到的字号不一样，同排看起来忽大忽小）。真放不下时只截断尾部并加省略号。
  const size = startSize;
  measure.font = `500 ${size}px ${NOTE_FONT}`;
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
 * 称号胶囊的位置：放在头像右缘与玩家 ID 之间的留白带（约 0.168~0.302 面板宽，即 KDA 上方），
 * 右列对称镜像。不挡面板外侧，也不压玩家名字。
 */
export function tierTagBox(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  _nameWidth: number,
  tagWidth: number,
): { x: number; y: number; w: number; h: number } | null {
  const geo = tabGeometry(bounds.width, bounds.height);
  const yCenter = geo.rows[rowIndex];
  if (yCenter === undefined) return null;
  const font = Math.max(10, Math.round(geo.rowH * TIER_FONT_RATIO));
  const padX = Math.max(4, Math.round(font * 0.45));
  const h = Math.max(16, Math.round(font * 1.48));
  const w = Math.ceil(tagWidth) + padX * 2;
  const y = Math.round(yCenter + geo.rowH * ID_LINE_OFFSET - h / 2);
  if (side === "left") {
    const x = Math.round(geo.panelLeft + geo.panelW * TAG_BAND_START_LEFT_RATIO);
    return { x, y, w, h };
  }
  const x = Math.round(geo.panelLeft + geo.panelW * TAG_BAND_START_RIGHT_RATIO);
  return { x, y, w, h };
}

interface TierTagSpec {
  name: string;
  tier: string;
  tone: TabColor;
}

function tierTagTextWidth(geo: TabGeometry, tier: string): number {
  const font = Math.max(10, Math.round(geo.rowH * TIER_FONT_RATIO));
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
  const font = Math.max(10, Math.round(geo.rowH * RANK_FONT_RATIO));
  const pillFont = Math.max(10, Math.round(geo.rowH * TIER_FONT_RATIO));
  return Math.max(Math.round(font * 1.48), Math.round(pillFont * 1.48), 16);
}

/**
 * 段位徽章的位置：紧跟在称号胶囊内侧（都在头像右缘与玩家 ID 之间的 KDA 上方留白带里），
 * 右列对称镜像。
 */
export function rankTagBox(
  bounds: { width: number; height: number },
  side: "left" | "right",
  rowIndex: number,
  _nameWidth: number,
  pillWidth: number,
  badgeWidth: number,
): { x: number; y: number; w: number; h: number } | null {
  const geo = tabGeometry(bounds.width, bounds.height);
  const yCenter = geo.rows[rowIndex];
  if (yCenter === undefined) return null;
  const font = Math.max(10, Math.round(geo.rowH * RANK_FONT_RATIO));
  const gap = Math.max(4, Math.round(font * 0.34));
  const h = rankBadgeHeight(geo);
  const w = Math.ceil(badgeWidth);
  const y = Math.round(yCenter + geo.rowH * ID_LINE_OFFSET - h / 2);
  const offset = pillWidth > 0 ? pillWidth + gap : 0;
  if (side === "left") {
    const x = Math.round(geo.panelLeft + geo.panelW * TAG_BAND_START_LEFT_RATIO + offset);
    if (x + w > geo.panelLeft + geo.panelW * 0.415) return null;
    return { x, y, w, h };
  }
  const x = Math.round(geo.panelLeft + geo.panelW * TAG_BAND_START_RIGHT_RATIO + offset);
  if (x + w > geo.panelLeft + geo.panelW * 0.755) return null;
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
  const font = Math.max(10, Math.round(geo.rowH * TIER_FONT_RATIO));
  const divFont = Math.max(9, Math.round(font * 0.8));
  const h = rankBadgeHeight(geo);
  const iconSize = Math.round(h * 0.78);
  const padX = Math.max(4, Math.round(font * 0.28));
  const iconGap = Math.max(2, Math.round(font * 0.16));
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

  const r = Math.max(6, Math.round(h * 0.35));
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, r);
  ctx.fillStyle = "rgba(8, 17, 27, 0.86)";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(240, 230, 210, 0.22)";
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
  const font = Math.max(10, Math.round(geo.rowH * TIER_FONT_RATIO));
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
  const r = Math.max(6, Math.round(h * 0.35));
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, r);
  ctx.fillStyle = "rgba(8, 17, 27, 0.86)";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.65;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.globalAlpha = 1;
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
    void heroWin;
    const nameWidth = measureNameWidth(p.name, geo.rowH);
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
 * 计分板两列归属（实机核对）：
 * - 计分板固定蓝方（ORDER）在左列、红方（CHAOS）在右列，与自己是蓝方还是红方无关；
 * - `MirroredScoreboard` 只控制右列面板本身的镜像排布（头像贴右缘），不会把己方整列挪到左边。
 * 之前误把镜像开关当成「己方永远在左」，红方对局会把己方数据整列标到对手头上。
 */
export function tabSidesFor(
  allyTeam: LiveTeam,
  _mirrored?: boolean,
): { allySide: "left" | "right"; enemySide: "left" | "right" } {
  return allyTeam === "ORDER"
    ? { allySide: "left", enemySide: "right" }
    : { allySide: "right", enemySide: "left" };
}

/**
 * 生成整局 10 人的 Tab 注释 + 档位称号（原生 label 列表）。
 * 蓝方（ORDER）在左列、红方（CHAOS）在右列；己方在哪边按自己所属阵营自动跟随。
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
