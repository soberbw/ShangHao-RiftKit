import { useEffect, useState } from "react";
import { Bell, BellRing, Clock, RefreshCw, Users } from "lucide-react";
import { Button, EmptyState, SectionCard, StatusPill } from "@/design-system/components";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import { ChampionAvatar, RankCrestBadge } from "@/components/LoLAssets";
import { getChampionDisplayName } from "@/data/lolAssets";
import {
  formatFriendLiveProgress,
  formatTeammateSynergy,
  matchFriendToTeammate,
} from "@/features/squad/friendLive";
import { desktopBridge, type TeammateRecord } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";

/**
 * 开黑档案。
 *
 * 1. 在线熟人动态（LCU 实时好友）：显示在打模式、已开几分钟、「快结束了」提醒、
 *    「等他打完」蹲车闹钟，并自动关联本地同队历史默契。
 * 2. 同队记录：真实比赛里确认过是己方的玩家（本机 SQLite，按账号隔离）。
 */
export const SquadArchivePage = () => {
  const hostContext = useAppStore((s) => s.hostContext);
  const accountPuuid = useAppStore((s) => s.clientStatus.puuid ?? null);
  const clientPhase = useAppStore((s) => s.clientStatus.phase);
  const friendsLive = useAppStore((s) => s.friendsLive);
  const watchedFriends = useAppStore((s) => s.watchedFriends);
  const toggleWatchFriend = useAppStore((s) => s.toggleWatchFriend);
  const refreshFriendsLive = useAppStore((s) => s.refreshFriendsLive);

  const [rows, setRows] = useState<TeammateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshingLive, setRefreshingLive] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    void desktopBridge
      .listTeammates(accountPuuid)
      .then((list) => {
        if (!disposed) setRows(list);
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [accountPuuid]);

  // 打开开黑档案时刷新一次熟人状态，并随停留更新「已开 X 分」计时
  useEffect(() => {
    if (clientPhase !== "stopped") {
      void refreshFriendsLive();
    }
    const tickTimer = window.setInterval(() => setNowMs(Date.now()), 20_000);
    const liveTimer =
      clientPhase !== "stopped"
        ? window.setInterval(() => {
            if (!document.hidden) void refreshFriendsLive();
          }, 25_000)
        : null;
    return () => {
      window.clearInterval(tickTimer);
      if (liveTimer !== null) window.clearInterval(liveTimer);
    };
  }, [clientPhase, refreshFriendsLive]);

  const handleManualRefresh = () => {
    setRefreshingLive(true);
    setNowMs(Date.now());
    void refreshFriendsLive().finally(() => setRefreshingLive(false));
  };

  const partyLinked = hostContext.connected && hostContext.authorizedCapabilities.roomContext;
  const activeFriends = friendsLive.filter((f) => f.gameStatus !== "outOfGame");
  const watchedCount = Object.keys(watchedFriends).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SectionCard
        title="在线熟人动态"
        description="实时查看正在选人或对局中的客户端好友：显示已开局分钟数、临近结束提示，支持「等他打完」完局提醒并与下方同队档案联动。"
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            {watchedCount > 0 ? (
              <StatusPill tone="blue" dot>
                已设 {watchedCount} 个完局提醒
              </StatusPill>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              disabled={refreshingLive || clientPhase === "stopped"}
              onClick={handleManualRefresh}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingLive ? "animate-spin" : ""}`} />
              刷新熟人
            </Button>
          </div>
        }
      >
        {activeFriends.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-[var(--sg-fill-1)] px-3 py-2 text-[12px] text-[var(--sg-ink-2)]">
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5 shrink-0 text-[var(--sg-ink-2)]" />
              {clientPhase === "stopped"
                ? "客户端未连接；启动国服客户端后，正在对局的好友会显示在这里并支持「等他打完」提醒。"
                : "当前没有正在选人或对局中的好友；好友开打后可点击「等他打完」并在局末自动提醒你喊他上车。"}
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {activeFriends.map((friend) => {
              const progress = formatFriendLiveProgress(friend, nowMs);
              const matchedTeammate = matchFriendToTeammate(friend, rows);
              const synergyText = matchedTeammate ? formatTeammateSynergy(matchedTeammate) : null;
              const isWatched = Boolean(watchedFriends[friend.puuid]);
              const champName = friend.championId ? getChampionDisplayName(friend.championId) : "";

              return (
                <div
                  key={friend.puuid || friend.name}
                  className="flex items-center justify-between gap-3 rounded-[12px] border border-[var(--sg-hairline)] bg-[var(--sg-glass-bg-soft)] px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <ChampionAvatar champRef={friend.championId ?? 0} name={friend.name} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold text-[var(--sg-ink-0)]">
                          {friend.name}
                        </span>
                        {friend.rankLabel ? (
                          friend.rankLabel === "未定级" || friend.rankLabel === "未查询" ? (
                            <StatusPill tone="neutral">{friend.rankLabel}</StatusPill>
                          ) : (
                            <RankCrestBadge tierText={friend.rankLabel} compact />
                          )
                        ) : null}
                        {friend.queueLabel ? (
                          <StatusPill tone="blue">{friend.queueLabel}</StatusPill>
                        ) : null}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--sg-ink-2)]">
                        {champName ? (
                          <span className="font-medium text-[var(--sg-ink-1)]">{champName}</span>
                        ) : null}
                        <span className="inline-flex items-center gap-1 tabular-nums text-[var(--sg-ink-1)]">
                          <Clock className="h-3 w-3 text-[var(--sg-blue)]" />
                          {progress.phaseText}
                        </span>
                        {progress.badgeText ? (
                          <StatusPill tone="success" dot>
                            {progress.badgeText}
                          </StatusPill>
                        ) : null}
                        {synergyText ? (
                          <span className="rounded-full bg-[var(--sg-blue-soft)] px-2 py-0.5 text-[10px] font-medium tabular-nums text-[var(--sg-blue-deep)]">
                            {synergyText}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant={isWatched ? "primary" : "secondary"}
                    disabled={!friend.puuid}
                    onClick={() => toggleWatchFriend(friend)}
                    title={isWatched ? "点击取消完局提醒" : "对方结束这局回到大厅时立刻通知你"}
                  >
                    {isWatched ? (
                      <>
                        <BellRing className="h-3.5 w-3.5" /> 已设提醒
                      </>
                    ) : (
                      <>
                        <Bell className="h-3.5 w-3.5" /> 等他打完
                      </>
                    )}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="同队记录"
        description={
          partyLinked
            ? "仅记录本机已结算的真实同队对局，已连接上号房间并同步语音会话；数据只存本机，不上传推测。"
            : "仅记录本机已结算的真实同队对局，连接上号房间后可联动语音会话；数据只存本机，不从路人推测。"
        }
        headerAction={
          <StatusPill tone={partyLinked ? "success" : "neutral"}>
            {partyLinked ? `上号已连接 · ${hostContext.hostVersion}` : "上号未连接"}
          </StatusPill>
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        {loading ? (
          <p className="py-6 text-center text-[12px] text-[var(--sg-ink-2)]">读取中…</p>
        ) : rows.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
            <EmptyState
              title="还没有同队记录"
              description="进入选人阶段且客户端已连接后会自动记录。"
            />
            <ul className="space-y-1 text-[11px] leading-[18px] text-[var(--sg-ink-2)]">
              <li>· 每场选人只记一次：同一场重复刷新不会重复计数</li>
              <li>· 只记确认在同一队的玩家，敌方不会被写入</li>
              <li>· 数据只存本机 SQLite，按账号隔离</li>
            </ul>
          </div>
        ) : (
          <>
            <div className="grid shrink-0 grid-cols-[22px_minmax(170px,1.35fr)_minmax(90px,0.85fr)_minmax(80px,0.75fr)_minmax(124px,0.9fr)] items-center gap-3 border-b border-[var(--sg-divider)] px-2.5 pb-1.5 pr-4 text-[11px] text-[var(--sg-ink-2)]">
              <span />
              <span>玩家</span>
              <span className="text-center">共同胜率</span>
              <span className="text-center">同队次数</span>
              <span className="text-right">最近同队</span>
            </div>
            <ScrollEdgeFade className="min-h-0 flex-1" innerClassName="sg-scroll pr-2">
              <div className="space-y-1 pt-1">
                {rows.map((row) => {
                  const liveFriend = activeFriends.find((f) => matchFriendToTeammate(f, [row]) !== null);
                  const liveProgress = liveFriend ? formatFriendLiveProgress(liveFriend, nowMs) : null;
                  const decided = row.decided ?? 0;
                  const wins = row.wins ?? 0;
                  const synergyRate =
                    decided > 0 ? `${wins}/${decided} (${Math.round((wins / decided) * 100)}%)` : "—";

                  return (
                    <div
                      key={`${row.puuid ?? row.displayName}-${row.lastSeen}`}
                      className="grid grid-cols-[22px_minmax(170px,1.35fr)_minmax(90px,0.85fr)_minmax(80px,0.75fr)_minmax(124px,0.9fr)] items-center gap-3 rounded-[8px] px-2.5 py-1.5 text-[12px] transition-colors hover:bg-[var(--sg-row-hover)]"
                    >
                      {row.championId ? (
                        <ChampionAvatar champRef={row.championId} size="xs" />
                      ) : (
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--sg-fill-2)] text-[10px] font-semibold text-[var(--sg-ink-2)]">
                          {row.displayName.slice(0, 1)}
                        </span>
                      )}
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-medium text-[var(--sg-ink-0)]">{row.displayName}</span>
                        {liveFriend && liveProgress ? (
                          <StatusPill tone={liveProgress.endingSoon ? "success" : "blue"}>
                            {liveFriend.queueLabel ? `${liveFriend.queueLabel} · ` : ""}
                            {liveProgress.badgeText ?? liveProgress.phaseText}
                          </StatusPill>
                        ) : null}
                      </div>
                      <span className="whitespace-nowrap text-center tabular-nums text-[var(--sg-ink-1)]">
                        {synergyRate}
                      </span>
                      <span className="whitespace-nowrap text-center tabular-nums text-[var(--sg-ink-1)]">
                        {row.encounters} 次
                      </span>
                      <span className="whitespace-nowrap text-right tabular-nums text-[var(--sg-ink-2)]">
                        {row.lastSeen.slice(0, 16).replace("T", " ")}
                      </span>
                    </div>
                  );
                })}
              </div>
            </ScrollEdgeFade>
          </>
        )}
      </SectionCard>
    </div>
  );
};
