import { useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import { ChampionAvatar, ItemSlotRow, SpellRuneCluster } from "@/components/LoLAssets";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import type { GameModeId, MatchParticipantStats } from "@/types/domain";
import type { ComputedScoutSlot } from "./chatReportFormatter";
import { kdaToneClass, kdaToneHint, MatchBadges } from "./matchDisplay";

const modes: Record<GameModeId, string> = {
  ranked_solo: "单双排", ranked_flex: "灵活组排", aram: "大乱斗",
  aram_hex: "海斗", arena: "斗魂", normal: "匹配", urf: "无限火力",
};
const short = (n: number) => n > 999 ? (n / 1000).toFixed(1) + "k" : String(n ?? "—");

export function RecentMatches({ item: { slot }, onClose }: { item: ComputedScoutSlot; onClose?: () => void }) {
  const [detail, show] = useState<MatchParticipantStats | null>(null);
  const [mode, setMode] = useState("全部");
  const matches = slot.isAnonymous ? [] : slot.matches;
  const filtered = matches.filter(m => mode === "全部" || (mode === "本英雄" ? m.championId === slot.championId : mode === "排位" ? m.mode.startsWith("ranked") : modes[m.mode] === mode));

  return <section className="rk-history" aria-label="近期战绩">
    <header>
      <b className="truncate rk-player-id">{slot.isAnonymous ? "匿名保护" : slot.displayName}</b>
      {!detail ? (
        <div className="rk-filters" role="group" aria-label="战绩筛选">
          {["全部", "本英雄", "排位", "海斗", "大乱斗"].map(label =>
            <button key={label} aria-pressed={mode === label} onClick={() => setMode(label)}>{label}</button>)}
        </div>
      ) : null}
      {onClose && <button aria-label="关闭战绩" onClick={onClose}><X size={16} /></button>}
    </header>
    {detail ? <ScrollEdgeFade className="min-h-0 flex-1" innerClassName="rk-game-detail">
      <button onClick={() => show(null)}><ChevronLeft size={15}/>返回战绩列表</button>
      <div className="flex items-center gap-3">
        <ChampionAvatar champRef={detail.championId} name={detail.championName} size="lg"/>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <strong>{detail.championName} · {detail.win ? "胜利" : "失败"} · {modes[detail.mode]}</strong>
            <MatchBadges match={detail} />
          </div>
          <p className="mt-1">{detail.playedAt ? new Date(detail.playedAt).toLocaleString() : "时间未知"} · {Math.floor(detail.durationSec/60)}分{detail.durationSec%60}秒</p>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {Object.entries({"击杀 / 死亡 / 助攻":[detail.kills,detail.deaths,detail.assists].join(" / "),"补刀":detail.cs,"经济":detail.gold,"英雄伤害":detail.damageDealt,"承受伤害":detail.damageTaken,"视野得分":detail.visionScore,"治疗":detail.healingDone,"护盾":detail.shieldDone,"控制":detail.ccScore}).map(([k,v])=>
          <div key={k} className="rounded-[10px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] px-2.5 py-2">
            <span className="block text-[10px] text-[var(--sg-ink-2)]">{k}</span>
            <strong className={`mt-1 block text-[13px] tabular-nums ${k === "击杀 / 死亡 / 助攻" ? kdaToneClass(detail) : ""}`} title={k === "击杀 / 死亡 / 助攻" ? kdaToneHint(detail) : undefined}>{v??"—"}</strong>
          </div>)}
      </div>
      <div className="flex flex-wrap items-center gap-3"><ItemSlotRow items={detail.items ?? []} size="sm"/>
        {detail.summonerSpells?.every(Boolean) && <SpellRuneCluster spells={detail.summonerSpells} keystoneRune={detail.keystoneRune} size="sm"/>}</div>
    </ScrollEdgeFade> : <>
    <ScrollEdgeFade
      className="min-h-0 flex-1"
      innerClassName="rk-matches"
      innerProps={{ "aria-label": "对局列表" }}
    >
      {!filtered.length && <div className="m-auto">暂无公开对局</div>}
      {filtered.map((m, i) => {
        const date = new Date(m.playedAt);
        const stamp = Number.isFinite(date.getTime()) ? (date.getMonth()+1) + "/" + date.getDate() : "—";
        return <button type="button" onClick={() => show(m)} key={m.matchId || m.playedAt + i} className="rk-match" data-won={m.win} title={m.championName + " · " + (m.playedAt || "时间未知")}>
          <span className="rk-avatar">
            <ChampionAvatar champRef={m.championId} name={m.championName} size="sm" />
            {m.summonerSpells?.every(Boolean) && (
              <span className="rk-spells">
                <SpellRuneCluster spells={m.summonerSpells} keystoneRune={m.keystoneRune} size="xs" />
              </span>
            )}
          </span>
          <span className="rk-head">
            <span className="rk-name">{m.championName}</span>
            <b className="rk-result">{m.win ? "胜利" : "失败"}</b>
            <small className="rk-mode">{modes[m.mode] ?? "对局"}</small>
          </span>
          <span className="rk-gear"><ItemSlotRow items={m.items ?? []} size="xs" /></span>
          <span className="rk-stats">
            <strong className={`rk-kda ${kdaToneClass(m)}`} title={kdaToneHint(m)}>{m.kills}/{m.deaths}/{m.assists}</strong>
            <span aria-hidden="true" className="rk-sep" />
            <span className="rk-cs">{m.cs} 刀</span>
            <span aria-hidden="true" className="rk-sep rk-sep-dmg" />
            <span className="rk-dmg">{short(m.damageDealt)} 伤害</span>
            <MatchBadges match={m} className="rk-tags" />
          </span>
          <span className="rk-when">{stamp} · {Math.floor(m.durationSec / 60)}分</span>
        </button>;
      })}
    </ScrollEdgeFade></>}
  </section>;
}
