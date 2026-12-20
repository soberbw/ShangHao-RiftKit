import { useCallback, useEffect, useState } from "react";
import { ChampionAvatar } from "@/components/LoLAssets";
import { CHAMPIONS_DB } from "@/data/knowledgeBase";
import { haidouHeroTier, mayhem } from "@/data/haidouData";
import { desktopBridge, type DraftSnapshot } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";

const EMPTY: DraftSnapshot = {
  active: false,
  gameId: null,
  queueId: null,
  candidates: [],
  alliedTeam: [],
  enemyTeam: [],
  bench: [],
  myPickActionId: null,
  myBanActionId: null,
};

/**
 * 悬浮窗「攻略」页顶部的「可用英雄」头像条。
 *
 * 大乱斗/海克斯选人时，备选席英雄直接显示在这里，点一下就能在客户端换人，
 * 不再单独占一个「选人」页签，也不会在锁定英雄后自动把页面切走。
 */
export const BenchSwapStrip = () => {
  const [draft, setDraft] = useState<DraftSnapshot>(EMPTY);
  const [busyId, setBusyId] = useState<number | null>(null);
  const phase = useAppStore((s) => s.clientStatus.phase);
  const currentChampionId = useAppStore((s) => s.clientStatus.currentChampionId);
  const pushToast = useAppStore((s) => s.pushToast);

  useEffect(() => {
    if (phase !== "champ-select") {
      setDraft(EMPTY);
      return;
    }
    let alive = true;
    const load = async () => {
      try {
        const snap = await desktopBridge.getDraftSnapshot();
        if (alive) setDraft(snap);
      } catch {
        // 单次读取失败不影响轮询
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 450);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [phase]);

  const swap = useCallback(
    async (id: number) => {
      if (busyId !== null) return;
      const name = CHAMPIONS_DB.find((c) => c.id === id)?.name ?? `英雄 #${id}`;
      if (id === currentChampionId) {
        pushToast({ tone: "info", title: `当前已经是 ${name}` });
        return;
      }
      setBusyId(id);
      try {
        const res = await desktopBridge.grabAramBenchChampion(id);
        pushToast({
          tone: res.ok ? "success" : "warning",
          title: res.ok ? `已秒换为 ${name}` : "换人失败",
          detail: res.ok ? "直接走客户端接口，不受客户端侧冷却限制；客户端上方仍会显示冷却条" : res.message,
        });
      } finally {
        setBusyId(null);
      }
    },
    [busyId, currentChampionId, pushToast],
  );

  if (phase !== "champ-select" || !draft.active) return null;
  const bench = (draft.bench.length ? draft.bench : draft.candidates).filter((c) => c.championId > 0).slice(0, 10);
  if (bench.length === 0) return null;

  return (
    <div
      className="flex items-center gap-2 rounded-[10px] bg-[var(--sg-fill-1)] px-2 py-1.5"
      title="点击头像直接换入，不等客户端冷却；客户端上方仍会显示冷却条，但这里可以继续换"
    >
      <span className="shrink-0 text-[11px] font-medium text-[var(--sg-ink-2)]">
        可用 <span className="text-[var(--sg-blue-deep)]">· 点击秒换</span>
      </span>
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto">
        {bench.map((card) => {
          const name = CHAMPIONS_DB.find((c) => c.id === card.championId)?.name ?? `英雄 #${card.championId}`;
          const sample = mayhem(card.championId);
          const tier = sample ? haidouHeroTier(sample.win) : null;
          const current = currentChampionId === card.championId;
          return (
            <button
              key={`${card.cellId}-${card.championId}`}
              type="button"
              disabled={busyId !== null}
              onClick={() => void swap(card.championId)}
              title={`点击秒换 ${name}（无视客户端冷却）${tier && sample ? ` · ${tier} · ${sample.win.toFixed(1)}%` : ""}`}
              className={`relative shrink-0 rounded-full p-0.5 transition disabled:opacity-50 ${
                current
                  ? "ring-2 ring-[var(--sg-blue)]"
                  : "ring-1 ring-transparent hover:ring-[var(--sg-blue)]"
              }`}
            >
              <ChampionAvatar champRef={card.championId} name={name} size="sm" />
              {busyId === card.championId ? (
                <span className="absolute inset-0 animate-pulse rounded-full bg-white/45" />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
};
