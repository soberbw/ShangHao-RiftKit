import type { GameModeId } from "@/types/domain";

/** 模式中文名：界面只展示中文，不把 LCU 的英文枚举直接抛给用户 */
export const MODE_LABELS: Record<GameModeId, string> = {
  ranked_solo: "单双排",
  ranked_flex: "灵活组排",
  normal: "匹配模式",
  aram: "极地大乱斗",
  aram_hex: "海克斯大乱斗",
  arena: "斗魂竞技场",
  urf: "无限火力",
};

const LANE_MODES = new Set<string>(["ranked_solo", "ranked_flex", "normal"]);

/** 判断该模式是否存在召唤师峡谷分路（上/野/中/下/辅）；大乱斗/海斗/斗魂/无限火力无分路 */
export function isLaneMode(mode: string): boolean {
  return LANE_MODES.has(mode);
}

export function modeLabel(mode: string): string {
  return MODE_LABELS[mode as GameModeId] ?? mode;
}

/** 海克斯大乱斗队列：2400 为主，3270 是同一模式的活动/活动入口队列（后端已统一归一为 2400，前端两边都认） */
export function isAramHexQueue(queueId?: number | null): boolean {
  return queueId === 2400 || queueId === 3270;
}

/** 斗魂竞技场队列 */
export function isArenaQueue(queueId?: number | null): boolean {
  return queueId === 1700;
}
