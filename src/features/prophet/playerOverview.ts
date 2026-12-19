import { CHAMPION_BRIEF } from "@/data/championNames";
import type { GameModeId, MatchParticipantStats } from "@/types/domain";

interface OverviewMode {
  id: GameModeId;
  /** 「常玩海斗」这类短标签 */
  title: string;
  count: number;
  /** 0–100 整数 */
  winRate: number;
}

interface OverviewChampion {
  championId: number;
  championName: string;
  count: number;
  /** 0–100 整数 */
  winRate: number;
}

interface PlayerOverview {
  /** 参与统计的公开对局样本数 */
  sample: number;
  wins: number;
  /** 总胜率（0–100，保留 1 位小数）；无样本为 null */
  winRate: number | null;
  mvp: number;
  svp: number;
  mvpSvp: number;
  topMode: OverviewMode | null;
  /** 按场次排序的常玩英雄（最多 3 个） */
  topChampions: OverviewChampion[];
}

/** 模式短名：只用于「常玩××」标签，完整模式名见 MODE_LABELS */
const MODE_SHORT: Record<GameModeId, string> = {
  ranked_solo: "单双排",
  ranked_flex: "灵活组排",
  normal: "匹配",
  aram: "大乱斗",
  aram_hex: "海斗",
  arena: "斗魂",
  urf: "无限火力",
};

function championLabel(m: MatchParticipantStats): string {
  const raw = (m.championName ?? "").trim();
  if (raw && !/^英雄#\d+$/.test(raw)) return raw;
  return CHAMPION_BRIEF[m.championId]?.name ?? (raw || `英雄#${m.championId}`);
}

const pct = (wins: number, total: number) => (total > 0 ? Math.round((wins / total) * 100) : 0);

/**
 * 「战绩总览」聚合：只基于当前拿到的公开对局样本计算，不冒充官方赛段数据。
 * 口径：常玩模式 = 样本里场次最多的模式；常玩英雄 = 场次最多的前 3 个英雄；
 * 总胜率 / MVP·SVP 数 = 样本内统计；并列时按最近出现优先（输入通常为新→旧）。
 */
export function buildPlayerOverview(matches: MatchParticipantStats[]): PlayerOverview {
  const valid = matches.filter((m) => m && m.mode);
  const sample = valid.length;
  if (sample === 0) {
    return {
      sample: 0,
      wins: 0,
      winRate: null,
      mvp: 0,
      svp: 0,
      mvpSvp: 0,
      topMode: null,
      topChampions: [],
    };
  }

  let wins = 0;
  let mvp = 0;
  let svp = 0;
  const modeMap = new Map<GameModeId, { count: number; wins: number; firstIndex: number }>();
  const champMap = new Map<
    number,
    { championId: number; championName: string; count: number; wins: number; firstIndex: number }
  >();

  valid.forEach((m, index) => {
    if (m.win) wins += 1;
    if (m.mvp) mvp += 1;
    if (m.svp) svp += 1;

    const mode = modeMap.get(m.mode);
    if (mode) {
      mode.count += 1;
      if (m.win) mode.wins += 1;
    } else {
      modeMap.set(m.mode, { count: 1, wins: m.win ? 1 : 0, firstIndex: index });
    }

    const champ = champMap.get(m.championId);
    if (champ) {
      champ.count += 1;
      if (m.win) champ.wins += 1;
    } else {
      champMap.set(m.championId, {
        championId: m.championId,
        championName: championLabel(m),
        count: 1,
        wins: m.win ? 1 : 0,
        firstIndex: index,
      });
    }
  });

  const [topModeEntry] = [...modeMap.entries()].sort(
    (a, b) => b[1].count - a[1].count || a[1].firstIndex - b[1].firstIndex,
  );
  const topMode: OverviewMode | null = topModeEntry
    ? {
        id: topModeEntry[0],
        title: `常玩${MODE_SHORT[topModeEntry[0]] ?? topModeEntry[0]}`,
        count: topModeEntry[1].count,
        winRate: pct(topModeEntry[1].wins, topModeEntry[1].count),
      }
    : null;

  const topChampions: OverviewChampion[] = [...champMap.values()]
    .sort((a, b) => b.count - a.count || a.firstIndex - b.firstIndex)
    .slice(0, 3)
    .map((c) => ({
      championId: c.championId,
      championName: c.championName,
      count: c.count,
      winRate: pct(c.wins, c.count),
    }));

  return {
    sample,
    wins,
    winRate: Math.round((wins / sample) * 1000) / 10,
    mvp,
    svp,
    mvpSvp: mvp + svp,
    topMode,
    topChampions,
  };
}
