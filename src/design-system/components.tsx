import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, CheckCircle2, ChevronDown, Info, Loader2, Sparkles, X } from "lucide-react";

export interface PointerPoint {
  x: number;
  y: number;
}

interface FixedTooltipPos {
  left: number;
  top: number;
  placeAbove: boolean;
}

const CURSOR_CLEAR_RIGHT = 48;
const CURSOR_CLEAR_LEFT = 18;
const CURSOR_CLEAR_BOTTOM = 54;
const CURSOR_CLEAR_TOP = 14;

interface TooltipRect {
  left: number;
  top: number;
  bottom: number;
}

export function computeFixedTooltipPos(
  rect: TooltipRect,
  tipWidth: number,
  contentHeight: number,
  pointer?: PointerPoint,
): FixedTooltipPos {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1220;
  const vh = typeof window !== "undefined" ? window.innerHeight : 820;
  const clampedWidth = Math.min(tipWidth, Math.max(180, vw - 24));
  const safeTopAnchor = pointer ? Math.min(rect.top, pointer.y) : rect.top;

  if (safeTopAnchor - CURSOR_CLEAR_TOP - contentHeight >= 8) {
    const left = Math.max(12, Math.min(rect.left, vw - clampedWidth - 12));
    return { left, top: safeTopAnchor - CURSOR_CLEAR_TOP, placeAbove: true };
  }

  const px = pointer?.x ?? rect.left;
  const py = pointer?.y ?? rect.top;
  const maxTop = Math.max(8, vh - contentHeight - 8);
  const belowTop = Math.min(maxTop, Math.max(8, rect.bottom + 8));

  const rightLeft = px + CURSOR_CLEAR_RIGHT;
  if (rightLeft + clampedWidth <= vw - 12) {
    return { left: Math.max(12, rightLeft), top: belowTop, placeAbove: false };
  }

  const leftLeft = px - clampedWidth - CURSOR_CLEAR_LEFT;
  if (leftLeft >= 12) {
    return { left: leftLeft, top: belowTop, placeAbove: false };
  }

  return {
    left: Math.max(12, Math.min(rect.left, vw - clampedWidth - 12)),
    top: Math.min(maxTop, Math.max(rect.bottom + 10, py + CURSOR_CLEAR_BOTTOM)),
    placeAbove: false,
  };
}

export function computePointerTooltipPos(
  pointer: PointerPoint,
  tipWidth: number,
  contentHeight: number,
): FixedTooltipPos {
  return computeFixedTooltipPos(
    { left: pointer.x, top: pointer.y, bottom: pointer.y + 1 },
    tipWidth,
    contentHeight,
    pointer,
  );
}

/** 挂载到 body 的通用悬停浮层：精确测量高度并避开光标，避免产生滚动条或被父容器裁切 */
export const FloatingHoverCard = ({
  rect,
  pointer,
  width = 320,
  zIndexClass = "z-[120]",
  children,
}: {
  rect: TooltipRect;
  pointer?: PointerPoint;
  width?: number;
  zIndexClass?: string;
  children: React.ReactNode;
}) => {
  const tipRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<FixedTooltipPos>(() =>
    computeFixedTooltipPos(rect, width, 120, pointer),
  );

  useLayoutEffect(() => {
    const h = tipRef.current?.offsetHeight || 120;
    setPos(computeFixedTooltipPos(rect, width, h, pointer));
  }, [rect, pointer, width, children]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        width: `${width}px`,
        transform: pos.placeAbove ? "translateY(-100%)" : undefined,
      }}
      className={cn(
        "sg-tooltip-surface pointer-events-none fixed max-w-[calc(100vw-24px)] rounded-[12px] p-3 text-left",
        zIndexClass,
      )}
    >
      {children}
    </div>,
    document.body,
  );
};

function useHoverTooltipState<T extends HTMLElement>(delayMs: number) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | null>(null);
  const anchorRef = useRef<T>(null);
  const pointerRef = useRef<PointerPoint | undefined>(undefined);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const trackPointer = (e: React.MouseEvent) => {
    pointerRef.current = { x: e.clientX, y: e.clientY };
  };

  const clearPointer = () => {
    pointerRef.current = undefined;
  };

  const show = (immediate = false, enabled = true) => {
    if (!enabled) return;
    clearTimer();
    if (immediate) {
      setOpen(true);
    } else {
      timerRef.current = window.setTimeout(() => setOpen(true), delayMs);
    }
  };

  const hide = () => {
    clearTimer();
    setOpen(false);
  };

  useEffect(() => clearTimer, []);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [open]);

  return { open, anchorRef, pointerRef, trackPointer, clearPointer, show, hide };
}

function FixedTooltipPortal({
  open,
  anchorRef,
  pointerRef,
  tipWidth,
  reserveHeight,
  id,
  className,
  as = "div",
  children,
}: {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  pointerRef: React.RefObject<PointerPoint | undefined>;
  tipWidth: number;
  reserveHeight: number;
  id?: string;
  className: string;
  as?: "span" | "div";
  children: React.ReactNode;
}) {
  const tipRef = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<FixedTooltipPos | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const anchor = anchorRef.current;
    if (!anchor) return;
    const measuredH = tipRef.current?.offsetHeight || reserveHeight;
    setPos(
      computeFixedTooltipPos(
        anchor.getBoundingClientRect(),
        tipWidth,
        measuredH,
        pointerRef.current,
      ),
    );
  }, [open, tipWidth, reserveHeight, anchorRef, pointerRef]);

  if (!open || typeof document === "undefined") return null;

  const current =
    pos ??
    (anchorRef.current
      ? computeFixedTooltipPos(
          anchorRef.current.getBoundingClientRect(),
          tipWidth,
          reserveHeight,
          pointerRef.current,
        )
      : { left: 12, top: 12, placeAbove: false });

  const Tag = as;
  return createPortal(
    <Tag
      ref={tipRef as never}
      id={id}
      role="tooltip"
      style={{
        left: `${current.left}px`,
        top: `${current.top}px`,
        transform: current.placeAbove ? "translateY(-100%)" : undefined,
      }}
      className={className}
    >
      {children}
    </Tag>,
    document.body,
  );
}

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function trackLiquidSpecular(e: React.PointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const x = (((e.clientX - rect.left) / rect.width) * 100).toFixed(1);
  const y = (((e.clientY - rect.top) / rect.height) * 100).toFixed(1);
  el.style.setProperty("--sg-pointer-x", `${x}%`);
  el.style.setProperty("--sg-pointer-y", `${y}%`);
}

export function resetLiquidSpecular(e: React.PointerEvent<HTMLElement>) {
  e.currentTarget.style.removeProperty("--sg-pointer-x");
  e.currentTarget.style.removeProperty("--sg-pointer-y");
}

export const BrandMark = ({ size = "sm" }: { size?: "sm" | "md" | "lg" }) => {
  const dim =
    size === "lg"
      ? "h-12 w-12 rounded-[14px]"
      : size === "md"
        ? "h-9 w-9 rounded-[11px]"
        : "h-7 w-7 rounded-[9px]";
  return (
    <div
      className={cn(
        "sg-liquid-rim relative flex shrink-0 items-center justify-center overflow-hidden bg-[var(--sg-surface-elevated)] shadow-[var(--sg-shadow-control)]",
        dim,
      )}
      aria-label="上号 · 峡谷工具箱"
    >
      <img
        src="/icon.png"
        alt="上号 · 峡谷工具箱"
        className="h-full w-full object-cover"
        draggable={false}
      />
    </div>
  );
};

export const GlassPanel = ({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) => (
  /**
   * 液态玻璃内容面板：半透微磨砂 + 菲涅尔顶部抓光，文字层与光学底材分离确保锐利度。
   * 当切到「极简磨砂」时自动回退至传统实心卡片。
   */
  <div
    className={cn(
      "sg-liquid-card sg-liquid-rim rounded-[14px] transition-[background,border-color,box-shadow] duration-200",
      className,
    )}
  >
    {children}
  </div>
);

export const InfoHint = ({
  text,
  label = "详细说明",
  children,
}: {
  text: string;
  label?: string;
  children?: React.ReactNode;
}) => {
  const { open, anchorRef, pointerRef, trackPointer, clearPointer, show, hide } =
    useHoverTooltipState<HTMLSpanElement>(200);

  return (
    <span
      ref={anchorRef}
      className="relative inline-flex items-center gap-1"
      onMouseEnter={(e) => {
        trackPointer(e);
        show(false);
      }}
      onMouseMove={trackPointer}
      onMouseLeave={hide}
      onFocus={() => {
        clearPointer();
        show(true);
      }}
      onBlur={hide}
    >
      {children}
      <button
        type="button"
        aria-label={label}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--sg-ink-2)] transition-colors hover:bg-[var(--sg-blue-soft)] hover:text-[var(--sg-blue-deep)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40"
      >
        <Info className="h-3.5 w-3.5" />
      </button>
      <FixedTooltipPortal
        open={open}
        anchorRef={anchorRef}
        pointerRef={pointerRef}
        tipWidth={280}
        reserveHeight={88}
        as="span"
        className="sg-tooltip-surface pointer-events-none fixed z-[120] w-[280px] max-w-[calc(100vw-24px)] whitespace-pre-line rounded-[12px] px-3 py-2 text-[12px] font-normal leading-relaxed text-[var(--sg-ink-1)]"
      >
        {text}
      </FixedTooltipPortal>
    </span>
  );
};

/**
 * 单行/多行截断文本：默认收起，鼠标悬停或键盘聚焦时用浮层展示完整内容。
 * 用途是让说明文字"缩进去"——不因为一句长解释把卡片撑高、也不在末尾掉一个孤字。
 * 只有真的被截断时才可悬停（未截断时不该有可交互暗示）。
 */
export const ClampText = ({
  text,
  lines = 1,
  className,
}: {
  text: string;
  lines?: 1 | 2 | 3;
  className?: string;
}) => {
  const [overflows, setOverflows] = useState(false);
  const { open, anchorRef, pointerRef, trackPointer, clearPointer, show, hide } =
    useHoverTooltipState<HTMLSpanElement>(180);
  const clampRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = clampRef.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight - el.clientHeight > 1);
    measure();
    // 窗口尺寸变化时重新判断，避免"宽屏没截断却显示可悬停"
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, lines]);

  return (
    <span
      ref={anchorRef}
      className="relative block min-w-0"
      onMouseEnter={(e) => {
        trackPointer(e);
        show(false, overflows);
      }}
      onMouseMove={trackPointer}
      onMouseLeave={hide}
      onFocus={() => {
        clearPointer();
        show(false, overflows);
      }}
      onBlur={hide}
      tabIndex={overflows ? 0 : -1}
    >
      <span
        ref={clampRef}
        className={cn(
          lines === 1 ? "line-clamp-1" : lines === 2 ? "line-clamp-2" : "line-clamp-3",
          "sg-pretty block",
          overflows && "cursor-help",
          className,
        )}
      >
        {text}
      </span>
      <FixedTooltipPortal
        open={open && overflows}
        anchorRef={anchorRef}
        pointerRef={pointerRef}
        tipWidth={300}
        reserveHeight={84}
        as="span"
        className="sg-tooltip-surface pointer-events-none fixed z-[120] w-[300px] max-w-[calc(100vw-24px)] rounded-[12px] px-3 py-2 text-[12px] font-normal leading-relaxed text-[var(--sg-ink-1)]"
      >
        {text}
      </FixedTooltipPortal>
    </span>
  );
};

export const SectionCard = ({
  title,
  description,
  headerAction,
  children,
  className,
}: {
  title: string;
  description?: string;
  headerAction?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) => (
  <GlassPanel className={cn("px-4 py-3.5", className)}>
    <div className={cn("flex flex-wrap items-start justify-between gap-x-3 gap-y-2", children ? "mb-3" : "")}>
      <div className="flex min-w-[180px] flex-1 items-center gap-1.5">
        <h3 className="truncate text-[15px] font-semibold tracking-[-0.012em] text-[var(--sg-ink-0)]">
          {title}
        </h3>
        {/* 说明默认不占版面：标题已足够清楚，细节收进 ⓘ */}
        {description ? <InfoHint text={description} label={`${title}说明`} /> : null}
      </div>
      {headerAction ? <div className="shrink-0 pt-0.5">{headerAction}</div> : null}
    </div>
    {children}
  </GlassPanel>
);

/**
 * 可折叠卡片：默认收起，只露标题 + 一行说明 + 右侧摘要。
 * 用于把"不常用但必须存在"的设置收起来，降低首屏信息密度。
 */
export const CollapsibleCard = ({
  title,
  description,
  summary,
  headerAction,
  defaultOpen = false,
  children,
  className,
}: {
  title: string;
  description?: string;
  summary?: string;
  headerAction?: React.ReactNode;
  defaultOpen?: boolean;
  children?: React.ReactNode;
  className?: string;
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  return (
    <GlassPanel className={cn("px-4 py-3", className)}>
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
          className="min-w-0 flex-1 rounded-[8px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40"
        >
          <h3 className="truncate text-[15px] font-semibold tracking-[-0.012em] text-[var(--sg-ink-0)]">
            {title}
          </h3>
          {description ? <InfoHint text={description} label={`${title}说明`} /> : null}
        </button>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {headerAction}
          {!headerAction && summary ? (
            <span className="hidden text-[11px] text-[var(--sg-ink-2)] sm:inline">{summary}</span>
          ) : null}
          <button
            type="button"
            aria-label={open ? "收起" : "展开"}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-[8px] text-[var(--sg-ink-2)] transition-colors hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40"
          >
            <ChevronDown
              className={cn("h-4 w-4 transition-transform duration-200", open && "rotate-180")}
            />
          </button>
        </div>
      </div>
      {open ? (
        <div id={panelId} className="sg-pop-in mt-3">
          {children}
        </div>
      ) : null}
    </GlassPanel>
  );
};

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md";
}

const variantStyles: Record<ButtonVariant, string> = {
  primary:
    "sg-btn-primary-surface text-white hover:brightness-[1.04]",
  secondary:
    "sg-btn-secondary-glass text-[var(--sg-ink-0)]",
  ghost:
    "border border-transparent bg-transparent text-[var(--sg-ink-1)] hover:border-[var(--sg-glass-stroke)] hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)]",
  danger:
    "sg-btn-danger-surface text-white hover:brightness-[1.04]",
};

export const Button = ({
  variant = "secondary",
  size = "md",
  className,
  children,
  type = "button",
  ...props
}: ButtonProps) => (
  <button
    type={type}
    className={cn(
      "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[12px] font-medium transition-[background,border-color,box-shadow,filter,transform] duration-150 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40",
      size === "sm" ? "h-8 px-3 text-[12px]" : "h-9 px-3.5 text-[13px]",
      variantStyles[variant],
      className,
    )}
    {...props}
  >
    {children}
  </button>
);

export const IconButton = ({
  size = "md",
  className,
  children,
  type = "button",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { size?: "xs" | "sm" | "md" | "title" }) => {
  const sizeClass =
    size === "xs"
      ? "h-6 w-6 rounded-[8px]"
      : size === "sm"
        ? "h-7 w-7 rounded-[9px]"
        : size === "title"
          // 标题栏按钮用 px 而不是 rem：根字号是 13px，rem 尺寸会比预期小一圈
          ? "h-[30px] w-[30px] rounded-[9px]"
          : "h-8 w-8 rounded-[10px]";
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 items-center justify-center border border-transparent text-[var(--sg-ink-1)] transition-[background,border-color,color,transform] duration-150 hover:border-[var(--sg-glass-stroke)] hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)] active:scale-[0.94] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40",
        sizeClass,
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
};

export const Switch = ({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cn(
      "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-[background,border-color,opacity] duration-150 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/45",
      checked
        ? "sg-btn-primary-surface"
        : "sg-switch-off border-[var(--sg-glass-stroke)]",
    )}
  >
    <span
      className={cn(
        "sg-switch-thumb-surface absolute left-1 h-5 w-5 rounded-full border border-white/80 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
        checked ? "translate-x-5" : "translate-x-0",
      )}
    />
  </button>
);

export const Input = ({
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) => (
  <input
    className={cn(
      "h-9 w-full rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] px-3 text-[13px] text-[var(--sg-ink-0)] placeholder:text-[var(--sg-ink-2)] outline-none transition focus:border-[var(--sg-blue)] focus:ring-2 focus:ring-[var(--sg-blue)]/20",
      className,
    )}
    {...props}
  />
);

export const Select = ({
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) => (
  <select
    className={cn(
      "h-9 rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] px-3 text-[13px] text-[var(--sg-ink-0)] outline-none transition focus:border-[var(--sg-blue)] focus:ring-2 focus:ring-[var(--sg-blue)]/20",
      className,
    )}
    {...props}
  >
    {children}
  </select>
);

export const Slider = ({
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  ariaLabel,
}: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (next: number) => void;
  ariaLabel?: string;
}) => {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={ariaLabel}
      onChange={(e) => onChange(Number(e.target.value))}
      className="sg-slider w-full"
      style={{ "--slider-progress": `${pct}%` } as React.CSSProperties}
    />
  );
};

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  title,
}: {
  options: Array<{ value: T; label: string; badge?: string | number }>;
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <div
      className={cn(
        "inline-flex flex-wrap items-center gap-0.5 rounded-[14px] border border-[var(--sg-hairline)] bg-[var(--sg-fill-1)] p-1 shadow-[inset_0_1px_2px_var(--sg-glass-rim-bottom)]",
        disabled && "opacity-55",
      )}
      title={title}
      aria-disabled={disabled || undefined}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            onPointerMove={active && !disabled ? trackLiquidSpecular : undefined}
            onPointerLeave={active ? resetLiquidSpecular : undefined}
            onClick={() => onChange(opt.value)}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] px-3 py-1.5 text-[12px] font-medium transition-[background,color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40",
              disabled ? "cursor-not-allowed" : "active:scale-[0.97]",
              active
                ? "sg-liquid-pill-active font-semibold text-[var(--sg-blue-deep)]"
                : "text-[var(--sg-ink-1)] hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)]",
            )}
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined ? (
              <span className="rounded-full bg-[var(--sg-blue-soft)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--sg-blue-deep)]">
                {opt.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export type PillTone = "neutral" | "blue" | "success" | "warning" | "danger";

const toneClasses: Record<PillTone, string> = {
  neutral: "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] text-[var(--sg-ink-1)]",
  blue: "border-[var(--sg-blue)]/30 bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]",
  success: "border-[var(--sg-success)]/30 bg-[var(--sg-success-soft)] text-[var(--sg-success)]",
  warning: "border-[var(--sg-warning)]/35 bg-[var(--sg-warning-soft)] text-[var(--sg-warning)]",
  danger: "border-[var(--sg-danger)]/35 bg-[var(--sg-danger-soft)] text-[var(--sg-danger)]",
};

export const StatusPill = ({
  tone = "neutral",
  dot = false,
  children,
  className,
}: {
  tone?: PillTone;
  dot?: boolean;
  children: React.ReactNode;
  className?: string;
}) => (
  <span
    className={cn(
      "inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium leading-none",
      toneClasses[tone],
      className,
    )}
  >
    {dot ? <span className="h-1.5 w-1.5 rounded-full bg-current" /> : null}
    {children}
  </span>
);

export const EmptyState = ({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) => (
  <div className="flex flex-col items-center justify-center rounded-[12px] bg-[var(--sg-glass-bg-soft)] px-6 py-8 text-center">
    <div className="mb-2.5 flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]">
      {icon ?? <Sparkles className="h-4.5 w-4.5" />}
    </div>
    <div className="text-[14px] font-semibold text-[var(--sg-ink-0)]">{title}</div>
    {/* 空态说明直接可见，但最多两行——更长的解释收进悬停浮层，避免把空态撑成一段散文 */}
    {description ? (
      <ClampText
        text={description}
        lines={2}
        className="mt-1.5 max-w-[46ch] text-center text-[12px] leading-relaxed text-[var(--sg-ink-2)]"
      />
    ) : null}
    {action ? <div className="mt-3">{action}</div> : null}
  </div>
);

export const SkeletonBlock = ({ className }: { className?: string }) => (
  <div
    className={cn(
      "animate-pulse rounded-[12px] bg-[var(--sg-glass-stroke)]/40",
      className,
    )}
  />
);

export interface RichTooltipSection {
  label: string;
  value: string;
}

/**
 * 360ms 悬停延迟 + 键盘 Focus 支持 + 视口边缘自适应，不遮挡右侧开关
 */
export const FeatureHoverPopover = ({
  title,
  summary,
  sections,
  children,
}: {
  title: string;
  summary: string;
  sections: RichTooltipSection[];
  children: React.ReactNode;
}) => {
  const { open, anchorRef, pointerRef, trackPointer, clearPointer, show, hide } =
    useHoverTooltipState<HTMLDivElement>(360);
  const tooltipId = useId();

  return (
    <div
      ref={anchorRef}
      className="relative min-w-0 flex-1"
      onMouseEnter={(e) => {
        trackPointer(e);
        show(false);
      }}
      onMouseMove={trackPointer}
      onMouseLeave={hide}
      onFocus={() => {
        clearPointer();
        show(true);
      }}
      onBlur={hide}
      aria-describedby={open ? tooltipId : undefined}
    >
      {children}
      <FixedTooltipPortal
        open={open}
        anchorRef={anchorRef}
        pointerRef={pointerRef}
        tipWidth={340}
        reserveHeight={210}
        id={tooltipId}
        className="sg-tooltip-surface pointer-events-none fixed z-[120] w-[340px] max-w-[calc(100vw-24px)] rounded-[16px] p-3 text-left"
      >
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--sg-ink-0)]">
          <Info className="h-3.5 w-3.5 shrink-0 text-[var(--sg-blue)]" />
          <span>{title}</span>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-[var(--sg-ink-1)]">{summary}</p>
        <div className="mt-2.5 grid gap-1.5 border-t border-[var(--sg-divider)] pt-2">
          {sections.map((sec) => (
            <div key={sec.label} className="flex gap-2 text-[11px] leading-snug">
              <span className="w-[74px] shrink-0 font-medium text-[var(--sg-ink-2)]">
                {sec.label}
              </span>
              <span className="min-w-0 flex-1 text-[var(--sg-ink-1)]">{sec.value}</span>
            </div>
          ))}
        </div>
      </FixedTooltipPortal>
    </div>
  );
};

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  tone: "info" | "success" | "warning" | "danger";
  title: string;
  detail?: string;
  /** 可选操作按钮，用于「提示 + 一键跳转到该去的地方」 */
  action?: ToastAction;
}

export const ToastStack = ({
  items,
  onDismiss,
  inline = false,
}: {
  items: ToastItem[];
  onDismiss: (id: string) => void;
  /** 贴在被附着的面板下方（同宽、占文档流），用于悬浮窗不遮挡内容 */
  inline?: boolean;
}) => {
  if (items.length === 0) return null;
  const cards = items.map((item) => (
    <div
      key={item.id}
      className={cn(
        "sg-glass-panel-strong sg-toast-in flex items-start gap-2.5",
        inline ? "pointer-events-auto w-full rounded-[10px] p-2.5" : "pointer-events-auto rounded-[16px] p-3",
      )}
    >
      {item.tone === "success" ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sg-success)]" />
      ) : item.tone === "danger" || item.tone === "warning" ? (
        <AlertCircle
          className={cn(
            "mt-0.5 h-4 w-4 shrink-0",
            item.tone === "danger" ? "text-[var(--sg-danger)]" : "text-[var(--sg-warning)]",
          )}
        />
      ) : (
        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sg-blue)]" />
      )}
      <div className="min-w-0 flex-1">
        <div className="break-words text-[12px] font-semibold text-[var(--sg-ink-0)]">{item.title}</div>
        {item.detail ? (
          <div className="sg-pretty mt-0.5 break-words text-[11px] leading-relaxed text-[var(--sg-ink-2)]">
            {item.detail}
          </div>
        ) : null}
        {item.action ? (
          <button
            type="button"
            onClick={() => {
              item.action?.onClick();
              onDismiss(item.id);
            }}
            className="mt-1.5 inline-flex items-center gap-1 rounded-[8px] bg-[var(--sg-blue-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--sg-blue-deep)] transition hover:brightness-95"
          >
            {item.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        className="text-[var(--sg-ink-2)] hover:text-[var(--sg-ink-0)]"
        aria-label="关闭通知"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  ));
  if (inline) {
    return (
      <div
        className="flex flex-col gap-2 rounded-b-[10px] border-t border-[var(--sg-divider)] bg-[var(--sg-bg-1)] p-2.5"
        aria-live="polite"
      >
        {cards}
      </div>
    );
  }
  return (
    <div
      className="pointer-events-none fixed bottom-3 left-3 right-3 z-[90] flex max-w-[calc(100vw-24px)] flex-col gap-2 sm:bottom-4 sm:left-auto sm:right-4 sm:w-[320px]"
      aria-live="polite"
    >
      {cards}
    </div>
  );
};
