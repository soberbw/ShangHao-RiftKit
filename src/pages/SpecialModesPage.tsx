import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Search, Star } from "lucide-react";
import {
  Button,
  computeFixedTooltipPos,
  Input,
  type PointerPoint,
  SectionCard,
  SegmentedControl,
  StatusPill,
} from "@/design-system/components";
import { DataPatchBadge } from "@/features/gamedata/DataPatchBadge";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import { CompactFeatureControl } from "@/components/FeatureToggleRow";
import { AugmentCrest } from "@/components/LoLAssets";
import { AUGMENTS_DB, STATIC_KNOWLEDGE_META } from "@/data/knowledgeBase";
import { FEATURE_REGISTRY } from "@/features/registry/featureRegistry";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import type { AugmentMeta } from "@/types/domain";

export const SpecialModesPage = ({
  initialMode = "海克斯大乱斗",
}: {
  initialMode?: "全部" | "海克斯大乱斗" | "斗魂竞技场";
}) => {
  const [augmentModeFilter, setAugmentModeFilter] = useState<"全部" | "海克斯大乱斗" | "斗魂竞技场">(initialMode);
  const [tierFilter, setTierFilter] = useState<"全部" | "银色" | "金色" | "棱彩">("全部");
  const [favOnly, setFavOnly] = useState(false);
  const [search, setSearch] = useState("");
  /** 悬停提示：用 portal 定位，避免被滚动容器裁掉或被放大鼠标遮挡 */
  const [hovered, setHovered] = useState<{ aug: AugmentMeta; rect: DOMRect; pointer: PointerPoint } | null>(null);

  useEffect(() => {
    setAugmentModeFilter(initialMode);
  }, [initialMode]);

  const account = useAppStore(getActiveAccount);
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);
  const focusTarget = useAppStore((s) => s.focusTarget);
  const setFocusTarget = useAppStore((s) => s.setFocusTarget);

  // 搜索跳到某个海克斯：清掉筛选并按名字定位，而不是只打开默认页
  useEffect(() => {
    if (!focusTarget || focusTarget.kind !== "augment") return;
    const hit = AUGMENTS_DB.find((a) => a.id === focusTarget.id);
    if (hit) {
      setAugmentModeFilter("全部");
      setTierFilter("全部");
      setFavOnly(false);
      setSearch(hit.name);
    }
    setFocusTarget(null);
  }, [focusTarget, setFocusTarget]);

  const modeFeature = FEATURE_REGISTRY.find((f) => f.id === "modes.special")!;

  const aramAugCount = useMemo(
    () => AUGMENTS_DB.filter((a) => a.mode === "海克斯大乱斗").length,
    [],
  );
  const arenaAugCount = useMemo(
    () => AUGMENTS_DB.filter((a) => a.mode === "斗魂竞技场").length,
    [],
  );

  const filteredAugments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return AUGMENTS_DB.filter((a) => {
      if (augmentModeFilter !== "全部" && a.mode !== augmentModeFilter) return false;
      if (tierFilter !== "全部" && a.tier !== tierFilter) return false;
      if (favOnly && !account.favoriteAugments.includes(a.id)) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.fitRoles.toLowerCase().includes(q)
      );
    });
  }, [account.favoriteAugments, augmentModeFilter, favOnly, search, tierFilter]);

  return (
    <div className="space-y-3">
      <SectionCard
        title={`海克斯强化检索与收藏 (${filteredAugments.length})`}
        description={`已收录强化资料（CommunityDragon 客户端资源，补丁 ${STATIC_KNOWLEDGE_META.patch.replace(/\s*\(.*\)$/, "")}）：海克斯大乱斗 ${aramAugCount} 枚 + 斗魂竞技场 ${arenaAugCount} 枚；非官方统计。`}
        headerAction={
          <div className="flex items-center gap-2">
            <DataPatchBadge />
            <CompactFeatureControl feature={modeFeature} />
          </div>
        }
      >
        <div className="mb-2.5 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--sg-ink-2)]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索名称、标签或效果（如 珠光护手、物理转魔法、递归）..."
              className="pl-9"
            />
          </div>
          <Button
            size="sm"
            variant={favOnly ? "primary" : "secondary"}
            onClick={() => setFavOnly((v) => !v)}
          >
            <Star className={`h-3.5 w-3.5 ${favOnly ? "fill-current" : ""}`} />
            仅看收藏 ({account.favoriteAugments.length})
          </Button>
        </div>

        {/* 筛选条件单独一行：两个维度（模式 / 阶位）不该和搜索框、按钮挤在同一视觉层 */}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SegmentedControl
            value={augmentModeFilter}
            onChange={setAugmentModeFilter}
            options={[
              { value: "海克斯大乱斗", label: "大乱斗", badge: aramAugCount },
              { value: "斗魂竞技场", label: "斗魂", badge: arenaAugCount },
              { value: "全部", label: "全部", badge: AUGMENTS_DB.length },
            ]}
          />
          <span className="mx-0.5 h-5 w-px shrink-0 bg-[var(--sg-divider)]" aria-hidden />
          <SegmentedControl
            value={tierFilter}
            onChange={setTierFilter}
            options={[
              { value: "全部", label: "全阶" },
              { value: "棱彩", label: "棱彩" },
              { value: "金色", label: "金色" },
              { value: "银色", label: "银色" },
            ]}
          />
          <span className="ml-auto text-[11px] tabular-nums text-[var(--sg-ink-2)]">
            共 {filteredAugments.length} 条
          </span>
        </div>
        <ScrollEdgeFade
          className="max-h-[560px]"
          innerClassName="sg-scroll grid gap-2 pr-1 sm:grid-cols-2 lg:grid-cols-3"
        >
          {filteredAugments.map((aug) => {
            const fav = account.favoriteAugments.includes(aug.id);
            return (
              <div
                key={`${aug.mode}:${aug.id}:${aug.name}`}
                data-augment-card="1"
                className="relative flex items-center gap-2.5 rounded-[12px] bg-[var(--sg-fill-1)] px-2.5 py-2 transition-colors hover:border-[var(--sg-blue)]/45 hover:bg-[var(--sg-row-hover)]"
                onMouseEnter={(e) =>
                  setHovered({
                    aug,
                    rect: e.currentTarget.getBoundingClientRect(),
                    pointer: { x: e.clientX, y: e.clientY },
                  })
                }
                onMouseMove={(e) =>
                  setHovered((prev) =>
                    prev?.aug.id === aug.id
                      ? { ...prev, pointer: { x: e.clientX, y: e.clientY } }
                      : prev,
                  )
                }
                onMouseLeave={() => setHovered((prev) => (prev?.aug.id === aug.id ? null : prev))}
              >
                <AugmentCrest
                  augmentId={aug.id}
                  name={aug.name}
                  tier={aug.tier}
                  iconUrl={aug.iconUrl}
                  cdnFallbackUrl={aug.cdnFallbackUrl}
                />
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--sg-ink-0)]">
                  {aug.name}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <StatusPill
                    tone={aug.tier === "棱彩" ? "danger" : aug.tier === "金色" ? "warning" : "neutral"}
                  >
                    {aug.tier}
                  </StatusPill>
                  {/* 已按模式筛选时不必重复显示模式 */}
                  {augmentModeFilter === "全部" ? <StatusPill tone="blue">{aug.mode}</StatusPill> : null}
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveAccount((a) => ({
                        ...a,
                        favoriteAugments: fav
                          ? a.favoriteAugments.filter((x) => x !== aug.id)
                          : [...a.favoriteAugments, aug.id],
                      }))
                    }
                    aria-label={fav ? "取消收藏" : "收藏强化"}
                    className={fav ? "text-[var(--sg-warning)]" : "text-[var(--sg-ink-2)]"}
                  >
                    <Star className={`h-4 w-4 ${fav ? "fill-current" : ""}`} />
                  </button>
                </div>
              </div>
            );
          })}
        </ScrollEdgeFade>
        {hovered
          ? createPortal(
              (() => {
                const pos = computeFixedTooltipPos(hovered.rect, 300, 140, hovered.pointer);
                return (
                  <div
                    className="sg-tooltip-surface pointer-events-none fixed z-[95] w-[300px] max-w-[calc(100vw-24px)] rounded-[12px] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--sg-ink-1)]"
                    style={{
                      left: `${pos.left}px`,
                      top: `${pos.top}px`,
                      transform: pos.placeAbove ? "translateY(-100%)" : undefined,
                    }}
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--sg-ink-0)]">
                      {hovered.aug.name}
                      <StatusPill
                        tone={
                          hovered.aug.tier === "棱彩" ? "danger" : hovered.aug.tier === "金色" ? "warning" : "neutral"
                        }
                      >
                        {hovered.aug.tier}
                      </StatusPill>
                      <StatusPill tone="blue">{hovered.aug.mode}</StatusPill>
                    </div>
                    <p className="mt-1.5">{hovered.aug.description}</p>
                    <div className="mt-1.5 text-[11px] text-[var(--sg-ink-2)]">
                      类别：{hovered.aug.category} · 适配：{hovered.aug.fitRoles}
                    </div>
                  </div>
                );
              })(),
              document.body,
            )
          : null}
      </SectionCard>
    </div>
  );
};
