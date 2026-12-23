import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ChampionAvatar } from "@/components/LoLAssets";
import { getSpellIconUrl } from "@/data/lolAssets";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { findSelfPlayer, parseLiveGame, type LiveGame } from "@/features/prophet/liveTactics";
import { useSpellTimers } from "@/features/cooldowns/useSpellTimers";
import {
  cooldownSecondsFor,
  formatCooldownClock,
  resolveSummonerSpell,
  SPELL_WARN_MS,
  spellTimerKey,
  type LiveSpell,
} from "@/features/cooldowns/spellMeta";

interface DockInfo {
  tabMode: boolean;
  keyLabel: string;
}

const DEMO_SPELL_PAIRS: LiveSpell[][] = [
  ["闪现", "引燃"],
  ["闪现", "屏障"],
  ["闪现", "传送"],
  ["闪现", "虚弱"],
  ["闪现", "治疗术"],
].map((pair) =>
  pair
    .map((name) => resolveSummonerSpell("", name))
    .filter((spell): spell is LiveSpell => spell !== null),
);

/**
 * 敌方召唤师技能计时侧栏（窄竖条，停在小地图左侧、避开小地图/敌方头像与顶部击杀播报）：
 * - 直接浮现（默认）：进游戏后一直显示，按热键（默认 F7）收起 / 再按展开，按键名写在侧栏顶部；
 * - 跟随 TAB：按住 Tab 时和战况面板一起出现，松开收起。
 * 左键点技能圆标记冷却，右键取消；剩 5 秒时后端会在屏幕上方 60% 处单独弹一条就绪提醒。
 * 窗口 focusable=false，点击不会抢走游戏焦点。
 */
export const SpellTimerDock = ({ demo = false }: { demo?: boolean } = {}) => {
  const [live, setLive] = useState<LiveGame | null>(null);
  const [info, setInfo] = useState<DockInfo>({ tabMode: false, keyLabel: "F7" });
  const { timers, start, cancel, refresh } = useSpellTimers({ enabled: true, demo });

  useEffect(() => {
    if (demo) {
      void import("@/dev/demoPanels").then(({ DEMO_LIVE_RAW }) => {
        const parsed = parseLiveGame(DEMO_LIVE_RAW);
        if (!parsed) return;
        let enemyIdx = 0;
        const players = parsed.players.map((player) => {
          if (player.spells?.length) return player;
          if (player.team !== "CHAOS") return player;
          const spells = DEMO_SPELL_PAIRS[enemyIdx % DEMO_SPELL_PAIRS.length];
          enemyIdx += 1;
          return spells ? { ...player, spells } : player;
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
    const pullInfo = async () => {
      try {
        const next = await invoke<DockInfo>("spell_dock_info");
        if (!alive || !next) return;
        setInfo((prev) =>
          prev.tabMode === next.tabMode && prev.keyLabel === next.keyLabel ? prev : next,
        );
      } catch {
        // 保持上一次
      }
    };
    const unsubs = [
      listen<unknown>("riftkit://live-game", ({ payload }) => apply(payload)),
      listen<{ visible?: boolean }>("riftkit://spell-dock", ({ payload }) => {
        if (payload?.visible) {
          void load();
          void refresh();
        }
      }),
    ];
    void load();
    void pullInfo();
    const liveTimer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 1500);
    const infoTimer = window.setInterval(() => void pullInfo(), 600);
    return () => {
      alive = false;
      window.clearInterval(liveTimer);
      window.clearInterval(infoTimer);
      for (const off of unsubs) void off.then((fn) => fn());
    };
  }, [demo, refresh]);

  const enemies = useMemo(() => {
    if (!live) return [];
    const self = findSelfPlayer(live);
    const enemyTeam = self ? (self.team === "ORDER" ? "CHAOS" : "ORDER") : "CHAOS";
    return live.players.filter((p) => p.team === enemyTeam).slice(0, 5);
  }, [live]);

  const hint = info.tabMode
    ? "敌方召唤师技能计时 · 跟随 Tab 显示 · 左键记冷却，右键取消"
    : `敌方召唤师技能计时 · 按 ${info.keyLabel} 收起/展开 · 左键记冷却，右键取消`;

  return (
    <div
      className="sg-spell-dock flex h-screen w-screen select-none flex-col gap-1 overflow-hidden bg-transparent px-[10px] py-2 text-[var(--hud-ink)]"
      title={hint}
    >
      <header className="sg-spell-dock-head flex h-[16px] shrink-0 items-center justify-between gap-1 px-0.5">
        <span className="whitespace-nowrap text-[10px] font-semibold leading-none tracking-wide text-[var(--hud-gold)]">
          敌方技能
        </span>
        {info.tabMode ? (
          <span className="whitespace-nowrap rounded-[4px] bg-black/30 px-1 py-0.5 text-[8.5px] font-semibold leading-none text-[var(--hud-ink)]">
            跟随 TAB
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 whitespace-nowrap text-[8.5px] leading-none text-[var(--hud-sub)]">
            <kbd className="inline-flex h-[14px] min-w-[18px] items-center justify-center rounded-[4px] border border-white/25 bg-black/35 px-1 text-[8.5px] font-bold leading-none text-[var(--hud-ink)]">
              {info.keyLabel}
            </kbd>
            收起
          </span>
        )}
      </header>

      {live === null ? (
        <div className="flex flex-1 items-center justify-center text-center text-[10px] leading-[15px] text-[var(--hud-sub)]">
          对局数据
          <br />
          同步中…
        </div>
      ) : enemies.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-1 text-center text-[10px] leading-[15px] text-[var(--hud-sub)]">
          未检测到敌方英雄
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-1">
          {enemies.map((player, idx) => {
            const name = player.championCn || player.championName;
            const spells = (player.spells ?? []).slice(0, 2);
            return (
              <div
                key={`${player.name}-${player.championName}-${idx}`}
                className="sg-spell-dock-row flex min-h-0 flex-1 items-center gap-1.5 rounded-[8px] px-1.5"
              >
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center"
                  title={`${name} · ${spells.map((s) => s.name).join(" / ") || "未识别到召唤师技能"}`}
                >
                  <ChampionAvatar champRef={player.championName} name={name} size="sm" />
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {spells.map((spell, slot) => {
                    const key = spellTimerKey(player, slot);
                    const remainMs = timers[key] ?? 0;
                    const cooling = remainMs > 0;
                    const warning = cooling && remainMs <= SPELL_WARN_MS;
                    const seconds = cooldownSecondsFor(spell.baseCooldown, live.gameMode);
                    return (
                      <button
                        key={`${key}-${spell.id}`}
                        type="button"
                        aria-label={`${spell.name}${cooling ? ` 剩余 ${Math.ceil(remainMs / 1000)} 秒` : " 未记时"}`}
                        title={`${spell.name} · 冷却 ${seconds} 秒（左键记时，右键取消）`}
                        onClick={() => void start(key, spell, name, seconds)}
                        onPointerDown={(event) => {
                          if (event.button === 2) {
                            event.preventDefault();
                            event.stopPropagation();
                            void cancel(key);
                          }
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                        }}
                        className={`sg-spell-dock-btn relative flex h-[38px] w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors ${
                          cooling
                            ? warning
                              ? "sg-spell-dock-btn-warn animate-pulse border-amber-300 shadow-[0_0_7px_rgba(252,211,77,0.55)]"
                              : "border-[var(--hud-divider)]"
                            : "border-[var(--hud-divider)] hover:border-[var(--hud-aqua)]"
                        }`}
                      >
                        <img
                          src={getSpellIconUrl(spell.id)}
                          alt=""
                          draggable={false}
                          className={`h-[32px] w-[32px] rounded-full object-cover transition-opacity ${
                            cooling ? "opacity-25 saturate-50" : "opacity-100"
                          }`}
                          onError={(event) => {
                            event.currentTarget.style.display = "none";
                          }}
                        />
                        {!cooling && spell.id === 13 ? (
                          <span className="pointer-events-none absolute text-[9px] font-semibold">
                            {spell.name.slice(0, 2)}
                          </span>
                        ) : null}
                        {cooling ? (
                          <span
                            className={`pointer-events-none absolute inset-0 flex items-center justify-center whitespace-nowrap rounded-full bg-black/55 text-[11px] font-extrabold leading-none tabular-nums tracking-tight ${
                              warning ? "text-amber-200" : "text-white"
                            }`}
                          >
                            {formatCooldownClock(remainMs / 1000)}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                  {spells.length === 0 ? (
                    <span className="px-1 text-[10px] text-[var(--hud-sub)]">—</span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
