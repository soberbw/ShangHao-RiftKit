/**
 * 局内面板预览用的示例数据。结构对齐 127.0.0.1:2999 allgamedata，
 * 走的是和真实对局完全相同的 parseLiveGame / pickRoute / estimateWinOdds 链路。
 * 只在 ?mode=...&demo=1 的预览页里使用，正式对局不会读到它。
 */
import type { Choice } from "@/features/augments/owned";

const item = (displayName: string, price: number) => ({ displayName, price, count: 1 });

export const DEMO_LIVE_RAW = {
  gameData: { gameMode: "CLASSIC", gameTime: 926.8 },
  activePlayer: { riotIdGameName: "峡谷旅人", currentGold: 2650 },
  allPlayers: [
    {
      championName: "Ahri", team: "ORDER", level: 13, riotIdGameName: "峡谷旅人",
      scores: { kills: 6, deaths: 2, assists: 7, creepScore: 186 },
      items: [item("卢登的伙伴", 3000), item("法师之靴", 1100), item("探索者的护臂", 1200)],
    },
    {
      championName: "Garen", team: "ORDER", level: 12, riotIdGameName: "盖伦本伦",
      scores: { kills: 3, deaths: 3, assists: 4, creepScore: 164 },
      items: [item("黑色切割者", 3100), item("抵抗之靴", 1100)],
    },
    {
      championName: "LeeSin", team: "ORDER", level: 11, riotIdGameName: "摸眼怪",
      scores: { kills: 2, deaths: 4, assists: 9, creepScore: 98 },
      items: [item("战士打野刀", 1600), item("铁板靴", 1200)],
    },
    {
      championName: "Jinx", team: "ORDER", level: 12, riotIdGameName: "一枪一个",
      scores: { kills: 7, deaths: 3, assists: 5, creepScore: 221 },
      items: [item("狂风之力", 2900), item("狂战士胫甲", 1100)],
    },
    {
      championName: "Thresh", team: "ORDER", level: 10, riotIdGameName: "钩子不准",
      scores: { kills: 1, deaths: 4, assists: 11, creepScore: 42 },
      items: [item("守望者铠甲", 1000), item("移动靴", 900)],
    },
    {
      championName: "Darius", team: "CHAOS", level: 13, riotIdGameName: "诺克之手",
      scores: { kills: 8, deaths: 2, assists: 3, creepScore: 198 },
      items: [item("斯特拉克的挑战护手", 3100), item("黑色切割者", 3100)],
    },
    {
      championName: "Syndra", team: "CHAOS", level: 12, riotIdGameName: "球女本球",
      scores: { kills: 4, deaths: 3, assists: 6, creepScore: 177 },
      items: [item("卢登的伙伴", 3000), item("法师之靴", 1100)],
    },
    {
      championName: "Kaisa", team: "CHAOS", level: 11, riotIdGameName: "虚空之女",
      scores: { kills: 3, deaths: 5, assists: 4, creepScore: 189 },
      items: [item("狂风之力", 2900), item("狂战士胫甲", 1100)],
    },
    {
      championName: "Elise", team: "CHAOS", level: 10, isDead: true, respawnTimer: 18, riotIdGameName: "蜘蛛精",
      scores: { kills: 2, deaths: 5, assists: 6, creepScore: 76 },
      items: [item("符文回声", 2400)],
    },
    {
      championName: "Leona", team: "CHAOS", level: 10, riotIdGameName: "日光浴",
      scores: { kills: 1, deaths: 6, assists: 8, creepScore: 39 },
      items: [item("日炎斗篷", 2700), item("铁板靴", 1200)],
    },
  ],
  events: {
    Events: [
      { EventName: "GameStart", EventTime: 0 },
      { EventName: "DragonKill", EventTime: 402, KillerName: "峡谷旅人" },
      { EventName: "TurretKilled", EventTime: 558, KillerName: "一枪一个" },
      { EventName: "BaronKill", EventTime: 740, KillerName: "诺克之手" },
      { EventName: "DragonKill", EventTime: 861, KillerName: "球女本球" },
    ],
  },
};

export const DEMO_OWNED: Choice[] = [{ name: "质变：黄金阶" }, { name: "潘多拉的盒子" }];

/* ---------- 按住 Tab 的战况面板预览：选手成色（选人侦察）演示数据 ---------- */

const DEMO_SCOUT_META: Array<{
  id: number;
  name: string;
  team: "blue" | "red";
  self?: boolean;
  wins: number;
  total: number;
  k: number;
  d: number;
  a: number;
  cs: number;
  gold: number;
  dmg: number;
}> = [
  { id: 103, name: "阿狸", team: "blue", self: true, wins: 6, total: 10, k: 7, d: 3, a: 8, cs: 190, gold: 14000, dmg: 32000 },
  { id: 86, name: "盖伦", team: "blue", wins: 5, total: 10, k: 4, d: 4, a: 5, cs: 170, gold: 12500, dmg: 21000 },
  { id: 64, name: "李青", team: "blue", wins: 4, total: 10, k: 3, d: 5, a: 10, cs: 110, gold: 11500, dmg: 15000 },
  { id: 222, name: "金克丝", team: "blue", wins: 7, total: 10, k: 11, d: 3, a: 6, cs: 230, gold: 16500, dmg: 38000 },
  { id: 412, name: "锤石", team: "blue", wins: 5, total: 10, k: 1, d: 5, a: 14, cs: 45, gold: 9500, dmg: 7000 },
  { id: 122, name: "德莱厄斯", team: "red", wins: 9, total: 10, k: 12, d: 2, a: 8, cs: 220, gold: 18000, dmg: 45000 },
  { id: 134, name: "辛德拉", team: "red", wins: 5, total: 10, k: 6, d: 4, a: 7, cs: 180, gold: 13500, dmg: 30000 },
  { id: 145, name: "卡莎", team: "red", wins: 4, total: 10, k: 5, d: 5, a: 5, cs: 195, gold: 13000, dmg: 26000 },
  { id: 60, name: "伊莉丝", team: "red", wins: 3, total: 10, k: 2, d: 6, a: 6, cs: 80, gold: 10000, dmg: 12000 },
  { id: 89, name: "蕾欧娜", team: "red", wins: 1, total: 10, k: 1, d: 8, a: 5, cs: 40, gold: 6000, dmg: 5000 },
];

export function buildDemoScoutSlots() {
  return DEMO_SCOUT_META.map((info, idx) => ({
    slotId: `${info.team === "blue" ? "b" : "r"}${idx + 1}`,
    floorIndex: (idx % 5) + 1,
    team: info.team,
    puuid: `demo-puuid-${idx}`,
    displayName: info.name,
    isAnonymous: false,
    isSelf: Boolean(info.self),
    championId: info.id,
    championName: info.name,
    roleLabel: "MID",
    rankTier: "未查询",
    damageType: "MIXED" as const,
    summonerSpells: [4, 14] as [number, number],
    keystoneRune: 8112,
    matches: Array.from({ length: info.total }, (_, i) => {
      const win = i < info.wins;
      return {
        matchId: `DEMO-LIVE-${idx}-${i}`,
        puuid: `demo-puuid-${idx}`,
        summonerName: info.name,
        tag: "CN",
        teamId: info.team === "blue" ? (100 as const) : (200 as const),
        championId: info.id,
        championName: info.name,
        role: "MID" as const,
        archetype: "mage" as const,
        mode: "ranked_solo" as const,
        win,
        durationSec: 1800,
        kills: Math.max(0, info.k + (win ? (i % 3) : -(i % 4))),
        deaths: Math.max(0, info.d + (win ? 0 : (i % 4)) - (win ? i % 2 : 0)),
        assists: info.a + (i % 5),
        cs: info.cs + (i % 7) * 3,
        gold: info.gold + (i % 6) * 300,
        damageDealt: info.dmg + (i % 8) * 1500,
        damageTaken: 18000,
        visionScore: 18,
        teamKills: 28,
        teamDamage: 90000,
        items: [6655, 4645, 3089, 3157, 3116, 3001],
        summonerSpells: [4, 14] as [number, number],
        keystoneRune: 8112,
        playedAt: new Date(Date.UTC(2026, 11, 18, 8, 0) - i * 3600 * 1000).toISOString(),
      };
    }),
  }));
}
