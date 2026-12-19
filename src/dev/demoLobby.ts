import { CHAMPION_BRIEF } from "@/data/championNames";
import type { LobbySlotAnalysis } from "@/features/prophet/types";
import type { MatchParticipantStats } from "@/types/domain";
import { desktopBridge, type DraftSnapshot } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";

/**
 * 仅开发环境使用：`?demoLobby=1` 注入一局假数据，用来检查选人页的布局。
 *
 * 正式构建里通过 `import.meta.env.DEV` 动态导入，不会进入产物。
 */
const BLUE_LINES: Array<{
  name: string;
  champ: string;
  champId: number;
  role: LobbySlotAnalysis["roleLabel"];
  damage: LobbySlotAnalysis["damageType"];
  rank: string;
  flex: string | null;
}> = [
  { name: "不进女色#86813", champ: "卡特琳娜", champId: 55, role: "MID", damage: "AP", rank: "EMERALD IV", flex: "PLATINUM II" },
  { name: "早睡不熬夜#0412", champ: "菲兹", champId: 105, role: "JUNGLE", damage: "AP", rank: "DIAMOND II", flex: "EMERALD I" },
  { name: "上分小能手#7710", champ: "瑟提", champId: 875, role: "TOP", damage: "AD", rank: "PLATINUM I", flex: "GOLD II" },
  { name: "只玩输出#9091", champ: "德莱文", champId: 119, role: "ADC", damage: "AD", rank: "GOLD II", flex: "PLATINUM III" },
  { name: "保护我方AD#2333", champ: "莫甘娜", champId: 25, role: "SUPPORT", damage: "AP", rank: "EMERALD III", flex: null },
];
const RED_LINES = [
  { name: "对线压力怪#1001", champ: "杰斯", champId: 126, role: "TOP" as const, damage: "AD" as const, rank: "DIAMOND III" },
  { name: "野区常驻#2002", champ: "盲僧", champId: 64, role: "JUNGLE" as const, damage: "AD" as const, rank: "EMERALD I" },
  { name: "中路大魔王#3003", champ: "辛德拉", champId: 134, role: "MID" as const, damage: "AP" as const, rank: "DIAMOND I" },
  { name: "走A怪#4004", champ: "伊泽瑞尔", champId: 81, role: "ADC" as const, damage: "AD" as const, rank: "PLATINUM II" },
  { name: "钩子很准#5005", champ: "锤石", champId: 412, role: "SUPPORT" as const, damage: "AP" as const, rank: "GOLD I" },
];

function buildMatch(index: number, champion: string, championId: number): MatchParticipantStats {
  return {
    puuid: `puuid-${index}`,
    summonerName: `测试${index}号`,
    tag: "CN",
    teamId: 100,
    championId,
    championName: champion,
    role: "MID",
    archetype: "mage",
    mode: "aram",
    win: index % 3 !== 0,
    durationSec: 1100,
    kills: 5 + index,
    deaths: 4,
    assists: 7,
    cs: 150 + index * 5,
    gold: 12000,
    damageDealt: 24000,
    damageTaken: 15000,
    healingDone: 0,
    shieldDone: 0,
    ccScore: 12,
    visionScore: 10,
    teamKills: 24,
    teamDamage: 88000,
    items: [6655, 4645],
    summonerSpells: [4, 14],
    keystoneRune: 8112,
    playedAt: `2026-12-0${(index % 9) + 1}T10:00:00Z`,
  };
}

export function seedDemoLobby() {
  const slots: LobbySlotAnalysis[] = [];
  const makeMatches = (seed: number, champion: string, championId: number) => {
    const altPool = [103, 105, 25, 119, 55, 81, 64, 875, 412, 126, 134, 145, 17, 22, 40].filter(
      (id) => id !== championId,
    );
    const altA = altPool[seed % altPool.length];
    const altB = altPool[(seed * 3 + 5) % altPool.length];
    return Array.from({ length: 10 }, (_, k) => {
      // 主玩英雄 6 场 + 另外两个英雄各 2 场，让「常玩英雄」展示 3 个头像
      const mainChamp = k % 4 === 0 || k % 4 === 1;
      const pickedId = mainChamp ? championId : k % 4 === 2 ? altA : altB;
      const pickedName = mainChamp ? champion : (CHAMPION_BRIEF[pickedId]?.name ?? champion);
      const base = buildMatch(k + seed, pickedName, pickedId);
      const win = ((k * 7 + seed * 3) % 10) < 4 + (seed % 6);
      return {
        ...base,
        win,
        // 常玩海斗（7 场）+ 少量大乱斗/单双排
        mode: k === 3 || k === 8 ? ("aram" as const) : k === 6 ? ("ranked_solo" as const) : ("aram_hex" as const),
        kills: 3 + ((k * 5 + seed * 2) % 13),
        deaths: 2 + ((k + seed) % 6),
        assists: 5 + ((k * 2 + seed) % 11),
        cs: 110 + ((k * 17 + seed * 9) % 170),
        playedAt: `2026-12-${String(1 + ((k + seed) % 10)).padStart(2, "0")}T10:00:00Z`,
        mvp: win && k % 4 === 0,
        svp: !win && k % 5 === 3,
        teamKdaBest: win && k % 4 === 0,
        highestDamage: k % 3 === 1,
        multiKillMax: [5, 4, 3, 2][k % 4],
        killingSpreeMax: k % 6 === 4 ? 9 : 4 + (k % 4),
        firstBlood: k % 2 === 0,
      };
    });
  };
  BLUE_LINES.forEach((line, i) => {
    slots.push({
      slotId: `b${i}`,
      floorIndex: i + 1,
      team: "blue",
      puuid: `puuid-blue-${i}`,
      displayName: line.name,
      isAnonymous: false,
      isSelf: i === 0,
      championId: line.champId,
      championName: line.champ,
      roleLabel: line.role,
      rankTier: line.rank,
      rankSolo: line.rank,
      rankFlex: line.flex,
      damageType: line.damage,
      summonerSpells: i === 2 ? [4, 12] : i === 4 ? [3, 4] : [4, 14],
      keystoneRune: i === 2 ? 8437 : i === 4 ? 8214 : 8112,
      matches: makeMatches(i * 2 + 1, line.champ, line.champId),
    });
  });
  RED_LINES.forEach((line, i) => {
    slots.push({
      slotId: `r${i}`,
      floorIndex: i + 1,
      team: "red",
      puuid: `puuid-red-${i}`,
      displayName: line.name,
      isAnonymous: false,
      isSelf: false,
      championId: line.champId,
      championName: line.champ,
      roleLabel: line.role,
      rankTier: line.rank,
      rankSolo: line.rank,
      rankFlex: i === 2 ? "MASTER" : null,
      damageType: line.damage,
      summonerSpells: i === 4 ? [4, 14] : [4, 12],
      keystoneRune: 8214,
      matches: makeMatches(11 + i * 2, line.champ, line.champId),
    });
  });
  const state = useAppStore.getState();
  // 仅开发预览：?clientPatch=16.24 可模拟「客户端比资料新」，用来验收落后提醒
  const forcedPatch =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("clientPatch")
      : null;
  state.setClientStatus({
    ...state.clientStatus,
    phase: "champ-select",
    ...(forcedPatch ? { patch: forcedPatch } : {}),
    summonerName: "不进女色",
    summonerTag: "86813",
    currentChampionId: 55,
  });
  state.setLiveLobbySlots(slots);

  // 战绩页示例：30 场，覆盖不同英雄/模式/胜负，便于检查列表密度与裁切
  const pool: Array<[string, number, MatchParticipantStats["mode"]]> = [
    ["洛克", 875, "aram_hex"],
    ["菲兹", 105, "aram_hex"],
    ["莫甘娜", 25, "ranked_flex"],
    ["卡特琳娜", 55, "ranked_solo"],
    ["德莱文", 119, "aram_hex"],
  ];
  const matches = Array.from({ length: 30 }, (_, i) => {
    const [championName, championId, mode] = pool[i % pool.length];
    const m = buildMatch(i, championName, championId);
    const win = i % 3 !== 0;
    return {
      ...m,
      matchId: `DEMO${String(i).padStart(4, "0")}`,
      puuid: "puuid-demo",
      mode,
      win,
      kills: 5 + (i % 9),
      deaths: 2 + (i % 6),
      assists: 6 + (i % 7),
      cs: 120 + ((i * 13) % 160),
      playedAt: new Date(Date.UTC(2026, 11, 10 - (i % 10), 12, 30)).toISOString(),
      // 仅用于演示徽章：MVP 金 / SVP 银 / 超神 / 四杀五杀；双杀、三杀、一血只作反例，不应显示
      mvp: win && i % 5 === 1,
      svp: !win && i % 4 === 3,
      teamKdaBest: win && i % 5 === 1,
      multiKillMax: [5, 4, 3, 2][i % 4],
      killingSpreeMax: i % 6 === 4 ? 8 + (i % 3) : 4 + (i % 4),
      highestDamage: i % 6 === 1 || i % 8 === 0,
      firstBlood: i % 2 === 0,
    };
  });
  useAppStore.setState({ cachedMatches: matches });
  // 顺便打开 AI 复盘，便于检查「报告列表撑高时详情能内部滚动」
  useAppStore.getState().updateActiveAccount((acc) => ({
    ...acc,
    featureToggles: { ...acc.featureToggles, "ai.coach": true },
  }));
  // 选人助手示例：让浏览器预览也能看到选人阶段的紧凑布局
  const demoDraft: DraftSnapshot = {
    active: true,
    gameId: 1,
    queueId: 2400,
    candidates: [145, 103, 81, 157, 22, 53, 25, 55, 64].map((id, i) => ({
      championId: id,
      displayName: null,
      puuid: null,
      isSelf: false,
      locked: i === 0,
      onBench: false,
      cellId: -1,
    })),
    alliedTeam: BLUE_LINES.map((l, i) => ({
      championId: l.champId,
      displayName: l.name,
      puuid: `puuid-${i}`,
      isSelf: i === 0,
      locked: i === 0,
      onBench: false,
      cellId: i,
    })),
    enemyTeam: [],
    bench: [145, 103, 81, 157, 22, 53, 25, 55, 64].map((id) => ({
      championId: id,
      displayName: null,
      puuid: null,
      isSelf: false,
      locked: false,
      onBench: true,
      cellId: -1,
    })),
    myPickActionId: null,
    myBanActionId: null,
  };
  desktopBridge.getDraftSnapshot = async () => demoDraft;
  // 开黑档案示例：在线熟人 + 同队记录，便于预览完整页面
  desktopBridge.getFriendsLiveStatus = async () => [
    {
      puuid: "friend-1",
      name: "早睡不熬夜",
      availability: "chat",
      gameStatus: "inGame",
      gameQueueType: "RANKED_SOLO_5x5",
      queueLabel: "单双排",
      rankLabel: "钻石 II",
      championId: 105,
      level: 328,
      startedAtMs: Date.now() - 17 * 60 * 1000,
      isObservable: true,
    },
    {
      puuid: "friend-2",
      name: "保护我方AD",
      availability: "chat",
      gameStatus: "championSelect",
      gameQueueType: "ARAM",
      queueLabel: "极地大乱斗",
      rankLabel: "翡翠 III",
      championId: 25,
      level: 246,
      startedAtMs: Date.now() - 48 * 1000,
      isObservable: true,
    },
  ];
  desktopBridge.listTeammates = async () => [
    { puuid: "puuid-blue-1", displayName: "早睡不熬夜#0412", encounters: 14, lastSeen: "2026-12-18T22:40:00Z", championId: 105, mode: "单双排", wins: 9, decided: 12, completed: 14, firstSeen: "2026-11-02T20:10:00Z" },
    { puuid: "puuid-blue-4", displayName: "保护我方AD#2333", encounters: 8, lastSeen: "2026-12-17T21:12:00Z", championId: 25, mode: "灵活组排", wins: 5, decided: 8, completed: 8, firstSeen: "2026-11-20T19:30:00Z" },
    { puuid: "puuid-blue-3", displayName: "只玩输出#9091", encounters: 5, lastSeen: "2026-12-14T23:05:00Z", championId: 119, mode: "极地大乱斗", wins: 2, decided: 4, completed: 5, firstSeen: "2026-12-01T21:00:00Z" },
  ];
  demoSeedActive = true;
}

/**
 * 演示数据已注入时，别再让「读取本地缓存」把假数据清空：
 * 浏览器里没有 Rust 后端，getCachedMatches 只会返回空数组。
 */
export let demoSeedActive = false;
