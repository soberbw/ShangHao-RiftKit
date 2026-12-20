import React from "react";
import ReactDOM from "react-dom/client";
import "@/design-system/tokens.css";
import { setGameDataSeed } from "@/data/gameDataPackage";
import { loadGameDataPackage } from "@/services/loadData";
import { comparePatch } from "@/features/gamedata/patchStatus";

const modeParam =
  typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("mode")
    : null;
const isOverlayMode = modeParam === "overlay";
const isToastMode = modeParam === "toast";
const isOverlayToastMode = modeParam === "overlay-toast";
const query = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
const panelDemo = query.get("demo") === "1";

// 游戏内浮层窗口只做展示：一律吞掉右键菜单（WebView 默认菜单/长按菜单），
// 避免对局中按住 Tab 或在浮层上误点右键时弹出系统菜单挡住游戏。
const SHELL_MODES = new Set([
  "overlay",
  "toast",
  "overlay-toast",
  "augment-overlay",
  "tactics-overlay",
  "build-overlay",
  "spell-alert",
  "spell-dock",
]);
if (modeParam && SHELL_MODES.has(modeParam)) {
  window.addEventListener(
    "contextmenu",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}

/** 移除 index.html 里的启动占位；失败时用它显示错误，避免用户只看到一片纯白 */
function clearBootSplash(errorText?: string) {
  const splash = document.getElementById("boot-splash");
  if (!splash) return;
  if (errorText) {
    splash.textContent = errorText;
    splash.classList.add("is-error");
    return;
  }
  splash.remove();
}

// 悬浮窗需要透明窗口 + CSS 圆角，主界面保留不透明底色
if (isOverlayMode) {
  document.documentElement.setAttribute("data-shell", "overlay");
} else if (isToastMode) {
  document.documentElement.setAttribute("data-shell", "toast");
} else if (isOverlayToastMode) {
  document.documentElement.setAttribute("data-shell", "overlay-toast");
} else if (modeParam === "augment-overlay") {
  // 识别宿主默认隐藏，仅在查看选人战绩详情时显示
  document.documentElement.setAttribute("data-shell", "augment-overlay");
} else if (modeParam === "tactics-overlay") {
  document.documentElement.setAttribute("data-shell", "tactics-overlay");
} else if (modeParam === "build-overlay") {
  document.documentElement.setAttribute("data-shell", "build-overlay");
} else if (modeParam === "spell-alert") {
  document.documentElement.setAttribute("data-shell", "spell-alert");
} else if (modeParam === "spell-dock") {
  document.documentElement.setAttribute("data-shell", "spell-dock");
}

// 仅开发环境：?demoLobby=1 注入一局假数据（主界面与悬浮窗共用）
if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("demoLobby")) {
  const { seedDemoLobby } = await import("@/dev/demoLobby");
  seedDemoLobby();
}

/**
 * 启动顺序很关键：
 * 1. 先读外部数据包并播种（没有包则为 null，使用内置数据）
 * 2. 再**动态** import 页面模块 —— 这样 knowledgeBase 等模块求值时数据已生效，
 *    模块级派生索引（id→meta、名称→id）天然正确，运行时不需要重建任何缓存。
 */
async function bootstrap() {
  // 轻量浮窗（右下角提醒 / 悬浮窗通知 / 预览中心）不依赖外部资料包：
  // 跳过 IPC 直读数据包，窗口事件到达后可以立刻渲染。
  const needsDataPackage =
    !isToastMode &&
    !isOverlayToastMode &&
    modeParam !== "panel-preview" &&
    modeParam !== "shortcuts-demo";
  if (needsDataPackage) {
    try {
      // 资料包只是增强项：读不到就用内置数据。这里加超时，
      // 避免 IPC 异常时永远停在启动占位（以前表现为整窗纯白）。
      const pkg = await Promise.race([
        loadGameDataPackage(),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 800)),
      ]);
      if (pkg) {
        const manifest = pkg.manifest as Record<string, unknown>;
        if (comparePatch("16.24", String(manifest.patch)) === "behind") throw new Error("忽略较旧的外部资料包");
        setGameDataSeed({
          version: typeof manifest.version === "string" ? manifest.version : undefined,
          patch: typeof manifest.patch === "string" ? manifest.patch : undefined,
          source: typeof manifest.source === "string" ? manifest.source : undefined,
          generatedAt:
            typeof manifest.generatedAt === "string" ? manifest.generatedAt : undefined,
          champions: pkg.datasets.champions as unknown[] | undefined,
          items: pkg.datasets.items as unknown[] | undefined,
          runes: pkg.datasets.runes as unknown[] | undefined,
          augments: pkg.datasets.augments as unknown[] | undefined,
          skins: pkg.datasets.skins,
        });
      }
    } catch {
      // 数据包读取失败不阻塞启动：内置数据永远可用
    }
  }

  // 右下角桌面状态提醒浮窗：极轻量单窗，独立渲染
  if (isToastMode) {
    const { ToastNoticeWindow } = await import("@/pages/ToastNoticeWindow");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(<ToastNoticeWindow />);
    return;
  }

  // 悬浮窗通知：贴在「战局洞察」悬浮窗正下方的独立小窗（主悬浮窗不随通知改尺寸）
  if (isOverlayToastMode) {
    const { OverlayToastWindow } = await import("@/pages/OverlayToastWindow");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(<OverlayToastWindow />);
    return;
  }

  // 界面预览中心：真实组件 + 示例数据，不需要进游戏
  if (modeParam === "panel-preview") {
    const { PanelPreviewPage } = await import("@/pages/PanelPreviewPage");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(<PanelPreviewPage />);
    return;
  }
  // 预览中心里的快捷键提示条（独立小窗，避免加载整个主界面）
  if (modeParam === "shortcuts-demo") {
    const { HudHotkeyStrip } = await import("@/features/hud/HotkeyControls");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <div className="p-2"><HudHotkeyStrip demo /></div>,
    );
    return;
  }

  // 局内出装跟随浮窗（默认隐藏，回城/阵亡/打开商店自动弹出，F8 可手动开关）
  if (modeParam === "build-overlay") {
    const { BuildFollowOverlay } = await import("@/pages/BuildFollowOverlay");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(<BuildFollowOverlay demo={panelDemo} />);
    return;
  }

  // 敌方召唤师技能计时侧栏（直接浮现 / 跟随 Tab 两种模式）
  if (modeParam === "spell-dock") {
    const { SpellTimerDock } = await import("@/pages/SpellTimerDock");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(<SpellTimerDock demo={panelDemo} />);
    return;
  }

  // 敌方召唤师技能「快好了」单行提醒（剩 5 秒时由后端弹出约 2.6 秒）
  if (modeParam === "spell-alert") {
    const { SpellAlertWindow } = await import("@/pages/SpellAlertWindow");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(<SpellAlertWindow />);
    return;
  }

  // 局内按住 Tab：名字线注释 + 下方战况分析长框（同一按键同屏显示）
  if (modeParam === "tactics-overlay") {
    const { TacticsOverlay } = await import("@/pages/TacticsOverlay");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <TacticsOverlay demo={panelDemo} />,
    );
    return;
  }

  // 自动识别在后台运行，只有主动查看战绩才显示 WebView
  if (new URLSearchParams(window.location.search).get("mode") === "augment-overlay") {
    const { AugmentOverlay } = await import("@/features/augments/GameHud");
    clearBootSplash();
    ReactDOM.createRoot(document.getElementById("root")!).render(<AugmentOverlay />);
    return;
  }

  // 设计系统检查页：仅开发环境 + ?ds=1，正式构建里这段不会命中
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("ds")) {
    const { DesignSystemPage } = await import("@/pages/DesignSystemPage");
    clearBootSplash();
  ReactDOM.createRoot(document.getElementById("root")!).render(<DesignSystemPage />);
    return;
  }

  // 每个窗口只加载自己需要的入口：主界面不再顺带加载悬浮窗，悬浮窗也不加载主界面与设置/攻略页
  const OverlayWindow = isOverlayMode
    ? (await import("@/pages/OverlayWindow")).OverlayWindow
    : null;
  const App = isOverlayMode ? null : (await import("./App")).App;

  if (import.meta.env.DEV) {
    // 仅开发环境：暴露 store 供自动化验收读真实状态
    const m = await import("@/stores/appStore");
    (window as unknown as { __APP_STORE__: unknown }).__APP_STORE__ = m.useAppStore;
  }

  clearBootSplash();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>{OverlayWindow ? <OverlayWindow /> : App ? <App /> : null}</React.StrictMode>,
  );
  // 首屏真正画出来后再告知后端：主窗口等这一帧才显示（避免先弹白窗/启动占位），同时清掉 WebView 自愈探针
  const raf =
    typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16);
  raf(() =>
    raf(() => {
      void import("@/services/bridge").then(({ desktopBridge }) => desktopBridge.markWebviewReady());
    }),
  );
}

bootstrap().catch((err: unknown) => {
  // 启动链断掉时给出可读信息，而不是留一片白
  const msg = err instanceof Error ? err.message : String(err);
  clearBootSplash(`界面启动失败：${msg}`);
  console.error("[bootstrap]", err);
});
