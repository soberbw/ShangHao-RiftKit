import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getSpellIconUrl } from "@/data/lolAssets";
import { isTauriRuntime } from "@/services/bridge";
import { spellAlertText } from "@/features/cooldowns/spellMeta";

interface SpellAlertEvent {
  epoch?: number;
  champion: string;
  spellName: string;
  spellId: number;
  seconds: number;
}

const DEMO_ALERT: SpellAlertEvent = {
  champion: "盲僧",
  spellName: "闪现",
  spellId: 4,
  seconds: 5,
};

/**
 * 敌方召唤师技能「快好了」单行提醒：不需要按任何键，由后端在剩 5 秒时弹出约 2.6 秒。
 * 顶部居中的深色胶囊：技能图标 + 敌方英雄 + 技能名 + 剩余秒数，底部一条收束进度线。
 */
export const SpellAlertWindow = () => {
  const demo =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "1";
  const [alert, setAlert] = useState<(SpellAlertEvent & { epoch: number }) | null>(
    demo ? { ...DEMO_ALERT, epoch: 1 } : null,
  );
  const seenEpoch = useRef(0);

  useEffect(() => {
    if (demo || !isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let timer = 0;

    const apply = (epoch: number, payload: SpellAlertEvent) => {
      if (!payload || epoch <= seenEpoch.current) return;
      seenEpoch.current = epoch;
      // 先把新内容提交到 DOM，再回调后端显示窗口，避免亮出上一条旧内容
      flushSync(() => setAlert({ ...payload, epoch }));
      void invoke("spell_alert_ready", { epoch }).catch(() => {});
    };
    const pullLatest = async () => {
      try {
        const latest = await invoke<[number, SpellAlertEvent] | null>("latest_spell_alert");
        if (!disposed && latest) apply(latest[0], latest[1]);
      } catch {
        // 下一次轮询再读
      }
    };
    const onVisible = () => {
      if (!disposed && document.visibilityState === "visible") void pullLatest();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);

    void (async () => {
      try {
        unlisten = await listen<SpellAlertEvent>("riftkit://spell-alert", (event) => {
          const payload = event.payload;
          if (!payload) return;
          const epoch = typeof payload.epoch === "number" ? payload.epoch : 0;
          if (epoch > 0) apply(epoch, payload);
          else void pullLatest();
        });
      } catch {
        // 订阅失败时还有轮询兜底
      }
      if (disposed) {
        unlisten?.();
        return;
      }
      await pullLatest();
      timer = window.setInterval(() => void pullLatest(), 400);
    })();

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      unlisten?.();
      window.clearInterval(timer);
    };
  }, [demo]);

  if (!alert) {
    return <div className="h-screen w-screen bg-[var(--hud-base)]" />;
  }

  return (
    <div
      key={alert.epoch}
      className="sg-spell-alert relative flex h-screen w-screen select-none items-center gap-2.5 overflow-hidden border border-[var(--hud-gold)]/35 bg-[var(--hud-start)] px-3 text-[var(--hud-ink)]"
      aria-label={spellAlertText(alert)}
    >
      <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--hud-gold)]/60 bg-[var(--hud-end)] shadow-[0_0_12px_rgba(255,218,133,0.22)]">
        <img
          src={getSpellIconUrl(alert.spellId)}
          alt=""
          draggable={false}
          className="h-6 w-6 rounded-full object-cover"
        />
        <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--hud-gold)] text-[9px] font-black leading-none text-[var(--hud-base)]">
          !
        </span>
      </span>
      <p className="min-w-0 flex-1 truncate whitespace-nowrap text-[13px] leading-none tracking-wide">
        <span className="text-[11px] text-[var(--hud-sub)]">敌方</span>{" "}
        <span className="font-semibold text-[var(--hud-ink)]">{alert.champion}</span>
        <span className="ml-1.5 font-semibold text-[var(--hud-gold)]">{alert.spellName}</span>
        <span className="ml-1.5 text-[12px] text-[var(--hud-ink)]">
          还有{" "}
          <b className="text-[15px] font-extrabold tabular-nums text-[var(--hud-aqua)]">
            {alert.seconds}
          </b>{" "}
          秒就绪
        </span>
      </p>
      <span className="sg-spell-alert-bar pointer-events-none absolute bottom-0 left-0 h-[2px] w-full origin-left bg-gradient-to-r from-[var(--hud-gold)]/80 to-[var(--hud-aqua)]/50" />
    </div>
  );
};
