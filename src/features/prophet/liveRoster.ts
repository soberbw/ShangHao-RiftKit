import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { getChampionDisplayName } from "@/data/lolAssets";
import type { LobbySlotAnalysis } from "./types";

interface RawLivePlayer {
  championName?: string;
  team?: string;
  level?: number;
  isDead?: boolean;
  respawnTimer?: number;
  riotId?: string;
  riotIdGameName?: string;
  riotIdTagLine?: string;
  summonerName?: string;
  scores?: { kills?: number; deaths?: number; assists?: number };
  puuid?: string;
}

interface RawLiveGame {
  activePlayer?: { riotIdGameName?: string; summonerName?: string };
  allPlayers?: RawLivePlayer[];
}

const BY_KEY = new Map(CHAMPIONS_DB.map((c) => [c.key.toLowerCase(), c]));
const BY_NAME = new Map<string, (typeof CHAMPIONS_DB)[number]>();
for (const c of CHAMPIONS_DB) {
  BY_NAME.set(c.name, c);
  // 国服 Live Client Data 的 championName 可能是称号（如「圣锤之毅」），称号也收进索引
  if (c.title) BY_NAME.set(c.title, c);
}

function championMeta(p: RawLivePlayer) {
  const raw = String(p.championName ?? "").trim();
  if (!raw) return undefined;
  const direct = BY_KEY.get(raw.toLowerCase()) ?? BY_NAME.get(raw);
  if (direct) return direct;
  // 昵称 / 别称 / 称号 → 统一解析成中文英雄名（波比）再查
  const display = getChampionDisplayName(raw);
  return BY_NAME.get(display);
}

/** 比较玩家名时忽略空格与大小写（LCU 显示名带空格，如「名字 #12345」，实时接口是「名字#12345」） */
function normalizeName(name: string): string {
  return name.replace(/\s+/g, "").toLowerCase();
}

function playerNames(p: RawLivePlayer): string[] {
  return [
    p.riotId,
    p.riotIdGameName,
    p.summonerName,
  ].filter((x): x is string => typeof x === "string" && x.length > 0);
}

function displayNameOf(p: RawLivePlayer): string {
  if (typeof p.riotId === "string" && p.riotId.trim()) return p.riotId.trim();
  const base = p.riotIdGameName || p.summonerName || "召唤师";
  const tag = typeof p.riotIdTagLine === "string" ? p.riotIdTagLine.trim() : "";
  return tag && !base.includes("#") ? `${base}#${tag}` : base;
}

/**
 * 对局中用 Live Client Data（10 名玩家）校准/补全 LCU gameflow 的阵容列表。
 *
 * 对局开始后 gameflow 的 teamTwo 偶尔只有 4 人；实时接口的 allPlayers 始终有
 * 10 名玩家的名字、英雄、队伍与 KDA。这里保留原有槽位的段位/历史战绩，
 * 按实时列表补齐缺失玩家，并统一按「队伍 + 楼层」排序，确保永远显示 5v5。
 */
export function reconcileInGameSlots(slots: LobbySlotAnalysis[], raw: unknown): LobbySlotAnalysis[] {
  const game = (raw ?? null) as RawLiveGame | null;
  const players = Array.isArray(game?.allPlayers)
    ? game!.allPlayers!.filter((p) => p && typeof p.championName === "string" && p.championName.trim())
    : [];
  if (players.length < 2) return slots;

  const teamOf = (p: RawLivePlayer): "ORDER" | "CHAOS" =>
    String(p.team ?? "").toUpperCase() === "CHAOS" ? "CHAOS" : "ORDER";

  // 己方对应的实时队伍：优先用当前玩家名字匹配，匹配不到再和原蓝色槽位比英雄重合
  const active = String(game?.activePlayer?.riotIdGameName || game?.activePlayer?.summonerName || "");
  const selfHit = active
    ? players.find((p) =>
        playerNames(p).some((n) => n === active || n.split("#")[0] === active),
      )
    : undefined;
  let allyTeam: "ORDER" | "CHAOS" | null = selfHit ? teamOf(selfHit) : null;
  if (!allyTeam) {
    const blueChampions = new Set(
      slots.filter((s) => s.team === "blue" && s.championId > 0).map((s) => s.championId),
    );
    if (blueChampions.size > 0) {
      let order = 0;
      let chaos = 0;
      for (const p of players) {
        const meta = championMeta(p);
        if (!meta || !blueChampions.has(meta.id)) continue;
        if (teamOf(p) === "ORDER") order++;
        else chaos++;
      }
      allyTeam = chaos > order ? "CHAOS" : "ORDER";
    } else {
      allyTeam = "ORDER";
    }
  }

  const sideOf = (p: RawLivePlayer): "blue" | "red" => (teamOf(p) === allyTeam ? "blue" : "red");
  const used = new Set<number>();
  const floorCount = { blue: 0, red: 0 };
  const out: LobbySlotAnalysis[] = [];

  for (const p of players) {
    const side = sideOf(p);
    floorCount[side] += 1;
    const floor = floorCount[side];
    const meta = championMeta(p);
    const champId = meta?.id ?? 0;
    const liveName = normalizeName(displayNameOf(p));

    // 复用 LCU 槽位时优先按玩家名匹配（最稳：称号/ID 解析出错也不会重复添人），
    // 再按同队同英雄、跨队同英雄匹配，保留原有段位/近期战绩
    let hit = liveName
      ? slots.findIndex((s, i) => !used.has(i) && normalizeName(s.displayName) === liveName)
      : -1;
    if (hit < 0 && champId > 0) {
      hit = slots.findIndex((s, i) => !used.has(i) && s.championId === champId && s.team === side);
    }
    if (hit < 0 && champId > 0) {
      hit = slots.findIndex((s, i) => !used.has(i) && s.championId === champId);
    }
    if (hit >= 0) used.add(hit);
    const base = hit >= 0 ? slots[hit] : null;

    const scores = p.scores ?? {};
    const live = {
      level: typeof p.level === "number" ? p.level : 1,
      kills: typeof scores.kills === "number" ? scores.kills : 0,
      deaths: typeof scores.deaths === "number" ? scores.deaths : 0,
      assists: typeof scores.assists === "number" ? scores.assists : 0,
      dead: p.isDead === true,
      respawn: Math.ceil(Number(p.respawnTimer) || 0),
    };

    out.push({
      slotId: base?.slotId ?? `live-${side}-${floor}`,
      floorIndex: floor,
      team: side,
      puuid: base?.puuid ?? (typeof p.puuid === "string" ? p.puuid : ""),
      displayName: base?.displayName || displayNameOf(p),
      isAnonymous: base?.isAnonymous ?? false,
      isSelf: base?.isSelf ?? false,
      isShangHaoMate: base?.isShangHaoMate,
      duoGroup: base?.duoGroup,
      championId: champId || base?.championId || 0,
      championName: base?.championName ?? meta?.name ?? p.championName ?? "未知英雄",
      roleLabel: base?.roleLabel ?? "FLEX",
      rankTier: base?.rankTier ?? "未查询",
      rankSolo: base?.rankSolo ?? null,
      rankFlex: base?.rankFlex ?? null,
      rankQueried: base?.rankQueried,
      damageType: base?.damageType ?? meta?.damageType ?? "MIXED",
      summonerSpells: base?.summonerSpells ?? [4, 14],
      keystoneRune: base?.keystoneRune ?? 8112,
      matches: base?.matches ?? [],
      noDataReason: base?.noDataReason ?? "对局中通过公开对局数据补全",
      live,
    });
  }

  // 实时接口还没返回的人（理论上不会发生）保留原槽位，避免比原来更少；
  // 每队最多 5 人，并跳过与已有条目重名/同 puuid 的残留槽位，绝不出现 6 人以上或重复玩家
  slots.forEach((slot, i) => {
    if (used.has(i)) return;
    const count = out.filter((s) => s.team === slot.team).length;
    if (count >= 5) return;
    const nameKey = normalizeName(slot.displayName);
    const duplicated = out.some(
      (s) =>
        (slot.puuid && s.puuid === slot.puuid) ||
        (nameKey && normalizeName(s.displayName) === nameKey),
    );
    if (duplicated) return;
    out.push(slot);
    used.add(i);
  });
  return out;
}
