import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Hand, Zap } from "lucide-react";
import { Button } from "@/design-system/components";
import { loadConfig, saveConfig } from "@/services/configStore";
import { useAppStore } from "@/stores/appStore";

const ONBOARDING_KEY = "onboarding";

/** 已经替你开好的：只读或不需要你做选择 */
const READY = ["自动接受对局", "查询队友段位", "战报播报"];
/** 需要你先配英雄才会生效的 */
const MANUAL = ["自动选人", "自动禁用", "大乱斗秒抢"];

/**
 * 首次启动引导。
 *
 * 只说三件事：哪些已经开好、哪些要你自己开、去哪改。
 * 长句、免责声明、功能解释一律不放在这里——用户打开软件不是为了读文档。
 */
export const FirstRunGuide = () => {
  const [open, setOpen] = useState(false);
  const setPrimaryAndTab = useAppStore((s) => s.setPrimaryAndTab);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const saved = await loadConfig<{ completedAt?: string }>(ONBOARDING_KEY);
      if (alive && !saved?.completedAt) setOpen(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const finish = (gotoAutomation: boolean) => {
    setOpen(false);
    void saveConfig(ONBOARDING_KEY, { completedAt: new Date().toISOString() });
    if (gotoAutomation) setPrimaryAndTab("autoRules");
  };

  if (!open) return null;

  return createPortal(
    <div className="sg-modal-backdrop fixed inset-0 z-[220] flex items-center justify-center p-6">
      <div className="w-full max-w-[440px] rounded-[16px] border border-[var(--sg-hairline)] bg-[var(--sg-content-surface)] p-5 shadow-[var(--sg-content-shadow)]">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-[var(--sg-blue)]" />
          <h2 className="text-[15px] font-semibold text-[var(--sg-ink-0)]">自动化已经配好了</h2>
        </div>

        <div className="mt-3 space-y-2.5 text-[12px]">
          <div>
            <div className="flex items-center gap-1 text-[11px] text-[var(--sg-ink-2)]">
              <Check className="h-3 w-3 text-[var(--sg-success)]" /> 现在就能用
            </div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {READY.map((item) => (
                <span
                  key={item}
                  className="rounded-full bg-[var(--sg-success-soft)] px-2 py-0.5 text-[11px] text-[var(--sg-success)]"
                >
                  {item}
                </span>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center gap-1 text-[11px] text-[var(--sg-ink-2)]">
              <Hand className="h-3 w-3 text-[var(--sg-warning)]" /> 要你自己开
            </div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {MANUAL.map((item) => (
                <span
                  key={item}
                  className="rounded-full bg-[var(--sg-fill-1)] px-2 py-0.5 text-[11px] text-[var(--sg-ink-1)]"
                >
                  {item}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => finish(false)}>
            开始使用
          </Button>
          <Button size="sm" variant="primary" onClick={() => finish(true)}>
            去设置
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
