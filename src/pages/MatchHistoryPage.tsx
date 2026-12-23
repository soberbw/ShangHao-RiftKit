import { PowerNote } from "@/features/scoring/PowerNote";
import { useEffect, useMemo, useState } from "react";
import { GrowthRadarCard } from "@/components/GrowthRadarCard";
import { buildGrowthProfile } from "@/features/growth/profile";
import { isFeatureEnabled } from "@/features/registry/featureState";
import { Bot, RefreshCw } from "lucide-react";
import { MatchReviewPanel } from "@/features/ai/MatchReviewPanel";
import {
  Button,
  EmptyState,
  SectionCard,
  Select,
  StatusPill,
} from "@/design-system/components";
import { CompactFeatureControl } from "@/components/FeatureToggleRow";
import { formatPlayedAt } from "@/lib/format";
import { MODE_LABELS } from "@/data/modeLabels";
import { matchContextLabel } from "@/data/roleLabels";
import {
  ChampionAvatar,
  ItemSlotRow,
  RankCrestBadge,
  SpellRuneCluster,
} from "@/components/LoLAssets";
import { FEATURE_REGISTRY } from "@/features/registry/featureRegistry";
import { aggregatePlayerScore, scoreSingleMatch } from "@/features/scoring/engine";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import { KDA_TONE_LEGEND, kdaToneClass, kdaToneHint, MatchBadges } from "@/features/prophet/matchDisplay";
import { PlayerOverviewCard } from "@/features/prophet/PlayerOverviewCard";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import type { MatchParticipantStats } from "@/types/domain";


/** 一场对局的稳定键：matchId 缺失时退化为内容指纹，保证选中态可切换 */
export function matchKey(m: MatchParticipantStats): string {
  return (
    m.matchId ??
    `${m.playedAt}|${m.championId}|${m.kills}-${m.deaths}-${m.assists}|${m.mode}`
  );
}

export const MatchHistoryPage = () => {
  const host = useAppStore(s=>s.hostContext);
  const cachedMatches = useAppStore((s) => s.cachedMatches);
  const syncSelfMatches = useAppStore((s) => s.syncSelfMatches);
  const matchLimit = useAppStore((s) => s.matchLimit);
  const setMatchLimit = useAppStore((s) => s.setMatchLimit);
  const focusTarget = useAppStore((s) => s.focusTarget);
  const setFocusTarget = useAppStore((s) => s.setFocusTarget);

  // 从全局搜索跳过来：直接选中那一场（按稳定 matchId，不靠下标）
  useEffect(() => {
    if (!focusTarget || focusTarget.kind !== "match") return;
    setSelectedMatchId(focusTarget.id);
    setShowReview(false);
    setModeFilter("all");
    setWinFilter("all");
    setFocusTarget(null);
  }, [focusTarget, setFocusTarget]);
  const account = useAppStore(getActiveAccount);

  const clientStatus = useAppStore((s) => s.clientStatus);
  const [modeFilter, setModeFilter] = useState<string>("all");
  const [winFilter, setWinFilter] = useState<"all" | "win" | "loss">("all");
  // 选中态用稳定键：优先 matchId，旧缓存没有 matchId 时用内容派生的 key。
  // 之前只认 matchId，导致历史缓存「点了没反应、切不了」。
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [showReview, setShowReview] = useState(false);

  const matchFeature = FEATURE_REGISTRY.find((f) => f.id === "matches.center")!;
  const isEnabled = isFeatureEnabled(account, matchFeature.id);

  const baseMatches = cachedMatches;
  const filteredMatches = useMemo(() => {
    return baseMatches.filter((m) => {
      if (modeFilter !== "all" && m.mode !== modeFilter) return false;
      if (winFilter === "win" && !m.win) return false;
      if (winFilter === "loss" && m.win) return false;
      return true;
    });
  }, [baseMatches, modeFilter, winFilter]);

;

  // 六维画像只依赖当前筛选后的本机对局，不引入任何演示数据
  // 六维画像按「当前选中对局的英雄」聚合；同英雄之间切换不会变，换英雄才会变
  const selectedMatch: MatchParticipantStats | undefined = useMemo(() => {
    if (filteredMatches.length === 0) return undefined;
    if (selectedMatchId) {
      const hit = filteredMatches.find((m) => matchKey(m) === selectedMatchId);
      if (hit) return hit;
    }
    return filteredMatches[0];
  }, [filteredMatches, selectedMatchId]);

  const growthProfile = useMemo(
    () => buildGrowthProfile(filteredMatches, selectedMatch?.championId, account.horseTiers),
    [filteredMatches, selectedMatch, account.horseTiers],
  );

  const agg = useMemo(
    () => aggregatePlayerScore(filteredMatches, account.horseTiers),
    [filteredMatches, account.horseTiers],
  );

  const segments = host.connected && host.authorizedCapabilities.transcriptAlignment &&
    localStorage.getItem("rk.alignTranscript") !== "false" && selectedMatch?.matchId && selectedMatch.puuid===clientStatus.puuid
    ? host.transcript?.filter(s=>s.matchId===selectedMatch.matchId && s.offsetSec<=selectedMatch.durationSec) ?? [] : [];
  const selectedScore = useMemo(
    () => (selectedMatch ? scoreSingleMatch(selectedMatch, account.horseTiers) : null),
    [selectedMatch, account.horseTiers],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">


      {!isEnabled ? (
        <EmptyState
          title="战绩档案已关闭"
          description="已停止战绩预取与缓存同步，打开上方开关即可查看记录。"
        />
      ) : (
        <>
        {cachedMatches.length > 0 ? (
          <PlayerOverviewCard matches={cachedMatches} className="shrink-0" />
        ) : null}
        <div className="grid min-h-0 flex-1 gap-3.5 lg:grid-cols-[1.55fr_1fr]">
          <SectionCard
            className="flex min-h-0 flex-col overflow-hidden"
            title={`对局流水 (${filteredMatches.length} 场)`}
            description={`综合战力 ${agg.validCount === 0 ? "—" : agg.adjustedScore} · 加权胜率 ${agg.winRate}% · KDA ${agg.kdaRatio.toFixed(1)}${
              agg.excludedShortCount > 0 ? ` · 已排除 ${agg.excludedShortCount} 场短局` : ""
            } · 规则 ${agg.ruleVersion.replace("sh-lol-score-", "")}`}
            headerAction={
              <div className="flex flex-wrap items-center gap-2">
                <PowerNote sample={agg} />
                <Select
                  value={String(matchLimit)}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setMatchLimit(next);
                    // 本地库可能没这么多：顺手同步一次，失败也不影响已缓存内容
                    void syncSelfMatches({ limit: next });
                  }}
                  className="h-7 text-[12px]"
                  title="展示范围（本地已保存的场次）"
                >
                  <option value="30">最近 30 场</option>
                  <option value="50">最近 50 场</option>
                  <option value="100">最近 100 场</option>
                  <option value="200">最近 200 场</option>
                </Select>
                <Select value={modeFilter} onChange={(e) => setModeFilter(e.target.value)} className="h-7 text-[12px]">
                  <option value="all">全部模式</option>
                  {Object.entries(MODE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
                <Select
                  value={winFilter}
                  onChange={(e) => setWinFilter(e.target.value as "all" | "win" | "loss")}
                  className="h-7 text-[12px]"
                >
                  <option value="all">全部胜负</option>
                  <option value="win">仅胜场</option>
                  <option value="loss">仅败场</option>
                </Select>
                <CompactFeatureControl feature={matchFeature} />
              </div>
            }
          >
            {filteredMatches.length === 0 ? (
              <EmptyState
                title={cachedMatches.length === 0 ? "暂无本地战绩记录" : "没有匹配的战绩"}
                description={
                  cachedMatches.length === 0
                    ? "战绩只来自本机：启动并登录国服客户端后，打完一局或进入结算界面就会自动收录；也可以点下方按钮立即读取本地缓存。"
                    : "请放宽模式或胜负筛选条件。"
                }
                action={
                  cachedMatches.length === 0 ? (
                    <Button size="sm" variant="secondary" onClick={() => void syncSelfMatches({ force: true })}>
                      <RefreshCw className="h-3.5 w-3.5" /> 重新读取本地缓存
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <ScrollEdgeFade
                className="min-h-0 flex-1"
                innerClassName="sg-scroll space-y-2 pb-3 pr-1 [scrollbar-gutter:auto]"
              >
                {/* 列头：与下方每一行使用同一套网格列宽，保证纵向对齐 */}
                <div className="grid grid-cols-[68px_minmax(96px,1fr)_46px_106px_140px_52px] items-center gap-x-2 pl-4 pr-3 text-[11px] font-semibold text-[var(--sg-ink-2)]">
                  <span>英雄</span>
                  <span>对局</span>
                  <span>结果</span>
                  <span>模式 · 时长</span>
                  <span>装备</span>
                  <span className="text-right">评分</span>
                </div>
                {filteredMatches.map((m, idx) => {
                  const res = scoreSingleMatch(m, account.horseTiers);
                  const active =
                    selectedMatch?.matchId !== null && selectedMatch?.matchId !== undefined
                      ? matchKey(m) === matchKey(selectedMatch)
                      : m === selectedMatch;
                  return (
                    <button
                      key={`${m.playedAt}-${m.championId}-${idx}`}
                      type="button"
                      onClick={() => {
                        setSelectedMatchId(matchKey(m));
                        setShowReview(false);
                      }}
                      className={`group relative grid w-full grid-cols-[68px_minmax(96px,1fr)_46px_106px_140px_52px] items-center gap-x-2 gap-y-1 overflow-hidden rounded-[14px] border pl-4 pr-3 py-2.5 text-left transition-[background,border-color,box-shadow] duration-150 ${
                        active
                          ? "sg-liquid-pill-active border-[var(--sg-blue)]/40"
                          : m.win
                            ? "border-[var(--sg-hairline)] bg-[linear-gradient(90deg,var(--sg-success-soft)_0%,var(--sg-glass-bg-soft)_26%)] hover:border-[var(--sg-blue)]/25 hover:bg-[var(--sg-glass-bg-strong)]"
                            : "border-[var(--sg-hairline)] bg-[linear-gradient(90deg,var(--sg-danger-soft)_0%,var(--sg-glass-bg-soft)_26%)] hover:border-[var(--sg-danger)]/25 hover:bg-[var(--sg-glass-bg-strong)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`absolute left-1.5 top-3 bottom-3 w-[3px] rounded-full transition-opacity ${
                          m.win ? "bg-[var(--sg-success)]/80" : "bg-[var(--sg-danger)]/75"
                        }`}
                      />
                      {/* 第 1 列：头像 + 技能符文（跨两行） */}
                      <div className="col-start-1 row-span-2 row-start-1 flex items-center gap-1.5">
                        <ChampionAvatar
                          champRef={m.championId}
                          name={m.championName}
                          size="lg"
                        />
                        <SpellRuneCluster spells={m.summonerSpells} keystoneRune={m.keystoneRune} size="xs" />
                      </div>

                      {/* 第 2 列第 1 行：英雄名（标注徽章挪到第 2 行右侧，名字不再被挤） */}
                      <div className="col-start-2 row-start-1 min-w-0">
                        <span className="block truncate text-[14px] font-semibold leading-[20px] text-[var(--sg-ink-0)]">
                          {m.championName}
                        </span>
                      </div>

                      {/* 第 3 列：胜负 */}
                      <div className="col-start-3 row-start-1">
                        <StatusPill tone={m.win ? "success" : "danger"}>{m.win ? "胜利" : "失败"}</StatusPill>
                      </div>

                      {/* 第 4 列：模式 · 时长 */}
                      <div className="col-start-4 row-start-1 truncate whitespace-nowrap text-[11px] text-[var(--sg-ink-2)]">
                        {MODE_LABELS[m.mode]} · {Math.round(m.durationSec / 60)}分
                      </div>

                      {/* 第 5 列：装备（固定列宽，六格始终对齐） */}
                      <div className="col-start-5 row-start-1">
                        <ItemSlotRow items={m.items} maxSlots={6} size="xs" />
                      </div>

                      {/* 第 6 列：评分 / 时间 */}
                      <div className="col-start-6 row-start-1 text-right tabular-nums text-[17px] font-bold leading-[20px] text-[var(--sg-blue-deep)]">
                        {res.score}
                      </div>

                      {/* 第 2 行：KDA / 补刀 / 伤害 分块留白，右侧空白放图标徽章（MVP/SVP/超神/五杀/四杀） */}
                      <div className="col-span-4 col-start-2 row-start-2 flex min-w-0 items-center gap-2.5 text-[12px] tabular-nums">
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span className="text-[10px] font-medium text-[var(--sg-ink-2)]" title={KDA_TONE_LEGEND}>KDA</span>
                          <span className={`font-bold ${kdaToneClass(m)}`} title={kdaToneHint(m)}>
                            {m.kills}/{m.deaths}/{m.assists}
                          </span>
                        </span>
                        <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[var(--sg-divider)]" />
                        <span className="shrink-0 whitespace-nowrap text-[11.5px] text-[var(--sg-ink-1)]">
                          {m.cs}
                          <span className="ml-1 text-[10px] text-[var(--sg-ink-2)]">刀</span>
                        </span>
                        <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[var(--sg-divider)]" />
                        <span className="shrink-0 whitespace-nowrap text-[11.5px] text-[var(--sg-ink-1)]">
                          {(m.damageDealt / 1000).toFixed(1)}k
                          <span className="ml-1 text-[10px] text-[var(--sg-ink-2)]">伤害</span>
                        </span>
                        <MatchBadges match={m} className="ml-auto min-w-0 justify-end" />
                      </div>
                      <div className="col-start-6 row-start-2 whitespace-nowrap text-right text-[10px] tabular-nums text-[var(--sg-ink-2)]">
                        {formatPlayedAt(m.playedAt)}
                      </div>
                    </button>
                  );
                })}
              </ScrollEdgeFade>
            )}
          </SectionCard>

          <ScrollEdgeFade
            className="min-h-0"
            innerClassName="sg-scroll flex flex-col gap-2.5 pb-1 [scrollbar-gutter:auto]"
          >
            {growthProfile ? (
              <GrowthRadarCard profile={growthProfile} className="shrink-0" />
            ) : null}
            <SectionCard
              className="flex min-h-0 flex-1 flex-col"
              title="单局评分拆解与记分板"
              headerAction={
                selectedMatch ? (
                  <Button
                    size="sm"
                    variant={showReview ? "primary" : "secondary"}
                    onClick={() => setShowReview((v) => !v)}
                  >
                    <Bot className="h-3.5 w-3.5" /> AI 复盘
                  </Button>
                ) : null
              }
            >
              {selectedMatch && selectedScore ? (
                // 内容（含 AI 报告）允许在详情内部滚动，但不撑破卡片
                <ScrollEdgeFade
                  className="min-h-0 flex-1"
                  innerClassName="sg-scroll space-y-2 [scrollbar-gutter:auto]"
                >
                  <div className="rk-hero-inset flex min-h-[138px] shrink-0 flex-col justify-between gap-2 rounded-[14px] p-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <ChampionAvatar
                          champRef={selectedMatch.championId}
                          name={selectedMatch.championName}
                          size="lg"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex h-[22px] min-w-0 flex-nowrap items-center gap-2">
                            <span
                              className="min-w-0 truncate text-[15px] font-semibold text-[var(--sg-ink-0)]"
                              title={`${selectedMatch.championName} · ${matchContextLabel(selectedMatch.mode, selectedMatch.role)}`}
                            >
                              {selectedMatch.championName} · {matchContextLabel(selectedMatch.mode, selectedMatch.role)}
                            </span>
                            {clientStatus.rankedTier ? (
                              <RankCrestBadge tierText={clientStatus.rankedTier} compact />
                            ) : null}
                          </div>
                          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] tabular-nums text-[var(--sg-ink-2)]">
                            <span className="text-[10px] font-medium text-[var(--sg-ink-2)]" title={KDA_TONE_LEGEND}>KDA</span>
                            <span className={`shrink-0 font-bold ${kdaToneClass(selectedMatch)}`} title={kdaToneHint(selectedMatch)}>
                              {selectedMatch.kills}/{selectedMatch.deaths}/{selectedMatch.assists}
                            </span>
                            <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[var(--sg-divider)]" />
                            <span className="whitespace-nowrap">
                              经济 {selectedMatch.gold} · 视野 {selectedMatch.visionScore} · 承伤 {selectedMatch.damageTaken}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <div className="tabular-nums text-[22px] font-bold leading-none text-[var(--sg-blue-deep)]">
                          {selectedScore.score}
                        </div>
                        <StatusPill tone="blue">{selectedScore.tierLabel}</StatusPill>
                      </div>
                    </div>

                    {/* 徽章独立一行：多徽章时不再把英雄名挤成一个字；无徽章时保留占位不跳动 */}
                    <div className="flex h-[20px] items-center">
                      <MatchBadges match={selectedMatch} />
                    </div>

                    <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)]/85 px-2.5 py-1">
                      <SpellRuneCluster
                        spells={selectedMatch.summonerSpells}
                        keystoneRune={selectedMatch.keystoneRune}
                        size="xs"
                      />
                      <ItemSlotRow items={selectedMatch.items} maxSlots={6} size="sm" />
                    </div>

                    <div
                      className="h-[16px] truncate text-[11px] leading-[16px] text-[var(--sg-ink-2)]"
                      title={
                        selectedScore.missingFields && selectedScore.missingFields.length > 0
                          ? `缺少：${selectedScore.missingFields.join(" / ")}（已按可用字段重算）`
                          : "全字段评分 · 数据完整"
                      }
                    >
                      {selectedScore.missingFields && selectedScore.missingFields.length > 0
                        ? `缺少：${selectedScore.missingFields.join(" / ")}（已按可用字段重算）`
                        : "全字段评分 · 数据完整"}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    {selectedScore.breakdown.map((b) => (
                      <div
                        key={b.label}
                        className="flex items-center justify-between rounded-[9px] border border-[var(--sg-glass-stroke)] px-3 py-1 text-[12px]"
                      >
                        <div>
                          <span className="font-medium text-[var(--sg-ink-0)]">{b.label}</span>
                          <span className="ml-2 text-[11px] text-[var(--sg-ink-2)]">{b.detail}</span>
                        </div>
                        <span className="tabular-nums font-semibold text-[var(--sg-blue-deep)]">
                          {b.delta >= 0 ? `+${b.delta}` : b.delta}
                        </span>
                      </div>
                    ))}
                  </div>

                  {segments.length>0 && <details className="text-xs">
                    <summary>上号语音 · {segments.length} 条对局片段</summary>
                    {segments.map((s,i)=><p key={i} className="mt-2 break-words"><strong className="text-[var(--sg-blue)]">{Math.floor(s.offsetSec/60)}:{String(s.offsetSec%60).padStart(2,"0")}</strong> {s.text}</p>)}
                  </details>}
                  {showReview ? <MatchReviewPanel match={selectedMatch} /> : null}
                </ScrollEdgeFade>
              ) : (
                <EmptyState title="请选择一场对局" description="点击左侧列表查看单局分项加减分详情。" />
              )}
            </SectionCard>


          </ScrollEdgeFade>
        </div>
        </>
      )}
    </div>
  );
};
