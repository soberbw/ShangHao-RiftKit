import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/services/bridge";
import type { LiveSpell } from "./spellMeta";

interface SpellTimerStatus {
  key: string;
  remainingMs: number;
  warning?: boolean;
}

/**
 * 敌方召唤师技能计时（真正计时在 Rust 侧，Tab 松开后倒计时继续走，
 * 剩 5 秒时由后端直接弹单行提醒）。这里只负责点击记时/取消与读取当前剩余时间。
 */
export function useSpellTimers({ enabled, demo }: { enabled: boolean; demo: boolean }) {
  const [timers, setTimers] = useState<Record<string, number>>({});
  const [demoTick, setDemoTick] = useState(0);
  const demoTimers = useRef<Record<string, number>>({});

  const refresh = useCallback(async () => {
    if (demo || !isTauriRuntime()) return;
    try {
      const list = await invoke<SpellTimerStatus[]>("spell_timers_state");
      const next: Record<string, number> = {};
      for (const item of list ?? []) {
        if (item && typeof item.key === "string" && item.remainingMs > 0) {
          next[item.key] = item.remainingMs;
        }
      }
      setTimers(next);
    } catch {
      // 刚进对局 / 窗口不可用时忽略，下一次轮询再取
    }
  }, [demo]);

  useEffect(() => {
    if (!enabled) return;
    if (demo) {
      const timer = window.setInterval(() => setDemoTick((tick) => tick + 1), 200);
      return () => window.clearInterval(timer);
    }
    if (!isTauriRuntime()) return;
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 200);
    return () => window.clearInterval(timer);
  }, [enabled, demo, refresh]);

  let visible = timers;
  if (demo) {
    // demoTick 变化会触发重渲染，这里按当前时间重新算剩余毫秒
    void demoTick;
    const now = Date.now();
    const next: Record<string, number> = {};
    for (const [key, endAt] of Object.entries(demoTimers.current)) {
      const remain = endAt - now;
      if (remain > 0) next[key] = remain;
    }
    visible = next;
  }

  const start = useCallback(
    async (key: string, spell: LiveSpell, champion: string, seconds: number) => {
      if (demo) {
        demoTimers.current[key] = Date.now() + Math.max(1, seconds) * 1000;
        setDemoTick((tick) => tick + 1);
        return;
      }
      if (!isTauriRuntime()) return;
      try {
        await invoke("start_spell_timer", {
          key,
          champion,
          spellId: spell.id,
          spellName: spell.name,
          seconds: Math.max(1, Math.round(seconds)),
        });
        await refresh();
      } catch {
        // 记录失败不影响下一次点击
      }
    },
    [demo, refresh],
  );

  const cancel = useCallback(
    async (key: string) => {
      if (demo) {
        delete demoTimers.current[key];
        setDemoTick((tick) => tick + 1);
        return;
      }
      if (!isTauriRuntime()) return;
      try {
        await invoke("cancel_spell_timer", { key });
        await refresh();
      } catch {
        // 忽略
      }
    },
    [demo, refresh],
  );

  return { timers: visible, start, cancel, refresh };
}
