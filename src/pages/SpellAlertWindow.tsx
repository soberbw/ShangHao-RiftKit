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
 * 敌方召唤师技能「快好了」单行提醒：不需要按任何键，由后端在剩 5 秒时弹出约 2.7 秒。
 * 显示在屏幕上方偏上、水平 60% 处（大号胶囊 + 强描边 + 呼吸光圈）：
 * 技能图标 + 敌方英雄 + 技能名 + 剩余秒数，底部一条收束进度线。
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
      className="sg-spell-alert relative flex h-screen w-screen select-none items-center gap-3 overflow-hidden rounded-[12px] border border-[var(--hud-gold)]/55 bg-[var(--hud-start)] px-4 text-[var(--hud-ink)] shadow-[0_8px_24px_rgba(0,0,0,0.55)]"
      aria-label={spellAlertText(alert)}
    >
      <span className="sg-spell-alert-icon relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--hud-gold)]/65 bg-[var(--hud-end)]">
        <img
          src={getSpellIconUrl(alert.spellId)}
          alt=""
          draggable={false}
          className="h-9 w-9 rounded-full object-cover"
        />
        <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--hud-gold)] text-[11px] font-black leading-none text-[var(--hud-base)]">
          !
        </span>
      </span>
      <p className="min-w-0 flex-1 truncate whitespace-nowrap text-[15px] leading-none tracking-wide">
        <span className="text-[12px] font-semibold text-[var(--hud-gold)]">敌方</span>{" "}
        <span className="text-[17px] font-bold text-[var(--hud-ink)]">{alert.champion}</span>
        <span className="ml-2 text-[17px] font-bold text-[var(--hud-gold)]">
          {alert.spellName}
        </span>
        <span className="ml-2 text-[13px] font-semibold text-[var(--hud-ink)]">
          还有{" "}
          <b className="sg-spell-alert-num text-[22px] font-black tabular-nums text-[var(--hud-aqua)]">
            {alert.seconds}
          </b>{" "}
          秒就绪
        </span>
      </p>
      <span className="sg-spell-alert-bar pointer-events-none absolute bottom-0 left-0 h-[3px] w-full origin-left bg-gradient-to-r from-[var(--hud-gold)] via-[var(--hud-gold)]/80 to-[var(--hud-aqua)]/70" />
    </div>
  );
};
