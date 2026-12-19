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

function cleanItem(name: string): string {
  return name.replace(/\s*[xX×]\s*\d+$/, "").trim();
}

/**
 * 流派列表：每个流派都有大号评级（SSS~C）+ 标题；选中/展开后显示
 * 「一句话怎么玩 → 核心海克斯 → 核心出装」。出装面板、攻略页与选人皮肤区共用同一套口径。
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
  return (
    <div className="flex flex-col gap-1.5">
      {presets.map((p) => {
        const active = p.id === activeId;
        const expanded = active;
        const grade = p.grade ?? "B";
        const coreItems = (p.coreItems?.length ? p.coreItems : p.items).slice(0, 6);
        const augs = p.coreAugments ?? [];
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
                <p className="text-[11px] leading-relaxed text-[var(--sg-ink-1)]">
                  {p.summary ?? p.brief ?? ""}
                </p>
                {augs.length > 0 ? (
                  <div>
                    <div className="mb-1 text-[10px] font-semibold text-[var(--sg-blue-deep)]">核心海克斯</div>
                    <div className="flex flex-wrap gap-1.5">
                      {augs.map((name) => {
                        const meta = AUG_META.get(normAug(name)) ?? AUG_META.get(name);
                        return (
                          <span
                            key={name}
                            title={name}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-[6px] bg-[var(--sg-fill-2)] px-1.5 py-0.5 text-[11px] text-[var(--sg-ink-0)]"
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
                            <span className="truncate">{name}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
                <div>
                  <div className="mb-1 text-[10px] font-semibold text-[var(--sg-blue-deep)]">核心出装</div>
                  <div className="flex flex-wrap items-center gap-1">
                    {coreItems.map((it, idx) => (
                      <span key={`${it}-${idx}`} title={it} className="shrink-0">
                        <ItemIcon itemRef={cleanItem(it)} size="xs" />
                      </span>
                    ))}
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
