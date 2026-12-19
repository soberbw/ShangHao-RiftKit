import { useId } from "react";
import {
  Crown,
  Gamepad2,
  Gem,
  Snowflake,
  Swords,
  Trophy,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { ChampionAvatar } from "@/components/LoLAssets";
import { modeLabel } from "@/data/modeLabels";
import type { GameModeId, MatchParticipantStats } from "@/types/domain";
import { buildPlayerOverview } from "./playerOverview";

const MODE_VISUAL: Record<GameModeId, { icon: LucideIcon; tone: string }> = {
  aram_hex: { icon: Gem, tone: "hex" },
  aram: { icon: Snowflake, tone: "aram" },
  ranked_solo: { icon: Trophy, tone: "solo" },
  ranked_flex: { icon: Users, tone: "flex" },
  normal: { icon: Gamepad2, tone: "normal" },
  arena: { icon: Swords, tone: "arena" },
  urf: { icon: Zap, tone: "urf" },
};

const RING_R = 13;
const RING_C = 2 * Math.PI * RING_R;

/**
 * 玩家数据概览卡片（按本软件浅色玻璃风格适配，不再带标题栏）：
 * 常玩模式（胜率为主）· 常玩英雄（3 个重叠头像 + 名字 + 各自胜率）· 总胜率 · MVP/SVP 数。
 * 样本对所有玩家都是固定的近期公开战绩，界面不再强调场次；所有数字都来自传入的对局样本。
 */
export function PlayerOverviewCard({
  matches,
  className = "",
}: {
  matches: MatchParticipantStats[];
  className?: string;
}) {
  const crestId = useId();
  const data = buildPlayerOverview(matches);
  if (data.sample === 0 || !data.topMode) return null;

  const mode = data.topMode;
  const isHexMode = mode.id === "aram_hex";
  const visual = MODE_VISUAL[mode.id] ?? { icon: Gamepad2, tone: "normal" };
  const ModeIcon = visual.icon;
  const losses = data.sample - data.wins;
  const winRate = data.winRate ?? 0;
  const champTitle = data.topChampions
    .map((c) => `${c.championName}：胜率 ${c.winRate}%`)
    .join("\n");

  return (
    <section className={`rk-ov ${className}`} aria-label="玩家数据概览">
      <div className="rk-ov-grid">
        <div
          className="rk-ov-cell"
          title={`${modeLabel(mode.id)}：胜率 ${mode.winRate}%`}
        >
          <span className={`rk-ov-emblem rk-ov-emblem--${visual.tone}`}>
            {/* 六边形宝石徽章：渐变底座 + 内圈高光边 + 顶部光泽；海斗用切面水晶，其余模式用图标 */}
            <svg className="rk-ov-crest" viewBox="0 0 40 42" aria-hidden="true">
              <defs>
                <linearGradient id={`${crestId}-fill`} x1="0" y1="0" x2="0.85" y2="1">
                  <stop offset="0%" className="rk-crest-s1" />
                  <stop offset="52%" className="rk-crest-s2" />
                  <stop offset="100%" className="rk-crest-s3" />
                </linearGradient>
                <linearGradient id={`${crestId}-shine`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" className="rk-crest-shine-1" />
                  <stop offset="100%" className="rk-crest-shine-0" />
                </linearGradient>
              </defs>
              <path
                className="rk-crest-body"
                d="M20 2.2 L36.2 11.4 V30.6 L20 39.8 L3.8 30.6 V11.4 Z"
                fill={`url(#${crestId}-fill)`}
              />
              <path
                className="rk-crest-inner"
                d="M20 5.4 L33.4 13.1 V28.9 L20 36.6 L6.6 28.9 V13.1 Z"
              />
              <path
                className="rk-crest-hi"
                d="M20 3.9 L34 11.9 L32.7 13.8 L20 6.4 L7.3 13.8 L6 11.9 Z"
                fill={`url(#${crestId}-shine)`}
              />
              {isHexMode ? (
                <path
                  className="rk-crest-spark"
                  d="M30.6 5.2 l.8 1.9 1.9.8 -1.9.8 -.8 1.9 -.8-1.9 -1.9-.8 1.9-.8z"
                />
              ) : null}
            </svg>
            {isHexMode ? (
              <svg className="rk-ov-crystal" viewBox="0 0 24 24" aria-hidden="true">
                <polygon className="rk-crystal-base" points="7.6,3.6 16.4,3.6 21.2,9.4 12,21.2 2.8,9.4" />
                <polygon className="rk-crystal-top" points="7.6,3.6 16.4,3.6 18.8,8.6 5.2,8.6" />
                <polygon className="rk-crystal-left" points="2.8,9.4 5.2,8.6 12,8.6 12,21.2" />
                <polygon className="rk-crystal-right" points="21.2,9.4 12,21.2 12,8.6 18.8,8.6" />
                <path
                  className="rk-crystal-lines"
                  d="M2.8 9.4 H21.2 M5.2 8.6 L12 21.2 L18.8 8.6 M12 8.6 V21.2"
                />
              </svg>
            ) : (
              <ModeIcon className="rk-ov-glyph" aria-hidden="true" />
            )}
          </span>
          <div className="rk-ov-text">
            <strong className="rk-ov-label">{mode.title}</strong>
            <span className="rk-ov-value">
              <small className="rk-ov-prefix">胜率</small>
              {mode.winRate}
              <small>%</small>
            </span>
            <span className="rk-ov-sub">{modeLabel(mode.id)}</span>
          </div>
        </div>

        <div className="rk-ov-cell rk-ov-cell--champs" title={champTitle}>
          <span className="rk-ov-avatars">
            {data.topChampions.map((c) => (
              <ChampionAvatar
                key={c.championId}
                champRef={c.championId}
                name={c.championName}
                size="md"
              />
            ))}
          </span>
          <div className="rk-ov-text">
            <strong className="rk-ov-label">常玩英雄</strong>
            <span className="rk-ov-names">
              {data.topChampions.map((c, i) => (
                <span key={c.championId}>
                  {i > 0 ? " · " : ""}
                  {c.championName}
                  <small className="rk-ov-champ-rate">{c.winRate}%</small>
                </span>
              ))}
            </span>
          </div>
        </div>

        <div className="rk-ov-cell" title={`${data.wins} 胜 ${losses} 负`}>
          <span className="rk-ov-ring" aria-hidden="true">
            <svg viewBox="0 0 34 34">
              <circle cx="17" cy="17" r={RING_R} className="rk-ov-ring-track" />
              <circle
                cx="17"
                cy="17"
                r={RING_R}
                className="rk-ov-ring-fill"
                strokeDasharray={`${(RING_C * winRate) / 100} ${RING_C}`}
                strokeLinecap="round"
                transform="rotate(-90 17 17)"
              />
            </svg>
          </span>
          <div className="rk-ov-text">
            <strong className="rk-ov-label">总胜率</strong>
            <span className="rk-ov-value">
              {winRate.toFixed(1)}
              <small>%</small>
            </span>
            <span className="rk-ov-sub">
              {data.wins} 胜 {losses} 负
            </span>
          </div>
        </div>

        <div
          className="rk-ov-cell"
          title={`MVP ${data.mvp} 次 · SVP ${data.svp} 次`}
        >
          <span className="rk-ov-emblem rk-ov-emblem--mvp">
            <Crown aria-hidden="true" />
          </span>
          <div className="rk-ov-text">
            <strong className="rk-ov-label">MVP / SVP</strong>
            <span className="rk-ov-value">
              {data.mvpSvp}
              <small>次</small>
            </span>
            <span className="rk-ov-sub">
              MVP {data.mvp} · SVP {data.svp}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
