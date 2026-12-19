import { useState, type ClipboardEvent } from "react";
import { Search } from "lucide-react";
import { Button, EmptyState, SectionCard, StatusPill } from "@/design-system/components";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import { ChampionAvatar } from "@/components/LoLAssets";
import { formatRankTier } from "@/data/lolAssets";
import { modeLabel } from "@/data/modeLabels";
import { aggregatePlayerScore } from "@/features/scoring/engine";
import { kdaToneClass, kdaToneHint, MatchBadges } from "@/features/prophet/matchDisplay";
import { PlayerOverviewCard } from "@/features/prophet/PlayerOverviewCard";
import { desktopBridge } from "@/services/bridge";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import type { LobbySlotAnalysis } from "@/features/prophet/types";

const LOOKUP_COLS =
  "grid-cols-[minmax(118px,1.1fr)_50px_minmax(92px,0.75fr)_92px_54px_70px_minmax(110px,0.9fr)]";

/**
 * 玩家查询。
 *
 * 从原「对局」页拆出来：查询是独立动作，结果独立展示，不写入当前对局队伍。
 * 失败时必须说明原因，不能显示成「0 场战绩」。
 */
export const PlayerLookupPage = () => {
  const account = useAppStore(getActiveAccount);
  const clientStatus = useAppStore((s) => s.clientStatus);
  const pushToast = useAppStore((s) => s.pushToast);

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slot, setSlot] = useState<LobbySlotAnalysis | null>(null);

  const hashIndex = input.indexOf("#");
  const namePart = hashIndex === -1 ? input : input.slice(0, hashIndex);
  const tagPart = hashIndex === -1 ? "" : input.slice(hashIndex + 1);

  /** 粘贴「名字#1234」整串时自动拆分 */
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text").trim();
    if (!text.includes("#")) return;
    e.preventDefault();
    const i = text.indexOf("#");
    setInput(`${text.slice(0, i).trim()}#${text.slice(i + 1).trim()}`);
  };

  const runQuery = async (query: string) => {
    setBusy(true);
    setError(null);
    try {
      // 仅开发预览：?demoLobby=1 时用本地演示战绩展示查询结果页
      if (import.meta.env.DEV) {
        const demo = await import("@/dev/demoLobby");
        if (demo.demoSeedActive) {
          const matches = useAppStore.getState().cachedMatches;
          setSlot({
            slotId: "demo-lookup",
            floorIndex: 1,
            team: "blue",
            displayName: "不进女色#86813",
            isAnonymous: false,
            isSelf: true,
            championId: matches[0]?.championId ?? 103,
            championName: matches[0]?.championName ?? "阿狸",
            roleLabel: "MID",
            rankTier: "EMERALD IV",
            damageType: "MIXED",
            matches,
          });
          return;
        }
      }
      const res = await desktopBridge.lookupSummonerMatches(query, account.prophetConfig.rankLookupEnabled);
      if (!res.ok || !res.slot) {
        setSlot(null);
        setError(res.message ?? "查询失败：客户端未连接或该玩家不可查");
        return;
      }
      setSlot(res.slot);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!input.trim()) {
      pushToast({ tone: "warning", title: "请输入 名称#编号" });
      return;
    }
    void runQuery(input.trim());
  };

  const agg = slot ? aggregatePlayerScore(slot.matches, account.horseTiers) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SectionCard
        title="玩家查询"
        description="支持直接粘贴「名称#编号」自动拆分，结果仅作临时查询展示，不写入当前对局队伍。"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex h-9 w-full max-w-[420px] items-center rounded-[10px] border border-[var(--sg-hairline)] bg-[var(--sg-glass-bg-soft)] px-3 transition-colors focus-within:border-[var(--sg-blue)] focus-within:bg-[var(--sg-surface-elevated)]">
            <input
              aria-label="玩家名称"
              value={namePart}
              onChange={(e) => setInput(`${e.target.value}#${tagPart}`)}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
              placeholder="玩家名称"
              className="h-8 min-w-0 flex-1 bg-transparent text-[13px] text-[var(--sg-ink-0)] outline-none placeholder:text-[var(--sg-ink-2)]"
            />
            <span className="mx-1.5 h-3.5 w-px shrink-0 bg-[var(--sg-divider)]" aria-hidden="true" />
            <span className="pr-1 text-[13px] text-[var(--sg-ink-2)]">#</span>
            <input
              aria-label="编号"
              value={tagPart}
              onChange={(e) => setInput(`${namePart}#${e.target.value.replace(/#/g, "")}`)}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
              placeholder="编号"
              className="h-8 w-[96px] shrink-0 bg-transparent text-[13px] tabular-nums text-[var(--sg-ink-0)] outline-none placeholder:text-[var(--sg-ink-2)]"
            />
          </div>
          <Button size="sm" variant="primary" disabled={busy} onClick={submit}>
            <Search className="h-3.5 w-3.5" /> {busy ? "查询中…" : "查询"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !clientStatus.puuid}
            onClick={() => {
              setInput(
                clientStatus.summonerName
                  ? `${clientStatus.summonerName}${clientStatus.summonerTag ? `#${clientStatus.summonerTag}` : ""}`
                  : "",
              );
              void runQuery("");
            }}
          >
            查我自己
          </Button>
        </div>
        {error ? (
          <p className="mt-2 rounded-[8px] bg-[var(--sg-danger-soft)] px-3 py-2 text-[12px] text-[var(--sg-danger)]">
            {error}
          </p>
        ) : null}
      </SectionCard>

      {slot && agg ? (
        <>
          <SectionCard title="查询结果">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <ChampionAvatar champRef={slot.matches[0]?.championId ?? 103} size="md" />
                <div>
                  <div className="text-[15px] font-semibold text-[var(--sg-ink-0)]">{slot.displayName}</div>
                  <div className="mt-0.5 text-[12px] text-[var(--sg-ink-2)]">
                    {formatRankTier(slot.rankTier)}
                  </div>
                </div>
              </div>
              <div className="flex items-stretch rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] px-3.5 py-2 text-[12px]">
                {(
                  [
                    ["综合战力", String(agg.adjustedScore)],
                    ["均 KDA", agg.kdaRatio.toFixed(1)],
                    ["评级", agg.tier.label],
                  ] as const
                ).map(([label, value], i) => (
                  <div
                    key={label}
                    className={`flex min-w-[64px] flex-col gap-0.5 ${i > 0 ? "ml-3.5 border-l border-[var(--sg-divider)] pl-3.5" : ""}`}
                  >
                    <span className="text-[10px] text-[var(--sg-ink-2)]">{label}</span>
                    <span className="text-[15px] font-semibold tabular-nums text-[var(--sg-ink-0)]">{value}</span>
                  </div>
                ))}
              </div>
            </div>
            <PlayerOverviewCard matches={slot.matches} className="mt-3" />
          </SectionCard>

          <SectionCard className="flex min-h-0 flex-1 flex-col" title="近期对局">
            <ScrollEdgeFade className="min-h-0 flex-1" innerClassName="sg-scroll pr-1">
              <div className={`grid ${LOOKUP_COLS} items-center gap-x-2.5 px-3 pb-1.5 pt-0.5 text-[11px] font-semibold text-[var(--sg-ink-2)]`}>
                <span>英雄</span>
                <span>结果</span>
                <span>模式 · 时长</span>
                <span className="text-right">KDA</span>
                <span className="text-right">补刀</span>
                <span className="text-right">伤害</span>
                <span className="text-right">表现</span>
              </div>
              <div className="space-y-1.5">
                {slot.matches.slice(0, 20).map((m) => (
                  <div
                    key={`${m.championId}-${m.playedAt ?? m.durationSec}-${m.kills}-${m.deaths}`}
                    className={`relative grid ${LOOKUP_COLS} items-center gap-x-2.5 overflow-hidden rounded-[12px] border border-[var(--sg-hairline)] py-2.5 pl-4 pr-3 text-[12px] tabular-nums transition hover:border-[var(--sg-blue)]/25 hover:bg-[var(--sg-glass-bg-strong)] ${
                      m.win
                        ? "bg-[linear-gradient(90deg,var(--sg-success-soft)_0%,var(--sg-glass-bg-soft)_24%)]"
                        : "bg-[linear-gradient(90deg,var(--sg-danger-soft)_0%,var(--sg-glass-bg-soft)_24%)]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute left-1.5 top-2.5 bottom-2.5 w-[3px] rounded-full ${
                        m.win ? "bg-[var(--sg-success)]/80" : "bg-[var(--sg-danger)]/75"
                      }`}
                    />
                    <span className="flex min-w-0 items-center gap-2">
                      <ChampionAvatar champRef={m.championId} size="xs" />
                      <span className="truncate text-[13px] font-semibold text-[var(--sg-ink-0)]">
                        {m.championName}
                      </span>
                    </span>
                    <span>
                      <StatusPill tone={m.win ? "success" : "danger"}>{m.win ? "胜利" : "失败"}</StatusPill>
                    </span>
                    <span className="truncate whitespace-nowrap text-[11px] text-[var(--sg-ink-2)]">
                      {modeLabel(m.mode)} · {Math.round(m.durationSec / 60)}分
                    </span>
                    <span
                      className={`text-right text-[13px] font-bold ${kdaToneClass(m)}`}
                      title={kdaToneHint(m)}
                    >
                      {m.kills}/{m.deaths}/{m.assists}
                    </span>
                    <span className="text-right text-[var(--sg-ink-1)]">
                      {m.cs}
                      <span className="ml-1 text-[10px] text-[var(--sg-ink-2)]">刀</span>
                    </span>
                    <span className="text-right text-[var(--sg-ink-1)]">
                      {(m.damageDealt / 1000).toFixed(1)}k
                    </span>
                    <MatchBadges match={m} className="min-w-0 justify-end" />
                  </div>
                ))}
              </div>
            </ScrollEdgeFade>
          </SectionCard>
        </>
      ) : !error ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyState
            title="查询某个玩家"
            description="输入「名称#编号」后回车；结果只在下方展示，不会写入对局队伍。未连接客户端时只能查本机缓存。"
          />
        </div>
      ) : null}
    </div>
  );
};
