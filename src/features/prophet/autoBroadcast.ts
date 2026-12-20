import { aggregateScoutScore, selectQueueMatches } from "@/features/scoring/engine";
import type { HorseTierRule } from "@/types/domain";
import {
  buildTidyLobbyReport,
  buildTidyLobbyReportDoc,
  type ComputedScoutSlot,
  type LobbyReportDoc,
  type LobbyReportFormatConfig,
} from "./chatReportFormatter";
import type { LobbySlotAnalysis } from "./types";

interface AutoBroadcastOptions {
  horseTiers: HorseTierRule[];
  includeSelf: boolean;
  sendTierIds?: string[];
  format?: Partial<LobbyReportFormatConfig> | null;
  queueId?: number | null;
}

function toComputedSlots(
  slots: LobbySlotAnalysis[],
  options: AutoBroadcastOptions,
): ComputedScoutSlot[] {
  return slots.map((slot) => ({
    slot,
    agg: aggregateScoutScore(
      selectQueueMatches(slot.matches, options.queueId),
      options.horseTiers,
    ),
  }));
}

function selfTeamScope(slots: LobbySlotAnalysis[]): "blue" | "red" {
  const selfTeam = slots.find((s) => s.isSelf)?.team;
  return selfTeam === "red" ? "red" : "blue";
}

function reportOptions(options: AutoBroadcastOptions, teamScope: "blue" | "red") {
  return {
    allowedTierIds: new Set(options.sendTierIds ?? options.horseTiers.map((t) => t.id)),
    includeSelf: options.includeSelf,
    teamScope,
    format: options.format,
    queueId: options.queueId,
  };
}

/** 只汇总己方公开、有效且符合档位设置的近期战绩（优先按当前队列隔离战绩池）。 */
export function buildAutoBroadcastLines(
  slots: LobbySlotAnalysis[],
  options: AutoBroadcastOptions,
): string[] {
  if (slots.length === 0) return [];
  const items = toComputedSlots(slots, options);
  return buildTidyLobbyReport(items, reportOptions(options, selfTeamScope(slots)));
}

/** 结构化战报：每行带上 slotId / puuid / 生成时楼层，后台发送前按最新选人会话核验换位。 */
/** 自动战报要交给后台的结构化内容：头部 + 每席位一行（带 puuid / 原楼层，发送前再核验）。 */
export function buildAutoBroadcastReport(
  slots: LobbySlotAnalysis[],
  options: AutoBroadcastOptions,
): LobbyReportDoc {
  if (slots.length === 0) return { header: "", entries: [] };
  const items = toComputedSlots(slots, options);
  return buildTidyLobbyReportDoc(items, reportOptions(options, selfTeamScope(slots)));
}
