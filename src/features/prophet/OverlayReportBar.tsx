import { ChevronDown } from "lucide-react";
import { Switch } from "@/design-system/components";
import {
  LOBBY_REPORT_PRESETS,
  resolveEffectiveReportFormat,
  type LobbyReportPresetId,
} from "@/features/prophet/chatReportFormatter";
import { getActiveAccount, useAppStore } from "@/stores/appStore";

/**
 * 悬浮窗「队伍」页底部的队内战报控制条：
 * - 左侧文案「自动发送战报」+ 右侧开关（默认开启，进入选人后自动把队内战报发到选人聊天室，每局一次）；
 * - 开关左边是下拉框，可选「极简单行」「五字概括」「胜负圈圈」，对应主界面「自动化 → 队内战报」的预设。
 * 直接读写账号的 prophetConfig，与主界面设置双向实时同步。
 */
export function OverlayReportBar() {
  const cfg = useAppStore((s) => getActiveAccount(s).prophetConfig);
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);
  const pushToast = useAppStore((s) => s.pushToast);
  const preset = resolveEffectiveReportFormat(cfg.lobbyReportFormat).preset;

  const toggleAutoSend = (next: boolean) => {
    updateActiveAccount((a) => ({
      ...a,
      prophetConfig: {
        ...a.prophetConfig,
        autoSendLobbyMsg: next,
        // 自动战报需要队友段位数据，开启播报时顺手打开查询（与主界面设置一致）
        ...(next ? { rankLookupEnabled: true } : {}),
      },
    }));
    pushToast({
      tone: next ? "success" : "info",
      title: next ? "已开启自动发送战报" : "已关闭自动发送战报",
      detail: next ? "进入选人后自动把队内战报发到选人聊天室（每局一次）" : undefined,
    });
  };

  const chooseFormat = (id: LobbyReportPresetId) => {
    const found = LOBBY_REPORT_PRESETS.find((p) => p.id === id);
    if (!found) return;
    updateActiveAccount((a) => ({
      ...a,
      prophetConfig: {
        ...a.prophetConfig,
        lobbyReportFormat: resolveEffectiveReportFormat({ preset: id, ...found.config }),
      },
    }));
  };

  return (
    <div className="flex items-center justify-between gap-2 px-1 text-[12px] text-[var(--sg-ink-1)]">
      <span
        className="min-w-0 truncate font-medium"
        title="进入英雄选择后，自动把上面这份队内战报发到选人聊天室（每局一次）；连接上号后同一频道同一局只会由一个人发送，不会重复刷屏"
      >
        自动发送战报
      </span>
      <div className="flex shrink-0 items-center gap-2">
        <label className="relative inline-flex items-center">
          <select
            aria-label="战报格式"
            value={preset}
            onChange={(e) => {
              const next = e.target.value;
              if (LOBBY_REPORT_PRESETS.some((p) => p.id === next)) chooseFormat(next as LobbyReportPresetId);
            }}
            className="h-7 w-[100px] cursor-pointer appearance-none rounded-[8px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] pl-2 pr-6 text-[11px] font-medium text-[var(--sg-ink-0)] outline-none transition-colors hover:border-[var(--sg-blue)]/45 focus:border-[var(--sg-blue)]"
          >
            {LOBBY_REPORT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-1.5 h-3 w-3 text-[var(--sg-ink-2)]" />
        </label>
        <Switch checked={cfg.autoSendLobbyMsg} onChange={toggleAutoSend} ariaLabel="自动发送战报" />
      </div>
    </div>
  );
}
