import React, { useEffect, useRef, useState } from "react";
import { cn } from "@/design-system/components";
import { augmentTierStyle } from "@/data/augmentTierPalette";
import {
  getAbilityCdnFallbackUrl,
  getAbilityIconUrl,
  getAugmentCdnFallbackUrl,
  getAugmentIconUrl,
  getChampionCdnFallbackUrl,
  getChampionIconUrl,
  getItemCdnFallbackUrl,
  getItemDisplayName,
  getItemIconUrl,
  formatRankTier,
  getRankCrestUrl,
  getRuneCdnFallbackUrl,
  getRuneDisplayName,
  getRuneIconUrl,
  getSpellCdnFallbackUrl,
  getSpellDisplayName,
  getSpellIconUrl,
} from "@/data/lolAssets";

interface FallbackImgProps {
  primarySrc: string | null;
  fallbackSrc?: string | null;
  alt: string;
  title?: string;
  className?: string;
  fallbackNode?: React.ReactNode;
}

/**
 * 资源最终兜底：直接显示首字，保证「图挂了」时仍能认出是谁，
 * 而不是留下一个看不出内容的深色方块。
 */
const VectorMonogramFallback = ({ alt, className }: { alt: string; className?: string }) => (
  <span
    className={cn(
      "inline-flex items-center justify-center bg-[var(--sg-glass-bg-strong)] text-[11px] font-semibold text-[var(--sg-ink-1)]",
      className,
    )}
    title={`${alt}（图标加载失败）`}
  >
    {alt.slice(0, 1)}
  </span>
);

/**
 * 图片加载策略：本地 → CDN → 本地重试（带缓存失效参数）→ 兜底占位。
 * 另外对每一次尝试加超时判定——Tauri 内嵌资源在启动瞬间偶尔会挂起，
 * 只靠 onError 会一直停在空白（表现为一个深色方块）。
 */
const AssetImage = ({ primarySrc, fallbackSrc, alt, title, className, fallbackNode }: FallbackImgProps) => {
  const retrySrc = primarySrc ? `${primarySrc}${primarySrc.includes("?") ? "&" : "?"}retry=1` : null;
  const candidates = [primarySrc, fallbackSrc, retrySrc].filter((s): s is string => Boolean(s));
  const signature = candidates.join("|");

  const [index, setIndex] = useState(0);
  const settledRef = useRef(false);

  useEffect(() => {
    setIndex(0);
    settledRef.current = false;
  }, [signature]);

  const activeSrc = candidates[index] ?? null;

  useEffect(() => {
    if (!activeSrc) return;
    settledRef.current = false;
    // 6 秒还没加载完就当作失败，进入下一个候选；加载成功后由 onLoad 置位，定时器不再推进
    const timer = window.setTimeout(() => {
      if (!settledRef.current) setIndex((i) => i + 1);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [activeSrc, index]);

  if (!activeSrc) {
    return <>{fallbackNode ?? <VectorMonogramFallback alt={alt} className={className} />}</>;
  }

  return (
    <img
      src={activeSrc}
      alt={alt}
      title={title ?? alt}
      decoding="async"
      onLoad={() => {
        settledRef.current = true;
      }}
      onError={() => {
        settledRef.current = false;
        setIndex((i) => i + 1);
      }}
      className={className}
    />
  );
};

export const ChampionAvatar = ({
  champRef,
  name,
  size = "md",
  rounded = "circle",
  teamBorder,
  className,
}: {
  champRef: number | string;
  name?: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  rounded?: "circle" | "square";
  teamBorder?: "blue" | "red";
  className?: string;
}) => {
  const dimMap = {
    xs: "h-5 w-5",
    sm: "h-7 w-7",
    md: "h-9 w-9",
    lg: "h-11 w-11",
    xl: "h-14 w-14",
  };
  const borderClass =
    teamBorder === "blue"
      ? "ring-2 ring-[#3b82f6]/75"
      : teamBorder === "red"
        ? "ring-2 ring-[#ef4444]/75"
        : "border border-white/75";

  const label = name ?? String(champRef);

  return (
    <div
      className={cn(
        "relative shrink-0 overflow-hidden bg-[#0e1928] shadow-sm",
        rounded === "circle" ? "rounded-full" : "rounded-[10px]",
        borderClass,
        dimMap[size],
        className,
      )}
      title={label}
    >
      <AssetImage
        primarySrc={getChampionIconUrl(champRef)}
        fallbackSrc={getChampionCdnFallbackUrl(champRef)}
        alt={label}
        title={label}
        className="h-full w-full scale-[1.08] object-cover"
      />
    </div>
  );
};

export const AbilityIcon = ({
  champKey,
  slot,
  name,
  size = "sm",
  showTitle = true,
}: {
  champKey: string;
  slot: "P" | "Q" | "W" | "E" | "R";
  name: string;
  size?: "sm" | "md" | "lg" | "xl";
  showTitle?: boolean;
}) => {
  const dim =
    size === "xl"
      ? "h-12 w-12"
      : size === "lg"
        ? "h-10 w-10"
        : size === "md"
          ? "h-8 w-8"
          : "h-6 w-6";
  return (
    <div className={cn("relative shrink-0 overflow-hidden rounded-[8px] border border-white/50 bg-[#0d192b] shadow-xs", dim)}>
      <AssetImage
        primarySrc={getAbilityIconUrl(champKey, slot)}
        fallbackSrc={getAbilityCdnFallbackUrl(champKey, slot)}
        alt={`${slot} · ${name}`}
        title={showTitle ? `${slot} · ${name}` : ""}
        className="h-full w-full object-cover"
      />
      <span className="absolute bottom-0 right-0 rounded-tl-[5px] bg-black/75 px-1 text-[10px] font-bold leading-tight text-[#f4d786]">
        {slot}
      </span>
    </div>
  );
};

export const ItemIcon = ({
  itemRef,
  size = "sm",
  className,
}: {
  itemRef: number | string;
  size?: "2xs" | "xs" | "sm" | "md" | "lg" | "xl";
  className?: string;
}) => {
  const dimMap = {
    "2xs": "h-4 w-4 rounded-[4px]",
    xs: "h-5 w-5 rounded-[5px]",
    sm: "h-6 w-6 rounded-[6px]",
    md: "h-8 w-8 rounded-[8px]",
    lg: "h-10 w-10 rounded-[10px]",
    xl: "h-12 w-12 rounded-[12px]",
  };
  const label = getItemDisplayName(itemRef);
  const src = getItemIconUrl(itemRef);

  if (!src) {
    return (
      <div
        className={cn(
          "shrink-0 bg-[var(--sg-fill-1)]/70 opacity-60",
          dimMap[size],
          className,
        )}
        title={label}
      />
    );
  }

  return (
    <div
      className={cn(
        "shrink-0 overflow-hidden border border-[#d6b364]/45 bg-[#0e1a2b] shadow-xs",
        dimMap[size],
        className,
      )}
      title={label}
    >
      <AssetImage
        primarySrc={src}
        fallbackSrc={getItemCdnFallbackUrl(itemRef)}
        alt={label}
        title={label}
        className="h-full w-full object-cover"
        fallbackNode={
          // 加载失败时给一个能看懂、能定位的占位，而不是一个黑方块
          <span
            className="flex h-full w-full items-center justify-center bg-[var(--sg-glass-bg-strong)] text-[10px] font-semibold text-[var(--sg-ink-2)]"
            title={`${label}（图标加载失败：${src}）`}
          >
            {label.slice(0, 1)}
          </span>
        }
      />
    </div>
  );
};

export const ItemSlotRow = ({
  items,
  maxSlots = 6,
  size = "sm",
}: {
  items: Array<number | string>;
  maxSlots?: number;
  size?: "xs" | "sm" | "md";
}) => {
  const slots = Array.from({ length: maxSlots }, (_, idx) => items[idx] ?? 0);
  return (
    <div className="flex items-center gap-1">
      {slots.map((it, idx) => (
        <ItemIcon key={`${idx}-${it}`} itemRef={it} size={size} />
      ))}
    </div>
  );
};

export const SpellRuneCluster = ({
  spells,
  keystoneRune,
  size = "sm",
}: {
  spells: [number, number];
  keystoneRune?: number | string;
  size?: "xs" | "sm";
}) => {
  const dim = size === "xs" ? "h-4 w-4 rounded-[4px]" : "h-5 w-5 rounded-[5px]";
  const runeDim = size === "xs" ? "h-4 w-4" : "h-5 w-5";
  const runeSrc = keystoneRune ? getRuneIconUrl(keystoneRune) : null;
  const runeName = keystoneRune ? getRuneDisplayName(keystoneRune) : "";

  return (
    <div className="flex items-center gap-1">
      <div className="flex flex-col gap-0.5">
        {spells.map((spId, idx) => (
          <AssetImage
            key={`${spId}-${idx}`}
            primarySrc={getSpellIconUrl(spId)}
            fallbackSrc={getSpellCdnFallbackUrl(spId)}
            alt={getSpellDisplayName(spId)}
            title={getSpellDisplayName(spId)}
            className={cn("border border-white/30 bg-[#0d192b] object-cover", dim)}
          />
        ))}
      </div>
      {runeSrc ? (
        <div
          className={cn(
            "flex items-center justify-center rounded-full border border-[#d6b364]/45 bg-[#121f33] p-0.5 shadow-xs",
            runeDim,
          )}
          title={`基石符文 · ${runeName}`}
        >
          <AssetImage
            primarySrc={runeSrc}
            fallbackSrc={keystoneRune ? getRuneCdnFallbackUrl(keystoneRune) : null}
            alt={runeName}
            title={runeName}
            className="h-full w-full object-contain"
          />
        </div>
      ) : null}
    </div>
  );
};

export const RuneBadge = ({
  runeRef,
  size = "sm",
}: {
  runeRef: number | string;
  size?: "2xs" | "xs" | "sm" | "md" | "lg";
}) => {
  const dim =
    size === "lg"
      ? "h-10 w-10 p-1.5"
      : size === "md"
        ? "h-8 w-8 p-1"
        : size === "xs"
          ? "h-4 w-4 p-0.5"
          : size === "2xs"
            ? "h-5 w-5 p-0.5"
            : "h-6 w-6 p-0.5";
  const src = getRuneIconUrl(runeRef);
  const name = getRuneDisplayName(runeRef);
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full border border-[#e0b861]/55 bg-[linear-gradient(155deg,#182a45_0%,#0c1728_100%)] shadow-xs",
        dim,
      )}
      title={name}
    >
      <AssetImage
        primarySrc={src}
        fallbackSrc={getRuneCdnFallbackUrl(runeRef)}
        alt={name}
        title={name}
        className="h-full w-full object-contain"
      />
    </div>
  );
};

export const RankCrestBadge = ({
  tierText,
  lp,
  compact = false,
  className,
}: {
  tierText?: string | null;
  lp?: number | null;
  compact?: boolean;
  className?: string;
}) => {
  const label = formatRankTier(tierText ?? "翡翠 II");
  const src = getRankCrestUrl(label);
  return (
    <span
      title={label}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] px-2 py-0.5 text-[11px] font-medium text-[var(--sg-ink-1)]",
        className,
      )}
    >
      <AssetImage
        primarySrc={src}
        alt={label}
        title={label}
        className={compact ? "h-3.5 w-3.5" : "h-4 w-4"}
      />
      <span>{label}</span>
      {lp !== null && lp !== undefined ? (
        <span className="tabular-nums text-[var(--sg-ink-2)]">· {lp} LP</span>
      ) : null}
    </span>
  );
};

export const AugmentCrest = ({
  augmentId,
  name,
  tier,
  iconUrl,
  cdnFallbackUrl,
  size = "md",
}: {
  augmentId?: string;
  name?: string;
  tier: "银色" | "金色" | "棱彩";
  iconUrl?: string;
  cdnFallbackUrl?: string;
  size?: "xs" | "sm" | "md";
}) => {
  // 档位配色收敛到数据层：组件里不再出现字面量颜色
  const styles = augmentTierStyle(tier);

  const primarySrc = iconUrl ?? (augmentId ? getAugmentIconUrl(augmentId) : null);
  const fallbackSrc = cdnFallbackUrl ?? (augmentId ? getAugmentCdnFallbackUrl(augmentId) : null);
  const dim =
    size === "xs"
      ? "h-5 w-5 rounded-[6px] p-0.5"
      : size === "sm"
        ? "h-7 w-7 rounded-[8px] p-0.5"
        : "h-10 w-10 rounded-[10px] p-1";

  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden border bg-gradient-to-br bg-[#0f1624]",
        dim,
        styles.bg,
        styles.ring,
      )}
      title={name ? `${name}（${tier}海克斯强化）` : `${tier}海克斯强化`}
    >
      <AssetImage
        primarySrc={primarySrc}
        fallbackSrc={fallbackSrc}
        alt={name ?? tier}
        title={name ?? `${tier}海克斯强化`}
        className={cn("h-full w-full object-cover", size === "xs" ? "rounded-[4px]" : "rounded-[6px]")}
        fallbackNode={
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none">
            <polygon
              points="12,2.5 20,7 20,17 12,21.5 4,17 4,7"
              stroke={styles.inner}
              strokeWidth="1.9"
              fill="rgba(12,22,40,0.32)"
            />
            <polygon points="12,6.5 16,12 12,17.5 8,12" fill={styles.inner} />
          </svg>
        }
      />
    </div>
  );
};
