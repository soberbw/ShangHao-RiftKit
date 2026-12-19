import type { ComputedScoutSlot } from "./chatReportFormatter";

interface RadarMetric {
  label: string;
  value: number;
}

const clamp100 = (v: number) => Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0));

/** 从公开战绩汇总六维雷达：战力 / 胜率 / KDA / 输出 / 承伤 / 参团 */
function radarMetrics(item: ComputedScoutSlot): RadarMetric[] {
  const { agg, slot } = item;
  const matches = slot.isAnonymous ? [] : slot.matches;
  const n = matches.length || 1;
  const avg = (pick: (m: (typeof matches)[number]) => number) =>
    matches.length ? matches.reduce((sum, m) => sum + (Number.isFinite(pick(m)) ? pick(m) : 0), 0) / n : 0;
  const avgDamage = avg((m) => m.damageDealt);
  const avgTaken = avg((m) => m.damageTaken);
  const participation = avg((m) => (m.teamKills > 0 ? (m.kills + m.assists) / m.teamKills : 0));
  return [
    { label: "战力", value: clamp100((agg.power / 1000) * 100) },
    { label: "胜率", value: clamp100(agg.winRate) },
    { label: "KDA", value: clamp100((agg.kdaRatio / 6) * 100) },
    { label: "输出", value: clamp100((avgDamage / 40000) * 100) },
    { label: "承伤", value: clamp100((avgTaken / 40000) * 100) },
    { label: "参团", value: clamp100(participation * 100) },
  ];
}

/** 六边形点位：从正上方开始顺时针排列 */
function hexPoints(values: number[], cx: number, cy: number, radius: number): Array<[number, number]> {
  return values.map((v, i) => {
    const angle = ((-90 + i * 60) * Math.PI) / 180;
    const r = (radius * clamp100(v)) / 100;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  });
}

const fmt = (pts: Array<[number, number]>) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

/**
 * 右下角「个人战力总览」：六边形雷达 + 战力数值。
 * 查战绩是快速直接的面板，这里不再放「战力说明」弹窗入口。
 */
export const PowerRadarCard = ({ item }: { item: ComputedScoutSlot }) => {
  const metrics = radarMetrics(item);
  const hasData = !item.slot.isAnonymous && item.agg.validCount > 0;
  const cx = 130;
  const cy = 102;
  const radius = 62;
  const rings = [0.33, 0.66, 1];
  const outer = hexPoints([100, 100, 100, 100, 100, 100], cx, cy, radius);
  const valuePts = hasData ? hexPoints(metrics.map((m) => m.value), cx, cy, radius) : [];
  const labelRadius = radius + 17;

  return (
    <section className="rounded-[10px] bg-[var(--sg-fill-2)] p-2.5" aria-label="个人战力总览" title="六维按公开战绩估算，仅作快速了解">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-[var(--sg-ink-0)]">个人战力总览</span>
        {item.agg.validCount > 0 ? (
          <strong className="text-[12px] font-semibold text-[var(--sg-blue)]">战力 {item.agg.power}</strong>
        ) : null}
      </div>

      <div className="rk-radar relative mx-auto mt-0.5 w-full max-w-[228px]">
        <svg viewBox="0 0 260 206" className="block h-auto w-full" role="img" aria-label="六边形个人战力雷达">
          {rings.map((ratio) => (
            <polygon
              key={ratio}
              points={fmt(hexPoints([100, 100, 100, 100, 100, 100], cx, cy, radius * ratio))}
              className="fill-none stroke-[var(--sg-divider)]"
              strokeWidth="1"
            />
          ))}
          {outer.map(([x, y], i) => (
            <line
              key={i}
              x1={cx}
              y1={cy}
              x2={x}
              y2={y}
              className="stroke-[var(--sg-divider)]"
              strokeWidth="1"
            />
          ))}
          {hasData ? (
            <>
              <polygon
                points={fmt(valuePts)}
                className="fill-[var(--sg-blue-soft)] stroke-[var(--sg-blue)]"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              {valuePts.map(([x, y], i) => (
                <circle key={i} cx={x} cy={y} r="2.6" className="fill-[var(--sg-blue)]" />
              ))}
            </>
          ) : null}
          {metrics.map((m, i) => {
            const angle = ((-90 + i * 60) * Math.PI) / 180;
            const x = cx + labelRadius * Math.cos(angle);
            const y = cy + labelRadius * Math.sin(angle);
            const anchor = Math.abs(Math.cos(angle)) < 0.2 ? "middle" : Math.cos(angle) > 0 ? "start" : "end";
            return (
              <text
                key={m.label}
                x={x}
                y={y}
                textAnchor={anchor}
                dominantBaseline="middle"
                className="fill-[var(--sg-ink-1)] text-[11px] font-medium"
              >
                {m.label}
                {hasData ? (
                  <tspan className="fill-[var(--sg-ink-2)] font-normal"> {Math.round(m.value)}</tspan>
                ) : null}
              </text>
            );
          })}
          {!hasData ? (
            <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" className="fill-[var(--sg-ink-2)] text-[11px]">
              {item.slot.isAnonymous ? "匿名保护 · 暂无数据" : "暂无足够样本"}
            </text>
          ) : null}
        </svg>
      </div>
    </section>
  );
};
