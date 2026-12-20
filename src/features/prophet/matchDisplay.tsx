import { BarChart3, Crown, Flame, Medal, Star, Swords, type LucideIcon } from "lucide-react";
import type { MatchParticipantStats } from "@/types/domain";

const num = (v?: number | null) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** KDA 字色高亮：红=本局队内三项第一 / 金=几乎不死 / 蓝=高 KDA，其余保持常色 */
type KdaTone = "hot" | "clean" | "good" | "normal";

/** 给界面提示与说明弹窗共用的字色规则（一句话说清三种颜色） */
export const KDA_TONE_LEGEND =
  "KDA 字色：红=队内三项第一（击杀最多、阵亡最少、助攻最多）｜金=零阵亡或只阵亡 1 次｜蓝=高 KDA（击杀+助攻≥10、阵亡≤3、KDA≥4.5）；杀得多但阵亡也多不变色";

/**
 * 红色（hot）只看队内对比，与掌盟红字 KDA 逻辑一致：
 * 击杀数全队第一、死亡数全队最少、助攻数全队最多，三项同时满足才标红。
 * 队友数据缺失（旧缓存或未补全详情的场次）没有 teamKdaBest 标记，不会误标红。
 */
export function kdaTone(m: MatchParticipantStats): KdaTone {
  if (m.teamKdaBest) return "hot";
  const k = num(m.kills);
  const d = num(m.deaths);
  const a = num(m.assists);
  if (d <= 1 && k + a >= 5) return "clean";
  if (d <= 3 && k + a >= 10 && (k + a) / Math.max(1, d) >= 4.5) return "good";
  return "normal";
}

export function kdaToneClass(m: MatchParticipantStats): string {
  switch (kdaTone(m)) {
    case "hot":
      return "rk-kda-hot";
    case "clean":
      return "rk-kda-clean";
    case "good":
      return "rk-kda-good";
    default:
      return "";
  }
}

export function kdaToneHint(m: MatchParticipantStats): string | undefined {
  switch (kdaTone(m)) {
    case "hot":
      return "本局击杀全队第一、死亡全队最少、助攻全队最多（KDA 三项队内第一）";
    case "clean":
      return m.deaths === 0 ? "整局零阵亡" : "整局只死了 1 次";
    case "good":
      return "高 KDA：击杀+助攻 ≥ 10、阵亡 ≤ 3、KDA ≥ 4.5（效率高、失误少）";
    default:
      // 没变色的场次悬停也能看到规则，知道为什么没标
      return KDA_TONE_LEGEND;
  }
}

type MatchTagTone = "gold" | "silver" | "amber" | "red";
type MatchTagId = "mvp" | "svp" | "topDamage" | "godlike" | "penta" | "quadra";
interface MatchTag {
  id: MatchTagId;
  label: string;
  tone: MatchTagTone;
  hint: string;
}

const MVP_HINT =
  "本局胜方队内综合贡献第一（软件按掌盟思路自算，不是官方 MVP）：按英雄定位系数分配权重，比较队内贡献占比（输出、承伤、控制、治疗护盾、视野、参团、经济转化、推塔资源），KDA 只占小权重；需要完整队友数据";
const SVP_HINT =
  "本局败方队内综合贡献第一（软件按掌盟思路自算，不是官方 SVP）：按英雄定位系数分配权重，比较队内贡献占比（输出、承伤、控制、治疗护盾、视野、参团、经济转化、推塔资源），KDA 只占小权重；需要完整队友数据";

/**
 * 单局表现标注：只保留有含金量的高光——MVP / SVP、最高输出、超神、四杀、五杀。
 * 一血、双杀、三杀太常见，不再标注（与 KDA 变色互不绑定）。
 */
export function matchTags(m: MatchParticipantStats): MatchTag[] {
  const tags: MatchTag[] = [];
  if (m.mvp) {
    tags.push({ id: "mvp", label: "MVP", tone: "gold", hint: MVP_HINT });
  } else if (m.svp) {
    tags.push({ id: "svp", label: "SVP", tone: "silver", hint: SVP_HINT });
  }
  if (m.highestDamage) {
    tags.push({
      id: "topDamage",
      label: "最高输出",
      tone: "amber",
      hint: "本局对英雄伤害全场最高（队内与对手里都是第一）",
    });
  }
  const spree = num(m.killingSpreeMax);
  if (spree >= 8) {
    tags.push({ id: "godlike", label: "超神", tone: "red", hint: `本局最高不死亡连杀 ${spree} 次，达成超神` });
  }
  const mk = num(m.multiKillMax);
  if (mk >= 5) tags.push({ id: "penta", label: "五杀", tone: "red", hint: "本局拿到五杀" });
  else if (mk === 4) tags.push({ id: "quadra", label: "四杀", tone: "red", hint: "本局拿到四杀" });
  return tags;
}

const TAG_ICON: Record<MatchTagId, LucideIcon> = {
  mvp: Crown,
  svp: Medal,
  topDamage: BarChart3,
  godlike: Flame,
  penta: Star,
  quadra: Swords,
};

const TONE_CLASS: Record<MatchTagTone, string> = {
  gold: "rk-badge--mvp",
  silver: "rk-badge--svp",
  amber: "rk-badge--amber",
  red: "rk-badge--red",
};

/** 图标徽章：金色 MVP / 银色 SVP / 火焰 / 星 / 双剑 + 短标签，放在战绩行右侧空白区 */
export function MatchBadges({
  match,
  limit,
  className = "",
}: {
  match: MatchParticipantStats;
  limit?: number;
  className?: string;
}) {
  const tags = matchTags(match);
  if (tags.length === 0) return null;
  const shown = limit ? tags.slice(0, limit) : tags;
  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className}`}>
      {shown.map((t) => {
        const Icon = TAG_ICON[t.id];
        const filled = t.id === "mvp" || t.id === "svp";
        return (
          <span key={t.id} title={t.hint} className={`rk-badge ${TONE_CLASS[t.tone]}`}>
            <Icon
              className="h-3 w-3 shrink-0"
              strokeWidth={filled ? 2.2 : 2.4}
              fill={filled ? "currentColor" : "none"}
              fillOpacity={filled ? 0.35 : 0}
            />
            {t.label}
          </span>
        );
      })}
    </span>
  );
}
