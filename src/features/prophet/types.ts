import type { LaneRole, MatchParticipantStats } from "@/types/domain";

export interface LobbySlotAnalysis {
  slotId: string;
  floorIndex: number;
  team: "blue" | "red";
  puuid?: string;
  displayName: string;
  isAnonymous: boolean;
  isSelf: boolean;
  isShangHaoMate?: boolean;
  duoGroup?: string;
  championId: number;
  championName: string;
  roleLabel: LaneRole | string;
  rankTier: string;
  /** 单双排段位（如 "EMERALD IV"）；未定级 / 未查询为 null/缺省 */
  rankSolo?: string | null;
  /** 灵活组排段位（如 "PLATINUM II"）；未定级 / 未查询为 null/缺省 */
  rankFlex?: string | null;
  live?: { level: number; kills: number; deaths: number; assists: number; dead: boolean; respawn: number };
  /** 段位是否真的向客户端查询过；false 时 rankTier 为「未查询」占位 */
  rankQueried?: boolean;
  damageType: "AD" | "AP" | "MIXED";
  summonerSpells?: [number, number];
  keystoneRune?: number;
  matches: MatchParticipantStats[];
  /** 详细战绩是否已经补拉完成（自动战报要等全队都 ready 再发） */
  detailReady?: boolean;
  noDataReason?: string;
}
