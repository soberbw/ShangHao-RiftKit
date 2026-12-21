import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { selectQueueMatches } from "@/features/scoring/engine";
import type { HorseTierRule } from "@/types/domain";
import type { LobbySlotAnalysis } from "./types";

export interface ComputedScoutSlot {
  slot: LobbySlotAnalysis;
  agg: {
    calculation?: { sum: number; weight: number };
    wins?: number;
    avgScore: number;
    adjustedScore: number;
    winRate: number;
    kdaRatio: number;
    power: number;
    sampleCount: number;
    validCount: number;
    confidence: number;
    tier: HorseTierRule;
    streak: { type: "win" | "loss" | "none"; count: number };
  };
}

export type LobbyReportPresetId = "standard" | "commentary" | "circles";

export interface LobbyReportFormatConfig {
  preset: LobbyReportPresetId;
  scoreMode: "full" | "short" | "off";
  tierMode: "icon" | "text" | "off";
  winRateMode: "decimal" | "int" | "off";
  kdaMode: "label" | "short" | "off";
  separator: "｜" | "·" | " ";
}

export const LOBBY_REPORT_PRESETS: Array<{
  id: LobbyReportPresetId;
  label: string;
  badge?: string;
  config: Omit<LobbyReportFormatConfig, "preset">;
}> = [
  {
    id: "commentary",
    label: "五字概括",
    badge: "默认",
    config: {
      scoreMode: "off",
      tierMode: "off",
      winRateMode: "decimal",
      kdaMode: "label",
      separator: "｜",
    },
  },
  {
    id: "standard",
    label: "极简单行",
    config: {
      scoreMode: "full",
      tierMode: "text",
      winRateMode: "int",
      kdaMode: "label",
      separator: "｜",
    },
  },
  {
    id: "circles",
    label: "胜负圈圈",
    config: {
      scoreMode: "off",
      tierMode: "text",
      winRateMode: "decimal",
      kdaMode: "off",
      separator: "｜",
    },
  },
];

export const DEFAULT_LOBBY_REPORT_FORMAT: LobbyReportFormatConfig = {
  preset: "commentary",
  ...LOBBY_REPORT_PRESETS[0].config,
};

function presetConfig(id: LobbyReportPresetId): LobbyReportFormatConfig {
  const found = LOBBY_REPORT_PRESETS.find((p) => p.id === id) ?? LOBBY_REPORT_PRESETS[0];
  return { preset: found.id, ...found.config };
}

/**
 * 旧配置兼容：缺省、已删除的「双行战绩 / 自定义拼图」与旧版极简预设名统一回落到当前默认模板（五字概括），
 * 仅保留「极简单行」「胜负圈圈」两个可选固定模板。
 */
export function resolveEffectiveReportFormat(
  raw?: Partial<LobbyReportFormatConfig> | null,
): LobbyReportFormatConfig {
  const rawPreset = raw?.preset as string | undefined;
  if (rawPreset === "standard" || rawPreset === "commentary" || rawPreset === "circles") {
    return presetConfig(rawPreset);
  }
  return presetConfig(DEFAULT_LOBBY_REPORT_FORMAT.preset);
}

export function reportFormatLabel(raw?: Partial<LobbyReportFormatConfig> | null): string {
  const eff = resolveEffectiveReportFormat(raw);
  return LOBBY_REPORT_PRESETS.find((p) => p.id === eff.preset)?.label ?? "五字概括";
}

export function estimateDisplayUnits(line: string): number {
  let units = 0;
  for (const ch of line) {
    units += ch.charCodeAt(0) > 127 ? 2 : 1;
  }
  return units;
}

interface LobbyCompTip {
  tone: "warning" | "ok";
  summary: string;
  chatLine: string;
}

/**
 * 选人阶段实况阵容分析（供悬浮窗展示，由玩家按需手动点击发送进队伍聊天）。
 * 只基于已亮出/锁定的英雄，至少 3 名队友选定后才给出明确判断。
 */
export function buildLobbyCompTip(allySlots: LobbySlotAnalysis[]): LobbyCompTip | null {
  const picked = allySlots.filter((s) => s.championId > 0);
  if (picked.length < 3) return null;

  let ad = 0;
  let ap = 0;
  let mixed = 0;
  let frontline = 0;
  for (const slot of picked) {
    const meta = CHAMPIONS_DB.find((c) => c.id === slot.championId);
    const dmg = meta?.damageType ?? slot.damageType;
    if (dmg === "AD") ad++;
    else if (dmg === "AP") ap++;
    else mixed++;
    if (meta && (meta.archetype === "tank" || meta.archetype === "fighter")) {
      frontline++;
    }
  }

  const warnings: string[] = [];
  if (ad >= 3 && ap === 0 && mixed === 0) {
    warnings.push(`已有 ${ad} 个 AD · 缺法术伤害`);
  } else if (ap >= 3 && ad === 0 && mixed === 0) {
    warnings.push(`已有 ${ap} 个 AP · 缺物理伤害`);
  }
  if (picked.length >= 4 && frontline === 0) {
    warnings.push("缺少前排开团");
  }

  if (warnings.length > 0) {
    const summary = warnings.join(" · ");
    return {
      tone: "warning",
      summary,
      chatLine: `【RiftKit｜阵容提示】${summary.replace(/ · /g, "，")}，看情况补一手`,
    };
  }
  if (picked.length >= 4) {
    return {
      tone: "ok",
      summary: "阵容伤害与前排较为均衡",
      chatLine: "【RiftKit｜阵容提示】当前阵容伤害与前排比较均衡，稳扎稳打即可",
    };
  }
  return null;
}

/**
 * 上号·峡谷工具箱 选人聊天简报排版。
 * 遵守 docs/COMPLIANCE.md：仅输出勾选档位的中性战绩摘要，不发送攻击性/违规信息。
 * 固定首行标题由系统统一生成，不允许自定义去掉或更改。
 */
/** 五字概括里的大腿分路彩蛋：强势且位置明确时给一条分路专属称号（均为 5 个汉字） */
function roleFlavorFor(roleLabel: string): { emoji: string; text: string } | null {
  switch (roleLabel) {
    case "TOP":
      return { emoji: "🚜", text: "上路推土机" };
    case "JUNGLE":
      return { emoji: "🐺", text: "野区掌控者" };
    case "MID":
    case "MIDDLE":
      return { emoji: "🔮", text: "中路定海针" };
    case "ADC":
    case "BOTTOM":
      return { emoji: "🎯", text: "下路炮台王" };
    case "SUPPORT":
    case "UTILITY":
      return { emoji: "🧸", text: "辅助真核心" };
    default:
      return null;
  }
}

/**
 * 「五字概括」模板的玩家标签：统一 5 个汉字 + 1 个对应表情，按战绩强弱、分路与风格挑选。
 * 评价只做轻松调侃、语气保持友好，不输出人身攻击类文案。
 */
function commentaryForPlayer(item: ComputedScoutSlot): { emoji: string; text: string } {
  const { winRate: wr, kdaRatio: kda, tier, streak, validCount } = item.agg;
  const role = item.slot.roleLabel;
  const roleFlavor = roleFlavorFor(role);

  // 断层大腿：突出档位或高胜率 + 超高 KDA。
  // 文案全用中性夸赞词：国服聊天过滤很激进（会秒撤回），避开官职/武器/赌博等容易命中的字眼。
  if (tier.id === "tongtian" || (wr >= 62 && kda >= 4.5)) {
    return kda >= 6 ? { emoji: "🐴", text: "天秀操作怪" } : { emoji: "⚔️", text: "绝活哥在此" };
  }
  // 连胜状态
  if (streak.type === "win" && streak.count >= 3 && wr >= 52) {
    return streak.count >= 5
      ? { emoji: "🚀", text: "连胜小火车" }
      : { emoji: "🔥", text: "连胜停不下" };
  }
  if (wr >= 60 && kda >= 3.8) return { emoji: "🚀", text: "节奏发动机" };
  // 强势选手：优先给分路专属彩蛋，分路不明时退回通用称号
  if (wr >= 52 && kda >= 4) {
    return roleFlavor ?? { emoji: "👑", text: "本局顶梁柱" };
  }
  if (tier.id === "xiaodai" || (wr >= 55 && kda >= 3.5)) {
    return roleFlavor ?? { emoji: "🛡️", text: "稳健好帮手" };
  }
  // 高 KDA 但胜率不高：尽力局劳模 / 杂技表演家
  if (kda >= 4.5 && wr < 48) return { emoji: "😤", text: "尽力局劳模" };
  if (kda >= 4 && wr < 52) return { emoji: "🎪", text: "杂技表演家" };
  // 明显拉胯：干饭小能手 / 需要多关照
  if (tier.id === "niuma" || (wr < 42 && kda < 2.2)) {
    return kda < 1.5
      ? { emoji: "🍜", text: "干饭小能手" }
      : { emoji: "🙏", text: "需要多关照" };
  }
  if (streak.type === "loss" && streak.count >= 3) return { emoji: "💔", text: "状态待回暖" };
  if (wr < 46) {
    return validCount >= 5
      ? { emoji: "🎈", text: "快乐游戏人" }
      : { emoji: "🐣", text: "爱玩又上头" };
  }
  if (wr >= 52 && kda < 2.8) return { emoji: "🛌", text: "顺风局选手" };
  if (wr >= 52 && kda >= 3.2) return { emoji: "🚗", text: "稳健老船长" };
  if (validCount < 5 && role !== "FLEX") return { emoji: "🎲", text: "佛系随缘玩" };
  if (role === "FLEX") return { emoji: "🍂", text: "随缘在补位" };
  if (wr >= 50 && kda >= 3.2) return { emoji: "🥇", text: "金牌打工人" };
  if (wr >= 50) return { emoji: "🧋", text: "加分小能手" };
  if (wr >= 48) return { emoji: "🥇", text: "金牌打工人" };
  if (kda < 2.5) return { emoji: "🐟", text: "悠闲小能手" };
  if (kda >= 3.2) return { emoji: "😎", text: "低调实力派" };
  return { emoji: "⚖️", text: "发挥很稳定" };
}

/** 五字概括模板里按当前队列有效场次重算的 KDA（展示保留 1 位小数） */
function preciseKda(item: ComputedScoutSlot, queueId?: number | null): number {
  const scoped = selectQueueMatches(item.slot.matches, queueId);
  const valid = scoped.filter((m) => {
    const minSec = m.mode === "arena" ? 180 : m.mode === "aram" || m.mode === "aram_hex" || m.mode === "urf" ? 240 : 300;
    return m.durationSec >= minSec;
  });
  if (valid.length === 0) return item.agg.kdaRatio;
  let kills = 0;
  let deaths = 0;
  let assists = 0;
  for (const m of valid) {
    kills += m.kills;
    deaths += m.deaths;
    assists += m.assists;
  }
  return ((kills + assists) / Math.max(1, deaths)) * 3;
}

interface LobbyReportEntry {
  slotId: string;
  puuid: string;
  floorIndex: number;
  line: string;
}

export interface LobbyReportDoc {
  header: string;
  entries: Array<{ slotId: string; puuid: string; floorIndex: number; line: string }>;
}

function reportEntryOf(item: ComputedScoutSlot, line: string): LobbyReportEntry {
  return {
    slotId: item.slot.slotId,
    puuid: item.slot.puuid ?? "",
    floorIndex: item.slot.floorIndex,
    line: line.replace(/[\r\n]/g, ""),
  };
}

export function buildTidyLobbyReportDoc(
  items: ComputedScoutSlot[],
  options: {
    allowedTierIds: Set<string>;
    includeSelf: boolean;
    teamScope?: "blue" | "red" | "all";
    format?: Partial<LobbyReportFormatConfig> | null;
    queueId?: number | null;
  },
): LobbyReportDoc {
  const scope = options.teamScope ?? "blue";
  const filtered = items
    .filter((item) => {
      if (scope !== "all" && item.slot.team !== scope) return false;
      if (item.slot.isAnonymous || item.agg.validCount === 0) return false;
      if (!options.includeSelf && item.slot.isSelf) return false;
      return options.allowedTierIds.has(item.agg.tier.id);
    })
    .sort((a, b) => a.slot.floorIndex - b.slot.floorIndex);

  // 固定精简首行品牌头（带方括号边框），不对外暴露后台统计场次数
  const header = "【RiftKit｜峡谷工具箱】";
  if (filtered.length === 0) return { header, entries: [] };

  const fmt = resolveEffectiveReportFormat(options.format);

  // 五字概括模板：楼层 + 表情 + 5 字概括 + 胜率 + KD（保留 1 位小数，每行一位队友）
  if (fmt.preset === "commentary") {
    const entries = filtered.map((item) => {
      const { emoji, text } = commentaryForPlayer(item);
      const kda = preciseKda(item, options.queueId);
      const kdaText = kda > 99.9 ? "99+" : kda.toFixed(1);
      return reportEntryOf(item, `${item.slot.floorIndex}楼｜${emoji} ${text}｜胜率${item.agg.winRate.toFixed(1)}%｜KD ${kdaText}`);
    });
    return { header, entries };
  }

  // 胜负圈圈模板：楼层｜档位（什么马）｜胜率｜最近 5 场胜负圆圈（🟢胜 🔴负）
  if (fmt.preset === "circles") {
    const entries = filtered.map((item) => {
      const tierText =
        Array.from(item.agg.tier.label.replace(/[\s\p{C}]/gu, "")).slice(0, 3).join("") || "无档位";
      const scoped = selectQueueMatches(item.slot.matches, options.queueId);
      const valid = scoped.filter((m) => {
        const minSec = m.mode === "arena" ? 180 : m.mode === "aram" || m.mode === "aram_hex" || m.mode === "urf" ? 240 : 300;
        return m.durationSec >= minSec;
      });
      const dots = valid
        .slice(0, 5)
        .map((m) => (m.win ? "🟢" : "🔴"))
        .join("");
      return reportEntryOf(item, `${item.slot.floorIndex}楼｜${tierText}｜胜率${item.agg.winRate.toFixed(1)}%｜${dots}`);
    });
    return { header, entries };
  }

  const sep = fmt.separator === "·" ? "·" : fmt.separator === " " ? " " : "｜";

  const entries = filtered.map((item) => {
    const tagIcon =
      item.agg.tier.id === "tongtian"
        ? "★"
        : item.agg.tier.id === "xiaodai"
          ? "◆"
          : item.agg.tier.id === "shang"
            ? "▲"
            : item.agg.tier.id === "zhong"
              ? "●"
              : "▽";
    // 限制总宽度，清除控制字符/换行，不让自定义长标签进入聊天
    const tierText = Array.from(item.agg.tier.label.replace(/[\s\p{C}]/gu, ""))
      .slice(0, 3)
      .join("");
    const tierPart =
      fmt.tierMode === "off"
        ? ""
        : fmt.tierMode === "icon"
          ? tagIcon + tierText
          : tierText;
    const scorePart =
      fmt.scoreMode === "off"
        ? ""
        : fmt.scoreMode === "full"
          ? "战力 " + item.agg.power
          : String(item.agg.power);
    const wrValue =
      fmt.winRateMode === "decimal"
        ? item.agg.winRate.toFixed(1) + "%"
        : Math.round(item.agg.winRate) + "%";
    const wrPart = fmt.winRateMode === "off" ? "" : "胜率" + wrValue;
    const kdaRaw = item.agg.kdaRatio > 99.9 ? "99+" : item.agg.kdaRatio.toFixed(1);
    const kdaPart =
      fmt.kdaMode === "off" ? "" : fmt.kdaMode === "label" ? "KD " + kdaRaw : kdaRaw;

    const allBlocks: Array<{ id: "floor" | "score" | "tier" | "winRate" | "kda"; text: string }> = [
      { id: "floor", text: item.slot.floorIndex + "楼" },
      { id: "score", text: scorePart },
      { id: "tier", text: tierPart },
      { id: "winRate", text: wrPart },
      { id: "kda", text: kdaPart },
    ];
    const blocks = allBlocks.filter((entry) => Boolean(entry.text));

    // 保底至少带战力数字，避免只剩干瘪楼层
    if (!blocks.some((b) => b.id !== "floor")) {
      blocks.push({ id: "score", text: String(item.agg.power) });
    }

    let line = "";
    for (let i = 0; i < blocks.length; i++) {
      const cur = blocks[i];
      if (i === 0) {
        line = cur.text;
        continue;
      }
      const prev = blocks[i - 1];
      let connector = sep;
      if (prev.id === "score" && cur.id === "tier") {
        connector = fmt.tierMode === "icon" ? "" : " ";
      }
      line += connector + cur.text;
    }

    return reportEntryOf(item, line);
  });

  return { header, entries };
}

export function buildTidyLobbyReport(
  items: ComputedScoutSlot[],
  options: {
    allowedTierIds: Set<string>;
    includeSelf: boolean;
    teamScope?: "blue" | "red" | "all";
    format?: Partial<LobbyReportFormatConfig> | null;
    queueId?: number | null;
  },
): string[] {
  const doc = buildTidyLobbyReportDoc(items, options);
  if (doc.entries.length === 0) return [];
  return [doc.header, ...doc.entries.map((entry) => entry.line)];
}
