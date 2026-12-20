import { BuildLab } from "@/features/augments/BuildLab";
import { GameText } from "@/features/augments/GameText";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Search, Star, WandSparkles, X } from "lucide-react";
import { roleLabel, roleShort } from "@/data/roleLabels";
import { buildRunePresets, importLoadout, importRunes, pairRunesAndBuilds } from "@/features/augments/loadout";
import { importShop } from "@/features/augments/shop";
import { modeRecommendation } from "@/features/recommendations/modeRecommendations";
import { championSkillMechanics, parseSkillPriority } from "@/features/skills/skillMechanics";

import { DataPatchBadge } from "@/features/gamedata/DataPatchBadge";
import {
  Button,
  EmptyState,
  FloatingHoverCard,
  InfoHint,
  Input,
  type PointerPoint,
  SectionCard,
  SegmentedControl,
  StatusPill,
} from "@/design-system/components";
import { PresetSelect } from "@/components/PresetSelect";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import { CompactFeatureControl } from "@/components/FeatureToggleRow";
import {
  AbilityIcon,
  AugmentCrest,
  ChampionAvatar,
  ItemIcon,
  RuneBadge,
} from "@/components/LoLAssets";
import {
  CHAMPIONS_DB,
  getItemMeta,
  getItemModes,
  groupItemIds,
  ITEMS_DB,
  ITEM_MODE_LABELS,
  ITEM_MODE_ORDER,
  ITEM_TIER_ORDER,
  RUNES_DB,
  STATIC_KNOWLEDGE_META,
  type ItemMode,
} from "@/data/knowledgeBase";
import { insightText, getHaidouHeroStat, haidouHeroTier } from "@/data/haidouData";
import { recommendAugmentsForChampion } from "@/features/augments/championAugmentRecommender";
import { augmentSynergy, synergyTooltip } from "@/features/augments/augmentSynergy";
import { matchChampionSearch } from "@/data/lolAssets";
import {
  buildLocalChampionStats,
  buildRecentChampionGames,
  FREQUENT_GAMES_THRESHOLD,
  sortChampions,
} from "@/features/tiering/localTiering";
import { FEATURE_REGISTRY } from "@/features/registry/featureRegistry";
import { getActiveAccount, useAppStore } from "@/stores/appStore";

type GuidesSection = "champions" | "items" | "runes";

/**
 * 攻略模块。
 * 二级导航由外部（攻略工作区）提供，这里只负责当前分区的渲染，
 * 避免页面里出现两套同义切换器。
 */

/** 用 id 反查名字，作为搜索框内容：比"打开默认页"更精确 */
function findItemName(id: string): string {
  const hit = ITEMS_DB.find((i) => String(i.id) === id);
  return hit?.name ?? "";
}

function findRuneName(id: string): string {
  const hit = RUNES_DB.find((r) => String(r.id) === id);
  return hit?.name ?? "";
}

export const GuidesPage = ({
  section = "champions",
  hideSectionSwitch = false,
}: {
  section?: GuidesSection;
  hideSectionSwitch?: boolean;
} = {}) => {
  const [detail, setDetail] = useState<"build" | "aug">("build");
  const [tab, setTab] = useState<GuidesSection>(section);
  const [roleFilter, setRoleFilter] = useState<"ALL" | "TOP" | "JUNGLE" | "MID" | "ADC" | "SUPPORT">("ALL");
  const [runeTree, setRuneTree] = useState<string>("精密");
  const [runeHover, setRuneHover] = useState<{
    x: number;
    y: number;
    name: string;
    tree: string;
    summary: string;
    isKeystone: boolean;
  } | null>(null);
  const [skillHover, setSkillHover] = useState<{
    slot: string;
    name: string;
    summary: string;
    cooldown?: string;
    rect: { left: number; top: number; bottom: number };
    pointer: PointerPoint;
  } | null>(null);
  const [augHover, setAugHover] = useState<{
    name: string;
    tier: string;
    description: string;
    insight: string;
    rect: { left: number; top: number; bottom: number };
    pointer: PointerPoint;
  } | null>(null);
  const [buildPresetId, setBuildPresetId] = useState<string>("");
  const [runePresetId, setRunePresetId] = useState<string>("");
  const [itemMode, setItemMode] = useState<ItemMode>("classic");
  const [itemDetailId, setItemDetailId] = useState<number | null>(null);
  const [itemHover, setItemHover] = useState<{
    id: number;
    rect: { left: number; top: number; bottom: number };
    pointer: PointerPoint;
  } | null>(null);
  /** 档位来源：默认用本机真实统计，无样本的英雄自动回退到内置参考档位 */
  const [search, setSearch] = useState("");
  const selectedChampId = useAppStore((s) => s.guideChampionId);
  const setSelectedChampId = useAppStore((s) => s.setGuideChampionId);
  const focusChampionId = useAppStore((s) => s.focusChampionId);
  const setFocusChampionId = useAppStore((s) => s.setFocusChampionId);
  const focusTarget = useAppStore((s) => s.focusTarget);
  const setFocusTarget = useAppStore((s) => s.setFocusTarget);

  useEffect(() => {
    setTab(section);
  }, [section]);

  // 全局搜索跳转过来时，直接定位到该英雄
  useEffect(() => {
    if (focusChampionId === null || focusChampionId === undefined) return;
    setSelectedChampId(focusChampionId);
    setFocusChampionId(null);
  }, [focusChampionId, setFocusChampionId, setSelectedChampId]);

  // 搜索到装备 / 符文 / 海克斯：切到对应标签并把它筛出来，而不是只打开默认页
  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget.kind === "item") {
      setTab("items");
      const hit = ITEMS_DB.find((i) => String(i.id) === focusTarget.id);
      if (hit) {
        const modes = getItemModes(hit);
        setItemMode(modes.includes("classic") ? "classic" : modes[0] ?? "classic");
      }
      setSearch(findItemName(focusTarget.id));
      setFocusTarget(null);
    } else if (focusTarget.kind === "rune") {
      setTab("runes");
      if (focusTarget.tree) setRuneTree(focusTarget.tree);
      setSearch(findRuneName(focusTarget.id));
      setFocusTarget(null);
    }
  }, [focusTarget, setFocusTarget]);

  // 装备详情弹层：按 Esc 关闭
  useEffect(() => {
    if (itemDetailId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setItemDetailId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [itemDetailId]);

  const account = useAppStore(getActiveAccount);
  const cachedMatches = useAppStore((s) => s.cachedMatches);
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);

  const guideFeature = FEATURE_REGISTRY.find((f) => f.id === "guides.encyclopedia")!;

  const localStats = useMemo(() => buildLocalChampionStats(cachedMatches), [cachedMatches]);
  /** 最近 20 场每个英雄用了几场：≥3 场算「常玩」 */
  const recentGames = useMemo(() => buildRecentChampionGames(cachedMatches), [cachedMatches]);

  /**
   * 英雄列表排序：收藏置顶，其余按档位从上到下（T1 → T2 → T3）。
   * 档位来源可选：「我的表现」（本机对局真实统计）或「参考强度」（OP.GG 排位统计快照，非官方，地区/样本见数据来源）。
   */
  const filteredChamps = useMemo(() => {
    const matched = CHAMPIONS_DB.filter((champ) => {
      if (roleFilter !== "ALL" && !champ.roles.includes(roleFilter)) return false;
      return matchChampionSearch(champ, search);
    });
    return sortChampions(matched, {
      favoriteIds: account.favoriteChampions,
      recentGames,
    });
  }, [account.favoriteChampions, recentGames, roleFilter, search]);

  const selectedChamp = CHAMPIONS_DB.find((c) => c.id === selectedChampId) ?? CHAMPIONS_DB[0];
  const isFav = account.favoriteChampions.includes(selectedChamp.id);
  const selectedLocalStat = localStats.get(selectedChamp.id);
  const selectedTier = selectedChamp.tier;
  const skillPriority = useMemo(
    () => parseSkillPriority(selectedChamp.recommendedBuilds.skillOrder || ""),
    [selectedChamp.recommendedBuilds.skillOrder],
  );
  const skillMechanics = useMemo(() => championSkillMechanics(selectedChamp.id), [selectedChamp.id]);

  // 扩充海克斯候选项（最多 9 个，覆盖棱彩/金色/银色高胜率方案）
  const augRec = useMemo(() => recommendAugmentsForChampion(selectedChamp.id), [selectedChamp.id]);
  const haidouHero = useMemo(() => getHaidouHeroStat(selectedChamp.id), [selectedChamp.id]);
  const topAugments = useMemo(() => {
    const picked = [
      ...augRec.prismatic.slice(0, 3),
      ...augRec.gold.slice(0, 3),
      ...augRec.silver.slice(0, 3),
    ];
    if (picked.length < 9) {
      const seen = new Set(picked.map((a) => a.id));
      for (const a of [...augRec.prismatic, ...augRec.gold, ...augRec.silver]) {
        if (picked.length >= 9) break;
        if (!seen.has(a.id)) {
          seen.add(a.id);
          picked.push(a);
        }
      }
    }
    return picked;
  }, [augRec]);
  // 海克斯 → 「同时拿到另一张时胜率多少」的一句话。按英雄+候选缓存，悬停移动不重复算
  const synergyByAug = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of topAugments) {
      map.set(a.name, synergyTooltip(augmentSynergy(selectedChamp.id, a.name), a.name));
    }
    return map;
  }, [selectedChamp.id, topAugments]);
  /**
   * 只保留「不推荐」的强化：实测明显偏低的避坑项，加上攻略明确说和英雄机制重叠的项
   * （例如奥拉夫大招自带免疫，再拿「你摸不到」就是白占一个强化位）。
   * 以前挂在标题旁的「看流派 / 样本少」标签含义不清，这里直接不再展示。
   */
  const avoidAugments = useMemo(() => {
    const list = [...augRec.traps, ...augRec.cautions.filter((a) => a.overlap)];
    const seen = new Set<string>();
    return list.filter((a) => {
      if (seen.has(a.name)) return false;
      seen.add(a.name);
      return true;
    });
  }, [augRec]);
  const buildAugInsight = (name: string, extra?: string) =>
    [insightText(selectedChamp.id, name), extra].filter(Boolean).join("\n");
  const savedHeroLoadout = account.championLoadouts?.[selectedChamp.id];
  // 模式合并：峡谷 / 大乱斗 / 海斗 的出装全部放进同一个下拉，用标签区分模式
  const champBuildPresets = useMemo(() => {
    const stripMode = (label: string) => label.replace(/^(?:峡谷|极地大乱斗|海斗)\s*·\s*/, "");
    const ranked = modeRecommendation(selectedChamp, "ranked").builds;
    const aram = modeRecommendation(selectedChamp, "aram").builds;
    const sea = modeRecommendation(selectedChamp, "aram_hex").builds;
    const list = [
      ...ranked.map((b) => ({ ...b, label: stripMode(b.label), tag: "峡谷" })),
      ...aram.slice(0, 1).map((b) => ({ ...b, id: `aram:${b.id}`, label: stripMode(b.label), tag: "大乱斗" })),
      ...sea.map((b) => ({ ...b, label: stripMode(b.label), tag: "海斗" })),
    ];
    const seen = new Set<string>();
    const seenItems = new Set<string>();
    return list.filter((b) => {
      if (seen.has(b.id)) return false;
      seen.add(b.id);
      // 大乱斗直接复用峡谷流派时，装备完全一致就只留一条，避免列表里出现两套同名流派
      const itemsKey = b.items.join("|");
      if (b.tag === "大乱斗" && seenItems.has(itemsKey)) return false;
      seenItems.add(itemsKey);
      return true;
    });
  }, [selectedChamp]);
  const champRunePresets = useMemo(() => buildRunePresets(selectedChamp), [selectedChamp]);
  useEffect(() => {
    const saved = savedHeroLoadout?.buildId;
    setBuildPresetId((prev) => {
      if (saved && champBuildPresets.some((b) => b.id === saved)) return saved;
      return champBuildPresets.some((b) => b.id === prev) ? prev : (champBuildPresets[0]?.id ?? "");
    });
  }, [champBuildPresets, savedHeroLoadout?.buildId]);
  useEffect(() => {
    const saved = savedHeroLoadout?.runeId;
    setRunePresetId((prev) => {
      if (saved && champRunePresets.some((r) => r.id === saved)) return saved;
      return champRunePresets.some((r) => r.id === prev) ? prev : (champRunePresets[0]?.id ?? "");
    });
  }, [champRunePresets, savedHeroLoadout?.runeId]);
  const activeBuildPreset =
    champBuildPresets.find((b) => b.id === buildPresetId) ?? champBuildPresets[0] ?? null;
  const coreAugs = activeBuildPreset?.coreAugments ?? [];
  /** 大乱斗选项复用了峡谷的流派 id，导入商店时去掉模式前缀 */
  const importBuildId = activeBuildPreset?.id.replace(/^aram:/, "");
  const activeRunePlan =
    champRunePresets.find((r) => r.id === runePresetId) ?? champRunePresets[0] ?? null;
  // 符文页 ↔ 出装流派 双向配对（海斗流派不参与）
  const runeBuildPairing = useMemo(
    () =>
      pairRunesAndBuilds(
        selectedChamp,
        champRunePresets,
        champBuildPresets.filter((b) => b.tag !== "海斗"),
      ),
    [selectedChamp, champRunePresets, champBuildPresets],
  );
  // 没保存过符文偏好时，默认符文跟着默认出装走，避免打开页面就是错配
  useEffect(() => {
    if (savedHeroLoadout?.runeId) return;
    if (!activeBuildPreset || activeBuildPreset.tag === "海斗") return;
    const currentRuneId = activeRunePlan?.id;
    if (currentRuneId && runeBuildPairing.fits(currentRuneId, activeBuildPreset.id)) return;
    const paired = runeBuildPairing.runeForBuild(activeBuildPreset.id);
    if (paired && paired !== runePresetId) setRunePresetId(paired);
  }, [
    savedHeroLoadout?.runeId,
    activeBuildPreset,
    activeRunePlan,
    runeBuildPairing,
    runePresetId,
  ]);

  const saveHeroLoadoutPref = (nextBuildId: string, nextRuneId: string) => {
    updateActiveAccount((acc) => ({
      ...acc,
      championLoadouts: {
        ...(acc.championLoadouts ?? {}),
        [selectedChamp.id]: { buildId: nextBuildId, runeId: nextRuneId },
      },
    }));
  };
  const selectBuildPreset = (nextId: string) => {
    setBuildPresetId(nextId);
    const nextBuild = champBuildPresets.find((b) => b.id === nextId);
    let nextRuneId = activeRunePlan?.id ?? runePresetId;
    // 海斗不需要符文：只有非海斗流派才联动；同一流派内保持当前符文不动
    if (nextBuild && nextBuild.tag !== "海斗" && nextRuneId && !runeBuildPairing.fits(nextRuneId, nextId)) {
      const matched = runeBuildPairing.runeForBuild(nextId);
      if (matched) {
        nextRuneId = matched;
        setRunePresetId(matched);
      }
    }
    saveHeroLoadoutPref(nextId, nextRuneId);
  };
  const selectRunePreset = (nextRuneId: string) => {
    setRunePresetId(nextRuneId);
    let nextBuildId = activeBuildPreset?.id ?? buildPresetId;
    // 海斗流派不联动符文；切换符文后若当前出装不匹配，则切到这套符文的配套出装
    if (
      activeBuildPreset &&
      activeBuildPreset.tag !== "海斗" &&
      nextBuildId &&
      !runeBuildPairing.fits(nextRuneId, nextBuildId)
    ) {
      const matchedBuild = runeBuildPairing.buildForRune(nextRuneId);
      if (matchedBuild && champBuildPresets.some((b) => b.id === matchedBuild)) {
        nextBuildId = matchedBuild;
        setBuildPresetId(matchedBuild);
      }
    }
    saveHeroLoadoutPref(nextBuildId, nextRuneId);
  };
  const gradeClass = (grade?: string) =>
    grade === "SSS"
      ? "bg-[var(--sg-danger)] text-[var(--sg-bg-0)]"
      : grade === "SS"
        ? "bg-[var(--sg-warning)] text-[var(--sg-bg-0)]"
        : grade === "S"
          ? "bg-[var(--sg-warning-soft)] text-[var(--sg-warning)]"
          : grade === "A"
            ? "bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
            : "bg-[var(--sg-fill-2)] text-[var(--sg-ink-1)]";

  const modeItems = useMemo(
    () => ITEMS_DB.filter((item) => getItemModes(item).includes(itemMode)),
    [itemMode],
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return modeItems.filter((item) => {
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.stats.toLowerCase().includes(q) ||
        item.plaintext.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [modeItems, search]);

  const itemDetail = itemDetailId !== null ? getItemMeta(itemDetailId) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <SectionCard
        title="英雄攻略、装备与符文百科"
        description={`${STATIC_KNOWLEDGE_META.source} · 版本 ${STATIC_KNOWLEDGE_META.patch}`}
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            <DataPatchBadge />
            {hideSectionSwitch ? null : (
              <SegmentedControl
                value={tab}
                onChange={setTab}
                options={[
                  { value: "champions", label: "英雄", badge: CHAMPIONS_DB.length },
                  { value: "items", label: "装备", badge: ITEMS_DB.length },
                  { value: "runes", label: "符文", badge: RUNES_DB.length },
                ]}
              />
            )}
            <CompactFeatureControl feature={guideFeature} />
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2 h-4 w-4 text-[var(--sg-ink-2)]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索英雄名字 / 外号 / 同音字 / 英文、装备或符文..."
              className="h-8 pl-9"
            />
          </div>
          {tab === "champions" ? (
            <SegmentedControl
              value={roleFilter}
              onChange={setRoleFilter}
              options={[
                { value: "ALL", label: "全部分路" },
                { value: "TOP", label: "上单" },
                { value: "JUNGLE", label: "打野" },
                { value: "MID", label: "中单" },
                { value: "ADC", label: "下路" },
                { value: "SUPPORT", label: "辅助" },
              ]}
            />
          ) : null}
        </div>
      </SectionCard>

      {tab === "champions" ? (
        <div className="guide-columns grid min-h-0 flex-1 gap-2 md:grid-cols-[260px_1fr]">
          <SectionCard
            title={`英雄列表 (${filteredChamps.length})`}
            description="收藏置顶 · 常玩 · T 级"
            className="flex h-full min-h-[360px] flex-col"
          >
            <ScrollEdgeFade
              className="min-h-0 flex-1"
              innerClassName="sg-scroll space-y-1.5 pr-1"
            >
              {filteredChamps.map((c) => {
                const localStat = localStats.get(c.id);
                const shownTier = c.tier;
                const frequentGames = recentGames.get(c.id) ?? 0;
                const isFrequent = frequentGames >= FREQUENT_GAMES_THRESHOLD;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedChampId(c.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-[12px] border px-2.5 py-2 text-left transition ${
                      c.id === selectedChamp.id
                        ? "border-[var(--sg-blue)] bg-[var(--sg-blue-soft)]"
                        : "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] hover:bg-[var(--sg-row-hover)]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <ChampionAvatar champRef={c.key} name={c.name} size="md" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-[var(--sg-ink-0)]">
                          <span className="truncate">
                            {c.name}
                          </span>
                          <span
                            className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-bold leading-none ${
                              shownTier === "T1"
                                ? "bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
                                : shownTier === "T2"
                                  ? "bg-[var(--sg-success-soft)] text-[var(--sg-success)]"
                                  : "bg-[var(--sg-glass-bg-strong)] text-[var(--sg-ink-2)]"
                            }`}
                            title={`参考强度来自已同步的 OP.GG 排位统计快照（非官方档位，版本 ${STATIC_KNOWLEDGE_META.patch.replace(/\s*\(.*\)$/, "")}；地区与样本口径见「设置 → 数据」）`}
                          >
                            {shownTier}
                          </span>
                          {isFrequent ? (
                            <span
                              className="shrink-0 rounded bg-[var(--sg-blue-soft)] px-1 text-[10px] font-medium text-[var(--sg-blue-deep)]"
                              title={`最近 20 场用了 ${frequentGames} 场`}
                            >
                              常玩
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 whitespace-nowrap text-[11px] text-[var(--sg-ink-2)]">
                          <span className="truncate">
                            {c.roles.map(roleShort).join("/")}
                          </span>
                          {localStat ? (
                            <span className="shrink-0 tabular-nums text-[var(--sg-ink-2)]">
                              {localStat.games}场 {localStat.winRate}%
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    {account.favoriteChampions.includes(c.id) ? (
                      <Star className="h-3.5 w-3.5 shrink-0 fill-current text-[var(--sg-warning)]" />
                    ) : null}
                  </button>
                );
              })}
            </ScrollEdgeFade>
          </SectionCard>

          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <SectionCard
              className={"guide-detail flex min-h-0 flex-1 flex-col guide-show-" + detail}
              title={selectedChamp.name}
              description={`${selectedChamp.roles.map(roleLabel).join(" / ")} · ${selectedChamp.damageType} 输出 · ${selectedChamp.patchNotes}`}
              headerAction={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="guide-subnav">
                    <SegmentedControl value={detail} onChange={setDetail}
                      options={[{ value: "build", label: "出装符文" }, { value: "aug", label: "海克斯" }]} />
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    title="应用当前符文页，并将全部流派一起导入商店（当前查看的流派排在第一栏）"
                    onClick={() =>
                      void importLoadout(selectedChamp, {
                        allowOutsideChampSelect: true,
                        runePlan: activeBuildPreset?.isSea ? undefined : (activeRunePlan ?? undefined),
                        buildPresetId: importBuildId,
                        preferSea: activeBuildPreset?.isSea ?? false,
                      })
                    }
                  >
                    <WandSparkles className="h-3.5 w-3.5" /> 一键应用
                  </Button>
                  <Button
                    size="sm"
                    variant={isFav ? "primary" : "secondary"}
                    onClick={() => {
                      updateActiveAccount((a) => ({
                        ...a,
                        favoriteChampions: isFav
                          ? a.favoriteChampions.filter((id) => id !== selectedChamp.id)
                          : [...a.favoriteChampions, selectedChamp.id],
                      }));
                    }}
                  >
                    <Star className="h-3.5 w-3.5" /> {isFav ? "已收藏" : "收藏"}
                  </Button>
                </div>
              }
            >
              <div className="guide-identity mb-2 rounded-[14px] bg-[var(--sg-fill-1)] px-3 py-1">
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <ChampionAvatar champRef={selectedChamp.key} name={selectedChamp.name} size="md" rounded="square" />
                  <StatusPill
                    tone={selectedTier === "T1" ? "blue" : selectedTier === "T2" ? "success" : "neutral"}
                  >
                    峡谷 {selectedTier}
                  </StatusPill>
                  {haidouHero?.winRate ? (
                    <StatusPill tone="blue">
                      海斗 {haidouHeroTier(haidouHero.winRate)} · {haidouHero.winRate.toFixed(2)}%
                    </StatusPill>
                  ) : null}
                  {selectedLocalStat ? (
                    <StatusPill tone="neutral">
                      本机 {selectedLocalStat.games} 场 {selectedLocalStat.winRate}%
                    </StatusPill>
                  ) : null}
                  <StatusPill tone="blue">{selectedChamp.roles.map(roleLabel).join(" / ")}</StatusPill>
                  <StatusPill tone="neutral">{selectedChamp.damageType} 输出</StatusPill>
                </div>
                {/* 第二行：难打克制 / 推荐搭档横向并排、各自左对齐；窄窗口自动改为上下两行，
                    每一行都从左侧开始，不再出现右对齐导致的左右参差留白 */}
                <div className="guide-relations mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="w-[52px] shrink-0 text-[10.5px] font-medium text-[var(--sg-danger)]">难打克制</span>
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      {selectedChamp.counters.map((cName) => (
                        <span
                          key={cName}
                          className="guide-rel-chip inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--sg-danger-soft)] px-1.5 py-0.5 text-[10px] text-[var(--sg-danger)]"
                        >
                          <ChampionAvatar champRef={cName} name={cName} size="xs" /> {cName}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="w-[52px] shrink-0 text-[10.5px] font-medium text-[var(--sg-success)]">推荐搭档</span>
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      {selectedChamp.synergies.map((sName) => (
                        <span
                          key={sName}
                          className="guide-rel-chip inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--sg-success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--sg-success)]"
                        >
                          <ChampionAvatar champRef={sName} name={sName} size="xs" /> {sName}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* 推荐出装：峡谷出装 与 海斗流派 分成两组，组内胶囊自动换行、名称完整显示不截断；
                  两组高度固定（峡谷 1 行 / 海斗 2 行，窄屏海斗预留 3 行），所选流派详情固定两行摘要 + 一行核心，
                  切换英雄或点选不同流派时页面高度与下方模块位置保持不动。 */}
              <div className="guide-build flex flex-col gap-1.5 rounded-[14px] bg-[var(--sg-fill-1)] p-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 text-[12.5px] font-semibold">推荐出装 · 流派</span>
                    {activeBuildPreset ? (
                      <span
                        className="truncate text-[11px] text-[var(--sg-ink-2)]"
                        title={activeBuildPreset.title ?? activeBuildPreset.label}
                      >
                        已选：{activeBuildPreset.title ?? activeBuildPreset.label}
                      </span>
                    ) : null}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    title="将当前模式的全部流派一起导入游戏商店，当前查看的流派排在第一栏"
                    onClick={() =>
                      void importShop(selectedChamp, importBuildId, activeBuildPreset?.isSea ?? false)
                    }
                  >
                    <Download className="h-3.5 w-3.5" /> 导入
                  </Button>
                </div>

                <div className="flex flex-col gap-1">
                  <div className="guide-style-group guide-style-group--rift">
                    <span className="guide-style-label guide-mode-pill--rift">峡谷出装</span>
                    <div className="guide-style-list">
                      {champBuildPresets
                        .filter((preset) => !preset.isSea)
                        .map((preset) => {
                          const active = preset.id === activeBuildPreset?.id;
                          const grade = preset.grade ?? "B";
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              aria-pressed={active}
                              title={preset.summary ?? preset.label}
                              onClick={() => selectBuildPreset(preset.id)}
                              className={`guide-style-btn inline-flex shrink-0 items-center rounded-[8px] border text-left transition-colors ${
                                active
                                  ? "border-[var(--sg-blue)]/55 bg-[var(--sg-blue-soft)]"
                                  : "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] hover:border-[var(--sg-blue)]/35"
                              }`}
                            >
                              <span className={`guide-style-grade inline-flex shrink-0 items-center justify-center font-extrabold leading-none ${gradeClass(grade)}`}>
                                {grade}
                              </span>
                              <span className="guide-style-name font-semibold text-[var(--sg-ink-0)]">
                                {preset.title ?? preset.label}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>

                  <div className="guide-style-group guide-style-group--sea">
                    <span className="guide-style-label guide-mode-pill--sea">海斗流派</span>
                    <div className="guide-style-list">
                      {champBuildPresets
                        .filter((preset) => preset.isSea)
                        .map((preset) => {
                          const active = preset.id === activeBuildPreset?.id;
                          const grade = preset.grade ?? "B";
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              aria-pressed={active}
                              title={preset.summary ?? preset.label}
                              onClick={() => selectBuildPreset(preset.id)}
                              className={`guide-style-btn inline-flex shrink-0 items-center rounded-[8px] border text-left transition-colors ${
                                active
                                  ? "border-[var(--sg-purple)]/55 bg-[var(--sg-blue-soft)]"
                                  : "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] hover:border-[var(--sg-purple)]/40"
                              }`}
                            >
                              <span className={`guide-style-grade inline-flex shrink-0 items-center justify-center font-extrabold leading-none ${gradeClass(grade)}`}>
                                {grade}
                              </span>
                              <span className="guide-style-name font-semibold text-[var(--sg-ink-0)]">
                                {preset.title ?? preset.label}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                </div>

                {activeBuildPreset ? (
                  <div className="guide-build-detail">
                    <p className="line-clamp-2 h-[32px] text-[11.5px] leading-[16px] text-[var(--sg-ink-1)]">
                      {activeBuildPreset.summary ?? activeBuildPreset.brief ?? ""}
                    </p>
                    <div className="mt-0.5 flex items-center gap-2.5 overflow-hidden whitespace-nowrap">
                      {coreAugs.length > 0 ? (
                        <div className="flex min-w-0 shrink items-center gap-2">
                          <span className="shrink-0 text-[10px] font-semibold text-[var(--sg-blue-deep)]">
                            核心海克斯
                          </span>
                          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                            {coreAugs.slice(0, 3).map((name) => (
                              <span
                                key={name}
                                title={name}
                                className="inline-flex shrink-0 items-center rounded-[6px] bg-[var(--sg-fill-2)] px-2 py-0.5 text-[10px] text-[var(--sg-ink-0)]"
                              >
                                {name}
                              </span>
                            ))}
                          </span>
                        </div>
                      ) : null}
                      {/* 有核心海克斯时：海克斯靠左、核心出装靠右，中间留出弹性间距铺满整行；
                          没有核心海克斯时：标签靠左、装备靠右，整行两端对齐，不在右侧留下大片空白 */}
                      <div
                        className={`flex min-w-0 items-center gap-2 ${
                          coreAugs.length > 0 ? "ml-auto shrink-0" : "flex-1 justify-between"
                        }`}
                      >
                        <span className="shrink-0 text-[10px] font-semibold text-[var(--sg-blue-deep)]">
                          核心出装
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-2">
                          {(activeBuildPreset.coreItems?.length
                            ? activeBuildPreset.coreItems
                            : activeBuildPreset.items
                          )
                            .slice(0, 6)
                            .map((it, idx) => (
                              <span key={`${it}-${idx}`} title={it} className="shrink-0">
                                <ItemIcon itemRef={it.replace(/\s*[xX×]\s*\d+$/, "").trim()} size="md" />
                              </span>
                            ))}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* 推荐符文：独立卡片，任何流派都固定显示（海斗不写入符文页，但攻略面板仍可查看与参考） */}
              <div className="guide-rune mt-1.5 flex min-w-0 items-center gap-2 rounded-[14px] bg-[var(--sg-fill-1)] px-2.5 py-1.5">
                <span className="shrink-0 text-[12px] font-semibold">推荐符文</span>
                {activeRunePlan ? (
                  <PresetSelect
                    ariaLabel="选择符文方案"
                    className="w-[188px] max-w-[38%] shrink-0"
                    value={activeRunePlan.id}
                    onChange={selectRunePreset}
                    options={champRunePresets.map((r) => ({
                      id: r.id,
                      label: r.label,
                      tag: r.styleTag,
                      preview: r.runes.slice(0, 6).map((rune) => (
                        <RuneBadge key={rune.id} runeRef={rune.id} size="xs" />
                      )),
                    }))}
                  />
                ) : null}
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                  {activeRunePlan ? (
                    <>
                      {activeRunePlan.runes.map((r, idx) => (
                        <span
                          key={r.id}
                          className={idx === 4 ? "ml-0.5 border-l border-[var(--sg-divider)] pl-2" : ""}
                          title={`${r.name} · ${r.summary}`}
                        >
                          <RuneBadge runeRef={r.id} size="md" />
                        </span>
                      ))}
                      <span className="guide-rune-shard ml-auto truncate pl-2 text-[10.5px] text-[var(--sg-ink-2)]">
                        {activeRunePlan.shardText}
                      </span>
                    </>
                  ) : null}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() =>
                    void importRunes(selectedChamp, {
                      allowOutsideChampSelect: true,
                      plan: activeRunePlan ?? undefined,
                    })
                  }
                >
                  <Download className="h-3.5 w-3.5" /> 导入
                </Button>
              </div>

              {/* 海斗海克斯候选：卡片只留图标 / 名字 / 评级 / 一行胜率；悬停看效果和「什么情况下拿」 */}
              <div className="guide-aug mt-2 flex shrink-0 flex-col rounded-[14px] bg-[var(--sg-fill-1)] p-2.5">
                <div className="flex flex-nowrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 text-[13px] font-semibold">海斗海克斯候选 ({topAugments.length})</span>
                    <BuildLab key={selectedChamp.id} hero={selectedChamp.id} />
                    <InfoHint
                      text={
                        augRec.haidouBacked
                          ? "按这个英雄的海斗实测表现排序：S/A 表示拿它比该英雄平均发挥更好。鼠标停在卡片上可以看效果和适用情况。"
                          : "数据来源：按英雄定位与技能机制推荐"
                      }
                    />
                  </div>
                  {avoidAugments.length > 0 ? (
                    <div className="flex shrink-0 flex-nowrap items-center gap-1.5 text-[11px]">
                      <span className="text-[var(--sg-ink-2)]">不推荐</span>
                      {avoidAugments.slice(0, 2).map((t) => (
                        <span
                          key={t.name}
                          onMouseEnter={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setAugHover({
                              name: t.name,
                              tier: t.tier,
                              description: t.description,
                              insight: buildAugInsight(t.name),
                              rect: { left: rect.left, top: rect.top, bottom: rect.bottom },
                              pointer: { x: e.clientX, y: e.clientY },
                            });
                          }}
                          onMouseMove={(e) =>
                            setAugHover((prev) =>
                              prev?.name === t.name
                                ? { ...prev, pointer: { x: e.clientX, y: e.clientY } }
                                : prev,
                            )
                          }
                          onMouseLeave={() =>
                            setAugHover((prev) => (prev?.name === t.name ? null : prev))
                          }
                          className="inline-flex cursor-help items-center gap-1 rounded-md bg-[var(--sg-danger-soft)] px-1.5 py-0.5 text-[11px] text-[var(--sg-danger)]"
                        >
                          <span className="rift-mini">
                            <AugmentCrest
                              augmentId={t.id}
                              name={t.name}
                              tier={t.tier}
                              iconUrl={t.iconUrl}
                              cdnFallbackUrl={t.cdnFallbackUrl}
                            />
                          </span>
                          <span className="max-w-[78px] truncate">{t.name}</span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="guide-aug-grid mt-1.5 grid grid-cols-3 gap-1.5">
                  {topAugments.map((aug) => {
                    const insight = buildAugInsight(aug.name, synergyByAug.get(aug.name));
                    return (
                    <div
                      key={aug.id}
                      onMouseEnter={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        setAugHover({
                          name: aug.name,
                          tier: aug.tier,
                          description: aug.description,
                          insight,
                          rect: { left: rect.left, top: rect.top, bottom: rect.bottom },
                          pointer: { x: e.clientX, y: e.clientY },
                        });
                      }}
                      onMouseMove={(e) =>
                        setAugHover((prev) =>
                          prev?.name === aug.name
                            ? { ...prev, pointer: { x: e.clientX, y: e.clientY } }
                            : prev,
                        )
                      }
                      onMouseLeave={() =>
                        setAugHover((prev) => (prev?.name === aug.name ? null : prev))
                      }
                      className="guide-top-aug flex cursor-help items-center gap-2 rounded-[10px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] px-2.5 py-1 transition-colors hover:border-[var(--sg-blue)]/40"
                    >
                      <AugmentCrest
                        augmentId={aug.id}
                        name={aug.name}
                        tier={aug.tier}
                        iconUrl={aug.iconUrl}
                        cdnFallbackUrl={aug.cdnFallbackUrl}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-[12.5px] font-semibold text-[var(--sg-ink-0)]">
                            {aug.name}
                          </span>
                          {aug.haidouGrade ? (
                            <span
                              className={`shrink-0 rounded-[5px] px-1 text-[10px] font-bold ${gradeClass(aug.haidouGrade)}`}
                            >
                              {aug.haidouGrade}
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-[var(--sg-ink-2)]">
                          {aug.tier} · 胜率 {aug.haidouWinRate !== undefined ? aug.haidouWinRate.toFixed(1) : "--"}%
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>

              {/* 技能与加点：压成底部一条细栏，不再用 flex-1 撑开占掉半个卡片；小窗切页时贴在卡片底部 */}
              <div className="guide-skills mt-auto shrink-0 pt-3">
                <div className="flex items-center gap-3 rounded-[12px] bg-[var(--sg-fill-1)] px-3 py-1.5">
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-[12px] font-semibold text-[var(--sg-ink-0)]">技能与加点</span>
                    <span
                      className="truncate rounded-[6px] bg-[var(--sg-blue-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--sg-blue-deep)]"
                      title={
                        skillPriority
                          ? `主升 ${skillPriority.primary} · 次升 ${skillPriority.secondary}${skillPriority.hasUlt ? " · 有大点大" : ""}（来源只提供主副优先级，不推算 1-18 级顺序）`
                          : "暂无可靠加点"
                      }
                    >
                      {selectedChamp.recommendedBuilds.skillOrder}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-1 items-center justify-between gap-1">
                    {selectedChamp.spells.map((sp) => (
                      <div
                        key={sp.slot}
                        onMouseEnter={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const mech = skillMechanics?.skills.find((x) => x.slot === sp.slot);
                          setSkillHover({
                            slot: sp.slot,
                            name: sp.name,
                            summary: sp.summary,
                            cooldown: mech?.cooldownText ? `冷却：${mech.cooldownText}（${skillMechanics?.source}）` : undefined,
                            rect: { left: rect.left, top: rect.top, bottom: rect.bottom },
                            pointer: { x: e.clientX, y: e.clientY },
                          });
                        }}
                        onMouseMove={(e) =>
                          setSkillHover((prev) =>
                            prev?.slot === sp.slot
                              ? { ...prev, pointer: { x: e.clientX, y: e.clientY } }
                              : prev,
                          )
                        }
                        onMouseLeave={() => setSkillHover((prev) => (prev?.slot === sp.slot ? null : prev))}
                        className="flex min-w-0 cursor-help items-center gap-1.5 rounded-[8px] px-1.5 py-1 transition-colors hover:bg-[var(--sg-row-hover)]"
                      >
                        <AbilityIcon
                          champKey={selectedChamp.key}
                          slot={sp.slot}
                          name={sp.name}
                          size="sm"
                          showTitle={false}
                        />
                        <span className="truncate text-[11px] font-medium text-[var(--sg-ink-1)]">
                          {sp.name}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </SectionCard>



          </div>
        </div>
      ) : null}

      {tab === "items" ? (
        <SectionCard
          className="flex min-h-0 flex-1 flex-col"
          title={`装备百科 · ${filteredItems.length} 件`}
          description="经典 = 召唤师峡谷；大乱斗 = 极地大乱斗 / 海克斯大乱斗；斗魂 = 斗魂竞技场。图标 + 名称直接浏览，鼠标悬停即可查看完整属性、效果与合成路径，点击可固定查看详情。"
        >
          <div className="flex min-h-0 flex-1 gap-3">
            {/* 左侧分类：经典 / 大乱斗 / 斗魂 */}
            <div className="flex w-[96px] shrink-0 flex-col gap-1">
              {ITEM_MODE_ORDER.map((mode) => {
                const count = ITEMS_DB.filter((item) => getItemModes(item).includes(mode)).length;
                const active = mode === itemMode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setItemMode(mode);
                      setItemHover(null);
                    }}
                    className={`flex items-center justify-between rounded-[10px] border px-2.5 py-2 text-left text-[12px] transition ${
                      active
                        ? "border-[var(--sg-blue)] bg-[var(--sg-blue-soft)] font-semibold text-[var(--sg-blue-deep)]"
                        : "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] text-[var(--sg-ink-1)] hover:bg-[var(--sg-row-hover)]"
                    }`}
                  >
                    <span>{ITEM_MODE_LABELS[mode]}</span>
                    <span className="text-[10px] tabular-nums text-[var(--sg-ink-2)]">{count}</span>
                  </button>
                );
              })}
            </div>

            {filteredItems.length === 0 ? (
              <EmptyState title="没有匹配的装备" description="换个关键词，或切换左侧的经典 / 大乱斗 / 斗魂分类。" />
            ) : (
              <ScrollEdgeFade
                className="min-h-0 flex-1"
                innerClassName="sg-scroll flex flex-col gap-3 pr-1"
              >
                {(itemMode === "classic"
                  ? ITEM_TIER_ORDER.filter((tier) => filteredItems.some((item) => item.tier === tier)).map((tier) => ({
                      key: tier,
                      label: tier,
                      items: filteredItems.filter((item) => item.tier === tier),
                    }))
                  : [{ key: "all", label: "", items: filteredItems }]
                ).map((group) => (
                  <div key={group.key} className="flex flex-col gap-2">
                    {group.label ? (
                      <div className="text-[12px] font-semibold text-[var(--sg-ink-1)]">{group.label}</div>
                    ) : null}
                    <div className="grid grid-cols-4 gap-x-1.5 gap-y-3 sm:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7">
                      {group.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setItemDetailId(item.id)}
                          onMouseEnter={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setItemHover({
                              id: item.id,
                              rect: { left: r.left, top: r.top, bottom: r.bottom },
                              pointer: { x: e.clientX, y: e.clientY },
                            });
                          }}
                          onMouseLeave={() => setItemHover((prev) => (prev?.id === item.id ? null : prev))}
                          className="flex h-full flex-col items-center gap-1.5 rounded-[12px] px-1 py-1.5 text-center transition hover:bg-[var(--sg-row-hover)]"
                          title={item.name}
                        >
                          <ItemIcon itemRef={item.id} size="xl" />
                          <span className="rk-item-name w-full text-[11px] font-medium leading-[1.3] text-[var(--sg-ink-0)]">
                            {item.name}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </ScrollEdgeFade>
            )}
          </div>
        </SectionCard>
      ) : null}
      {tab === "runes" ? (() => {
        const q = search.trim().toLowerCase();
        const matches = (r: (typeof RUNES_DB)[number]) =>
          !q || r.name.toLowerCase().includes(q) || r.summary.toLowerCase().includes(q) || r.tree.toLowerCase().includes(q);
        const trees = ["精密", "主宰", "巫术", "坚决", "启迪"].filter((t) =>
          RUNES_DB.some((r) => r.tree === t),
        );
        const treeRunes = RUNES_DB.filter((r) => r.tree === runeTree && matches(r));
        const keystones = treeRunes.filter((r) => r.isKeystone);
        const rows = [1, 2, 3].map((slot) => treeRunes.filter((r) => r.slotIndex === slot));

        const hoverProps = (r: (typeof RUNES_DB)[number]) => ({
          onMouseEnter: (e: React.MouseEvent) =>
            setRuneHover({
              x: e.clientX,
              y: e.clientY,
              name: r.name,
              tree: r.tree,
              summary: r.summary,
              isKeystone: r.isKeystone,
            }),
          onMouseMove: (e: React.MouseEvent) =>
            setRuneHover((prev) => (prev ? { ...prev, x: e.clientX, y: e.clientY } : prev)),
          onMouseLeave: () => setRuneHover(null),
        });

        return (
          <SectionCard
            className="flex min-h-0 flex-1 flex-col"
            title={`符文 · ${RUNES_DB.length} 枚`}
            description="按符文系查看：基石在上，常规符文按行排列；鼠标悬停看具体效果"
          >
            <div className="flex min-h-0 flex-1 gap-3">
              {/* 左侧符文系 */}
              <div className="flex w-[124px] shrink-0 flex-col gap-1">
                {trees.map((tree) => {
                  const count = RUNES_DB.filter((r) => r.tree === tree).length;
                  const active = tree === runeTree;
                  return (
                    <button
                      key={tree}
                      type="button"
                      onClick={() => {
                        setRuneTree(tree);
                        setRuneHover(null);
                      }}
                      className={`flex items-center justify-between rounded-[10px] border px-2.5 py-2 text-left text-[12px] transition ${
                        active
                          ? "border-[var(--sg-blue)] bg-[var(--sg-blue-soft)] font-semibold text-[var(--sg-blue-deep)]"
                          : "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] text-[var(--sg-ink-1)] hover:bg-[var(--sg-row-hover)]"
                      }`}
                    >
                      <span>{tree}</span>
                      <span className="text-[10px] tabular-nums text-[var(--sg-ink-2)]">{count}</span>
                    </button>
                  );
                })}
              </div>

              {/* 右侧符文树 */}
              <ScrollEdgeFade
                className="min-h-0 flex-1"
                innerClassName="sg-scroll flex flex-col gap-2 pr-1"
              >
                {keystones.length === 0 && rows.every((r) => r.length === 0) ? (
                  <div className="flex h-full items-center justify-center text-[12px] text-[var(--sg-ink-2)]">
                    该符文系没有匹配的符文
                  </div>
                ) : (
                  <>
                    <div
                      className="grid flex-[1.15] gap-2"
                      style={{ gridTemplateColumns: `repeat(${Math.max(1, keystones.length)}, minmax(0, 1fr))` }}
                    >
                      {keystones.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          {...hoverProps(r)}
                          className="flex h-full flex-col items-center justify-center gap-1 rounded-[12px] border border-[#e0b861]/35 bg-[var(--sg-fill-1)] px-2 py-2.5 transition hover:border-[#e0b861]/70"
                        >
                          <RuneBadge runeRef={r.id} size="lg" />
                          <span className="w-full truncate text-center text-[11px] font-semibold text-[var(--sg-ink-0)]">
                            {r.name}
                          </span>
                          <span className="text-[9px] text-[var(--sg-warning)]">基石</span>
                          <p className="line-clamp-2 px-1 text-center text-[10px] leading-[14px] text-[var(--sg-ink-2)]">
                            {r.summary}
                          </p>
                        </button>
                      ))}
                    </div>

                    {rows.map((row, idx) => (
                      <div key={idx} className="flex flex-1">
                        <div
                          className="grid w-full gap-2"
                          style={{ gridTemplateColumns: `repeat(${Math.max(1, row.length)}, minmax(0, 1fr))` }}
                        >
                          {row.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              {...hoverProps(r)}
                              className="flex h-full flex-col items-center justify-center gap-1 rounded-[10px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] px-2 py-2 text-center transition hover:border-[var(--sg-blue)]/40 hover:bg-[var(--sg-row-hover)]"
                            >
                              <div className="flex items-center gap-1.5">
                                <RuneBadge runeRef={r.id} size="md" />
                                <span className="min-w-0 truncate text-[11px] font-medium text-[var(--sg-ink-0)]">{r.name}</span>
                              </div>
                              <p className="line-clamp-2 w-full text-[10px] leading-[14px] text-[var(--sg-ink-2)]">
                                {r.summary}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </ScrollEdgeFade>
            </div>
          </SectionCard>
        );
      })() : null}
      {skillHover ? (
        <FloatingHoverCard
          rect={skillHover.rect}
          pointer={skillHover.pointer}
          width={330}
          zIndexClass="z-[120]"
        >
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--sg-ink-0)]">
            <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded bg-[var(--sg-blue-soft)] px-1 text-[10px] font-bold text-[var(--sg-blue-deep)]">
              {skillHover.slot}
            </span>
            <span>{skillHover.name}</span>
          </div>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-[var(--sg-ink-1)]">
            {skillHover.summary}
          </p>
          {skillHover.cooldown ? (
            <p className="mt-1 text-[11px] text-[var(--sg-ink-2)]">{skillHover.cooldown}</p>
          ) : null}
        </FloatingHoverCard>
      ) : null}
      {augHover ? (
        <FloatingHoverCard
          rect={augHover.rect}
          pointer={augHover.pointer}
          width={336}
          zIndexClass="z-[120]"
        >
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--sg-ink-0)]">
            <span>{augHover.name}</span>
            <span className="rounded bg-[var(--sg-fill-2)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sg-ink-1)]">
              {augHover.tier}
            </span>
          </div>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[var(--sg-ink-1)]">
            <GameText text={augHover.description} />
          </p>
          {augHover.insight ? (
            <p className="mt-1.5 whitespace-pre-line border-t border-[var(--sg-divider)] pt-1.5 text-[11px] leading-relaxed text-[var(--sg-ink-2)]">
              {augHover.insight}
            </p>
          ) : null}
        </FloatingHoverCard>
      ) : null}
      {runeHover ? (
        <FloatingHoverCard
          rect={{ left: runeHover.x, top: runeHover.y, bottom: runeHover.y + 1 }}
          pointer={{ x: runeHover.x, y: runeHover.y }}
          width={280}
          zIndexClass="z-[120]"
        >
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--sg-ink-0)]">
            <span>{runeHover.name}</span>
            <span className="text-[10px] font-normal text-[var(--sg-ink-2)]">
              {runeHover.tree}
              {runeHover.isKeystone ? " · 基石" : ""}
            </span>
          </div>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[var(--sg-ink-1)]">
            {runeHover.summary}
          </p>
        </FloatingHoverCard>
      ) : null}
      {itemHover
        ? (() => {
            const hoverItem = getItemMeta(itemHover.id);
            if (!hoverItem) return null;
            return (
              <FloatingHoverCard
                rect={itemHover.rect}
                pointer={itemHover.pointer}
                width={356}
                zIndexClass="z-[122]"
              >
                <div className="flex items-start gap-2.5">
                  <ItemIcon itemRef={hoverItem.id} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold leading-tight text-[var(--sg-ink-0)]">{hoverItem.name}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="font-semibold text-[var(--sg-warning)]">{hoverItem.gold} 金</span>
                      <StatusPill tone="blue">{hoverItem.tier}</StatusPill>
                      {getItemModes(hoverItem).map((m) => (
                        <StatusPill key={m} tone="neutral">
                          {ITEM_MODE_LABELS[m]}
                        </StatusPill>
                      ))}
                    </div>
                    {hoverItem.tags.length > 0 ? (
                      <div className="mt-1 text-[10px] leading-snug text-[var(--sg-ink-2)]">
                        {hoverItem.tags.join(" · ")}
                      </div>
                    ) : null}
                  </div>
                </div>
                {hoverItem.stats ? (
                  <div className="mt-2 rounded-[8px] bg-[var(--sg-fill-1)] px-2.5 py-1.5 text-[11px] font-medium leading-relaxed text-[var(--sg-blue-deep)]">
                    {hoverItem.stats}
                  </div>
                ) : null}
                {hoverItem.description || hoverItem.plaintext ? (
                  <p className="mt-2 whitespace-pre-line text-[11px] leading-relaxed text-[var(--sg-ink-1)]">
                    <GameText text={hoverItem.description || hoverItem.plaintext} />
                  </p>
                ) : null}
                {hoverItem.buildsFrom.length > 0 ? (
                  <div className="mt-2">
                    <div className="text-[10px] font-semibold leading-[14px] text-[var(--sg-ink-1)]">合成路径</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {groupItemIds(hoverItem.buildsFrom).map(({ id: partId, count }, idx) => (
                        <span
                          key={partId}
                          className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--sg-glass-stroke)] px-1.5 py-0.5 text-[10px] text-[var(--sg-ink-1)]"
                        >
                          {idx > 0 ? <span className="text-[var(--sg-ink-2)]">+</span> : null}
                          <ItemIcon itemRef={partId} size="xs" />
                          {getItemMeta(partId)?.name ?? `#${partId}`}
                          {count > 1 ? ` ×${count}` : ""}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
                {hoverItem.buildsInto.length > 0 ? (
                  <div className="mt-2">
                    <div className="text-[10px] font-semibold leading-[14px] text-[var(--sg-ink-1)]">可合成</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {hoverItem.buildsInto.slice(0, 8).map((nextId) => (
                        <span
                          key={nextId}
                          className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--sg-glass-stroke)] px-1.5 py-0.5 text-[10px] text-[var(--sg-ink-1)]"
                        >
                          <ItemIcon itemRef={nextId} size="xs" />
                          {getItemMeta(nextId)?.name ?? `#${nextId}`}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </FloatingHoverCard>
            );
          })()
        : null}
      {itemDetail
        ? createPortal(
            <div
              className="sg-modal-backdrop fixed inset-0 z-[220] flex items-center justify-center p-4"
              onClick={() => setItemDetailId(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={itemDetail.name}
                className="max-h-[84vh] w-full max-w-[420px] overflow-y-auto rounded-[16px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-bg-0)] p-4 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
            <div className="flex items-start gap-3">
              <ItemIcon itemRef={itemDetail.id} size="xl" />
              <div className="min-w-0 flex-1">
                <div className="text-[16px] font-semibold leading-tight text-[var(--sg-ink-0)]">{itemDetail.name}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-semibold text-[var(--sg-warning)]">{itemDetail.gold} 金</span>
                  <StatusPill tone="blue">{itemDetail.tier}</StatusPill>
                  {getItemModes(itemDetail).map((m) => (
                    <StatusPill key={m} tone="neutral">
                      {ITEM_MODE_LABELS[m]}
                    </StatusPill>
                  ))}
                </div>
                {itemDetail.tags.length > 0 ? (
                  <div className="mt-1 text-[11px] text-[var(--sg-ink-2)]">{itemDetail.tags.join(" · ")}</div>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="关闭装备详情"
                onClick={() => setItemDetailId(null)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--sg-ink-2)] transition hover:bg-[var(--sg-fill-2)] hover:text-[var(--sg-ink-0)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {itemDetail.stats ? (
              <div className="mt-3 rounded-[10px] bg-[var(--sg-fill-1)] px-3 py-2 text-[12px] font-medium leading-relaxed text-[var(--sg-blue-deep)]">
                {itemDetail.stats}
              </div>
            ) : null}
            {itemDetail.description || itemDetail.plaintext ? (
              <p className="mt-2.5 whitespace-pre-line text-[12px] leading-relaxed text-[var(--sg-ink-1)]">
                <GameText text={itemDetail.description || itemDetail.plaintext} />
              </p>
            ) : null}
            {itemDetail.buildsFrom.length > 0 ? (
              <div className="mt-3">
                <div className="text-[11px] font-semibold text-[var(--sg-ink-1)]">合成路径</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {groupItemIds(itemDetail.buildsFrom).map(({ id: partId, count }, idx) => (
                    <span
                      key={partId}
                      className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--sg-glass-stroke)] px-1.5 py-1 text-[11px] text-[var(--sg-ink-1)]"
                    >
                      {idx > 0 ? <span className="text-[var(--sg-ink-2)]">+</span> : null}
                      <ItemIcon itemRef={partId} size="xs" />
                      {getItemMeta(partId)?.name ?? `#${partId}`}
                      {count > 1 ? ` ×${count}` : ""}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            {itemDetail.buildsInto.length > 0 ? (
              <div className="mt-3">
                <div className="text-[11px] font-semibold text-[var(--sg-ink-1)]">可合成</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {itemDetail.buildsInto.map((nextId) => (
                    <button
                      key={nextId}
                      type="button"
                      onClick={() => setItemDetailId(nextId)}
                      className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--sg-glass-stroke)] px-1.5 py-1 text-[11px] text-[var(--sg-ink-1)] transition hover:border-[var(--sg-blue)]/40 hover:bg-[var(--sg-row-hover)]"
                    >
                      <ItemIcon itemRef={nextId} size="xs" />
                      {getItemMeta(nextId)?.name ?? `#${nextId}`}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>,
        document.body,
      )
        : null}
    </div>
  );
};
