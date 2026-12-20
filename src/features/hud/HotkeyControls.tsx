import { useEffect, useState, type ReactNode } from "react";
import { Eye, Keyboard, Settings2 } from "lucide-react";
import { Button, SectionCard, SegmentedControl, Switch } from "@/design-system/components";
import { useAppStore } from "@/stores/appStore";
import {
  DEFAULT_HUD_HOTKEYS,
  HOTKEY_FIELD,
  HUD_HOTKEY_ACTIONS,
  hotkeyLabel,
  keyEventToVk,
  type HudHotkeyAction,
} from "@/features/hud/hotkeys";

const Keycap = ({ children, faint }: { children: ReactNode; faint?: boolean }) => (
  <kbd
    className={
      faint
        ? "inline-flex h-[22px] min-w-[26px] items-center justify-center rounded-[6px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] px-1.5 text-[11px] font-semibold text-[var(--sg-ink-2)]"
        : "inline-flex h-[22px] min-w-[26px] items-center justify-center rounded-[6px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-strong)] px-1.5 text-[11px] font-semibold text-[var(--sg-ink-0)]"
    }
  >
    {children}
  </kbd>
);

/** 界面级固定快捷键：不随局内开关变化，统一展示在这里免得用户不知道 */
const APP_SHORTCUTS: ReadonlyArray<{ keys: string[]; label: string }> = [
  { keys: ["Ctrl", "K"], label: "全局搜索" },
  { keys: ["↑", "↓", "Enter"], label: "搜索与列表选择" },
  { keys: ["Esc"], label: "关闭弹窗 / 收起局内面板" },
];

/** 主界面常驻提示：让玩家一眼看到局内有哪些快捷键，点设置直达修改页 */
export const HudHotkeyStrip = ({ demo = false }: { demo?: boolean } = {}) => {
  const stored = useAppStore((s) => s.hudHotkeys);
  const navigate = useAppStore((s) => s.navigate);
  const hudHotkeys = demo ? DEFAULT_HUD_HOTKEYS : stored;
  const scoreboard = hotkeyLabel(hudHotkeys.scoreboardVk);
  const build = hotkeyLabel(hudHotkeys.buildVk);
  const spellTimer = hotkeyLabel(hudHotkeys.spellTimerVk);

  const divider = <span aria-hidden className="hidden h-3.5 w-px shrink-0 bg-[var(--sg-divider)] sm:block" />;

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-[12px] bg-[var(--sg-glass-bg-soft)] px-4 py-3">
      <div className="flex items-center gap-2 text-[11px] font-medium text-[var(--sg-ink-1)]">
        <Keyboard className="h-3.5 w-3.5 shrink-0 text-[var(--sg-blue)]" />
        局内快捷键
        {!hudHotkeys.enabled ? <span className="text-[var(--sg-warning)]">已关闭</span> : null}
      </div>
      {divider}
      <div className="flex items-center gap-2 text-[11px] text-[var(--sg-ink-2)]">
        <Keycap faint={!hudHotkeys.enabled}>{scoreboard}</Keycap>
        <span>本局战力 + 战况分析</span>
      </div>
      {divider}
      <div className="flex items-center gap-2 text-[11px] text-[var(--sg-ink-2)]">
        <Keycap faint={!hudHotkeys.enabled}>{build}</Keycap>
        <span>出装跟随</span>
      </div>
      {divider}
      <div className="flex items-center gap-2 text-[11px] text-[var(--sg-ink-2)]">
        <Keycap faint={!hudHotkeys.enabled}>
          {hudHotkeys.spellTimerMode === "tab" ? "Tab" : spellTimer}
        </Keycap>
        <span>敌方技能计时{hudHotkeys.spellTimerMode === "tab" ? "（跟随 Tab）" : ""}</span>
      </div>
      <div className="ml-auto flex items-center gap-1">
        <button
          type="button"
          title="设置局内快捷键"
          onClick={() => { if (!demo) navigate("settings"); }}
          className="inline-flex items-center gap-1.5 rounded-[8px] px-2 py-1 text-[11px] text-[var(--sg-blue-deep)] transition hover:bg-[var(--sg-row-hover)]"
        >
          <Settings2 className="h-3.5 w-3.5" />
          设置
        </button>
      </div>
    </div>
  );
};

/** 设置页：总开关 + 技能计时显示方式 + 三个可改键位（局内战力/战况、出装跟随、技能计时开关）+ 界面快捷键一览。捕获浏览器 keydown，只保存 VK。 */
export const HudHotkeySettings = () => {
  const hudHotkeys = useAppStore((s) => s.hudHotkeys);
  const setHudHotkeys = useAppStore((s) => s.setHudHotkeys);
  const pushToast = useAppStore((s) => s.pushToast);
  const [capturing, setCapturing] = useState<HudHotkeyAction | null>(null);

  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") {
        setCapturing(null);
        return;
      }
      const vk = keyEventToVk(event);
      if (vk === null) return;
      const occupied = HUD_HOTKEY_ACTIONS.find((action) => {
        if (action.id === capturing) return false;
        const other = hudHotkeys[HOTKEY_FIELD[action.id]];
        return (action.id === "scoreboard" ? other || 0x09 : other) === vk;
      });
      if (occupied) {
        pushToast({
          tone: "warning",
          title: `这个键已经被「${occupied.label}」占用`,
          detail: "换一个键，或先取消原来的绑定。",
        });
        return;
      }
      setHudHotkeys({ ...hudHotkeys, [HOTKEY_FIELD[capturing]]: vk });
      setCapturing(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [capturing, hudHotkeys, pushToast, setHudHotkeys]);

  return (
    <SectionCard
      title="快捷键"
      description="局内快捷键只读取按键状态，不模拟按键、不改游戏设置；点击键位即可重新绑定。"
      headerAction={
        <div className="flex items-center gap-2 pt-0.5 text-[11px] text-[var(--sg-ink-2)]">
          <span>{hudHotkeys.enabled ? "局内快捷键已启用" : "局内快捷键已关闭"}</span>
          <Switch
            checked={hudHotkeys.enabled}
            onChange={(enabled) => {
              if (!enabled) setCapturing(null);
              setHudHotkeys({ ...hudHotkeys, enabled });
            }}
            ariaLabel="开关局内快捷键"
          />
        </div>
      }
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[10px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] px-3 py-2.5">
        <div className="min-w-0">
          <div className="text-[12px] font-semibold text-[var(--sg-ink-0)]">敌方技能计时怎么显示</div>
          <p className="mt-0.5 text-[11px] leading-[16px] text-[var(--sg-ink-2)]">
            {hudHotkeys.spellTimerMode === "tab"
              ? "按住 Tab 时和本局战力一起出现在右侧（小地图上方），松开 Tab 一起收起。"
              : `进游戏后直接浮在右侧（小地图上方），点技能图标记冷却；按 ${hotkeyLabel(hudHotkeys.spellTimerVk)} 收起 / 再按展开，按键会写在计时栏顶部。`}
          </p>
        </div>
        <SegmentedControl
          value={hudHotkeys.spellTimerMode}
          onChange={(spellTimerMode) => {
            if (!hudHotkeys.enabled) return;
            setHudHotkeys({ ...hudHotkeys, spellTimerMode });
          }}
          options={[
            { value: "direct", label: "直接浮现" },
            { value: "tab", label: "跟随 TAB" },
          ]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {HUD_HOTKEY_ACTIONS.map((action) => {
          const vk = hudHotkeys[HOTKEY_FIELD[action.id]];
          const active = capturing === action.id;
          return (
            <button
              key={action.id}
              type="button"
              disabled={!hudHotkeys.enabled}
              title={action.description}
              aria-label={`修改${action.label}快捷键`}
              onClick={() => setCapturing(active ? null : action.id)}
              className={
                active
                  ? "inline-flex h-9 items-center gap-2 rounded-[10px] border border-[var(--sg-blue)] bg-[var(--sg-blue)]/10 px-3 text-[12px] font-medium text-[var(--sg-blue-deep)]"
                  : "inline-flex h-9 items-center gap-2 rounded-[10px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] px-3 text-[12px] font-medium text-[var(--sg-ink-0)] transition hover:border-[var(--sg-blue)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-[var(--sg-glass-stroke)]"
              }
            >
              <span>{action.label}</span>
              <span className="flex items-center gap-1">
                {active ? (
                  <span className="text-[11px] font-medium text-[var(--sg-blue-deep)]">请按任意键…</span>
                ) : (
                  <Keycap faint={!hudHotkeys.enabled}>{hotkeyLabel(vk)}</Keycap>
                )}
              </span>
            </button>
          );
        })}
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            title="验收用：不用开局查看所有游戏叠加界面"
            onClick={() => { window.location.href = `${window.location.pathname}?mode=panel-preview`; }}
          >
            <Eye className="h-3.5 w-3.5" /> 界面预览
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setCapturing(null);
              setHudHotkeys({ ...DEFAULT_HUD_HOTKEYS });
              pushToast({ tone: "info", title: "快捷键已恢复默认" });
            }}
          >
            恢复默认
          </Button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-[var(--sg-divider)] pt-3 text-[11px] text-[var(--sg-ink-2)]">
        <span className="flex items-center gap-1.5 font-medium text-[var(--sg-ink-1)]">
          <Keyboard className="h-3.5 w-3.5 text-[var(--sg-blue)]" />
          界面快捷键
        </span>
        {APP_SHORTCUTS.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1">
              {item.keys.map((key, index) => (
                <span key={key} className="inline-flex items-center gap-1">
                  {index > 0 ? <span className="text-[var(--sg-ink-2)]">+</span> : null}
                  <Keycap>{key}</Keycap>
                </span>
              ))}
            </span>
            <span>{item.label}</span>
          </span>
        ))}
      </div>
    </SectionCard>
  );
};
