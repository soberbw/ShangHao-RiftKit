import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { AugmentCrest, ItemIcon } from "@/components/LoLAssets";
import { AUGMENTS_DB } from "@/data/knowledgeBase";
import type { StyleGrade } from "./buildStyles";
import type { BuildPreset } from "./shop";

function normAug(name: string): string {
  return name.replace(/^(任务|升级)\s*[:：]\s*/, "").replace(/[\s\u3000]/g, "").toLowerCase();
}

const AUG_META = (() => {
  const map = new Map<string, (typeof AUGMENTS_DB)[number]>();
  for (const a of AUGMENTS_DB) {
    map.set(normAug(a.name), a);
    if (!map.has(a.name)) map.set(a.name, a);
  }
  return map;
})();

const GRADE_CLASS: Record<StyleGrade, string> = {
  SSS: "bg-[var(--sg-danger)] text-[var(--sg-bg-0)]",
  SS: "bg-[var(--sg-warning)] text-[var(--sg-bg-0)]",
  S: "bg-[var(--sg-warning-soft)] text-[var(--sg-warning)]",
  A: "bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]",
  B: "bg-[var(--sg-fill-2)] text-[var(--sg-ink-1)]",
  C: "bg-[var(--sg-fill-2)] text-[var(--sg-ink-2)]",
};

/** 出装流派固定 6 个装备槽、3 个海克斯槽：切流派时卡片高度完全一致，悬浮窗不会忽大忽小 */
const AUGMENT_SLOTS = 3;
const ITEM_SLOTS = 6;

function cleanItem(name: string): string {
  return name.replace(/\s*[xX×]\s*\d+$/, "").trim();
}

/**
 * 玩法解读：并入「出装流派」标题行右侧的一行小字，不再单独占一块大灰框，
 * 鼠标悬停可看完整说明；超长时自然截断，不撑高窗口。
 */
export function BuildStyleNote({ preset }: { preset?: BuildPreset | null }) {
  const text = preset ? (preset.summary ?? preset.brief ?? "") : "";
  const fullText = preset?.brief ?? text;
  if (!text) return null;
  return (
    <div className="rk-build-hint" title={fullText}>
      <Sparkles className="h-3 w-3 shrink-0" />
      <span className="rk-build-hint-tag">玩法解读</span>
      <span className="rk-build-hint-text">{text}</span>
    </div>
  );
}

/**
 * 流派列表：每个流派都有大号评级（SSS~C）+ 标题；选中/展开后只显示
 * 「核心海克斯（固定 3 槽）→ 核心出装（固定 6 槽）」。玩法说明统一交给标题行的解读提示。
 */
export function BuildStyleList({
  presets,
  activeId,
  onSelect,
  dense = false,
}: {
  presets: BuildPreset[];
  activeId: string;
  onSelect: (id: string) => void;
  /** 悬浮窗等窄区域用的紧凑字号（结构不变） */
  dense?: boolean;
}) {
  const hasAugments = presets.some((p) => (p.coreAugments?.length ?? 0) > 0);
  return (
    <div className="flex flex-col gap-1.5">
      {presets.map((p) => {
        const active = p.id === activeId;
        const expanded = active;
        const grade = p.grade ?? "B";
        const coreItems = (p.coreItems?.length ? p.coreItems : p.items).slice(0, ITEM_SLOTS);
        const augs = (p.coreAugments ?? []).slice(0, AUGMENT_SLOTS);
        return (
          <div
            key={p.id}
            className={`rounded-[10px] border transition-colors ${
              active
                ? "border-[var(--sg-blue)]/45 bg-[var(--sg-blue-soft)]/40"
                : "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)]"
            }`}
          >
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => onSelect(p.id)}
              className={`flex w-full items-center gap-2 text-left ${dense ? "px-2 py-1.5" : "px-2.5 py-2"}`}
            >
              <span
                className={`inline-flex h-[20px] min-w-[28px] shrink-0 items-center justify-center rounded-[6px] px-1.5 text-[10px] font-extrabold leading-none tracking-tight ${GRADE_CLASS[grade]}`}
              >
                {grade}
              </span>
              <span
                className={`min-w-0 flex-1 truncate font-semibold text-[var(--sg-ink-0)] ${
                  dense ? "text-[12px]" : "text-[13px]"
                }`}
              >
                {p.title ?? p.label}
              </span>
              {p.tag && p.tag !== "海斗" && p.tag !== "常规" ? (
                <span className="shrink-0 rounded bg-[var(--sg-fill-2)] px-1.5 py-0.5 text-[10px] text-[var(--sg-ink-2)]">
                  {p.tag}
                </span>
              ) : null}
              {expanded ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--sg-ink-2)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--sg-ink-2)]" />
              )}
            </button>
            {expanded ? (
              <div className={`space-y-1.5 border-t border-[var(--sg-divider)]/70 ${dense ? "px-2 py-1.5" : "px-2.5 py-2"}`}>
                {hasAugments ? (
                  <div>
                    <div className="mb-1 text-[10px] font-semibold leading-[14px] text-[var(--sg-blue-deep)]">核心海克斯</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {Array.from({ length: AUGMENT_SLOTS }, (_, i) => {
                        const name = augs[i];
                        if (!name) {
                          return <span key={i} className="h-[22px] rounded-[6px] bg-[var(--sg-fill-2)]/45" />;
                        }
                        const meta = AUG_META.get(normAug(name)) ?? AUG_META.get(name);
                        return (
                          <span
                            key={i}
                            title={name}
                            className="inline-flex h-[22px] min-w-0 items-center gap-1 rounded-[6px] bg-[var(--sg-fill-2)] px-1.5 text-[11px] text-[var(--sg-ink-0)]"
                          >
                            {meta ? (
                              <AugmentCrest
                                augmentId={meta.id}
                                name={meta.name}
                                tier={meta.tier}
                                iconUrl={meta.iconUrl}
                                cdnFallbackUrl={meta.cdnFallbackUrl}
                                size="xs"
                              />
                            ) : (
                              <Sparkles className="h-3 w-3 shrink-0 text-[var(--sg-blue)]" />
                            )}
                            <span className="min-w-0 flex-1 truncate">{name}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
                <div>
                  <div className="mb-1 text-[10px] font-semibold leading-[14px] text-[var(--sg-blue-deep)]">核心出装</div>
                  <div className="rk-gear-grid">
                    {Array.from({ length: ITEM_SLOTS }, (_, i) => {
                      const it = coreItems[i];
                      const name = it ? cleanItem(it) : "";
                      return it ? (
                        <span key={i} title={it} className="rk-gear-tile">
                          <ItemIcon itemRef={name} size="sm" />
                          <span className="rk-gear-label">{name}</span>
                        </span>
                      ) : (
                        <span key={i} aria-hidden className="rk-gear-tile rk-gear-tile--empty" />
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
