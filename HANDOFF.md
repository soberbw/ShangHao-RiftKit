# 交接文档 · 上号 · 峡谷工具箱（ShangHao RiftKit）

> 写给接手的人 / AI：只讲「现在是什么状态、哪些已验证、下一步做什么、哪些不能碰」。
> 最后更新：2026-12-18 01:12 · 基线 v0.8.14（`fded294`）· 当前开发 v0.8.15

## 1. 项目与运行

英雄联盟国服辅助工具箱。Tauri 2 + React 18 + TypeScript + Rust + SQLite。

- 仓库：`https://github.com/soberbw-hash/ShangHao-RiftKit`，分支 `main`。
- 构建产物：`src-tauri/target/release/shanghao-lol.exe`（`scripts/rebuild-release.ps1`）。
- **桌面快捷方式实际指向** `%LOCALAPPDATA%\Programs\ShangHao-RiftKit\ShangHao-RiftKit.exe`，
  **不是**构建产物。重建后先关掉运行中的 `ShangHao-RiftKit` 进程，再把 `shanghao-lol.exe` 复制成该路径下的
  `ShangHao-RiftKit.exe`，并同步复制 `riftkit-updater.exe`；否则双击快捷方式拿到的还是旧版。
- 数据与日志：`%LOCALAPPDATA%\ShangHao-LoL\`（`logs/auto-broadcast.log`、`logs/auto-pick.log`、`logs/host-pipe.log`、`logs/hud.log`）。

```bash
npm.cmd run verify        # typecheck + lint + test + build（改动后必须全绿）
npm.cmd run verify:visual # 视觉截图校验
cargo test --manifest-path src-tauri/Cargo.toml
```

发版不要等 GitHub Actions：本机 `scripts/publish-release.ps1` 打包签名后 `gh release create`。

## 2. 硬红线（AGENTS.md + 用户约定）

1. 不读写外部目录 `C:\Users\sober\sh3424-release`；不泄露 `.keys/update-signing-key.pem`、`host_pairing_token.txt`。
2. 不改软件名称（用户明确「名字你就先别动」）；不多建程序副本 / 快捷方式。
3. `DEFAULT_ACCOUNT_CONFIG.prophetConfig.autoApplyLoadout` 必须保持 `false`（`tests/contracts.test.ts` 守门）。
4. 不做内存读取 / DLL 注入 / 模拟键鼠；自动化只走 LCU 官方接口与公开的 `127.0.0.1:2999`。
5. 波浪键 `~` 与 WeGame 冲突，**禁用**；局内按住计分板键（默认 `Tab`）同时显示名字线注释与下方战况分析长框。
6. 未亲眼证实的效果不写进文档、不虚报验证等级。

## 3. 已完成（不要重做）

- 战局洞察 5v5 段位整列对齐（`PlayerScoutCard.tsx` 固定列宽）。
- 商店出门装永远置顶 + 海斗独立出门装体系（`shop.ts` / `SeaLab` / `SeaStarterPicker.tsx`，`seaStarterMode` 四模式）。
- v0.8.15 已修：
  - 选人 3 选 1 卡片下方徽章过宽（`hudBadge.ts` `CARD_BADGE_RATIO = 0.82`，补多分辨率单测）。
  - 选人战绩条右侧统一为 `KDA X.X`，仅本英雄样本 ≥3 场才换成 `本 N 场 X%`（`hudText.ts` 纯函数 + 单测）。
  - 备战席胜率徽章、选人队友红绿点（最近 5 场胜负）。
  - 队内战报默认改为「极简单行」；旧默认 detail 且未自定义过字段的账号一次性迁移。
  - 海克斯三选一：徽章收窄；英雄样本缺失时回退全英雄均值并标口径；三张卡都保留评级标识。
  - ApexLoL 学习成果落地：联动标签（样本 ≥200 且高于英雄自身胜率 2 点）、最多 3 件推荐装备、评级相对该英雄自身。

## 4. 待开发任务（按推荐顺序）

### 已实现、待实机确认（v0.8.15 本轮完成）

1. **备战席胜率徽章**：`hudBadge.ts::benchBox`（10 格、y≈0.148H、h≤0.018H，1080p~4K 单测不重叠/不压倒计时）；
   `GameHud.tsx` 选人期轮询 `getDraftSnapshot()` 取 bench，海斗/大乱斗（queue 2400/450）显示 `mayhem` 胜率药丸；
   `hud.rs::Frame::accepts("team")` 允许 1..15 个标签，新增顶部安全带校验（y+h ≤ 0.18H、w ≤ W/10）。
   **待实机校准**：`benchBox` 的横向范围 `.16~.84`、y `.148` 是估算，进一局大乱斗看是否对准「可用」头像下沿。
2. **局内 Tab（2026-12-19 改版，待实机确认）**：
   - **按住 Tab = 不弹窗口**：在官方计分板每行外侧对齐写一行原生文字注释（档位 / 胜率 / 近 5 场 / 阵亡倒计时 / 敌方大腿「重点盯防」）。
     渲染走 `augment-overlay` 常驻页 → `present_hud(kind="tab")` 原生分层文字；`tabNotes.ts` 负责几何与画字，
     几何按 4K 实机截图校准（计分板居中、宽 1.07H、行高 0.058H、首行中心 0.323H、底 0.645H；`tests/tabNotes.test.ts`）。
     Rust 热键任务推 `riftkit://tab-state {held, detail, scale, mirrored}` 给 `augment-overlay`。
   - **按住 Tab = 名字线注释 + 下方同宽长框**：`hud.rs::place_tactics` 把 `tactics-overlay` 放到计分板底边（y=0.645H-2）、宽 1.07H、高 0.255H。
     `TacticsOverlay.tsx` 改为三栏紧凑横向布局（现在怎么打 / 针对出装 / 五路对位）。
   - **白屏/漏事件修复**：`tactics-overlay`、`build-overlay`、`augment-overlay` 壳背景与窗口底色改深色（`--hud-base`/`#061620`），
     boot splash 同步深色；`TacticsOverlay` 用 `tactics_state` 命令每 120ms 轮询可见性并在可见时直接拉 `liveGameData`，
     不再只依赖事件。
   - 按键：管理员权限游戏会触发 UIPI，普通权限 `GetAsyncKeyState` 读不到；用 `WH_KEYBOARD_LL` 钩子只读按键状态。
     `logs/hud.log` 记录钩子、按键、面板开关。
   - **待实机校准**：Tab 行注释的横向/纵向位置（尤其 16:10 / 非 4K 分辨率）与长按/松开节奏。
3. **出装跟随浮窗**：`build-overlay` + `followBuild.ts`，F8 切换；按玩家游戏内 `evtOpenShop` 键自动弹出，Esc 收起；
   根据已购装备匹配路线，显示下一件/缺口金币/已拿海克斯建议。`tests/followBuild.test.ts` 覆盖。
3.5 **界面预览中心（不用进游戏验收）**：`?mode=panel-preview`，入口在「设置 → 通用 → 局内快捷键」卡片底部的「界面预览」按钮
   （用户要求不放主界面）。不要为它新增独立 SectionCard——会让设置页在 720p 下微溢出 21px，触发 visual_verify 失败；
   必须复用快捷键卡片已有的 footer 行。
   左侧卡片式导航 6 项（用户明确不要"软件界面"组）：选人（队友卡片 / 海克斯三选一徽章 / 备战席胜率徽章）、局内（按住 Tab 同屏名字线注释与战况分析 / 出装跟随）。
   导航选中态必须有左侧色条 + 蓝底 + 图标反白，扁平文字列表用户看不出点的是哪个。
   - React 面板：`src/dev/demoPanels.ts` + `demo` 参数，走同一套 parseLiveGame / pickRoute 链路渲染真实组件；按正式像素尺寸展示。
   - canvas HUD：`src/dev/demoHudBadges.ts` 造 spec，调真实 `teamCard` / `badge` 绘制函数，`HudCanvasPreview` 把 base64 pixels 还原到可见 canvas；
     既按真实坐标叠在模拟游戏画面上，也有 1:1 原始像素特写。
   - 注意：`screen stage` 里 canvas 必须 `w-full + height:auto` 等比缩放，写死物理宽高会文字重叠。
   - **游戏界面参考底图（2026-12-18，用户反馈"灰底啥都看不懂"）**：
     `src/features/hud/GameStageBackdrop.tsx` 用 SVG 画 16:9「结构示意」底图——选人界面（备战席10格/队友栏5行/海克斯三选一卡片/技能栏）、
     局内画面（计分条/小地图/技能栏/右侧面板区），坐标与 hudBadge.ts 真实绘制坐标严格对齐。
     只画区块轮廓+中文标注，**不复制官方美术、不伪装官方界面**（避免合规风险）。
     `PanelPreviewPage.tsx` 里 `StageFrame` 用固定 1600×900 逻辑画布 + ResizeObserver 等比 scale；
     缩放系数 `F = 1600 / DEMO_BOUNDS.width`（复用 DEMO_BOUNDS 也保住死导出预算）。
     选人徽章按 `spec.x*F / spec.y*F` 定位；局内面板按 `PANEL_RECT`（对应 hud.rs place_tactics/place_build_panel 的真实左上角）叠加，
     iframe 内再 `scale(F)`。每项顶部有 `BRIEF` 一句话说明"贴在哪个界面/什么区块/怎么触发"+ 图例（金色虚线框=出现位置）。
     **素材结论**：clipboard-images 里唯一真实游戏画面是 12-17 拍显示器的照片（透视变形+Tab弹窗遮挡），不适合作底图，故改用结构示意。
     色值集中在 `src/features/hud/stage-tokens.ts`（文件名以 tokens.ts 结尾，符合 color-debt 测试豁免约定），主组件不写字面 hex。
   桌面截图 `预览中心_1~6.png` 已逐项确认无错乱（本次 Edge+Playwright 截图复核）。
3.6 **备战席改版 + 面板尺寸优化（2026-12-18 二轮反馈）**：
   - 备战席不再用胜率药丸。按用户参考图改成「头像左上角 S/A/B/C/D 档位角标（色块白字）+ 头像下方一行小胜率（绿≥50%/红<50%，带描边）」。
     新增 `benchGrade.ts`（胜率→档位/色 token 纯函数 + rateToneOf 二分绿红）、`hudBadge.ts` 的 `benchCornerBox`/`benchCorner`/`benchRate`；
     `GameHud.tsx` 备战席生成角标+胜率两组 label。因为每个头像从 1 个 label 变 2 个，Rust `hud.rs` 的 team labels 上限 15→25，
     `accepts_bench_badges_only_in_top_band` 测试同步（角标 h 必须 ≤ height/40，测试数据用 24 不是 32）。
     `tests/benchGrade.test.ts` + `hudBadge.test.ts` 覆盖坐标与分档。
   - 三个局内面板按内容量重定尺寸（用户："有多少内容开多大窗口，美观最重要"）：用 Playwright 量了内容实际占用，
     战况分析原 1123px 高内容仅 328px → 压缩。最终 `PANEL_SIZES`：本局战力 600×580、战况分析 820×420、出装跟随 330×400（@2560×1440）；
     Rust `place_tactics`（detail 0.32w/0.29h 下限360、compact 0.234w/0.40h 下限440）、`place_build_panel`（0.129w/0.278h）同步；
     对应 `PANEL_RECT` 与 `GameStageBackdrop` 右侧虚线框也要跟着缩。
   - 死导出预算坑：新导出的 type（BenchGrade/BenchTone）如果只在本文件用会算死导出，改成非导出内部类型。
3.7 **数据来源与可信度基础（2026-12-18 三轮）**：
   - `src/types/domain.ts` 扩展 `DataProvenance`（sourceUrl/region: CN|KR|GLOBAL|MIXED|UNKNOWN/mode/role/rankTier/sampleUnit/collectedAt/sourceUpdatedAt/transformVersion/status: trusted|normal|review|anomaly|conflict）与 `ChampionMeta.provenance/roleBuilds`（可选，兼容旧数据）。
   - 新增 `src/features/data-quality/quality.ts`：`wilsonLowerBound`、`provenanceGaps`、`canCompareProvenance`（必须同源/同版本/同地区/同模式/同段位/同样本口径）、`classifyProvenance`、`skillOrderConcentration`。
   - 新增 `src/features/data-quality/datasets.ts`：按真实元信息汇总各来源状态（Data Dragon=正常；OP.GG 混地区=待核验，并展示技能加点集中度 43%；ARAMKit/Alunhex/虎牙地区未核验=待核验；LCU 国服本机=正常）。`DataSettingsPage` 新增「数据来源与可信度」卡片。
   - 修复跨源比较 bug：`augmentSynergy` 比较基准从 Alunhex `mayhem()` 改为 ARAMKit 同源 `aramHeroBase()`；`championAugmentRecommender` 排序改 Wilson 95% 置信下界。
   - `scripts/sync_opgg_and_augments.mjs`：按全部分路独立抓取、无分路不再默认 MID、KR 翡翠+ 与 Global All 显式记录来源、不再用旧加点冒充新版本（无数据写「暂无可靠加点」）。
   - 文案修正：`SpecialModesPage`「已同步官方全量强化」→ 已收录 CommunityDragon 资料；`GuidesPage`/`DataPatchBadge` 档位提示改为真实 OP.GG 排期统计口径。`docs/DATA_SOURCES.md` 同步更新。
   - 测试：`tests/dataQuality.test.ts`（5 个）+ 全量 214 通过；verify:visual 通过；release 15:31 部署，内嵌新资源已核对。
   - 数据设置页一屏显示修复（19:25）：数据来源列表改紧凑单行（26px 行高、长说明进 title 悬停），整页在 980x680 最小窗口 / 1080x746 / 1366x768 / 1220x820 下全部一屏完整、无滚动条无换行。
     `scripts/visual_verify.mjs` 的 dpiViewports 循环新增「设置 → 数据」子页无滚动溢出断言（之前只查主页面漏掉了该子页）。
     注意：不能仅靠 `overflow-hidden` 遮挡，要真正压缩内容高度；改完需同时跑 verify:visual。
3.8 **大方案收尾（2026-12-18 20:48 部署）**：
   - 多模式/多分路：`features/recommendations/modeRecommendations.ts`（峡谷排位/极地大乱斗/海克斯大乱斗各自出装与证据），攻略页加模式切换与口径提示；OP.GG 脚本改为每个分路独立保存完整出装/符文/加点（165 英雄，52 个多分路），已跑通同步写入 `provenance/roleBuilds`。
   - 结构化加点/技能数值：`features/skills/skillMechanics.ts`（主副优先级解析 + 每级冷却+版本，1-18 级顺序不编造）；攻略页技能悬停显示冷却。
   - 模式平衡修正：`features/modes/modeBalance.ts` 按模式+英雄+版本查询，draftAssist/GuidesPage 改用它。
   - 统一同步与体检：`scripts/sync-config.mjs` + `scripts/check_data_versions.mjs`；sync_full/opgg 脚本去掉 16.24 硬编码；已实际跑通 OP.GG 同步（两轮）。`docs/DATA_SOURCES.md` 更新。
   - 数据质量：`quality.ts` 加离群/缺失检测，`datasets.ts` 加 `dataQualityReport`，设置页显示「数据质量 正常/待看」。
   - 出装跟随：`pickRoute` 支持海克斯推荐装备优先切路线；`BuildFollowOverlay` 有海克斯时同分切换。
   - 小项：`visual_verify.mjs` 新增预览中心两页×6项×3分辨率无滚动/无裁切回归；设置→通用改 md 栅格 + gap-2，980x680 不再溢出。
   - 验证：typecheck、221 测试、verify:visual 通过；release 20:48 部署。
4. **快捷键可视化与设置（2026-12-18 新增）**：
   - `src/features/hud/hotkeys.ts`：VK 映射、默认值（战况键 0=跟随游戏绑定、副键 Space、出装键 F8）、配置归一化；
     `tests/hudHotkeys.test.ts` 覆盖。
   - `src/features/hud/HotkeyControls.tsx`：`HudHotkeyStrip` 常驻「战局洞察」页顶部，显示三个组合并直达设置；
     `HudHotkeySettings` 在「设置 → 通用」提供总开关 + 三个改键按钮 + 恢复默认；Esc/修饰键禁止绑定，重复键拒绝。
   - 配置存本地 `hudHotkeys`，由 `desktopBridge.setHudHotkeys` 推给 Rust `set_hud_hotkeys`。
     `hud.rs::set_hotkeys` 改原子变量并清残留按键态；总开关关闭时钩子直接放行并 `hide_panels` 收起两个面板。
5. **收尾**：本轮 `npm run typecheck`、`npm run test`（30 文件 201 通过）、`cargo check`、`npm run verify:visual` 均通过；
   release 已重建并复制到桌面快捷方式指向的部署目录（exe 时间 2026-12-18 01:09:56）。未发版。

## 5. 踩过的坑（别踩回去）

- LCU 回环校验**不要重新拒绝 `@`**：聊天室 id 本身就是 `xxx@champ-select.pvp.net`，加了 `@` 判定会让战报发送全挂。
- WebView2 沙箱：本机需 `--no-sandbox`（两次启动探针自动判定，flag 在 `%LOCALAPPDATA%\ShangHao-LoL\webview-nosandbox.flag`）。
- 透明窗口（`transparent(true)`）别用，会白屏/卡死主线程；运行时新建 WebView2 会阻塞，窗口要启动时预创建。
- `grid` 内不要放条件渲染的提示语，会顶乱后面所有格子。
- 文档预算：`docs/*.md` + `AGENTS.md` ≤ 12000 token（`tests/contracts.test.ts`），交接类文档放根目录。
- 死导出预算只减不增（`npm run audit:dead`）。
