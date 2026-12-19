import { Sparkles } from "lucide-react";
import { ChampionAvatar } from "@/components/LoLAssets";
import { cn, GlassPanel, InfoHint } from "@/design-system/components";
import type { ChampionGrowthProfile } from "@/features/growth/profile";

/**
 * 个人英雄表现 / 综合能力雷达图。
 *
 * 左侧英雄 + 标题，右上角综合战力，中间六维雷达（含各维度单项分与详情提示）。
 */
const CENTER = { x: 160, y: 112 };
const RADIUS = 64;
const LABEL_RADIUS = 88;

/**
 * 六维单项分统一 0–100（50 左右为基准线，随数据平滑升降、上限 95）。
 * 以前把 ratio 硬映射到 150–999，和右上角综合战力看起来同一套分制、其实算法无关，
 * 且一个维度顶满就显示 999，容易被当成报错。
 */
const toRadarScore = (ratio: number) =>
  Math.round(Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)) * 100);

const axisPoint = (index: number, radius: number) => {
  const angle = (Math.PI * 2 * index) / 6 - Math.PI / 2;
  return {
    x: CENTER.x + Math.cos(angle) * radius,
    y: CENTER.y + Math.sin(angle) * radius,
  };
};

const polygonPoints = (ratios: number[]) =>
  ratios
    .map((ratio, i) => {
      const p = axisPoint(i, RADIUS * Math.max(0.06, ratio));
      return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
    })
    .join(" ");

const gridPoints = (scale: number) =>
  Array.from({ length: 6 }, (_, i) => {
    const p = axisPoint(i, RADIUS * scale);
    return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
  }).join(" ");

export const GrowthRadarCard = ({
  profile,
  className,
  variant = "compact",
}: {
  profile: ChampionGrowthProfile;
  className?: string;
  /**
   * compact：高度限幅，用于战绩页右侧的窄栏（那里必须一屏不滚动）。
   * fill：跟随卡片撑满，用于个人分析页这种大卡片——否则雷达图会缩在角落。
   */
  variant?: "compact" | "fill";
}) => {
  const ratios = profile.dims.map((d) => d.ratio);
  const isAccount = profile.scope === "account";
  const labelSize = variant === "fill" ? 8.5 : 10.5;
  const scoreSize = variant === "fill" ? 9 : 11;

  return (
    <GlassPanel className={cn("flex flex-col px-3.5 py-2.5", className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {isAccount ? (
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]">
              <Sparkles className="h-4 w-4" />
            </span>
          ) : (
            <ChampionAvatar champRef={profile.championId} size="sm" />
          )}
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold text-[var(--sg-ink-0)]">
              {isAccount ? "综合能力画像" : "个人英雄表现"}
            </div>
            <div className="truncate text-[11px] text-[var(--sg-ink-2)]">
              {isAccount
                ? `近 ${profile.sample} 场 · 胜率 ${profile.winRate}% · KDA ${profile.avgKda.toFixed(1)}`
                : `${profile.championName} · 近 ${profile.sample} 场 · 胜率 ${profile.winRate}% · KDA ${profile.avgKda.toFixed(1)}`}
            </div>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[20px] font-semibold leading-none tabular-nums text-[var(--sg-blue-deep)]">
            {Math.round(profile.overall)}
          </div>
          <div className="mt-0.5 inline-flex items-center justify-end gap-1 text-[10px] text-[var(--sg-ink-2)]">
            <span>综合战力</span>
            <InfoHint
              label="综合战力怎么算"
              text={
                "综合战力（150–999）\n" +
                "单局：KDA、参团、输出占比、承伤、功能（治疗/护盾/控制）、经济、视野 7 项按英雄定位加权（缺项剔除后重新归一）得综合系数 c，\n" +
                "单局分 = 500 + 395 × tanh((c − 0.56) × 2.15)；\n" +
                "再修正：胜 +42、负 −20，零阵亡且 K+A≥4 +30，四杀 +20、五杀 +40，截断到 150–999（短局记 500）。\n" +
                "多局：按时间加权（6 小时内 1、24 小时内 0.75、72 小时内 0.45、更早 0.25）后向 500 收缩：\n" +
                "综合战力 = (Σ 单局分 × 权重 + 500 × 1.6) ÷ (Σ 权重 + 1.6)（单英雄不足 4 场取加权平均）。\n" +
                "六维：单项能力分 0–100（最高 95），由每分钟数据 ÷ 基准值做平滑换算 x/(x+1)。"
              }
            />
          </div>
        </div>
      </div>

      {/* compact 限高是为了不把下面的评分拆解挤到需要滚动；
          fill 时交给容器撑开，让六边形占满卡片。 */}
      <svg
        viewBox="0 0 320 236"
        preserveAspectRatio="xMidYMid meet"
        className={cn(
          "mt-1 w-full",
          variant === "fill" ? "min-h-0 flex-1" : "h-[clamp(160px,21vh,212px)]",
        )}
        role="img"
        aria-label={`${isAccount ? "账号" : profile.championName} 六维表现：${profile.dims
          .map((d) => `${d.label} ${toRadarScore(d.ratio)}`)
          .join("，")}`}
      >
        {/* 网格：三圈 + 轴线 */}
        {[0.33, 0.66, 1].map((scale) => (
          <polygon
            key={scale}
            points={gridPoints(scale)}
            fill="none"
            stroke="var(--sg-divider)"
            strokeWidth={1}
          />
        ))}
        {Array.from({ length: 6 }, (_, i) => {
          const p = axisPoint(i, RADIUS);
          return (
            <line
              key={i}
              x1={CENTER.x}
              y1={CENTER.y}
              x2={p.x}
              y2={p.y}
              stroke="var(--sg-divider)"
              strokeWidth={1}
            />
          );
        })}

        {/* 数据多边形 */}
        <polygon
          points={polygonPoints(ratios)}
          fill="var(--sg-blue)"
          fillOpacity={0.14}
          stroke="var(--sg-blue)"
          strokeWidth={2}
          strokeLinejoin="round"
        />
        {profile.dims.map((dim, i) => {
          const p = axisPoint(i, RADIUS * Math.max(0.06, dim.ratio));
          const score = toRadarScore(dim.ratio);
          return (
            <circle key={dim.key} cx={p.x} cy={p.y} r={3} fill="var(--sg-blue)">
              <title>{`${dim.label}：${score} 分（${dim.detail}）`}</title>
            </circle>
          );
        })}

        {/* 各维度标题 + 单项分 */}
        {profile.dims.map((dim, i) => {
          const p = axisPoint(i, LABEL_RADIUS);
          const anchor =
            Math.abs(p.x - CENTER.x) < 6 ? "middle" : p.x > CENTER.x ? "start" : "end";
          const score = toRadarScore(dim.ratio);
          const labelY = i === 0 ? p.y - 10 : i === 3 ? p.y - 4 : p.y - 6;
          const scoreY = labelY + (variant === "fill" ? 11 : 12);
          return (
            <g key={dim.key} className="cursor-default">
              <title>{`${dim.label}：${score} 分（${dim.detail}）`}</title>
              <text
                x={p.x}
                y={labelY}
                textAnchor={anchor}
                dominantBaseline="middle"
                fontSize={labelSize}
                fill="var(--sg-ink-1)"
              >
                {dim.label}
              </text>
              <text
                x={p.x}
                y={scoreY}
                textAnchor={anchor}
                dominantBaseline="middle"
                fontSize={scoreSize}
                fontWeight={700}
                fill="var(--sg-blue-deep)"
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {score} 分
              </text>
            </g>
          );
        })}
      </svg>
    </GlassPanel>
  );
};
