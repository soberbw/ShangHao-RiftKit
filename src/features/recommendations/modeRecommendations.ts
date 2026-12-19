import { STATIC_KNOWLEDGE_META } from "@/data/knowledgeBase";
import { roleLabel } from "@/data/roleLabels";
import { getHaidouCombosForHero, mayhem } from "@/data/haidouData";
import { buildPresets, type BuildPreset } from "@/features/augments/shop";
import { getModeBalance, currentDataPatch, type BalanceMode, type ModeBalanceModifier } from "@/features/modes/modeBalance";
import { parseSkillPriority, type SkillPriority } from "@/features/skills/skillMechanics";
import type { ChampionMeta, DataProvenance } from "@/types/domain";

type GuideMode = "ranked" | "aram" | "aram_hex";

interface ModeBuildChoice extends BuildPreset {
  /** 这条路线对应的数据口径 / 样本说明 */
  evidence: string;
}

interface ModeRecommendation {
  mode: GuideMode;
  builds: ModeBuildChoice[];
  skillOrder: string;
  skillPriority: SkillPriority | null;
  balance: ModeBalanceModifier | null;
  /** 整个模式的数据来源与证据强度 */
  evidence: string;
  note: string;
  provenance: DataProvenance;
}

const baseProv = (over: Partial<DataProvenance>): DataProvenance => ({
  source: "RiftKit 本地数据",
  region: "GLOBAL",
  patch: currentDataPatch(),
  updatedAt: STATIC_KNOWLEDGE_META.updatedAt,
  authorization: "public",
  ttlSeconds: 86400,
  isStale: false,
  ...over,
});

/**
 * 生成某英雄在指定模式下的独立推荐。
 *
 * - 峡谷排位：OP.GG 排位统计（出装/符文/加点）；本地精选备选标记为参考。
 * - 极地大乱斗：暂无专属统计，仅给通用出装 + 模式平衡修正，并明确说明。
 * - 海克斯大乱斗：阿伦海斗实测路线/社区组合，带胜率与样本量。
 */
export function modeRecommendation(champ: ChampionMeta, mode: GuideMode): ModeRecommendation {
  const patch = currentDataPatch();
  const skillOrder = champ.recommendedBuilds.skillOrder || "暂无可靠加点";
  const skillPriority = parseSkillPriority(skillOrder);
  const all = buildPresets(champ, mode === "aram_hex");
  const balance = mode === "ranked" ? null : getModeBalance(champ.id, mode as BalanceMode, patch);

  if (mode === "aram_hex") {
    const sample = mayhem(champ.id);
    const sea = all.filter((b) => b.isSea);
    const builds: ModeBuildChoice[] = sea.map((b) => {
      if (b.id === "sea-main" && sample) {
        return {
          ...b,
          evidence: `阿伦海斗 ${patch} · 胜率 ${sample.win.toFixed(1)}% · ${sample.count.toLocaleString("zh-CN")} 场`,
        };
      }
      const combo = getHaidouCombosForHero(champ.id).find((c) => b.label.includes(c.variantName || c.comboName));
      return {
        ...b,
        evidence: combo
          ? `阿伦海斗社区组合${combo.exact ? "（本英雄专属）" : ""} · 无单独胜率样本`
          : `阿伦海斗 ${patch} · 社区组合参考`,
      };
    });
    return {
      mode,
      builds,
      skillOrder,
      skillPriority,
      balance,
      evidence: sample
        ? `阿伦海斗 ${patch} · 胜率 ${sample.win.toFixed(1)}% · ${sample.count.toLocaleString("zh-CN")} 场${sample.route ? ` · 主流 ${sample.route}` : ""}`
        : `阿伦海斗 ${patch} · 暂无该英雄样本`,
      note: "海克斯大乱斗路线来自阿伦海斗社区统计；海克斯联动数据来自 ARAMKit。",
      provenance: baseProv({
        source: "阿伦海斗 Alunhex",
        region: "MIXED",
        mode: "aram_hex",
        sampleSize: sample?.count,
        sampleUnit: "augment_pick",
        status: "normal",
      }),
    };
  }

  if (mode === "aram") {
    const generic = all.filter((b) => !b.isSea);
    return {
      mode,
      builds: generic.map((b) => ({
        ...b,
        label: b.label.replace(/^峡谷\s*·\s*/, "极地大乱斗 · "),
        tag: "通用参考",
        evidence: "暂无专属统计 · 通用出装 + 模式平衡修正",
      })),
      skillOrder,
      skillPriority,
      balance,
      evidence: "极地大乱斗暂无专属胜率样本：仅通用出装与模式平衡修正，不作为统计结论",
      note: "该模式目前只有通用出装与平衡修正；等有可靠样本再补胜率推荐。",
      provenance: baseProv({ mode: "aram", status: "review" }),
    };
  }

  // 峡谷排位：统一复用 buildPresets 里的峡谷流派（分路独立 + 单分路多流派），
  // 这样攻略页展示、流派选择与商店导入使用同一套 id 和装备，不再各说各话。
  const sr = all.filter((b) => !b.isSea);
  const roles = (champ.roleBuilds ?? []).filter((r) => Array.isArray(r.core) && r.core.length >= 3);
  const roleNames = [...new Set(roles.map((r) => roleLabel(r.role)))];
  return {
    mode,
    builds: sr.map((b) => ({
      ...b,
      evidence:
        b.tag === "本地精选"
          ? "本地精选参考（非统计）"
          : b.id.startsWith("opgg-") || b.id === "sr-core"
            ? `OP.GG ${patch} 排位统计 · ${b.title ?? b.label}`
            : `本地精选参考（非统计）`,
    })),
    skillOrder,
    skillPriority,
    balance,
    evidence: roleNames.length
      ? `OP.GG ${patch} 排位统计 · 按分路独立出装（${roleNames.join(" / ")}）`
      : `OP.GG ${patch} 排位统计（KR 翡翠+ / Global All）· 参考强度与出装按主分路`,
    note: roleNames.length
      ? "峡谷排位按分路独立保存出装/符文/加点；不同分路、不同流派的数据口径单独标注。"
      : "峡谷排位出装/符文/加点来自 OP.GG 快照；不同分路可能不同，分组数据以最新同步为准。",
    provenance: baseProv({
      source: "OP.GG 排位统计",
      region: "MIXED",
      role: roles[0]?.role ?? champ.roles[0] ?? "all",
      rankTier: "emerald_plus / all",
      sampleUnit: "match",
      status: "normal",
    }),
  };
}
