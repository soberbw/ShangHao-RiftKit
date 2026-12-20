import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Eye, X } from "lucide-react";
import { Button } from "@/design-system/components";
import {
  buildTidyLobbyReport,
  DEFAULT_LOBBY_REPORT_FORMAT,
  estimateDisplayUnits,
  LOBBY_REPORT_PRESETS,
  resolveEffectiveReportFormat,
  type ComputedScoutSlot,
  type LobbyReportFormatConfig,
  type LobbyReportPresetId,
} from "@/features/prophet/chatReportFormatter";
import { aggregateScoutScore, selectQueueMatches } from "@/features/scoring/engine";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import type { HorseTierRule, MatchParticipantStats } from "@/types/domain";

function makeSampleMatch(kills: number, deaths: number, assists: number, win: boolean, idx: number): MatchParticipantStats {
  return {
    puuid: `preview-${idx}`,
    summonerName: `示例${idx}`,
    tag: "CN",
    teamId: 100,
    championId: 103,
    championName: "阿狸",
    role: "MID",
    archetype: "mage",
    mode: "ranked_solo",
    win,
    durationSec: 1800,
    kills,
    deaths,
    assists,
    cs: 210,
    gold: 13200,
    damageDealt: 27000,
    damageTaken: 16000,
    visionScore: 26,
    teamKills: 28,
    teamDamage: 92000,
    items: [],
    summonerSpells: [4, 14],
    keystoneRune: 8112,
    playedAt: new Date(Date.now() - idx * 3600_000).toISOString(),
  };
}

function buildPreviewSlots(horseTiers: HorseTierRule[]): ComputedScoutSlot[] {
  const samples = [
    {
      floor: 1,
      role: "JUNGLE",
      isSelf: true,
      tierIdx: 0,
      score: 815,
      wr: 66.7,
      kda: 12.6,
      recent: [
        [8, 2, 7, true],
        [12, 1, 6, true],
        [9, 3, 11, true],
        [7, 2, 8, true],
        [5, 4, 9, false],
      ] as Array<[number, number, number, boolean]>,
    },
    {
      floor: 2,
      role: "TOP",
      isSelf: false,
      tierIdx: 1,
      score: 710,
      wr: 58.3,
      kda: 10.5,
      recent: [
        [6, 2, 5, true],
        [10, 3, 4, true],
        [4, 5, 6, false],
        [7, 1, 8, true],
      ] as Array<[number, number, number, boolean]>,
    },
    {
      floor: 3,
      role: "MID",
      isSelf: false,
      tierIdx: 2,
      score: 605,
      wr: 53.3,
      kda: 8.7,
      recent: [
        [7, 3, 6, true],
        [3, 5, 4, false],
        [9, 2, 8, true],
        [5, 4, 7, false],
      ] as Array<[number, number, number, boolean]>,
    },
    {
      floor: 4,
      role: "ADC",
      isSelf: false,
      tierIdx: 3,
      score: 505,
      wr: 48.0,
      kda: 7.2,
      recent: [
        [6, 4, 5, false],
        [11, 3, 7, true],
        [4, 6, 3, false],
        [8, 3, 6, true],
      ] as Array<[number, number, number, boolean]>,
    },
    {
      floor: 5,
      role: "SUPPORT",
      isSelf: false,
      tierIdx: 4,
      score: 395,
      wr: 42.5,
      kda: 5.7,
      recent: [
        [0, 6, 9, false],
        [2, 4, 11, false],
        [1, 5, 8, false],
        [1, 2, 15, true],
      ] as Array<[number, number, number, boolean]>,
    },
  ];
  return samples.map((s, idx) => {
    const tier = horseTiers[s.tierIdx] ?? horseTiers[horseTiers.length - 1];
    return {
      slot: {
        slotId: `preview-${s.floor}`,
        floorIndex: s.floor,
        team: "blue",
        puuid: `preview-p-${s.floor}`,
        displayName: `示例队友${s.floor}#CN`,
        isAnonymous: false,
        isSelf: s.isSelf,
        championId: 103,
        championName: "阿狸",
        roleLabel: s.role,
        rankTier: "PLATINUM II",
        damageType: "AP",
        summonerSpells: [4, 14],
        keystoneRune: 8112,
        matches: s.recent.map(([k, d, a, win], mIdx) =>
          makeSampleMatch(k, d, a, win, idx * 10 + mIdx),
        ),
      },
      agg: {
        avgScore: s.score,
        adjustedScore: s.score,
        winRate: s.wr,
        kdaRatio: s.kda,
        power: s.score,
        sampleCount: 30,
        validCount: 30,
        confidence: 0.95,
        tier,
        streak:
          s.floor === 1
            ? { type: "win", count: 4 }
            : s.floor === 5
              ? { type: "loss", count: 3 }
              : { type: "none", count: 0 },
      },
    };
  });
}

const PRESET_HINTS: Record<LobbyReportPresetId, string> = {
  standard: "「极简单行」：楼层｜战力 档位｜胜率｜KD（不含分路），每位队友一行。",
  commentary: "「五字概括」：楼层 + 表情 + 五字概括 + 胜率 + KD（保留 1 位小数），每位队友一行。",
  circles: "「胜负圈圈」：楼层｜档位｜胜率｜最近 5 场胜负（🟢胜 🔴负），每位队友一行。",
};

export const ReportPreviewModal = ({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) => {
  const account = useAppStore(getActiveAccount);
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);
  const pushToast = useAppStore((s) => s.pushToast);
  const liveLobbySlots = useAppStore((s) => s.liveLobbySlots);
  const currentQueueId = useAppStore((s) => s.clientStatus.currentQueueId);

  const [narrowChat, setNarrowChat] = useState(true);
  const [copied, setCopied] = useState(false);

  const cfg = account.prophetConfig;
  const format = {
    ...resolveEffectiveReportFormat(cfg.lobbyReportFormat ?? DEFAULT_LOBBY_REPORT_FORMAT),
    separator: "｜" as const,
  };

  const commitFormat = (next: LobbyReportFormatConfig) => {
    updateActiveAccount((a) => ({
      ...a,
      prophetConfig: {
        ...a.prophetConfig,
        lobbyReportFormat: next,
      },
    }));
  };

  const selectPreset = (presetId: LobbyReportPresetId) => {
    const found = LOBBY_REPORT_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    commitFormat(resolveEffectiveReportFormat({ preset: presetId, ...found.config }));
  };

  const previewSlots: ComputedScoutSlot[] = useMemo(() => {
    const realAllies = liveLobbySlots.filter((s) => {
      const selfTeam = liveLobbySlots.find((x) => x.isSelf)?.team ?? "blue";
      return s.team === selfTeam;
    });
    if (realAllies.length > 0) {
      return realAllies.map((slot) => ({
        slot,
        agg: aggregateScoutScore(
          selectQueueMatches(slot.matches, currentQueueId),
          account.horseTiers,
        ),
      }));
    }
    return buildPreviewSlots(account.horseTiers);
  }, [liveLobbySlots, currentQueueId, account.horseTiers]);

  const previewLines = useMemo(() => {
    const lines = buildTidyLobbyReport(previewSlots, {
      allowedTierIds: new Set(cfg.sendTierIds),
      includeSelf: cfg.includeSelfHorse,
      teamScope: "blue",
      format,
      queueId: currentQueueId,
    });
    if (lines.length > 0) return lines;
    return buildTidyLobbyReport(previewSlots, {
      allowedTierIds: new Set(account.horseTiers.map((t) => t.id)),
      includeSelf: true,
      teamScope: "blue",
      format,
      queueId: currentQueueId,
    });
  }, [previewSlots, cfg.sendTierIds, cfg.includeSelfHorse, format, account.horseTiers, currentQueueId]);

  const maxRowUnits = useMemo(() => {
    const body = previewLines.slice(1);
    return body.length > 0 ? Math.max(...body.map(estimateDisplayUnits)) : 0;
  }, [previewLines]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="sg-modal-backdrop fixed inset-0 z-[220] flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="队内战报排版与预览"
    >
      <div
        className="w-full max-w-[640px] rounded-[18px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-surface-elevated)] p-4 shadow-[var(--sg-shadow-popover)] backdrop-blur-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--sg-divider)] pb-2.5">
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-[var(--sg-blue-deep)]" />
            <h3 className="text-[14px] font-semibold text-[var(--sg-ink-0)]">
              队内战报排版与消息预览
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭排版预览"
            className="rounded-lg p-1 text-[var(--sg-ink-2)] transition-colors hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 1. 单行预设切换 */}
        <div className="mt-2.5 flex flex-nowrap items-center gap-1.5 whitespace-nowrap">
          {LOBBY_REPORT_PRESETS.map((p) => {
            const active = format.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => selectPreset(p.id)}
                className={`inline-flex shrink-0 items-center gap-1 rounded-[9px] border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "border-[var(--sg-blue)]/45 bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
                    : "border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] text-[var(--sg-ink-1)] hover:bg-[var(--sg-row-hover)]"
                }`}
              >
                <span>{p.label}</span>
                {p.badge ? (
                  <span className="rounded bg-[var(--sg-blue)]/15 px-1 text-[10px] font-semibold text-[var(--sg-blue-deep)]">
                    {p.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* 2. 当前模板格式说明 */}
        <div className="mt-2.5 rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-[var(--sg-ink-1)]">
          {PRESET_HINTS[format.preset]}
        </div>

        {/* 3. 客户端聊天窗口仿真预览 */}
        <div className="mt-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-[var(--sg-ink-1)]">
              选人聊天框效果预览
              <span
                className={`ml-2 font-normal ${
                  maxRowUnits <= 40 ? "text-[var(--sg-success)]" : "text-[var(--sg-warning)]"
                }`}
              >
                {maxRowUnits <= 40
                  ? `单行宽度 ${maxRowUnits} 半角位 · 窄窗口不易换行`
                  : `单行宽度 ${maxRowUnits} 半角位 · 客户端窄窗可能折行`}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setNarrowChat((v) => !v)}
              className="rounded-md bg-[var(--sg-fill-2)] px-2 py-0.5 text-[10px] font-medium text-[var(--sg-ink-1)] hover:text-[var(--sg-ink-0)]"
            >
              {narrowChat ? "当前：客户端窄框 (268px)" : "当前：宽屏聊天框 (340px)"}
            </button>
          </div>

          <div className="flex justify-center rounded-[12px] border border-slate-700/60 bg-slate-950 p-3 shadow-inner">
            <div
              className="space-y-0.5 rounded-[8px] border border-slate-700/80 bg-slate-900 p-2.5 text-[12px] leading-[1.4] text-slate-200 transition-[width]"
              style={{ width: narrowChat ? 268 : 340 }}
            >
              {previewLines.map((line, i) => (
                <div
                  key={`${i}-${line}`}
                  className={`break-all tabular-nums ${
                    i === 0 ? "font-semibold text-amber-300" : "text-slate-100"
                  }`}
                >
                  {line}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void navigator.clipboard?.writeText(previewLines.join("\n"));
              setCopied(true);
              pushToast({ tone: "success", title: "已复制预览战报" });
              window.setTimeout(() => setCopied(false), 1600);
            }}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            复制示例文本
          </Button>
          <Button size="sm" variant="primary" onClick={onClose}>
            完成
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
