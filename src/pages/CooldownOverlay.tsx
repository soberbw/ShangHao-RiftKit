import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ChampionAvatar } from "@/components/LoLAssets";
import { getSpellIconUrl } from "@/data/lolAssets";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { findSelfPlayer, parseLiveGame, type LiveGame } from "@/features/prophet/liveTactics";
import {
  cooldownSecondsFor,
  formatCooldownClock,
  resolveSummonerSpell,
  type LiveSpell,
} from "@/features/cooldowns/spellMeta";

function playBeep(ctx: AudioContext | null, freq: number, duration = 0.14) {
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.16, ctx.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration + 0.02);
  } catch {
    // 音频不可用时只保留视觉提醒
  }
}

const DEMO_SPELL_PAIRS: LiveSpell[][] = [
  [resolveSummonerSpell("", "闪现"), resolveSummonerSpell("", "引燃")],
  [resolveSummonerSpell("", "闪现"), resolveSummonerSpell("", "屏障")],
  [resolveSummonerSpell("", "闪现"), resolveSummonerSpell("", "治疗术")],
  [resolveSummonerSpell("", "闪现"), resolveSummonerSpell("", "雪球")],
  [resolveSummonerSpell("", "闪现"), resolveSummonerSpell("", "虚弱")],
].map((pair) => pair.filter((s): s is LiveSpell => s !== null));

/**
 * 局内「技能计时」浮窗（顶部居中）：
 * 读取 127.0.0.1:2999 公开的敌方 5 人及召唤师技能，点击图标开始倒计时，
 * 冷却剩 5 秒时边框闪烁 + 提示音，归零后恢复可点（右键可取消计时）。
 * 纯手动计时，不读取、不猜测游戏内未公开的敌方技能冷却状态；F9 可隐藏/显示整个条。
 */
export const CooldownOverlay = ({ demo = false }: { demo?: boolean } = {}) => {
  const [live, setLive] = useState<LiveGame | null>(null);
  const [timers, setTimers] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const warnedRef = useRef<Set<string>>(new Set());
  const audioRef = useRef<AudioContext | null>(null);
  const gameKeyRef = useRef("");
  const lastGameTimeRef = useRef(0);

  useEffect(() => {
    if (demo) {
      void import("@/dev/demoPanels").then(({ DEMO_LIVE_RAW }) => {
        const parsed = parseLiveGame(DEMO_LIVE_RAW);
        if (!parsed) return;
        let enemyIdx = 0;
        const players = parsed.players.map((p) => {
          if (p.spells?.length) return p;
          if (p.team === "CHAOS" && enemyIdx < DEMO_SPELL_PAIRS.length) {
            return { ...p, spells: DEMO_SPELL_PAIRS[enemyIdx++] };
          }
          return p;
        });
        setLive({ ...parsed, players });
      });
      return;
    }
    if (!isTauriRuntime()) return;
    let alive = true;
    const apply = (raw: unknown) => {
      const parsed = parseLiveGame(raw);
      if (alive && parsed) setLive(parsed);
    };
    const load = async () => {
      try {
        apply(await desktopBridge.liveGameData());
      } catch {
        // 不在对局中或接口暂不可用，等下一次
      }
    };
    const unsub = listen<unknown>("riftkit://live-game", ({ payload }) => apply(payload));
    void load();
    const timer = window.setInterval(() => void load(), 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
      void unsub.then((off) => off());
    };
  }, [demo]);

  // 新一局或敌方阵容变化时清掉旧计时，避免上一局的倒计时串过来
  useEffect(() => {
    if (!live) return;
    const key = `${live.activeName}|${live.players.map((p) => `${p.team}:${p.championName}`).sort().join(",")}`;
    const reset = (gameKeyRef.current && gameKeyRef.current !== key) || live.gameTime + 20 < lastGameTimeRef.current;
    gameKeyRef.current = key;
    lastGameTimeRef.current = live.gameTime;
    if (reset) {
      warnedRef.current.clear();
      setTimers({});
      setFlashKey(null);
    }
  }, [live]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, []);

  // 到点收起、剩 5 秒提醒一次
  useEffect(() => {
    if (Object.keys(timers).length === 0) return;
    const next = { ...timers };
    let changed = false;
    for (const [key, endAt] of Object.entries(timers)) {
      const remainMs = endAt - now;
      if (remainMs <= 0) {
        delete next[key];
        warnedRef.current.delete(key);
        changed = true;
        playBeep(audioRef.current, 620, 0.1);
      } else if (remainMs <= 5000 && !warnedRef.current.has(key)) {
        warnedRef.current.add(key);
        playBeep(audioRef.current, 960, 0.14);
        setFlashKey(key);
        window.setTimeout(() => setFlashKey((prev) => (prev === key ? null : prev)), 2600);
      }
    }
    if (changed) setTimers(next);
  }, [now, timers]);

  const enemies = useMemo(() => {
    if (!live) return [];
    const self = findSelfPlayer(live);
    const enemyTeam = self ? (self.team === "ORDER" ? "CHAOS" : "ORDER") : "CHAOS";
    return live.players.filter((p) => p.team === enemyTeam).slice(0, 5);
  }, [live]);

  const startTimer = (key: string, spell: LiveSpell) => {
    try {
      if (!audioRef.current && typeof AudioContext !== "undefined") {
        audioRef.current = new AudioContext();
      }
      if (audioRef.current?.state === "suspended") void audioRef.current.resume();
    } catch {
      // 忽略音频初始化失败
    }
    const cdMs = cooldownSecondsFor(spell.baseCooldown, live?.gameMode) * 1000;
    warnedRef.current.delete(key);
    setFlashKey((prev) => (prev === key ? null : prev));
    setTimers((prev) => ({ ...prev, [key]: Date.now() + cdMs }));
  };

  const clearTimer = (key: string) => {
    warnedRef.current.delete(key);
    setTimers((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  return (
    <div
      className="flex h-screen w-screen select-none items-center gap-1.5 overflow-hidden bg-[var(--hud-base)] px-2.5 text-[var(--hud-ink)]"
      title="技能计时：左键点图标开始倒计时，右键取消；F9 隐藏/显示整个计时条"
    >
      <div className="flex w-[34px] shrink-0 flex-col items-center justify-center text-[10px] font-medium leading-[14px] text-[var(--hud-sub)]">
        <span className="font-semibold text-[var(--hud-ink)]">技能</span>
        <span>计时</span>
      </div>
      {live === null ? (
        <div className="flex-1 text-center text-[11px] text-[var(--hud-sub)]">对局数据同步中…</div>
      ) : enemies.length === 0 ? (
        <div className="flex-1 text-center text-[11px] text-[var(--hud-sub)]">
          当前对局没有检测到敌方英雄（训练/自定义模式不支持敌方技能计时）
        </div>
      ) : (
        enemies.map((player, idx) => {
          const name = player.championCn || player.championName;
          const spells = player.spells ?? [];
          return (
            <div
              key={`${player.name}-${player.championName}-${idx}`}
              className="flex min-w-0 flex-1 flex-col items-center gap-1"
            >
              <div className="flex w-full min-w-0 items-center justify-center gap-1">
                <ChampionAvatar champRef={player.championName} name={name} size="xs" />
                <span className="truncate text-[10.5px] font-medium text-[var(--hud-ink)]">{name}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {spells.slice(0, 2).map((spell, slot) => {
                  const key = `${player.name || player.championName}|${player.championName}|${slot}`;
                  const endAt = timers[key];
                  const remainMs = endAt ? endAt - now : 0;
                  const cooling = remainMs > 0;
                  const warning = cooling && remainMs <= 5000;
                  const flash = flashKey === key && cooling;
                  return (
                    <button
                      key={`${key}-${spell.id}`}
                      type="button"
                      onClick={() => startTimer(key, spell)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        clearTimer(key);
                      }}
                      title={`${spell.name} · 冷却 ${cooldownSecondsFor(spell.baseCooldown, live?.gameMode)} 秒（左键开始计时，右键取消）`}
                      className={`relative flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full border transition-colors ${
                        cooling
                          ? warning
                            ? "border-amber-300 bg-[var(--hud-start)]"
                            : "border-[var(--hud-divider)] bg-[var(--hud-start)]"
                          : "border-[var(--hud-divider)] bg-[var(--hud-base)] hover:border-[var(--hud-aqua)]"
                      } ${warning || flash ? "animate-pulse ring-2 ring-amber-300/80" : ""}`}
                    >
                      <img
                        src={getSpellIconUrl(spell.id)}
                        alt=""
                        draggable={false}
                        className={`h-[34px] w-[34px] rounded-full object-cover ${cooling ? "opacity-25" : "opacity-100"}`}
                        onError={(e) => {
                          e.currentTarget.style.display = "none";
                        }}
                      />
                      {!cooling && spell.id === 13 ? (
                        <span className="pointer-events-none absolute text-[9px] font-semibold">{spell.name.slice(0, 2)}</span>
                      ) : null}
                      {cooling ? (
                        <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-black/55 text-[11px] font-extrabold tabular-nums tracking-tight text-white">
                          {formatCooldownClock(remainMs / 1000)}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {spells.length === 0 ? <span className="text-[10px] text-[var(--hud-sub)]">—</span> : null}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
};
