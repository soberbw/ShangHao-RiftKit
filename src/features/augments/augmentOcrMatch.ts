import snapshot from "@/data/generatedMayhem.json";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { cardInsight, mayhem, haidouHeroTier } from "@/data/haidouData";
import { HAIDOU_AUGMENT_STATS } from "@/data/generatedHaidou";
import {
  getHaidouAugmentStat,
  haidouAugmentGrade,
} from "@/data/haidouData";
import type { OcrCapture, OcrLine } from "@/services/bridge";

/** 一个候选海克斯的评级结果 */
interface AugmentOcrMatch {
  /** OCR 识别出的原文 */
  raw: string;
  /** 匹配到的海克斯名（未匹配到时为空） */
  name: string;
  matched: boolean;
  grade?: "S" | "A" | "B" | "C";
  winRate?: number;
  pick?: number;
  trap?: boolean;
  caution?: string;
  route?: string;
  tier?: string;
  description?: string;
  icon?: string;
  /** 匹配置信度 0–1，用于过滤明显错误的匹配 */
  confidence: number;
}

export interface AugmentOcrResult {
  available: boolean;
  message: string;
  matches: AugmentOcrMatch[];
  /** 三选一里评级最高的那一个（按胜率），供 UI 标「首选」 */
  recommendedIndex: number;
}

/** 归一化：去空白/标点/全角，OCR 常把中文之间插空格或用错标点。 */
export function normalizeOcrText(input: string): string {
  return input
    .replace(/[\s\u3000]/g, "")
    .replace(/[，。！？、；：""''（）《》【】()[\]"'.,!?;:]/g, "")
    .toLowerCase();
}

/** 莱文斯坦编辑距离，用于容错 OCR 的个别错字。 */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

interface NameEntry {
  name: string;
  key: string;
}

let cachedNames: NameEntry[] | null = null;
function allAugmentNames(): NameEntry[] {
  if (!cachedNames) {
    const seen = new Set<string>();
    cachedNames = [];
    for (const key of [...Object.keys(snapshot.tiers), ...Object.keys(HAIDOU_AUGMENT_STATS)]) {
      const norm = normalizeOcrText(key);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      cachedNames.push({ name: key, key: norm });
    }
  }
  return cachedNames;
}

/** 归一化掉「任务：/升级：」前缀，用于跨数据源对名字（虎牙表里部分海克斯带前缀） */
function stripAugmentPrefix(name: string): string {
  return normalizeOcrText(name.replace(/^(任务|升级)\s*[:：]\s*/, ""));
}

let globalStatIndex: Map<string, { winRate: number; description?: string; icon?: string }> | null = null;
function globalStatMap() {
  if (!globalStatIndex) {
    globalStatIndex = new Map();
    for (const [key, stat] of Object.entries(HAIDOU_AUGMENT_STATS)) {
      const k = stripAugmentPrefix(key);
      if (!globalStatIndex.has(k)) globalStatIndex.set(k, stat);
      const exact = normalizeOcrText(key);
      if (!globalStatIndex.has(exact)) globalStatIndex.set(exact, stat);
    }
  }
  return globalStatIndex;
}

/**
 * 全局海克斯胜率（全英雄汇总）。先精确查，再按去前缀后的名字查。
 * 英雄级样本缺失时用它兜底，避免三选一里某张卡什么数据都没有。
 */
function globalAugmentStat(name: string) {
  return getHaidouAugmentStat(name) ?? globalStatMap().get(stripAugmentPrefix(name)) ?? null;
}

/** 把一段 OCR 文字匹配到最接近的海克斯名。
 * 规则：完全相等 > 包含（OCR 行里常带序号/多余字）> 编辑距离容错。
 * 短名字（≤2 字）要求严格相等，避免「双刀」误配一堆。
 */
export function matchAugmentName(raw: string): { name: string; confidence: number } | null {
  const key = normalizeOcrText(raw);
  if (!key) return null;
  const names = allAugmentNames();

  // 1) 完全相等
  const exact = names.find((e) => e.key === key);
  if (exact) return { name: exact.name, confidence: 1 };

  // 2) 包含：OCR 行可能是「1 双刀流」或「双刀流 增伤」
  const containing = names.filter((e) => e.key.length >= 2 && key.includes(e.key));
  if (containing.length === 1) {
    return { name: containing[0].name, confidence: 0.9 };
  }
  if (containing.length > 1) {
    // 取最长的那个，避免短名抢匹配
    containing.sort((a, b) => b.key.length - a.key.length);
    return { name: containing[0].name, confidence: 0.82 };
  }

  // 3) 编辑距离容错：只在长度接近时比较，长名字允许 1–2 个错字
  let best: { name: string; dist: number; ratio: number } | null = null;
  for (const e of names) {
    const lenDiff = Math.abs(e.key.length - key.length);
    if (lenDiff > 2) continue;
    const dist = editDistance(key, e.key);
    const ratio = dist / Math.max(e.key.length, key.length);
    if (ratio > 0.34) continue;
    if (!best || ratio < best.ratio) best = { name: e.name, dist, ratio };
  }
  if (best) {
    return { name: best.name, confidence: Math.max(0.4, 1 - best.ratio) };
  }
  return null;
}

/** 把一次 OCR 抓图结果转成可直接展示的评级列表。 */
export function buildAugmentOcrResult(capture: OcrCapture, champion?: number): AugmentOcrResult {
  const matches: AugmentOcrMatch[] = capture.lines.map((line: OcrLine) => {
    const hit = matchAugmentName(line.text);
    if (!hit) {
      return {
        raw: line.text,
        name: "",
        matched: false,
        confidence: 0,
      };
    }
    const stat = globalAugmentStat(hit.name);
    const insight = champion ? cardInsight(champion, hit.name) : undefined;
    // 英雄级样本满 100 场（reliable）才采信：样本太少时胜率 / 选取率抖动大（例如 98 场、选取 0.0%），
    // 退回全英雄均值补齐评级与胜率并标注口径，不给出「—」这种看不懂的空档位
    const useHero =
      insight?.reliable === true && typeof insight.win === "number" && Number.isFinite(insight.win);
    return {
      raw: line.text,
      name: hit.name,
      matched: true,
      confidence: hit.confidence,
      grade: useHero ? insight?.grade : stat ? haidouAugmentGrade(stat.winRate) : undefined,
      winRate: useHero ? insight?.win : stat?.winRate,
      pick: useHero ? insight?.pick : undefined,
      trap: useHero ? insight?.trap : undefined,
      caution: useHero ? insight?.caution : undefined,
      route: !useHero && stat ? "全英雄均值" : undefined,
      description: stat?.description,
      icon: stat?.icon,
    };
  });

  // 推荐 = 匹配成功里胜率最高的那张卡的原始行序号
  let recommendedIndex = -1;
  let bestRate = -Infinity;
  matches.forEach((m, i) => {
    if (m.matched && !m.trap && !m.caution && (!champion || (m.grade && m.grade !== "C")) && typeof m.winRate === "number" && m.winRate > bestRate) {
      bestRate = m.winRate;
      recommendedIndex = i;
    }
  });

  return {
    available: capture.available,
    message: capture.message,
    matches,
    recommendedIndex,
  };
}

/** 同一水平带至少两个可信、不同的卡名才亮起，避免普通游戏文字误触。 */
export function cardLabels(capture: OcrCapture, champion?: number, draft = false) {
  const result = buildAugmentOcrResult(capture, champion);
  if (draft) {
    result.matches = capture.lines.map(({ text }) => {
      const key = normalizeOcrText(text);
      const exact = CHAMPIONS_DB.find((c) => key === normalizeOcrText(c.title) || key === normalizeOcrText(c.name));
      // 小号称号易漏一个字。只接受唯一近似项，并要求同排另一张有精确命中。
      const near = !exact && key.length >= 3 && key.length <= 7
        ? CHAMPIONS_DB.filter((c) => c.title.length >= 4 && editDistance(key, normalizeOcrText(c.title)) === 1)
        : [];
      const hero = exact ?? (near.length === 1 ? near[0] : undefined);
      const sample = hero && mayhem(hero.id);
      if (!hero || !sample) return { raw: text, matched: false, confidence: 0, name: "" };
      return { raw: text, matched: true, confidence: exact ? 1 : 0.92, name: hero.name, tier: haidouHeroTier(sample.win),
        route: sample.route, winRate: sample.win };
    });
  }
  if (!result.available) return [];
  const allCandidates = result.matches.map((m, i) => ({ ...m, ...capture.lines[i] }))
    .filter((m) => m.matched
      && (draft || normalizeOcrText(m.text).length <= normalizeOcrText(m.name).length + 2)
      && m.centerX >= 0 && m.centerX <= 1 && m.centerY >= 0 && m.centerY <= 1);
  const hits = allCandidates.filter((m) => m.confidence >= 0.9);
  let best: typeof hits = [];
  for (const base of hits) {
    const row: typeof hits = [];
    for (const hit of hits.filter((m) => Math.abs(m.centerY - base.centerY) < 0.082)
      .sort((a, b) => b.confidence - a.confidence)) {
      if (row.some((r) => r.name === hit.name || Math.abs(r.centerX - hit.centerX) < 0.19)) continue;
      row.push(hit);
    }
    if (row.length > best.length) best = row;
  }
  if (draft && !best.some((item) => item.confidence === 1)) return [];
  // 如果同排已经稳稳命中 2 张卡，说明三选一界面确实开着：在同一水平带里放宽第 3 张卡的容错门槛（>= 0.65），补全漏掉的那张卡
  if (!draft && best.length === 2) {
    const bandY = (best[0].centerY + best[1].centerY) / 2;
    for (const cand of allCandidates
      .filter((m) => m.confidence >= 0.65 && Math.abs(m.centerY - bandY) < 0.082)
      .sort((a, b) => b.confidence - a.confidence)) {
      if (best.some((r) => r.name === cand.name || Math.abs(r.centerX - cand.centerX) < 0.19)) continue;
      best.push(cand);
      if (best.length >= 3) break;
    }
  }
  return best.length >= 2 && best.length <= 4 ? best.sort((a, b) => a.centerX - b.centerX) : [];
}
