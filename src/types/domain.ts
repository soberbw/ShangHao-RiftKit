export type ClientPhase =
  | "not-installed"
  | "stopped"
  | "launching"
  | "login"
  | "lobby"
  | "matchmaking"
  | "ready-check"
  | "champ-select"
  | "loading"
  | "in-game"
  | "post-game"
  | "reconnecting";

export type FeatureRuntimeState =
  | "disabled"
  | "enabled"
  | "waiting-client"
  | "waiting-login"
  | "waiting-phase"
  | "running"
  | "paused"
  | "unavailable"
  | "permission-denied"
  | "incompatible"
  | "error";

export type VerificationLevel =
  | "planned"
  | "implemented-unverified"
  | "verified-local"
  | "verified-cn-live"
  | "blocked"
  | "excluded";

export type GameModeId = "ranked_solo" | "ranked_flex" | "normal" | "aram" | "aram_hex" | "arena" | "urf";
export type LaneRole = "TOP" | "JUNGLE" | "MID" | "ADC" | "SUPPORT" | "FLEX";
export type ChampionArchetype = "tank" | "fighter" | "assassin" | "mage" | "marksman" | "support";

/** 数据可信度状态（数据质量机制的四个处置等级 + 正常） */
export type DataQualityStatus = "trusted" | "normal" | "review" | "anomaly" | "conflict";

/** 数据地区口径：KR/Global 不能冒充国服 */
type DataRegionCode = "CN" | "KR" | "GLOBAL" | "MIXED" | "UNKNOWN";

export interface DataProvenance {
  source: string;
  sourceUrl?: string;
  region: DataRegionCode | string;
  patch: string;
  /** 适用游戏模式；不区分时省略 */
  mode?: GameModeId | "all";
  /** 适用分路；一条推荐跨分路混用时省略或标 all */
  role?: LaneRole | "all";
  /** 适用段位（如 emerald_plus / all） */
  rankTier?: string;
  sampleSize?: number;
  /** 样本单位：对局数 / 强化选取次数，不能混用 */
  sampleUnit?: "match" | "augment_pick" | "unknown";
  /** 我们实际抓取 / 生成的时间 */
  collectedAt?: string;
  /** 来源自身标注的更新时间 */
  sourceUpdatedAt?: string;
  /** 我们转换规则的版本，便于追溯 */
  transformVersion?: string;
  status?: DataQualityStatus;
  updatedAt: string;
  authorization: string;
  ttlSeconds: number;
  isStale: boolean;
}

export interface ClientStatusSnapshot {
  phase: ClientPhase;
  runtimeSource: "tauri-live" | "preview-sandbox";
  installPath: string | null;
  wegameDetected: boolean;
  summonerName: string | null;
  summonerTag: string | null;
  /** 真实账号标识：本地战绩按它隔离 */
  puuid: string | null;
  region: string;
  patch: string;
  rankedTier: string | null;
  rankedLp: number | null;
  currentChampionId?: number | null;
  currentQueueId?: number | null;
  availability?: "chat" | "away" | "offline" | null;
  needAdmin?: boolean;
  /** 单调代次：客户端重启或账号切换都会推进 */
  sessionGeneration: number;
  /** 客户端会话（端口 + 进程号）；未知为 null */
  clientSessionId?: string | null;
  /** 账号会话（真实 puuid） */
  accountSessionId?: string | null;
  /** 选人会话（gameId 或进入选人的唯一令牌） */
  lobbySessionId?: string | null;
  /** 比赛会话（gameId）；仅加载/对局/结算阶段有值 */
  matchSessionId?: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface MatchParticipantStats {
  /** 稳定比赛标识（后端写入缓存时带上）；旧数据可能缺失 */
  matchId?: string;
  puuid: string;
  summonerName: string;
  tag: string;
  isAnonymous?: boolean;
  isSelf?: boolean;
  teamId: 100 | 200;
  championId: number;
  championName: string;
  role: LaneRole;
  archetype: ChampionArchetype;
  mode: GameModeId;
  win: boolean;
  durationSec: number;
  kills: number;
  deaths: number;
  assists: number;
  cs: number;
  gold: number;
  damageDealt: number;
  damageTaken: number;
  /** 功能类数据。字段缺失时为 null/undefined，表示客户端未提供，而非真实的 0 */
  healingDone?: number | null;
  shieldDone?: number | null;
  ccScore?: number | null;
  visionScore: number;
  teamKills: number;
  teamDamage: number;
  firstBlood?: boolean;
  multiKillMax?: number;
  /** 本局对英雄伤害为全场最高（严格高于其他所有人，并列不算）；旧缓存缺失表示未打标 */
  highestDamage?: boolean;
  /** 本局最长连续击杀（不死亡连杀），≥8 达成「超神」；旧缓存缺失为 null */
  killingSpreeMax?: number | null;
  /** 本局队内综合表现最佳：胜方为 MVP，败方为 SVP（完整 5v5 对局才计算，缺失表示未打标） */
  mvp?: boolean;
  svp?: boolean;
  /** 本局 KDA 队内三项第一：击杀全队最多、死亡全队最少、助攻全队最多（KDA 红字高亮；缺失表示未打标） */
  teamKdaBest?: boolean;
  items: number[];
  summonerSpells: [number, number];
  keystoneRune: number;
  playedAt: string;
}

export interface ScoreBreakdownItem {
  label: string;
  delta: number;
  detail: string;
}

export interface PlayerScoreResult {
  score: number;
  confidence: number;
  ruleVersion: string;
  tierLabel: string;
  isShortGame: boolean;
  heuristicNotice: string;
  breakdown: ScoreBreakdownItem[];
  /** 本局缺失的字段（已按可用字段重归一，不影响分数可解释性） */
  missingFields?: string[];
}

export interface HorseTierRule {
  id: string;
  label: string;
  minScore: number;
  color: string;
  description: string;
}

export interface ChampionMeta {
  id: number;
  key: string;
  name: string;
  title: string;
  tier: "T1" | "T2" | "T3";
  roles: LaneRole[];
  archetype: ChampionArchetype;
  damageType: "AD" | "AP" | "MIXED";
  aramModifier: {
    damageDealtPct: number;
    damageTakenPct: number;
    healingPct?: number;
    shieldPct?: number;
    abilityHaste?: number;
  };
  spells: Array<{ slot: "P" | "Q" | "W" | "E" | "R"; name: string; summary: string }>;
  recommendedRunes: {
    primaryTree: string;
    keystone: string;
    subRunes: string[];
    secondaryTree: string;
    /** 副系的 2 个具体符文；静态库未收录时缺省（仅用于展示，不写入客户端） */
    secondaryRunes?: string[];
    shards: string[];
  };
  recommendedBuilds: {
    starter: string[];
    core: string[];
    situational: string[];
    skillOrder: string;
  };
  counters: string[];
  synergies: string[];
  patchNotes: string;
  skins: Array<{ id: string; name: string; series: string; rarity: string }>;
  /** 主要推荐的来源口径（旧数据可能没有） */
  provenance?: DataProvenance;
  /** 各分路独立推荐（出装/符文/加点/来源），旧数据可能没有 */
  roleBuilds?: Array<{
    role: LaneRole;
    region: string;
    rankTier: string;
    sampleSize: number | null;
    winRate: number | null;
    pickRate: number | null;
    tier?: "T1" | "T2" | "T3";
    starter?: string[];
    core?: string[];
    situational?: string[];
    /** 同分路存在多套流派时的备选标识（如 ap / onhit）；主推流派或无多套流派时缺省 */
    variantKey?: string;
    /** 同分路多套流派的中文名（如「AP 爆发流」「AD 特效流」）；缺省时标题为「XX常规出装」 */
    variantLabel?: string;
    skillOrder?: string | null;
    recommendedRunes?: ChampionMeta["recommendedRunes"];
  }>;
}

export interface AugmentMeta {
  id: string;
  name: string;
  tier: "银色" | "金色" | "棱彩";
  mode: "海克斯大乱斗" | "斗魂竞技场";
  category: string;
  description: string;
  fitRoles: string;
  iconUrl?: string;
  cdnFallbackUrl?: string;
}

export interface PerformanceSnapshot {
  sampledAt: string;
  source: string;
  cpuUsagePct: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  gameProcessCpuPct: number | null;
  gameProcessMemMb: number | null;
  shanghaoProcessMemMb: number | null;
  gpuName: string;
  gpuTempC: number | null;
  cpuTempC: number | null;
  fpsEstimateNote: string;
  networkAdapter: string;
  gatewayPingMs: number | null;
  publicPingMs: number | null;
  jitterMs: number | null;
  packetLossPct: number | null;
  networkDisclaimer: string;
  gameModeEnabled: boolean | null;
  activePowerPlan: string;
}

export interface OptimizationTransaction {
  id: string;
  target: string;
  originalValue: string;
  targetValue: string;
  appliedAt: string;
  restoreCondition: string;
  status: "applied" | "restored" | "failed" | "dry-run";
  note: string;
}

export interface FriendLiveStatus {
  puuid: string;
  name: string;
  availability: "chat" | "away" | "dnd" | "offline" | "mobile";
  /** inGame / championSelect / outOfGame */
  gameStatus: string;
  /** 原始队列枚举（如 ARAM / RANKED_SOLO_5x5） */
  gameQueueType?: string;
  /** 队列中文名：单双排 / 灵活组排 / 大乱斗 … */
  queueLabel: string;
  /** 段位中文：黄金 I；未定级为空串 */
  rankLabel: string;
  championId?: number;
  level?: number;
  /** 对局/选人开始时间戳（毫秒 Epoch） */
  startedAtMs?: number;
  isObservable: boolean;
}

export interface PlayerNoteRecord {
  playerKey: string;
  alias: string;
  tags: string[];
  pinned: boolean;
  updatedAt: string;
}

