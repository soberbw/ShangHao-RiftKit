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
 * 玩法解读框：固定高度、固定两行，展示当前选中流派的玩法说明。
 * 放在流派列表上方，不随选中流派文案长短改变窗口高度。
 */
export function BuildStyleNote({ preset }: { preset?: BuildPreset | null }) {
  const text = preset ? (preset.summary ?? preset.brief ?? "") : "";
  const fullText = preset?.brief ?? text;
  return (
    <div className="rounded-[10px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] px-2.5 py-2">
      <div className="mb-0.5 flex items-center gap-1 text-[10px] font-semibold leading-[14px] text-[var(--sg-blue-deep)]">
        <Sparkles className="h-3 w-3 shrink-0" />
        玩法解读
      </div>
      <p
        title={fullText}
        className="h-[32px] overflow-hidden break-words text-[11px] leading-[16px] text-[var(--sg-ink-1)]"
        style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}
      >
        {text || "选择下方流派查看玩法说明"}
      </p>
    </div>
  );
}

/**
 * 流派列表：每个流派都有大号评级（SSS~C）+ 标题；选中/展开后只显示
 * 「核心海克斯（固定 3 槽）→ 核心出装（固定 6 槽）」。玩法说明统一交给上方解读框。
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
                  <div className="flex items-center gap-1">
                    {Array.from({ length: ITEM_SLOTS }, (_, i) => {
                      const it = coreItems[i];
                      return it ? (
                        <span key={i} title={it} className="flex h-5 w-5 shrink-0 items-center justify-center">
                          <ItemIcon itemRef={cleanItem(it)} size="xs" />
                        </span>
                      ) : (
                        <span key={i} className="h-5 w-5 shrink-0 rounded-[5px] bg-[var(--sg-fill-2)]/45" />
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
