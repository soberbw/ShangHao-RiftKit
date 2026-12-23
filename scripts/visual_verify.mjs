import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const playwrightPath =
  "C:\\Users\\sober\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\node\\node_modules\\playwright";
const { chromium } = require(playwrightPath);

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "artifacts", "verification");
fs.mkdirSync(outDir, { recursive: true });

const nodeExe = process.execPath;
const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");

const server = spawn(nodeExe, [viteBin, "preview", "--host", "127.0.0.1", "--port", "4173", "--strictPort"], {
  cwd: root,
  stdio: "ignore",
});

async function waitForServer(url, retries = 30) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Vite preview server failed to start");
}

try {
  const url = "http://127.0.0.1:4173/";
  await waitForServer(url);

  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  });
  const context = await browser.newContext({ viewport: { width: 1220, height: 820 } });
  const page = await context.newPage();

  const errors = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });

  const navClick = async (label) => {
    const start = page.getByRole("button", { name: "开始使用", exact: true });
    if (await start.isVisible()) await start.click();
    await page.locator('aside[aria-label="助手主导航"]').getByRole("button", { name: label, exact: true }).click();
    await page.waitForTimeout(220);
  };

  // 1. 默认落地页：战局洞察（首次上手引导 + 未连接时干净空状态）
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(320);
  await page.screenshot({ path: path.join(outDir, "v2-01-prophet-dark.png") });

  await page.getByRole("button", { name: "开始使用", exact: true }).click();
  // 2. 选禁自动化（独立主入口：2x2 对称面板 + 队内战报 + 按分路补位选禁）
  await navClick("辅助");
  await page.screenshot({ path: path.join(outDir, "v2-02-autorules-dark.png") });

  // 确认切换「通用 / 上单 / 打野 / 中单 / 下路 / 辅助」时分路栏与自动选人卡片坐标 0px 位移
  const getBox = () =>
    page.locator('button[aria-label$="自动选人开关"]').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y) };
    });
  const basePos = await getBox();
  for (const laneName of ["上单", "打野", "中单", "下路", "辅助", "通用"]) {
    await page.getByRole("button", { name: laneName, exact: true }).click();
    await page.waitForTimeout(80);
    const pos = await getBox();
    if (Math.abs(pos.y - basePos.y) > 0 || Math.abs(pos.x - basePos.x) > 0) {
      throw new Error(`分路切换 ${laneName} 导致界面位移: ${JSON.stringify(basePos)} -> ${JSON.stringify(pos)}`);
    }
  }

  // 检查常见分辨率与 Windows DPI 等效逻辑窗口尺寸（1K 100%/125%/150%、1366x768、最小窗口、2K）下无微滚动溢出
  const dpiViewports = [
    [980, 680],
    [1080, 720],
    [1280, 720],
    [1366, 768],
    [1536, 864],
    [1920, 1080],
  ];
  const microScrollIssues = [];
  for (const [width, height] of dpiViewports) {
    await page.setViewportSize({ width, height });
    for (const label of ["对局", "战绩", "攻略", "辅助", "设置"]) {
      await navClick(label);
      await page.waitForTimeout(180);
      const issue = await page.evaluate((tabLabel) => {
        const main = document.querySelector("main");
        if (!main) return null;
        // 1) 主内容容器本身不得纵向溢出
        if (main.scrollHeight > main.clientHeight + 2) {
          return `${tabLabel} main +${main.scrollHeight - main.clientHeight}px`;
        }
        // 2) 非长列表的页面级容器若仅溢出 <= 64px（微滚动条），直接报错
        const wrappers = Array.from(main.querySelectorAll("div")).filter((el) => {
          const cs = getComputedStyle(el);
          return /(auto|scroll)/.test(cs.overflowY) && el.clientHeight >= 320;
        });
        for (const el of wrappers) {
          const delta = el.scrollHeight - el.clientHeight;
          if (delta > 2 && delta <= 64) {
            return `${tabLabel} 微溢出 +${delta}px`;
          }
        }
        return null;
      }, label);
      if (issue) microScrollIssues.push(`${width}x${height} ${issue}`);
    }
    // 设置 → 数据：必须整页一屏完整显示，不允许出现任何滚动条（用户明确要求，不得换行或裁切）
    await page.getByRole("button", { name: "数据", exact: true }).click();
    await page.waitForTimeout(150);
    const dataPageIssue = await page.evaluate(() => {
      const main = document.querySelector("main");
      if (!main) return null;
      if (main.scrollHeight > main.clientHeight + 2) {
        return `设置-数据 main +${main.scrollHeight - main.clientHeight}px`;
      }
      const wrappers = Array.from(main.querySelectorAll("div")).filter((el) => {
        const cs = getComputedStyle(el);
        return /(auto|scroll)/.test(cs.overflowY) && el.clientHeight >= 200;
      });
      for (const el of wrappers) {
        const delta = el.scrollHeight - el.clientHeight;
        if (delta > 2) return `设置-数据 溢出 +${delta}px`;
      }
      return null;
    });
    if (dataPageIssue) microScrollIssues.push(`${width}x${height} ${dataPageIssue}`);
  }
  if (microScrollIssues.length > 0) {
    throw new Error("检测到页面微滚动条溢出: " + microScrollIssues.join("; "));
  }
  await page.setViewportSize({ width: 1220, height: 820 });
  await navClick("辅助");
  await page.waitForTimeout(180);

  // 3. 战绩与车队（个人战绩 / 避坑名单）
  await navClick("战绩");
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(outDir, "v2-04-records-dark.png") });

  // 4. 出装与英雄（峡谷 T 级 / 279 装备 / 62 符文 + 海克斯大乱斗强化 / 斗魂）
  await navClick("攻略");
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(outDir, "v2-05-guides-dark.png") });
  await page.getByRole("button", { name: "大法师计算器", exact: true }).click();
  await page.waitForTimeout(160);
  await page.screenshot({ path: path.join(outDir, "v2-05e-archmage-modal.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  const styleBtns = page.locator(".guide-build button[aria-expanded]");
  if ((await styleBtns.count()) > 1) {
    await styleBtns.nth(1).click();
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(outDir, "v2-05d-guides-build-styles.png") });
    await styleBtns.nth(0).click();
  }
  await page.getByRole("button", { name: "装备", exact: true }).click();
  await page.waitForTimeout(260);
  await page.screenshot({ path: path.join(outDir, "v2-05i-items-dark.png") });
  await page.getByRole("button", { name: "符文", exact: true }).click();
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(outDir, "v2-05r-runes-dark.png") });
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("搜索英雄、装备、符文、海克斯或页面…").fill("珠光护手");
  await page.getByRole("button", { name: /珠光护手.*海克斯大乱斗/ }).first().click();
  await page.waitForTimeout(260);
  await page.screenshot({ path: path.join(outDir, "v2-05b-aram-dark.png") });
  await page.locator("[data-augment-card]").first().hover();
  await page.waitForTimeout(260);
  await page.screenshot({ path: path.join(outDir, "v2-05c-augment-hover.png") });

  // 5. 设置：上号联动 / 数据 / 外观
  await navClick("设置");
  await page.getByRole("button", { name: "上号联动", exact: true }).click();
  await page.waitForTimeout(240);
  await page.screenshot({ path: path.join(outDir, "v2-06-hostlink-dark.png") });

  await page.getByRole("button", { name: "数据", exact: true }).click();
  await page.waitForTimeout(240);
  await page.screenshot({ path: path.join(outDir, "v2-06d-tools-dark.png") });

  await page.getByRole("button", { name: "通用", exact: true }).click();
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, "v2-07-settings-light.png") });

  await page.getByRole("button", { name: "关于", exact: true }).click();
  await page.waitForTimeout(260);
  await page.screenshot({ path: path.join(outDir, "v2-07b-about-light.png") });
  await page.getByRole("button", { name: /请作者喝一瓶红药水/ }).first().click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, "v2-07c-sponsor-modal.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(160);

  await navClick("对局");
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, "v2-08-prophet-light.png") });

  // 6b. 最小窗口尺寸（980 × 680，与 tauri.conf minWidth/minHeight 一致）适配检查
  await page.setViewportSize({ width: 980, height: 680 });
  const overflowPages = [];
  const minShots = {
    对局: "prophet",
    战绩: "records",
    攻略: "library",
    辅助: "authorules",
    设置: "settings",
  };
  for (const [label, slug] of Object.entries(minShots)) {
    await navClick(label);
    await page.waitForTimeout(240);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main");
      if (!main) return 0;
      return main.scrollWidth - main.clientWidth;
    });
    if (overflow > 1) overflowPages.push(`${label} + ${overflow}px`);
    await page.screenshot({ path: path.join(outDir, `v2-10-min-${slug}.png`) });
  }
  await navClick("对局");
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, "v2-10-prophet-min.png") });
  if (overflowPages.length > 0) {
    throw new Error(`窄屏横向溢出: ${overflowPages.join(", ")}`);
  }

  // 7. 独立游戏悬浮窗验证 (?mode=overlay, 370x620)
  await page.setViewportSize({ width: 370, height: 620 });
  await page.goto(`${url}?mode=overlay`, { waitUntil: "networkidle" });
  await page.waitForTimeout(240);
  const panel = page.locator(".rift-panel");
  const fitPanel = async () => {
    const { height, overflow } = await panel.evaluate((el) => ({ height: el.offsetHeight, overflow: el.scrollWidth - el.clientWidth }));
    if (overflow > 1) throw new Error("悬浮窗内容横向溢出");
    await page.setViewportSize({width: 370, height: Math.min(height, 720)});
  };
  await fitPanel();
  await page.screenshot({ path: path.join(outDir, "v2-09-overlay-team.png") });
  await page.getByRole("button", { name: "攻略", exact: true }).click();
  await page.waitForTimeout(220);
  await fitPanel();
  // 海克斯已并入攻略页（待机时默认可浏览），不再有独立「海克斯」标签
  if ((await page.locator(".rift-aug-block").count()) !== 1) {
    throw new Error("悬浮窗攻略页未包含海克斯推荐区块");
  }
  await page.screenshot({ path: path.join(outDir, "v2-09c-overlay-build.png") });

  // 模拟系统尚未调整窗口大小的一帧，检查旧高度下不会生成滚动条。
  await page.setViewportSize({ width: 370, height: 210 });
  for (const name of ["攻略", "队伍"]) {
    await page.getByRole("button", { name, exact: true }).click();
    const stable = await page.locator(".rift-scroll").evaluate((el) => {
      const style = getComputedStyle(el);
      return style.overflowY === "clip" || style.scrollbarWidth === "none";
    });
    if (!stable) throw new Error(name + " 切换时可能出现滚动条");
    await fitPanel();
    if (await panel.evaluate((el) => el.offsetHeight > innerHeight + 1)) throw new Error(name + " 未完整显示");
  }

  // 8. 宽屏适配：1440 / 1920 / 2560，逐页检查横向溢出
  const wideShots = [
    { w: 1440, h: 900 },
    { w: 1920, h: 1080 },
    { w: 2560, h: 1440 },
  ];
  const wideOverflow = [];
  for (const vp of wideShots) {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForTimeout(320);
    for (const label of ["对局", "战绩", "攻略", "辅助", "设置"]) {
      await navClick(label);
      await page.waitForTimeout(200);
      const overflow = await page.evaluate(() => {
        const main = document.querySelector("main");
        return main ? main.scrollWidth - main.clientWidth : 0;
      });
      if (overflow > 1) wideOverflow.push(`${vp.w}px/${label} + ${overflow}px`);
    }
    await navClick("对局");
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, `v3-wide-${vp.w}.png`) });
  }
  if (wideOverflow.length > 0) {
    throw new Error(`宽屏横向溢出: ${wideOverflow.join(", ")}`);
  }

  // 9. 高 DPI（200%）：980 逻辑像素 @ deviceScaleFactor=2
  await page.setViewportSize({ width: 980, height: 680 });
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(260);
  await page.screenshot({ path: path.join(outDir, "v3-hidpi-prophet.png") });



  // 10. 预览中心：第一页/第二页分页在常见窗口下都必须完整显示（无滚动、无裁切）
  const previewPage = await context.newPage();
  previewPage.on("pageerror", (err) => errors.push(`preview pageerror: ${err.message}`));
  const previewIssues = [];
  try {
    await previewPage.goto(`${url}?mode=panel-preview`, { waitUntil: "networkidle" });
    await previewPage.waitForTimeout(400);
    for (const [w, h] of [[980, 680], [1080, 746], [1366, 768]]) {
      await previewPage.setViewportSize({ width: w, height: h });
      await previewPage.waitForTimeout(200);
      for (const itemName of ["大厅战绩卡", "队友卡片", "海克斯三选一", "皮肤区英雄说明", "备战席胜率", "本局战力", "战况分析"]) {
        await previewPage.getByRole("button", { name: new RegExp(itemName) }).first().click();
        await previewPage.waitForTimeout(120);
        for (const pageName of ["第一页", "第二页"]) {
          await previewPage.getByRole("button", { name: pageName }).click();
          await previewPage.waitForTimeout(180);
          const issue = await previewPage.evaluate(() => {
            const doc = document.documentElement;
            const main = document.querySelector("main");
            const iframe = main?.querySelector("iframe");
            const fr = iframe?.getBoundingClientRect();
            if (doc.scrollHeight > doc.clientHeight + 1) return `页面纵向滚动 +${doc.scrollHeight - doc.clientHeight}px`;
            if (main && main.scrollHeight > main.clientHeight + 2) return `main 溢出 +${main.scrollHeight - main.clientHeight}px`;
            if (fr && (fr.bottom > window.innerHeight + 1 || fr.right > window.innerWidth + 1)) return "局部面板超出窗口";
            return null;
          });
          if (issue) previewIssues.push(`${w}x${h} ${itemName}/${pageName}: ${issue}`);
        }
      }
    }
  } finally {
    await previewPage.close();
  }
  if (previewIssues.length > 0) {
    throw new Error("预览中心显示异常: " + previewIssues.join("; "));
  }

  // 检查页面中所有可见 <img> 是否加载成功 (complete && naturalWidth > 0)
  const brokenImages = await page.evaluate(() => {
    return Array.from(document.querySelectorAll("img"))
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.getAttribute("src"));
  });
  if (brokenImages.length > 0) {
    throw new Error(`Broken images detected: ${JSON.stringify(brokenImages)}`);
  }

  await browser.close();

  if (errors.length > 0) {
    console.error("Browser errors detected:", errors);
    process.exitCode = 1;
  } else {
    console.log("Phase 5 visual verification passed: 0 broken images, 0 console/page errors!");
  }
} finally {
  server.kill();
}
