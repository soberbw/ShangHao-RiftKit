import { isAramHexQueue } from "@/data/modeLabels";
import { useEffect } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";
import { mergeRewards, type Choice } from "./owned";

/**
 * 本局已拿海克斯的跨窗口轻量同步层。
 * 独立成不依赖配装弹窗 / 海斗图鉴大数据的小模块，主界面启动时挂载监听不会顺带加载整包数据。
 */
export const rewardSets = new Map<number, Choice[]>();
export const rewardRedraw = new EventTarget();
const signal = "riftkit://owned";
type Rewards = { hero: number; rewards: Choice[]; match: string; generation: number };

export function notifyOwned(event: Rewards) {
  if (event.rewards.length && event.match) void emit(signal, event).catch(() => {});
}

export function useBuildSync() {
  const session = useAppStore((s) => s.clientStatus.matchSessionId);
  const generation = useAppStore((s) => s.clientStatus.sessionGeneration);
  useEffect(() => {
    rewardSets.clear();
    rewardRedraw.dispatchEvent(new Event("change"));
    if (!isTauriRuntime() || !session) return;
    let active = true;
    const off = listen<Rewards>(signal, ({ payload: p }) => {
      const state = useAppStore.getState().clientStatus;
      if (
        !active ||
        state.phase !== "in-game" ||
        p.match !== session ||
        p.generation !== generation ||
        state.matchSessionId !== session ||
        state.currentChampionId !== p.hero ||
        !isAramHexQueue(state.currentQueueId)
      )
        return;
      const previous = rewardSets.get(p.hero) ?? [];
      const next = mergeRewards(previous, p.rewards);
      if (next === previous) return;
      rewardSets.set(p.hero, next);
      rewardRedraw.dispatchEvent(new Event("change"));
    });
    return () => {
      active = false;
      void off.then((fn) => fn());
    };
  }, [session, generation]);
}
