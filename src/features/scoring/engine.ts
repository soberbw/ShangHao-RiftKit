import type {
  ChampionArchetype,
  GameModeId,
  HorseTierRule,
  LaneRole,
  MatchParticipantStats,
  PlayerScoreResult,
  ScoreBreakdownItem,
} from "@/types/domain";

export const SCORING_RULE_VERSION = "sh-lol-score-v3.0.0";

/**
 * 评分规则版本历史。
 * v3.0.0 收敛为紧凑三位数 150~999 非线性战力分制（基准 500 分），兼顾梯度区分度与战报单行紧凑展示。
 * 跨版本分数**不可直接比较**：算法变化会表现为「水平突然变化」，比较时必须先重算。
 */
export function isScoreComparable(a: string, b: string): boolean {
  return a === b;
}

export const HORSE_TIER_LABEL_PRESETS: Array<{
  id: string;
  label: string;
  labels: readonly [string, string, string, string, string, string];
}> = [
  {
    id: "classic3",
    label: "马匹三字",
    labels: ["通天代", "纯大腿", "上等马", "中等马", "下等马", "小牛马"],
  },
  {
    id: "plain2",
    label: "直白两字",
    labels: ["真神", "粗腿", "稳健", "普通", "一般", "坐牢"],
  },
  {
    id: "fun3",
    label: "趣味三字",
    labels: ["大魔王", "强力腿", "靠谱哥", "正常人", "下饭王", "真坐牢"],
  },
];

export const DEFAULT_HORSE_TIERS: HorseTierRule[] = [
  { id: "tongtian", label: "通天代", minScore: 780, color: "#9333ea", description: "近期数据极为突出（纯趣味称号，非代练认定）" },
  { id: "xiaodai", label: "纯大腿", minScore: 680, color: "#18b66a", description: "稳定凯瑞全场，节奏压制力强" },
  { id: "shang", label: "上等马", minScore: 580, color: "#4da3ff", description: "稳定高于均值，对线团战可靠" },
  { id: "zhong", label: "中等马", minScore: 470, color: "#64748b", description: "发挥中规中矩，偶有起伏" },
  { id: "xia", label: "下等马", minScore: 370, color: "#f59e0b", description: "近期状态偏低，建议稳健发育" },
  { id: "niuma", label: "小牛马", minScore: 0, color: "#ef4444", description: "近期连续受挫，注意调整心态与站位" },
];

export function applyHorseTierPreset(
  tiers: HorseTierRule[],
  labels: readonly string[],
): HorseTierRule[] {
  return tiers.map((t, i) => ({
    ...t,
    label: labels[i] ?? t.label,
  }));
}

interface RoleWeights {
  kdaWeight: number;
  kpWeight: number;
  dmgShareWeight: number;
  tankWeight: number;
  utilWeight: number;
  econWeight: number;
  visionWeight: number;
}

const ROLE_WEIGHT_TABLE: Record<LaneRole, RoleWeights> = {
  TOP: { kdaWeight: 0.24, kpWeight: 0.16, dmgShareWeight: 0.2, tankWeight: 0.16, utilWeight: 0.04, econWeight: 0.14, visionWeight: 0.06 },
  JUNGLE: { kdaWeight: 0.24, kpWeight: 0.24, dmgShareWeight: 0.16, tankWeight: 0.1, utilWeight: 0.06, econWeight: 0.1, visionWeight: 0.1 },
  MID: { kdaWeight: 0.28, kpWeight: 0.2, dmgShareWeight: 0.26, tankWeight: 0.02, utilWeight: 0.04, econWeight: 0.14, visionWeight: 0.06 },
  ADC: { kdaWeight: 0.26, kpWeight: 0.18, dmgShareWeight: 0.3, tankWeight: 0.02, utilWeight: 0.02, econWeight: 0.18, visionWeight: 0.04 },
  SUPPORT: { kdaWeight: 0.18, kpWeight: 0.28, dmgShareWeight: 0.08, tankWeight: 0.1, utilWeight: 0.18, econWeight: 0.02, visionWeight: 0.16 },
  FLEX: { kdaWeight: 0.25, kpWeight: 0.22, dmgShareWeight: 0.22, tankWeight: 0.08, utilWeight: 0.06, econWeight: 0.11, visionWeight: 0.06 },
};

const ARCHETYPE_BONUS: Record<ChampionArchetype, { tankMul: number; utilMul: number; dmgMul: number }> = {
  tank: { tankMul: 1.35, utilMul: 1.15, dmgMul: 0.8 },
  fighter: { tankMul: 1.15, utilMul: 0.95, dmgMul: 1.05 },
  assassin: { tankMul: 0.75, utilMul: 0.85, dmgMul: 1.2 },
  mage: { tankMul: 0.75, utilMul: 1.0, dmgMul: 1.15 },
  marksman: { tankMul: 0.7, utilMul: 0.85, dmgMul: 1.25 },
  support: { tankMul: 1.0, utilMul: 1.4, dmgMul: 0.75 },
};

/**
 * 模式权重覆盖。
 *
 * 大乱斗与斗技场没有视野与补刀概念：如果沿用排位权重，
 * 一个打得很好的人会因为 visionScore=0、cs 极低被系统性地压低分段。
 */
const MODE_WEIGHT_OVERRIDE: Partial<Record<GameModeId, Partial<RoleWeights>>> = {
  aram: {
    kdaWeight: 0.24,
    kpWeight: 0.3,
    dmgShareWeight: 0.3,
    tankWeight: 0.12,
    utilWeight: 0.02,
    econWeight: 0.02,
    visionWeight: 0,
  },
  aram_hex: {
    kdaWeight: 0.24,
    kpWeight: 0.3,
    dmgShareWeight: 0.3,
    tankWeight: 0.12,
    utilWeight: 0.02,
    econWeight: 0.02,
    visionWeight: 0,
  },
  arena: {
    kdaWeight: 0.26,
    kpWeight: 0.26,
    dmgShareWeight: 0.32,
    tankWeight: 0.1,
    utilWeight: 0.02,
    econWeight: 0.04,
    visionWeight: 0,
  },
  urf: {
    kdaWeight: 0.26,
    kpWeight: 0.24,
    dmgShareWeight: 0.28,
    tankWeight: 0.1,
    utilWeight: 0.04,
    econWeight: 0.06,
    visionWeight: 0.02,
  },
};

const MODE_BASELINE: Record<GameModeId, { csPerMinTarget: number; visionPerMinTarget: number; minValidSec: number }> = {
  ranked_solo: { csPerMinTarget: 7.2, visionPerMinTarget: 1.1, minValidSec: 300 },
  ranked_flex: { csPerMinTarget: 7.0, visionPerMinTarget: 1.0, minValidSec: 300 },
  normal: { csPerMinTarget: 6.5, visionPerMinTarget: 0.9, minValidSec: 300 },
  aram: { csPerMinTarget: 3.5, visionPerMinTarget: 0.15, minValidSec: 240 },
  aram_hex: { csPerMinTarget: 3.5, visionPerMinTarget: 0.15, minValidSec: 240 },
  arena: { csPerMinTarget: 0.1, visionPerMinTarget: 0.05, minValidSec: 180 },
  urf: { csPerMinTarget: 5.5, visionPerMinTarget: 0.4, minValidSec: 240 },
};

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

/**
 * 把任意来源的位置字符串归一到 LaneRole。
 * 未归一时 ROLE_WEIGHT_TABLE 查不到会得到 undefined 权重，composite 变 NaN，
 * 最终被 clamp 成最低分 15——表现就是「无论数据多好都判成最低档」。
 */
export function normalizeLaneRole(raw: string | undefined | null): LaneRole {
  const key = (raw ?? "").trim().toUpperCase();
  switch (key) {
    case "TOP":
      return "TOP";
    case "JUNGLE":
      return "JUNGLE";
    case "MID":
    case "MIDDLE":
      return "MID";
    case "ADC":
    case "BOTTOM":
    case "BOT":
      return "ADC";
    case "SUPPORT":
    case "UTILITY":
      return "SUPPORT";
    default:
      return "FLEX";
  }
}

function safeDiv(num: number, den: number, fallback = 0): number {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return fallback;
  return num / den;
}

/**
 * 降序排好的档位表缓存。
 *
 * 原来每次 resolveHorseTier 都 `[...rules].sort()`：英雄列表一次排序要解析 170 次，
 * 每次都在拷贝+排序 6 个元素的数组。按数组引用缓存，同一份 rules 只排一次。
 */
const sortedTierCache = new WeakMap<HorseTierRule[], HorseTierRule[]>();

function resolveHorseTier(score: number, rules: HorseTierRule[] = DEFAULT_HORSE_TIERS): HorseTierRule {
  let sorted = sortedTierCache.get(rules);
  if (!sorted) {
    sorted = [...rules].sort((a, b) => b.minScore - a.minScore);
    sortedTierCache.set(rules, sorted);
  }
  for (const rule of sorted) {
    if (score >= rule.minScore) return rule;
  }
  return sorted[sorted.length - 1] ?? DEFAULT_HORSE_TIERS[3];
}

/**
 * 确定性单局评分引擎（纯函数）
 * 处理 0 死亡、除零/NaN、短局/重开、辅助/坦克职责差异、缺字段重归一与启发式可信度提示。
 */
const scoreCache = new WeakMap<MatchParticipantStats, WeakMap<HorseTierRule[], PlayerScoreResult>>();

/**
 * 带缓存的单局评分。
 *
 * 评分是纯函数：同一场对局 + 同一份档位规则 → 结果永远相同。
 * 战绩页每行都算一次、每次重渲染再算一遍，30 场就是 60 次重复计算。
 * 用比赛对象做键（WeakMap，随对象回收），重渲染时直接命中缓存。
 */
export function scoreSingleMatch(
  m: MatchParticipantStats,
  tierRules: HorseTierRule[] = DEFAULT_HORSE_TIERS,
): PlayerScoreResult {
  let perRules = scoreCache.get(m);
  if (!perRules) {
    perRules = new WeakMap();
    scoreCache.set(m, perRules);
  }
  const hit = perRules.get(tierRules);
  if (hit) return hit;
  const result = computeSingleMatch(m, tierRules);
  perRules.set(tierRules, result);
  return result;
}

function computeSingleMatch(
  m: MatchParticipantStats,
  tierRules: HorseTierRule[] = DEFAULT_HORSE_TIERS,
): PlayerScoreResult {
  const baseline = MODE_BASELINE[m.mode] ?? MODE_BASELINE.ranked_solo;
  const durationMin = Math.max(1, safeDiv(m.durationSec, 60, 1));
  const isShortGame = m.durationSec < baseline.minValidSec;

  if (isShortGame) {
    return {
      score: 500,
      confidence: 0.2,
      ruleVersion: SCORING_RULE_VERSION,
      tierLabel: "重开/短局",
      isShortGame: true,
      heuristicNotice: "对局时长不足有效阈值，按短局/重开保护不纳入极端扣分。",
      breakdown: [{ label: "短局保护", delta: 0, detail: `时长 ${Math.round(m.durationSec)}s < ${baseline.minValidSec}s` }],
      missingFields: [],
    };
  }

  const weights = {
    ...ROLE_WEIGHT_TABLE[normalizeLaneRole(m.role)],
    ...(MODE_WEIGHT_OVERRIDE[m.mode] ?? {}),
  };
  const arch = ARCHETYPE_BONUS[m.archetype ?? "fighter"] ?? ARCHETYPE_BONUS.fighter;
  const breakdown: ScoreBreakdownItem[] = [];
  // 记录「这一局哪些数据客户端没给」：缺失时我们已经把对应权重归零重归一，
  // 但用户需要知道分数是在什么信息量下算出来的
  const missingFields: string[] = [];

  // 1. KDA 标准化（0 死亡采用 0.65 分母上限修正并封顶，防止 1/0/2 虚高到 100）
  const effectiveDeaths = m.deaths === 0 ? 0.85 : m.deaths;
  const rawKda = (m.kills + m.assists * 0.72) / effectiveDeaths;
  const kdaFactor = clamp(rawKda / 5.5, 0, 1.25);

  // 2. 参团率（缺队内总击杀时降权并重归一）
  const hasTeamKills = m.teamKills > 0;
  const kp = hasTeamKills ? clamp((m.kills + m.assists) / m.teamKills, 0, 1) : 0;
  const kpFactor = hasTeamKills ? clamp(kp / 0.68, 0, 1.2) : 0;
  if (!hasTeamKills) {
    weights.kpWeight = 0;
    missingFields.push("队内总击杀");
  }

  // 3. 输出占比
  const hasTeamDmg = m.teamDamage > 0;
  const dmgShare = hasTeamDmg ? clamp(m.damageDealt / m.teamDamage, 0, 0.55) : 0;
  const dmgFactor = hasTeamDmg ? clamp((dmgShare * arch.dmgMul) / 0.25, 0, 1.25) : 0;
  if (!hasTeamDmg) {
    weights.dmgShareWeight = 0;
    missingFields.push("队内总伤害");
  }

  // 4. 承伤耐力（坦克/战士加权）
  const dmgTakenPerMin = safeDiv(m.damageTaken, durationMin, 0);
  const tankFactor = clamp((dmgTakenPerMin * arch.tankMul) / 1150, 0, 1.2);

  // 5. 治疗/护盾/控制功能性（辅助与功能英雄重要指标）
  // 三个字段都可能缺失；缺失时不能当 0 计算，否则辅助/坦克会被系统性判成零贡献
  const hasUtilityData =
    typeof m.healingDone === "number" ||
    typeof m.shieldDone === "number" ||
    typeof m.ccScore === "number";
  const utilityScore = hasUtilityData
    ? ((m.healingDone ?? 0) + (m.shieldDone ?? 0)) / 9000 + (m.ccScore ?? 0) / 35
    : 0;
  const utilFactor = hasUtilityData ? clamp((utilityScore * arch.utilMul) / 1.4, 0, 1.25) : 0;
  if (!hasUtilityData) {
    weights.utilWeight = 0;
    missingFields.push("治疗/护盾/控制");
  }

  // 6. 经济与补刀转化
  const csPerMin = safeDiv(m.cs, durationMin, 0);
  const goldPerMin = safeDiv(m.gold, durationMin, 0);
  const econFactor =
    m.mode === "arena"
      ? clamp(goldPerMin / 450, 0, 1.15)
      : clamp(0.55 * (csPerMin / baseline.csPerMinTarget) + 0.45 * (goldPerMin / 430), 0, 1.2);

  // 7. 视野控制
  const visionPerMin = safeDiv(m.visionScore, durationMin, 0);
  const visionFactor =
    m.mode === "aram" || m.mode === "aram_hex" || m.mode === "arena"
      ? 0.75
      : clamp(visionPerMin / (m.role === "SUPPORT" ? baseline.visionPerMinTarget * 1.45 : baseline.visionPerMinTarget), 0, 1.2);

  // 缺失字段重归一
  const activeWeightSum =
    weights.kdaWeight +
    weights.kpWeight +
    weights.dmgShareWeight +
    weights.tankWeight +
    weights.utilWeight +
    weights.econWeight +
    weights.visionWeight;

  const norm = activeWeightSum > 0 ? 1 / activeWeightSum : 1;
  const composite =
    (kdaFactor * weights.kdaWeight +
      kpFactor * weights.kpWeight +
      dmgFactor * weights.dmgShareWeight +
      tankFactor * weights.tankWeight +
      utilFactor * weights.utilWeight +
      econFactor * weights.econWeight +
      visionFactor * weights.visionWeight) *
    norm;

  // S 型非线性拉伸：以 0.56 为均值零点，拉开强弱区分度且保持严格单调
  const deltaComposite = composite - 0.56;
  const performanceGain = 395 * Math.tanh(deltaComposite * 2.15);
  let baseScore = 500 + performanceGain;

  // 胜负与零死/四杀五杀微调（一血、双杀、三杀太常见，不再作为加分项展示）
  if (m.win) {
    baseScore += 42;
    breakdown.push({ label: "胜利加成", delta: 42, detail: "对局获胜" });
  } else {
    baseScore -= 20;
    breakdown.push({ label: "败局韧性修正", delta: -20, detail: "败方不压制高光个人表现" });
  }

  if (m.deaths === 0 && m.kills + m.assists >= 4) {
    baseScore += 30;
    breakdown.push({ label: "完美生存", delta: 30, detail: "零阵亡且有效参团" });
  }
  if ((m.multiKillMax ?? 0) >= 4) {
    const bonus = Math.round(Math.min(40, (m.multiKillMax! - 3) * 20));
    baseScore += bonus;
    breakdown.push({ label: "团战收割", delta: bonus, detail: `最高 ${m.multiKillMax} 连杀` });
  }

  const finalScore = Math.round(clamp(baseScore, 150, 999));
  const missingPenalty = (hasTeamKills ? 0 : 0.15) + (hasTeamDmg ? 0 : 0.15);
  const confidence = Number(clamp(0.92 - missingPenalty, 0.35, 0.96).toFixed(2));
  const tier = resolveHorseTier(finalScore, tierRules);

  const curveScale = Math.abs(deltaComposite) > 1e-4 ? performanceGain / deltaComposite : 850;
  const weightSum = weights.kdaWeight + weights.kpWeight + weights.dmgShareWeight + weights.tankWeight + weights.utilWeight;
  const partShare = (w: number, factor: number) =>
    Math.round(((factor - 0.56) * w * norm * curveScale));
  void weightSum;

  breakdown.unshift(
    { label: "KDA 效率", delta: partShare(weights.kdaWeight, kdaFactor), detail: `${m.kills}/${m.deaths}/${m.assists}` },
    { label: "参团与职能贡献", delta: partShare(weights.kpWeight, kpFactor) + partShare(weights.utilWeight, utilFactor), detail: `参团 ${(kp * 100).toFixed(0)}% · 控/奶/盾贡献` },
    { label: "输出与承伤转化", delta: partShare(weights.dmgShareWeight, dmgFactor) + partShare(weights.tankWeight, tankFactor), detail: `输出占比 ${(dmgShare * 100).toFixed(1)}% · 承伤 ${Math.round(dmgTakenPerMin)}/分` },
  );

  return {
    score: finalScore,
    confidence,
    ruleVersion: SCORING_RULE_VERSION,
    tierLabel: tier.label,
    isShortGame: false,
    heuristicNotice: "基于本地启发式多角色权重计算，仅作参考，不代表官方隐藏分或代练判定。",
    breakdown,
    missingFields,
  };
}

/**
 * 时间衰减权重。
 *
 * 参考 hh-lol-prophet（对局先知）的计分口径：它取最近 20 局，但「最近 5 小时」的对局占 80% 权重。
 * 直接照抄会有个坑：整晚没打的人，权重会落到几天前的旧数据上，反而更不准。
 * 这里改成平滑衰减——当天的对局权重最高，隔天明显下降，一周前只剩一点参考价值。
 */
function matchRecencyWeight(playedAt: string, nowMs: number = Date.now()): number {
  const t = Date.parse(playedAt);
  if (!Number.isFinite(t)) return 0.5;
  const hours = (nowMs - t) / 3_600_000;
  if (hours <= 6) return 1;
  if (hours <= 24) return 0.75;
  if (hours <= 72) return 0.45;
  return 0.25;
}

/**
 * 聚合多场对局：按时间衰减加权，再做小样本回归均值修正（样本数 < 5 时向基线 65 平滑收缩）。
 */
export function aggregatePlayerScore(
  matches: MatchParticipantStats[],
  tierRules: HorseTierRule[] = DEFAULT_HORSE_TIERS,
  nowMsOverride?: number,
  plainStats = false,
): {
  calculation?: { sum: number; weight: number };
  wins?: number;
  avgScore: number;
  adjustedScore: number;
  winRate: number;
  /** 综合 KDA 比值：(击杀 + 助攻) / 死亡，0 死亡按 1 计。展示只用一个数字 */
  kdaRatio: number;
  /** 战力值：调整后评分的整数形态（0-100），给用户看的口径 */
  power: number;
  sampleCount: number;
  validCount: number;
  /** 被短局/重开保护排除的场次 */
  excludedShortCount: number;
  confidence: number;
  /** 生成这些分数所用的规则版本：跨版本分数不可直接比较 */
  ruleVersion: string;
  tier: HorseTierRule;
  streak: { type: "win" | "loss" | "none"; count: number };
} {
  if (matches.length === 0) {
    return {
      avgScore: 0,
      adjustedScore: 0,
      winRate: 0,
      kdaRatio: 0,
      power: 0,
      sampleCount: 0,
      validCount: 0,
      excludedShortCount: 0,
      confidence: 0,
      ruleVersion: SCORING_RULE_VERSION,
      tier: { id: "nodata", label: "暂无数据", minScore: 0, color: "#78879a", description: "受隐私保护或暂无有效场次" },
      streak: { type: "none", count: 0 },
    };
  }

  const valid = matches.filter((m) => {
    const minSec = (MODE_BASELINE[m.mode] ?? MODE_BASELINE.ranked_solo).minValidSec;
    return m.durationSec >= minSec;
  });

  const excludedShortCount = matches.length - valid.length;

  if (valid.length === 0) {
    // 全是短局/重开：给出「样本不足」而不是把 60 分当成真实水平
    const wins = matches.filter((m) => m.win).length;
    return {
      avgScore: 0,
      adjustedScore: 0,
      winRate: Number(((wins / matches.length) * 100).toFixed(1)),
      kdaRatio: 0,
      power: 0,
      sampleCount: matches.length,
      validCount: 0,
      excludedShortCount,
      confidence: 0.1,
      ruleVersion: SCORING_RULE_VERSION,
      tier: {
        id: "insufficient",
        label: "样本不足",
        minScore: 0,
        color: "#78879a",
        description: "有效对局不足，暂不评级",
      },
      streak: { type: "none", count: 0 },
    };
  }

  const target = valid;
  const nowMs = nowMsOverride ?? Date.now();
  const weights = target.map((m) => matchRecencyWeight(m.playedAt, nowMs));
  // 权重总和用于计算加权均值与胜率；贝叶斯平滑时用 effectiveN，旧局权重低则自然向 500 收缩
  const weightSum = Math.max(
    weights.reduce((a, b) => a + b, 0),
    1e-6,
  );
  const scores = target.map((m) => scoreSingleMatch(m, tierRules));
  const sum = scores.reduce((acc, s, i) => acc + s.score * weights[i], 0);
  const rawAvg = sum / weightSum;

  // 贝叶斯小样本平滑：prior=500, k=1.6（分母用真实权重和，避免单场旧局把均值误拉低后再二次平滑）
  const k = 1.6;
  const adjusted = Math.round((rawAvg * weightSum + 500 * k) / (weightSum + k));
  const wins = target.filter((m) => m.win).length;
  const winRate = plainStats
    ? Number(((100 * wins) / valid.length).toFixed(1))
    : Number(
        (
          (target.reduce((acc, m, i) => acc + (m.win ? weights[i] : 0), 0) / weightSum) *
          100
        ).toFixed(1),
      );

  const sumK = target.reduce((a, b, i) => a + b.kills * (plainStats ? 1 : weights[i]), 0);
  const sumD = target.reduce((a, b, i) => a + b.deaths * (plainStats ? 1 : weights[i]), 0);
  const sumA = target.reduce((a, b, i) => a + b.assists * (plainStats ? 1 : weights[i]), 0);

  let streakCount = 0;
  const firstWin = target[0].win;
  for (const item of target) {
    if (item.win === firstWin) streakCount++;
    else break;
  }

  const confidence = Number(clamp(target.length / 10, 0.25, 0.95).toFixed(2));
  const kdaMinDen = plainStats ? 1 : weightSum / target.length;
  return {
    wins, calculation: { sum, weight: weightSum },
    avgScore: Math.round(rawAvg),
    adjustedScore: adjusted,
    winRate,
    // WeGame 口径 KD：(K + A) / D * 3。0 死亡按 1 计（按平均权重同比例缩放出下界，避免旧单局被错压）
    kdaRatio: Number((((sumK + sumA) / Math.max(kdaMinDen, sumD)) * 3).toFixed(1)),
    power: adjusted,
    sampleCount: matches.length,
    validCount: valid.length,
    excludedShortCount,
    confidence,
    ruleVersion: SCORING_RULE_VERSION,
    tier: resolveHorseTier(adjusted, tierRules),
    streak: { type: firstWin ? "win" : "loss", count: streakCount },
  };
}

const SUMMONERS_RIFT_MODES = new Set<GameModeId>(["ranked_solo", "ranked_flex", "normal"]);
const ARAM_MODES = new Set<GameModeId>(["aram_hex", "aram"]);

/**
 * 按当前对局队列隔离战绩统计池（不把大乱斗胜率混进排位队友评价，也不反向误伤海斗玩家）：
 * - 峡谷队列（排位/匹配）：仅统计 ranked_solo / ranked_flex / normal
 * - 海斗 (2400) / 大乱斗 (450)：优先对应模式（满 3 场有效局），不足再并入极大乱斗/海斗池
 * - 斗魂竞技场 (1700) / 无限火力 (900/1900)：匹配对应娱乐模式
 * 若对应模式没有任何有效对局（不含短局重开），则兜底返回全模式战绩，避免新号或跨模式开黑变“暂无数据”。
 */
export function selectQueueMatches(
  matches: MatchParticipantStats[],
  queueId?: number | null,
): MatchParticipantStats[] {
  if (!queueId || queueId <= 0 || matches.length === 0) return matches;

  const isValid = (m: MatchParticipantStats) =>
    m.durationSec >= (MODE_BASELINE[m.mode] ?? MODE_BASELINE.ranked_solo).minValidSec;
  const validOf = (list: MatchParticipantStats[]) => list.filter(isValid);
  // 至少 3 场有效局才采信这个模式的战绩池：只有 1 场有效败局时算出来是 0%，
  // 会让人误以为胜率为 0；不足 3 场时用全部模式的有效对局兜底（短局/重开仍排除）。
  const enough = (list: MatchParticipantStats[]) => validOf(list).length >= 3;
  const fallback = () => {
    const validAll = validOf(matches);
    return validAll.length > 0 ? validAll : matches;
  };

  if (queueId === 2400 || queueId === 3270) {
    const exact = matches.filter((m) => m.mode === "aram_hex");
    if (enough(exact)) return exact;
    const pool = matches.filter((m) => ARAM_MODES.has(m.mode));
    return enough(pool) ? pool : fallback();
  }
  if (queueId === 450) {
    const exact = matches.filter((m) => m.mode === "aram");
    if (enough(exact)) return exact;
    const pool = matches.filter((m) => ARAM_MODES.has(m.mode));
    return enough(pool) ? pool : fallback();
  }
  if (queueId === 1700) {
    const pool = matches.filter((m) => m.mode === "arena");
    return enough(pool) ? pool : fallback();
  }
  if (queueId === 900 || queueId === 1900) {
    const pool = matches.filter((m) => m.mode === "urf");
    return enough(pool) ? pool : fallback();
  }

  const riftPool = matches.filter((m) => SUMMONERS_RIFT_MODES.has(m.mode));
  return enough(riftPool) ? riftPool : fallback();
}

// 选人战报的胜率与 KDA 要和逐场明细对得上，只有战力使用时间权重。
export function aggregateScoutScore(matches: MatchParticipantStats[], tiers?: HorseTierRule[]) {
  return aggregatePlayerScore(matches, tiers, undefined, true);
}
