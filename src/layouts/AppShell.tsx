import React from "react";
import {
  BookOpen,
  Crosshair,
  History,
  Minus,
  PanelLeft,
  Pin,
  Settings,
  Square,
  X,
  Zap,
} from "lucide-react";
import {
  BrandMark,
  cn,
  IconButton,
  resetLiquidSpecular,
  ToastStack,
  trackLiquidSpecular,
} from "@/design-system/components";
import { LiquidGlassDefs } from "@/design-system/LiquidGlassFilter";
import { useScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import { CLIENT_PHASE_LABELS } from "@/features/client/phaseLabels";
import { formatPlayedAt } from "@/lib/format";
import { desktopBridge } from "@/services/bridge";
import { type PrimaryNavId, useAppStore } from "@/stores/appStore";

interface PrimaryNavItem {
  id: PrimaryNavId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PRIMARY_NAV_ITEMS: PrimaryNavItem[] = [
  { id: "prophet", label: "对局", icon: Crosshair },
  { id: "records", label: "战绩", icon: History },
  { id: "autoRules", label: "自动化", icon: Zap },
  { id: "library", label: "攻略", icon: BookOpen },
];

const PHASE_COPY = CLIENT_PHASE_LABELS;

export const AppShell = ({ children }: { children: React.ReactNode }) => {
  const activePrimaryNav = useAppStore((s) => s.activePrimaryNav);
  const clientStatus = useAppStore((s) => s.clientStatus);
  const hostContext = useAppStore((s) => s.hostContext);
  const alwaysOnTop = useAppStore((s) => s.alwaysOnTop);
  const toasts = useAppStore((s) => s.toasts);

  const navigate = useAppStore((s) => s.navigate);
  const setPrimaryAndTab = useAppStore((s) => s.setPrimaryAndTab);
  const setAlwaysOnTop = useAppStore((s) => s.setAlwaysOnTop);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const pushToast = useAppStore((s) => s.pushToast);

  // 主内容区（页面级滚动时）同样在上下边缘做渐隐 + 毛玻璃
  const mainViewportRef = React.useRef<HTMLDivElement>(null);
  const mainRef = React.useRef<HTMLElement>(null);
  useScrollEdgeFade(mainViewportRef, mainRef);

  const phaseMeta = PHASE_COPY[clientStatus.phase] ?? PHASE_COPY.stopped;

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[var(--sg-bg-0)] text-[var(--sg-ink-0)]">
      <LiquidGlassDefs />
      <div className="sg-ambient-mesh" aria-hidden="true" />

      {/* 顶部标题栏：46px 高度，严格拖拽属性与液态玻璃光学层 */}
      <header
        data-tauri-drag-region
        className="drag-region sg-liquid-chrome relative z-30 flex h-[46px] min-h-[46px] max-h-[46px] shrink-0 items-center justify-between gap-3 border-b border-[var(--sg-divider)] px-4"
      >
        <div data-tauri-drag-region className="flex min-w-0 items-center gap-2.5">
          <BrandMark size="sm" />
          <span
            data-tauri-drag-region
            className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--sg-ink-0)]"
            title="ShangHao RiftKit · 你的英雄联盟国服对局工具箱"
          >
            上号 · 峡谷工具箱
          </span>
          {/* 界面构建时间：用来一眼判断当前打开的是不是最新构建 */}
          <span
            data-tauri-drag-region
            className="hidden shrink-0 rounded-full border border-[var(--sg-divider)] bg-[var(--sg-glass-bg-soft)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--sg-ink-2)] sm:inline-block"
            title={`界面构建于 ${__SH_BUILD_TIME__}。若与「设置 → 关于」里的程序文件时间不一致，说明打开的是旧程序。`}
          >
            {formatPlayedAt(__SH_BUILD_TIME__)}
          </span>
        </div>

        <div data-tauri-drag-region="false" className="no-drag flex items-center gap-1.5">
          {/* 极简状态指示点：LCU + 上号车队 + 运行模式 */}
          <button
            type="button"
            data-tauri-drag-region="false"
            onClick={() => setPrimaryAndTab("prophet")}
            title={`LCU 状态：${phaseMeta.label}`}
            className="inline-flex h-[26px] items-center gap-1.5 rounded-full border border-[var(--sg-divider)] bg-[var(--sg-glass-bg-soft)] px-2.5 text-[11px] font-medium text-[var(--sg-ink-1)] transition-colors hover:text-[var(--sg-ink-0)]"
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", phaseMeta.dotClass)} />
            <span>{phaseMeta.label}</span>
          </button>

          <button
            type="button"
            data-tauri-drag-region="false"
            onClick={() => navigate("hostLink")}
            title={hostContext.connected ? `已联接上号：${hostContext.roomName}` : "点击查看或连接上号车队"}
            className={cn(
              "inline-flex h-[26px] items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors",
              hostContext.connected
                ? "border-[var(--sg-success)]/35 bg-[var(--sg-success-soft)] text-[var(--sg-success)]"
                : "border-[var(--sg-divider)] bg-[var(--sg-glass-bg-soft)] text-[var(--sg-ink-2)] hover:text-[var(--sg-ink-0)]",
            )}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                hostContext.connected ? "bg-[var(--sg-success)]" : "bg-[var(--sg-ink-2)]",
              )}
            />
            <span>{hostContext.connected ? "上号已联机" : hostContext.detected ? "上号待配对" : "上号未启动"}</span>
          </button>

          <div
            data-tauri-drag-region="false"
            className="ml-1 flex items-center gap-1 border-l border-[var(--sg-divider)] pl-2"
          >
            <button
              type="button"
              data-tauri-drag-region="false"
              title="开启/隐藏游戏悬浮窗"
              aria-label="悬浮窗"
              onClick={() => {
                void (async () => {
                  const res = await desktopBridge.toggleOverlayWindow();
                  pushToast({ tone: res.ok ? "info" : "warning", title: res.message });
                })();
              }}
              className="inline-flex h-[26px] items-center gap-1 rounded-[8px] border border-[var(--sg-divider)] bg-[var(--sg-glass-bg-soft)] px-2 text-[11px] font-medium text-[var(--sg-ink-1)] transition-colors hover:bg-[var(--sg-fill-2)] hover:text-[var(--sg-ink-0)]"
            >
              <PanelLeft size={13} className="text-[var(--sg-blue)]" />
              <span>悬浮窗</span>
            </button>
            <button
              type="button"
              data-tauri-drag-region="false"
              title={alwaysOnTop ? "取消窗口置顶" : "窗口置顶"}
              aria-label="置顶"
              onClick={() => setAlwaysOnTop(!alwaysOnTop)}
              className={cn(
                "inline-flex h-[26px] items-center gap-1 rounded-[8px] border px-2 text-[11px] font-medium transition-colors",
                alwaysOnTop
                  ? "border-[var(--sg-blue)]/40 bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
                  : "border-[var(--sg-divider)] bg-[var(--sg-glass-bg-soft)] text-[var(--sg-ink-1)] hover:bg-[var(--sg-fill-2)] hover:text-[var(--sg-ink-0)]",
              )}
            >
              <Pin size={13} />
              <span>{alwaysOnTop ? "已置顶" : "置顶"}</span>
            </button>
            <button
              type="button"
              data-tauri-drag-region="false"
              title="打开设置"
              aria-label="设置"
              onClick={() => setPrimaryAndTab("settings", "general")}
              className={cn(
                "inline-flex h-[26px] items-center gap-1 rounded-[8px] border px-2 text-[11px] font-medium transition-colors",
                activePrimaryNav === "settings"
                  ? "border-[var(--sg-blue)]/40 bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
                  : "border-[var(--sg-divider)] bg-[var(--sg-glass-bg-soft)] text-[var(--sg-ink-1)] hover:bg-[var(--sg-fill-2)] hover:text-[var(--sg-ink-0)]",
              )}
            >
              <Settings size={13} />
              <span>设置</span>
            </button>
            <span className="mx-0.5 h-3.5 w-px bg-[var(--sg-divider)]" aria-hidden="true" />
            <IconButton
              size="title"
              data-tauri-drag-region="false"
              aria-label="最小化窗口"
              onClick={() => void desktopBridge.windowControl("minimize")}
            >
              <Minus size={16} />
            </IconButton>
            <IconButton
              size="title"
              data-tauri-drag-region="false"
              aria-label="最大化或还原窗口"
              onClick={() => void desktopBridge.windowControl("toggleMaximize")}
            >
              <Square size={14} />
            </IconButton>
            <IconButton
              size="title"
              data-tauri-drag-region="false"
              aria-label="关闭窗口"
              className="hover:bg-[#ef4444]/15 hover:text-[#ef4444]"
              onClick={() => {
                void desktopBridge.windowControl("close");
                pushToast({
                  tone: "info",
                  title: "已最小化到系统托盘",
                  detail: "右键托盘图标选「彻底退出」可完全关闭。",
                });
              }}
            >
              <X size={16} />
            </IconButton>
          </div>
        </div>
      </header>

      {/* 主体：收敛为 5 个高频主入口 + 底部设置齿轮，零嵌套侧栏 */}
      <div className="relative z-10 flex min-h-0 flex-1 gap-3 p-3">
        <aside
          aria-label="助手主导航"
          className="sg-liquid-chrome sg-liquid-rim relative z-20 flex w-[132px] shrink-0 flex-col justify-between rounded-[16px] border p-2"
        >
          <div className="space-y-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activePrimaryNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onPointerMove={active ? trackLiquidSpecular : undefined}
                  onPointerLeave={active ? resetLiquidSpecular : undefined}
                  onClick={() => setPrimaryAndTab(item.id)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-[11px] px-3 py-2 text-[13px] font-medium transition-[background,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40",
                    active
                      ? "sg-liquid-pill-active font-semibold text-[var(--sg-blue-deep)]"
                      : "text-[var(--sg-ink-1)] hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)]",
                  )}
                >
                  <Icon className="relative z-10 h-4 w-4 shrink-0" />
                  <span className="relative z-10 truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="border-t border-[var(--sg-divider)] pt-2">
            <button
              type="button"
              aria-current={activePrimaryNav === "settings" ? "page" : undefined}
              onPointerMove={activePrimaryNav === "settings" ? trackLiquidSpecular : undefined}
              onPointerLeave={activePrimaryNav === "settings" ? resetLiquidSpecular : undefined}
              onClick={() => setPrimaryAndTab("settings")}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-[11px] px-3 py-2 text-[13px] font-medium transition-[background,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sg-blue)]/40",
                activePrimaryNav === "settings"
                  ? "sg-liquid-pill-active font-semibold text-[var(--sg-blue-deep)]"
                  : "text-[var(--sg-ink-1)] hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)]",
              )}
            >
              <Settings className="relative z-10 h-4 w-4 shrink-0" />
              <span className="relative z-10 truncate">设置</span>
            </button>
          </div>
        </aside>

        <div ref={mainViewportRef} className="sg-edge-viewport min-w-0 flex-1">
          <main ref={mainRef} className="sg-edge-list sg-scroll pr-0.5">
            <div key={activePrimaryNav} className="sg-page-in mx-auto flex h-full max-w-[1180px] flex-col gap-2.5 pb-1">
              {children}
            </div>
          </main>
        </div>
      </div>

      <ToastStack items={toasts} onDismiss={dismissToast} />
    </div>
  );
};
