import { useMemo, useState } from "react";
import { EmptyState, SectionCard } from "@/design-system/components";
import { GrowthRadarCard } from "@/components/GrowthRadarCard";
import { ChampionAvatar } from "@/components/LoLAssets";
import { modeLabel } from "@/data/modeLabels";
import { formatPlayedAt } from "@/lib/format";
import { aggregatePlayerScore, scoreSingleMatch } from "@/features/scoring/engine";
import { buildAccountGrowthProfile, listPlayedChampions } from "@/features/growth/profile";
import { getActiveAccount, useAppStore } from "@/stores/appStore";

/**
 * 个人分析。
 *
 * 全部数据来自本地对局缓存；样本不足时明确标注，不编造趋势。
 */
export const GrowthAnalysisPage = () => {
  const cachedMatches = useAppStore((s) => s.cachedMatches);
  const account = useAppStore(getActiveAccount);

  const agg = useMemo(
    () => aggregatePlayerScore(cachedMatches, account.horseTiers),
    [cachedMatches, account.horseTiers],
  );
  const profile = useMemo(
    () => buildAccountGrowthProfile(cachedMatches, account.horseTiers),
    [cachedMatches, account.horseTiers],
  );
  const championStats = useMemo(() => {
    const self = cachedMatches.filter((m) => m.isSelf !== false);
    const map = new Map<number, { games: number; wins: number }>();
    for (const m of self) {
      const entry = map.get(m.championId) ?? { games: 0, wins: 0 };
      entry.games += 1;
      if (m.win) entry.wins += 1;
      map.set(m.championId, entry);
    }
    return listPlayedChampions(self, 5).map((c) => {
      const stat = map.get(c.championId);
      return { ...c, winRate: stat ? Math.round((stat.wins / stat.games) * 100) : 0 };
    });
  }, [cachedMatches]);

  /** 最近 30 场：既给折线，也给悬停卡（英雄、胜负、KDA、时间） */
  const trendPoints = useMemo(() => {
    const ordered = [...cachedMatches]
      .sort((a, b) => (a.playedAt ?? "").localeCompare(b.playedAt ?? ""))
      .slice(-30);
    return ordered.map((m) => ({ match: m, score: scoreSingleMatch(m, account.horseTiers).score }));
  }, [cachedMatches, account.horseTiers]);
  const trend = useMemo(() => trendPoints.map((p) => p.score), [trendPoints]);

  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  /** 趋势折线的坐标与统计：点、面积、均值线、前后半段差值 */
  const trendChart = useMemo(() => {
    if (trend.length < 2) return null;
    const W = 520;
    const H = 132;
    const padX = 32;
    const padTop = 18;
    const padBottom = 10;
    const min = Math.min(...trend);
    const max = Math.max(...trend);
    const isNewScale = max > 110;
    const step = isNewScale ? 100 : 10;
    const pad = isNewScale ? 40 : 4;
    const floorMin = isNewScale ? 150 : 0;
    const cap = isNewScale ? 999 : 100;
    const lo = Math.max(floorMin, Math.floor((min - pad) / step) * step);
    const hi = Math.min(cap, Math.max(lo + step, Math.ceil((max + pad) / step) * step));
    const span = Math.max(1, hi - lo);
    const x = (i: number) => padX + (i * (W - padX * 2)) / (trend.length - 1);
    const y = (v: number) => padTop + (1 - (v - lo) / span) * (H - padTop - padBottom);
    const pts = trend.map((v, i) => [x(i), y(v)] as const);
    const line = pts.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
    const area = `M ${x(0).toFixed(1)},${H - padBottom} L ${pts
      .map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`)
      .join(" L ")} L ${x(trend.length - 1).toFixed(1)},${H - padBottom} Z`;
    const avg = trend.reduce((a, b) => a + b, 0) / trend.length;
    const half = Math.floor(trend.length / 2);
    const avgOf = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
    const delta = avgOf(trend.slice(half)) - avgOf(trend.slice(0, half));
    return {
      W,
      H,
      lo,
      hi,
      grid: [hi, (hi + lo) / 2, lo].map((v) => y(v)),
      pts,
      line,
      area,
      avgY: y(avg),
      avg,
      delta,
      last: trend[trend.length - 1],
      bottom: H - padBottom,
      padX,
    };
  }, [trend]);

  const modeSplit = useMemo(() => {
    const map = new Map<string, { games: number; wins: number }>();
    for (const m of cachedMatches) {
      const entry = map.get(m.mode) ?? { games: 0, wins: 0 };
      entry.games += 1;
      if (m.win) entry.wins += 1;
      map.set(m.mode, entry);
    }
    return [...map.entries()]
      .map(([mode, v]) => ({ mode, ...v, winRate: Math.round((v.wins / v.games) * 100) }))
      .sort((a, b) => b.games - a.games)
      .slice(0, 5);
  }, [cachedMatches]);

  if (cachedMatches.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          title="数据积累中"
          description="还没有本地对局记录。启动客户端打一局后，这里会按英雄、模式与能力维度统计；样本少于 4 场只给出「数据积累中」提示。"
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SectionCard className="shrink-0" title="总览">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          {[
            { label: "样本场次", value: `${agg.sampleCount}` },
            { label: "有效场次", value: `${agg.validCount}` },
            { label: "胜率", value: `${agg.winRate}%` },
            { label: "综合战力", value: `${agg.adjustedScore}` },
            { label: "评级", value: agg.tier.label },
            { label: "KDA", value: agg.kdaRatio.toFixed(1) },
          ].map((item) => (
            <div key={item.label}>
              <div className="text-[11px] text-[var(--sg-ink-2)]">{item.label}</div>
              <div className="mt-0.5 text-[17px] font-semibold tabular-nums text-[var(--sg-ink-0)]">
                {item.value}
              </div>
            </div>
          ))}
          <div className="ml-auto text-[11px] text-[var(--sg-ink-2)]">规则 {agg.ruleVersion.replace("sh-lol-score-", "")}</div>
        </div>
      </SectionCard>

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[1fr_1fr]">
        {profile ? <GrowthRadarCard profile={profile} variant="fill" className="min-h-0" /> : <div />}

        <div className="flex min-h-0 flex-col gap-3">
          <SectionCard
            title="近期评分趋势"
            description={trend.length > 1 ? `最近 ${trend.length} 场单局评分` : "样本不足"}
            headerAction={
              trendChart ? (
                <div className="text-right">
                  <span className="text-[18px] font-semibold leading-none tabular-nums text-[var(--sg-ink-0)]">
                    {Math.round(trendChart.last)}
                  </span>
                  <span
                    className={`ml-2 text-[11px] font-medium tabular-nums ${
                      trendChart.delta >= 0 ? "text-[var(--sg-success)]" : "text-[var(--sg-danger)]"
                    }`}
                  >
                    {trendChart.delta >= 0 ? "+" : ""}
                    {Math.round(trendChart.delta)}
                  </span>
                </div>
              ) : undefined
            }
          >
            {trendChart ? (
              <div className="relative">
                {hoverIndex !== null && trendPoints[hoverIndex] ? (() => {
                  const point = trendPoints[hoverIndex];
                  const pct = (hoverIndex / Math.max(1, trendPoints.length - 1)) * 100;
                  return (
                    <div
                      className="pointer-events-none absolute z-20 w-[188px] -translate-x-1/2 rounded-[10px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-content-surface)] p-2 shadow-[var(--sg-shadow-popover)]"
                      style={{ left: `${Math.min(80, Math.max(20, pct))}%`, top: 16 }}
                    >
                      <div className="flex items-center gap-2">
                        <ChampionAvatar
                          champRef={point.match.championId}
                          name={point.match.championName}
                          size="sm"
                          teamBorder={point.match.win ? "blue" : "red"}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--sg-ink-0)]">
                            <span className="truncate">{point.match.championName}</span>
                            <span className={point.match.win ? "text-[var(--sg-success)]" : "text-[var(--sg-danger)]"}>
                              {point.match.win ? "胜" : "负"}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[10px] tabular-nums text-[var(--sg-ink-2)]">
                            {point.match.kills}/{point.match.deaths}/{point.match.assists} · {Math.round(point.score)} 分
                          </div>
                          <div className="truncate text-[10px] text-[var(--sg-ink-2)]">
                            {formatPlayedAt(point.match.playedAt)} · {modeLabel(point.match.mode)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })() : null}
                <svg
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const svgX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * trendChart.W;
                    const ratio = (svgX - trendChart.padX) / Math.max(1, trendChart.W - trendChart.padX * 2);
                    const idx = Math.round(ratio * (trend.length - 1));
                    setHoverIndex(Math.min(trend.length - 1, Math.max(0, idx)));
                  }}
                  onMouseLeave={() => setHoverIndex(null)}
                  viewBox={`0 0 ${trendChart.W} ${trendChart.H}`}
                  className="w-full"
                  role="img"
                  aria-label={`最近 ${trend.length} 场评分趋势，最新 ${trendChart.last.toFixed(1)} 分`}
                >
                  <defs>
                    <linearGradient id="rk-trend-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--sg-blue)" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="var(--sg-blue)" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>

                  {/* 三条参考线：上限 / 均值 / 下限 */}
                  {trendChart.grid.map((yy, i) => (
                    <line
                      key={i}
                      x1={trendChart.padX}
                      x2={trendChart.W - trendChart.padX}
                      y1={yy}
                      y2={yy}
                      stroke="var(--sg-divider)"
                      strokeWidth={1}
                      strokeDasharray={i === 1 ? "4 4" : undefined}
                    />
                  ))}
                  <text x={2} y={10} fontSize={9} fill="var(--sg-ink-2)" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {trendChart.hi}
                  </text>
                  <text x={2} y={trendChart.H - 1} fontSize={9} fill="var(--sg-ink-2)" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {trendChart.lo}
                  </text>

                  <path d={trendChart.area} fill="url(#rk-trend-fill)" />
                  <polyline
                    fill="none"
                    stroke="var(--sg-blue)"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={trendChart.line}
                  />
                  {trendChart.pts.map(([px, py], i) => (
                    <g key={i}>
                      <circle cx={px} cy={py} r={2.6} fill="var(--sg-blue)" />
                      <circle cx={px} cy={py} r={7} fill="transparent" />
                    </g>
                  ))}
                </svg>

                <div className="mt-0.5 flex justify-between text-[10px] text-[var(--sg-ink-2)]">
                  <span>最早</span>
                  <span>最近</span>
                </div>
              </div>
            ) : (
              <p className="text-[12px] text-[var(--sg-ink-2)]">数据积累中：至少 2 场才能画趋势。</p>
            )}
          </SectionCard>

          <SectionCard
            title="常用英雄"
            description={`近 ${cachedMatches.length} 场 · 使用最多的 5 个`}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div
              className="grid min-h-0 flex-1 gap-1 overflow-hidden"
              style={{ gridTemplateRows: `repeat(${Math.max(1, championStats.length)}, minmax(0, 1fr))` }}
            >
              {championStats.map((c) => (
                <div
                  key={c.championId}
                  className="flex min-h-0 items-center gap-2 overflow-hidden rounded-[9px] bg-[var(--sg-fill-1)] px-2"
                >
                  <ChampionAvatar champRef={c.championId} name={c.championName} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] leading-[14px]">
                      <span className="truncate font-medium text-[var(--sg-ink-0)]">{c.championName}</span>
                      <span className="shrink-0 tabular-nums text-[var(--sg-ink-2)]">
                        {c.sample} 场 · {c.winRate}%
                      </span>
                    </div>
                    <div className="mt-1 h-[3px] rounded-full bg-[var(--sg-fill-2)]">
                      <div
                        className="h-[3px] rounded-full bg-[var(--sg-blue)]"
                        style={{
                          width: `${Math.max(6, Math.round((c.sample / Math.max(1, championStats[0]?.sample ?? 1)) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>

          <SectionCard className="shrink-0" title="模式分布">
            <div className="space-y-2">
              {modeSplit.map((m, i) => {
                const palette = [
                  "var(--sg-blue)",
                  "var(--sg-success)",
                  "var(--sg-warning)",
                  "var(--sg-purple)",
                  "var(--sg-ink-2)",
                ];
                return (
                  <div key={m.mode} className="flex items-center gap-2 text-[12px]">
                    <span className="w-[84px] shrink-0 truncate text-[var(--sg-ink-1)]">
                      {modeLabel(m.mode)}
                    </span>
                    <div className="h-2 flex-1 rounded-full bg-[var(--sg-fill-1)]">
                      <div
                        className="h-2 rounded-full"
                        style={{
                          width: `${Math.max(4, Math.round((m.games / Math.max(1, cachedMatches.length)) * 100))}%`,
                          backgroundColor: palette[i % palette.length],
                        }}
                      />
                    </div>
                    <span className="w-[86px] shrink-0 text-right tabular-nums text-[var(--sg-ink-2)]">
                      {m.games} 场 · {m.winRate}%
                    </span>
                  </div>
                );
              })}
            </div>
          </SectionCard>
        </div>
      </div>
    </div>
  );
};
