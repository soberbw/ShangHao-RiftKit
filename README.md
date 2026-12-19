<p align="center"><img src="assets/brand/riftkit-icon-1024.png" width="76" alt="上号 · 峡谷工具箱"></p>

<h1 align="center">上号 · 峡谷工具箱 (ShangHao RiftKit)</h1>

<p align="center">
  面向英雄联盟国服的轻量化桌面工具箱：选人战力洞察、局内智能悬浮窗、分路选禁自动化、双行战报拼图、全英雄出装流派 / 符文一键导入、海斗图鉴与大法师计算器，基于 Tauri 2 + React + Rust 构建，开源免费、不读取游戏内存、不注入客户端。
</p>

<p align="center">
  <a href="https://github.com/soberbw/ShangHao-RiftKit/releases/latest"><b>下载最新 Windows 版</b></a>　·　
  <a href="https://github.com/soberbw/ShangHao-RiftKit/releases">更新记录</a>　·　
  <a href="docs/KNOWN_LIMITATIONS.md">已知限制</a>　·　
  <a href="docs/COMPLIANCE.md">使用边界</a>
</p>

---

## 下载与安装说明

> 需要 **Windows 10 / 11 64 位** 与系统自带 **WebView2**；推荐从 [Releases 页面](https://github.com/soberbw/ShangHao-RiftKit/releases/latest) 选择以下版本：

| 下载文件 | 体积 | 适用场景 | 说明 |
| --- | --- | --- | --- |
| **`ShangHao-RiftKit-*-x64-setup.exe`** | ~6.2 MB | **绝大多数用户 / 首次安装（推荐）** | 标准安装向导，自动生成桌面快捷方式并支持应用内一键签名升级 |
| **`ShangHao-RiftKit-*-portable.zip`** | ~6.9 MB | 便携免安装 / U 盘随带 | 完整解压至文件夹后运行（保留同目录 `riftkit-updater.exe` 即可在线升级） |
| **已在用上号** | — | 上号工具箱宿主联动 | 可直接通过上号联动面板配对拉起，亦支持独立运行与独立更新 |

- 安装版与便携版共用本地用户数据目录，升级或切换运行方式不会丢失战绩缓存与个人偏好。
- 默认以普通权限运行，所有远程更新包与攻略数据包均通过本地 Ed25519 公钥签名及 SHA-256 校验后才生效；未做 Authenticode 代码签名时如遇系统提示，请核对官方 Release 校验摘要。

---

## 功能与界面截图

> 以下截图均由 `node scripts/capture_readme.mjs` 自动生成（浏览器演示数据，非实机对局截图）。

### 1. 战局洞察与玩家详情

- **选人即时洞察**：进入英雄选择后自动展示双方 5v5 阵容、国服大区、段位徽章、近期胜率 / KDA / 连败连胜，估算综合战力与团队伤害构成，并给出海克斯强化推荐。
- **玩家详情抽屉**：点击任意玩家查看近期战绩、个人战力总览（六维雷达）、主推符文与海克斯推荐；ID 旁一键复制，星标可快速收藏为「大腿 / 避坑」并在下次遇到时提示。
- **本局提示**：难打克制与推荐搭档、双方伤害建议、本机缓存与 AI 复盘等开关集中在「自动化」页配置。

![战局洞察：双方阵容、段位、战力与海克斯推荐](docs/readme/01-prophet.jpg)

| 玩家详情抽屉：近期战绩 · 海克斯推荐 · 战力总览 | ID 星标收藏与「大腿 / 避坑」浮窗 |
| :---: | :---: |
| ![玩家详情抽屉](docs/readme/02-player-detail.jpg) | ![星标收藏浮窗](docs/readme/03-player-mark.jpg) |

---

### 2. 局内悬浮窗与通知体系

- **战局洞察悬浮窗**：紧贴客户端或游戏边缘，随对局阶段自动切换「队伍 / 攻略」页；「队伍」页展示己方 / 敌方五人近期状态与一键发送阵容提示 / 队内战报，「攻略」页提供符文、出装流派、技能加点与海克斯推荐，支持一键导入。
- **悬浮窗通知独立小窗**：通知贴在悬浮窗正下方、同宽且是两个独立窗口，出现 / 消失不再改变主悬浮窗尺寸，避免跳动与掉帧。
- **右下角状态提醒**：自动接受对局、自动选禁、替补秒抢、自动播报、自动配装入库等动作触发时轻量弹出（不抢焦点，3.8 秒自动收起）。

| 悬浮窗 · 队伍页 | 悬浮窗 · 攻略页（符文 / 流派 / 技能 / 海克斯） |
| :---: | :---: |
| <img src="docs/readme/22-overlay-team.jpg" width="330" alt="悬浮窗队伍页"> | <img src="docs/readme/23-overlay-build.jpg" width="330" alt="悬浮窗攻略页"> |
| **悬浮窗通知（独立小窗，贴在悬浮窗正下方）** | **右下角桌面提醒** |
| <img src="docs/readme/24-overlay-toast.jpg" width="330" alt="悬浮窗通知"> | <img src="docs/readme/25-toast-notice.jpg" width="300" alt="右下角状态提醒"> |

---

### 3. 战绩中心：对局流水 · 个人分析 · 玩家查询 · 开黑档案

- **对局流水**：本机 SQLite 缓存近期对局，按模式 / 胜负筛选，右侧查看单局评分拆解与十人记分板；单局带 MVP / SVP / 多杀 / 一血标签与亮眼 KDA 变色。
- **个人分析**：150–999 三位数战力、六维能力雷达、近期评分趋势与评分分项拆解，可按 `名字#编号` 查询他人公开战绩。
- **玩家查询**：粘贴 `名称#编号` 自动拆分查询，结果仅临时展示，不写入当前对局队伍。
- **开黑档案**：实时查看好友在线 / 选人 / 对局状态与已开局分钟数，支持「等他打完」完局提醒，并沉淀同队次数与共同胜率档案。

| 我的战绩 · 对局流水与单局评分 | 个人分析 · 雷达图与评分趋势 |
| :---: | :---: |
| ![对局流水](docs/readme/04-match-history.jpg) | ![个人分析](docs/readme/05-growth-analysis.jpg) |
| **玩家查询** | **开黑档案 · 在线熟人与同队记录** |
| ![玩家查询](docs/readme/06-player-lookup.jpg) | ![开黑档案](docs/readme/07-squad-archive.jpg) |

---

### 4. 英雄攻略、出装流派与符文体系

- **173 名英雄资料库**：覆盖英雄梯队、难打克制与推荐搭档、技能加点、出装与符文方案，支持中文同音字 / 拼音首字母 / 外号 / 英文搜索。
- **海斗流派系统**：每个英雄的海斗流派均带 **SSS~C 评级**、一句话玩法说明、核心海克斯与核心出装（只保留核心范围）；峡谷流派接入同一套评级。
- **商店配装方案**：选中流派排在第一栏，下方留出明显空行与分隔栏，再列出其他流派装备作为备选；自动买装 / 出装跟随会锁定玩家选过的流派。
- **模式符文区分**：排位、匹配、大乱斗均可选择并一键导入符文；海斗不需要选择符文，界面隐藏符文卡片且导入时不写符文页。
- **装备与符文百科**：279 件装备、全符文检索，支持关键词与属性说明搜索。
- **海克斯图鉴**：海斗 / 斗魂全部强化条目检索与收藏，悬停查看效果、适用说明与英雄适配。

![英雄攻略：流派评级、核心海克斯/核心出装与海克斯候选](docs/readme/08-champion-guide.jpg)

| 海斗流派：SSS~C 评级与核心海克斯 / 核心出装 | 装备百科 |
| :---: | :---: |
| ![海斗流派展开](docs/readme/09-build-style.jpg) | ![装备百科](docs/readme/10-items-codex.jpg) |
| **符文百科** | **海克斯强化图鉴** |
| ![符文百科](docs/readme/11-runes-codex.jpg) | ![海克斯图鉴](docs/readme/21-augment-codex.jpg) |

- **海斗图鉴（ARAMKit 全分段数据）**：组合胜率（双强化搭配）、装备联动、强化池检索、双英雄对比与属性互转试算，清晰标明胜率、选取率与样本场次。

| 海斗图鉴：组合胜率 / 装备联动 / 强化池 | 大法师互刷计算器：急速缺口与等级控点 |
| :---: | :---: |
| ![海斗图鉴](docs/readme/12-sealab.jpg) | ![大法师计算器](docs/readme/13-archmage.jpg) |

---

### 5. 自动化选禁与队内战报排版

- **选禁与自动化**：自动接受对局、选人展开队伍面板、查询队友段位、自动导入装备与符文、选人界面战绩说明、海克斯强化推荐、大乱斗替补席秒抢等开关。
- **分路独立选禁**：支持「通用 / 上单 / 打野 / 中单 / 下路 / 辅助」各自独立的自动选人与禁用顺位，进房间可自动设置主 / 副分路偏好，自动避让队友预选英雄。
- **战力评价标签**：内置「马匹三字 / 直白两字 / 趣味三字」三套标签，可勾选只发送指定档位；默认双行战绩、可切换极简单行。
- **战报排版与预览**：选禁预置与勾选状态实时预览；队内战报支持可视化拖拽拼图自定义顺序，并内置 268px 客户端聊天框窄窗实时预览防止误换行。

| 自动化：选禁预置、开关与战力标签 | 队内战报排版与 268px 窄窗预览 |
| :---: | :---: |
| ![自动化](docs/readme/14-automation.jpg) | ![队内战报预览](docs/readme/15-report-preview.jpg) |

---

### 6. 局内浮窗与原生 HUD 标注

- **按住 Tab（本局战力 + 战况分析）**：同屏显示两部分——计分板名字线留白写入胜率 + KD、行首称号与段位徽章（支持镜像计分板），同时紧贴计分板下沿展开战况分析长框，显示胜率预测、人头 / 经济 / 等级 / 存活 / 龙塔差值、现在怎么打、重点人物、针对出装、资源刷新倒计时与五路对位；松开 Tab 一起收起。
- **出装跟随（回城 / 阵亡 / 商店 / F8）**：左侧中部空区浮窗，展示当前流派、出装顺序、已购与下一件装备及还差金币；海克斯联动推荐同步生效。
- **选人 / 局内原生标注**：队友卡片、备战席档位与胜率、选人三选一徽章、局内海克斯三选一「卡内大号评级 + 选取率 + 小字提示 + 卡上说明框」、锁定英雄后的皮肤区英雄说明浮层，以及大厅匹配卡牌下方的大厅战绩卡。
- **低延迟显示**：所有浮窗与标注都在内容绘制完成后再显示，隐藏即时收起；海克斯三选一 A/S 一眼可辨，所有英雄与海克斯自适应。

| 战况分析（按住 Tab 长框） | 出装跟随浮窗 |
| :---: | :---: |
| ![战况分析](docs/readme/27-tactics-overlay.jpg) | <img src="docs/readme/26-build-follow.jpg" width="300" alt="出装跟随浮窗"> |

| 局内海克斯三选一：评级 / 选取率 / 提示 + 卡上说明 | 皮肤展示区英雄说明浮层 |
| :---: | :---: |
| ![海克斯三选一 HUD](docs/readme/30-hud-augments.jpg) | ![皮肤区英雄说明](docs/readme/31-hud-skin-info.jpg) |
| **按住 Tab：名字线胜率/KD + 称号 + 段位** | **队友卡片：胜率 / 红绿点 / KDA** |
| ![本局战力 HUD](docs/readme/33-hud-tab-notes.jpg) | ![队友卡片 HUD](docs/readme/29-hud-team-cards.jpg) |
| **备战席：T1~T5 档位 + 胜率** | **大厅战绩卡：胜率 / KD / 近 5 场** |
| ![备战席 HUD](docs/readme/32-hud-bench.jpg) | ![大厅战绩卡 HUD](docs/readme/28-hud-lobby-card.jpg) |

---

### 7. 设置、上号联动与全局搜索

- **通用设置**：客户端自动识别与连接诊断、自定义客户端路径、局内快捷键（计分板键默认 Tab，同时显示本局战力与战况分析；出装跟随默认 F8）重绑与界面预览入口。
- **上号联动**：可选连接上号开黑语音房，通过宿主协议联动房间上下文与同局战报；未安装宿主也可独立运行。
- **数据**：内置资料版本与补丁状态、外部资料包检查 / 导入与更新，全部通过签名与摘要校验。
- **关于**：版本信息、构建时间、更新状态与开源署名；底部固定展示同作者「上号 · 开黑语音房」推荐位。
- **全局搜索（Ctrl + K）**：搜索英雄、装备、符文、海克斯或页面，回车直达。

| 设置 · 通用 | 设置 · 上号联动 |
| :---: | :---: |
| ![设置通用](docs/readme/16-settings-general.jpg) | ![上号联动](docs/readme/17-settings-host.jpg) |
| **设置 · 数据** | **设置 · 关于** |
| ![设置数据](docs/readme/18-settings-data.jpg) | ![设置关于](docs/readme/19-settings-about.jpg) |

![全局搜索](docs/readme/20-global-search.jpg)

---

## 界面与工程特性

- **首帧就绪再显示窗口**：主窗口、战况分析、出装跟随、悬浮窗通知与右下角提醒都会等前端内容真正画好后再显示（`mark_webview_ready` / `tactics_ready` / `build_ready` / `notice_ready`），隐藏即时收起，避免空白先弹出再补内容。
- **入口裁剪与按需分包**：每个窗口只加载自己的入口（主界面不再加载悬浮窗）；非首屏页面按需分包并在空闲时预热；文本高亮、已选海克斯同步、装备建议拆成轻量模块，首页不再加载整套配装弹窗；外部资料包异步读取并缓存。
- **原生 HUD 分层窗口池**：Tab 注释、队友卡片、海克斯徽章等分层窗口在线程本地池中复用，刷新时只更新位图与位置，不再反复创建 / 销毁窗口，按住 Tab 更跟手。
- **浅色液态玻璃与 HarmonyOS Sans SC**：全界面统一浅色毛玻璃视觉风格与鸿蒙字体，针对 **1K / 2K / 4K** 与 **100% / 125% / 150% DPI** 做自适应与零微滚动校验；内嵌字体为 GB2312 常用字 + 界面用字精简子集，生僻字自动回退系统字体。
- **轻量化包体**：主程序内嵌全量装备 / 英雄 / 海克斯图标（WebP），搭配字体精简与编译优化，NSIS 安装包约 6.2 MB，零网络依赖即可浏览本地静态百科。
- **扩展阅读**：
  - [自动化规则与延迟说明](docs/AUTOMATION.md)
  - [合规与使用边界](docs/COMPLIANCE.md)
  - [本地战绩与会话保存机制](docs/SESSIONS.md)
  - [数据来源说明](docs/DATA_SOURCES.md)
  - [上号宿主通信协议](docs/HOST_PROTOCOL.md)
  - [签名更新校验协议 (v2)](docs/UPDATE_PROTOCOL.md)

<details>
<summary>本地开发与校验指令（开发者展开）</summary>

使用 **Rust + Tauri 2 + Vite / React / TypeScript** 工具链。克隆仓库后在根目录执行：

```powershell
pnpm install
pnpm run verify            # typecheck + eslint + vitest + vite build
pnpm run verify:visual     # Playwright 自动化渲染、图标完整性与 DPI 溢出检查
node scripts/capture_readme.mjs  # 重新生成 docs/readme 下的全部功能截图
node scripts/version.mjs check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

- 版本号以 [package.json](package.json) 为准，同步更新见 `node scripts/version.mjs sync`。
- `pnpm run verify:visual` 基于静态预览与浏览器截图验证界面布局，不替代国服客户端实机联调；更多说明见 [开发文档](docs/DEVELOPMENT.md)、[系统架构](docs/ARCHITECTURE.md) 与 [发布流程](docs/RELEASE.md)。

</details>

---

## 开源协议

本项目依据 [AGPL-3.0-or-later](LICENSE) 开源协议发布；使用或二次分发请保留原作者署名与协议声明。
