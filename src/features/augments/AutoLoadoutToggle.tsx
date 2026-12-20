import { Switch } from "@/design-system/components";
import { isAramHexQueue, isArenaQueue } from "@/data/modeLabels";
import { getActiveAccount, useAppStore } from "@/stores/appStore";

/** 悬浮窗/快捷区共用：滑块开关，与主界面「自动化 → 导入全部装备与符文」双向实时同步 */
export function AutoLoadoutToggle() {
  const enabled = useAppStore((s) => getActiveAccount(s).prophetConfig.autoApplyLoadout);
  const queueId = useAppStore((s) => s.clientStatus.currentQueueId);
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);
  const pushToast = useAppStore((s) => s.pushToast);

  // 海斗 / 斗魂没有符文：开关文案里不再提「符文」，避免误以为还要导入符文页
  const hexMode = isAramHexQueue(queueId) || isArenaQueue(queueId);
  const label = hexMode ? "自动导入配装（海克斯模式无符文）" : "导入全部装备与符文";

  const change = (next: boolean) => {
    updateActiveAccount((a) => ({
      ...a,
      prophetConfig: { ...a.prophetConfig, autoApplyLoadout: next },
    }));
    pushToast({
      tone: next ? "success" : "info",
      title: next ? `已开启${hexMode ? "自动导入配装" : "导入全部装备与符文"}` : `已关闭${hexMode ? "自动导入配装" : "导入全部装备与符文"}`,
      detail: next
        ? hexMode
          ? "选人选中或锁定英雄后自动导入海克斯流派配装（不写符文）"
          : "选人选中或锁定英雄后自动导入全部流派配装与主推符文"
        : undefined,
    });
  };

  return (
    <div className="flex items-center justify-between gap-2 px-1 text-[12px] text-[var(--sg-ink-1)]">
      <span className="min-w-0 truncate font-medium">{label}</span>
      <Switch checked={enabled} onChange={change} ariaLabel={label} />
    </div>
  );
}
