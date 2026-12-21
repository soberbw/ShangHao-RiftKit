import type { ClientPhase, FeatureRuntimeState, VerificationLevel } from "@/types/domain";

type FeatureCategoryId = "common" | "assistant" | "extensions" | "system";

export type NavPageId =
  | "prophet"
  | "autoRules"
  | "matches"
  | "players"
  | "analysis"
  | "squad"
  | "automation"
  | "guides"
  | "specialModes"
  | "tools"
  | "personalization"
  | "collection"
  | "aiCoach"
  | "funTraining"
  | "squadArchive"
  | "hostLink"
  | "featureManager"
  | "settings"
  | "about";

export interface FeatureDefinition {
  id: string;
  pageId: NavPageId;
  category: FeatureCategoryId;
  name: string;
  aliases: string[];
  shortDescription: string;
  whatItDoes: string;
  purpose: string;
  triggerTiming: string;
  applicableConditions: string;
  requiresNetwork: boolean;
  requiresGameClient: boolean;
  requiresHost: boolean;
  permissionScope: string;
  resourceCost: "极低" | "低" | "中" | "按需";
  modifiesGameOrSystem: string;
  disableRecovery: string;
  defaultEnabled: boolean;
  requiresConfirmationToEnable?: boolean;
  sharedDependencies: string[];
  applicablePhases?: ClientPhase[];
  verification: VerificationLevel;
  complianceNote: string;
  hasConfigDrawer?: boolean;
}

export const FEATURE_REGISTRY: readonly FeatureDefinition[] = [
  {
    id: "overview.clientMonitor",
    pageId: "prophet",
    category: "common",
    name: "召唤师信号",
    aliases: ["连接", "状态机", "LCU", "大区"],
    shortDescription: "自动识别当前大区、账号与对局状态",
    whatItDoes: "感知客户端登录、大厅、选人与对局阶段。",
    purpose: "实时同步客户端状态。",
    triggerTiming: "软件运行后自动检测客户端。",
    applicableConditions: "启动英雄联盟客户端后自动连接。",
    requiresNetwork: false,
    requiresGameClient: true,
    requiresHost: false,
    permissionScope: "本地只读进程",
    resourceCost: "极低",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后停止检测。",
    defaultEnabled: true,
    sharedDependencies: ["client-bus"],
    verification: "verified-local",
    complianceNote: "仅只读客户端状态。",
  },
  {
    id: "prophet.panel",
    pageId: "prophet",
    category: "common",
    name: "战局洞察",
    aliases: ["战局洞察", "对局分析", "马匹评级", "红蓝方", "开黑识别"],
    shortDescription: "选人时展示双方近期战绩、段位与评分评级",
    whatItDoes: "汇总近期 KDA、胜率、常用英雄与车队标识。",
    purpose: "快速了解队友与对手近期状态。",
    triggerTiming: "进入选人或加载阶段自动拉取，支持手动刷新。",
    applicableConditions: "选人/对局阶段可用，匿名队友单独保留匿名。",
    requiresNetwork: false,
    requiresGameClient: true,
    requiresHost: false,
    permissionScope: "公开可见战绩",
    resourceCost: "低",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后清空当前对局列表。",
    defaultEnabled: true,
    sharedDependencies: ["client-bus", "scoring-engine"],
    applicablePhases: ["champ-select", "loading", "in-game", "post-game"],
    verification: "implemented-unverified",
    complianceNote: "仅展示公开资料；队友段位查询需用户显式开启开关。",
    hasConfigDrawer: true,
  },
  {
    id: "prophet.shareSummary",
    pageId: "prophet",
    category: "common",
    name: "战局简报卡",
    aliases: ["分享", "复制摘要", "战绩卡片"],
    shortDescription: "一键生成并复制对局评分摘要",
    whatItDoes: "将对局评分整理成简洁文本卡片。",
    purpose: "方便发送给队友交流阵容与近期表现。",
    triggerTiming: "点击「复制摘要」按钮时生成。",
    applicableConditions: "存在对局数据时可用。",
    requiresNetwork: false,
    requiresGameClient: false,
    requiresHost: false,
    permissionScope: "剪贴板写入",
    resourceCost: "极低",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后隐藏分享按钮。",
    defaultEnabled: false,
    sharedDependencies: ["scoring-engine"],
    verification: "verified-local",
    complianceNote: "仅手动点击时复制。",
  },
  {
    id: "matches.center",
    pageId: "matches",
    category: "common",
    name: "战绩档案",
    aliases: ["战绩查询", "记分板", "画像", "导出"],
    shortDescription: "查询历史战绩、出装详情、玩家备注与导出",
    whatItDoes: "支持按玩家与大区检索，查看每局装备、符文与评分。",
    purpose: "随时回顾近期对局明细。",
    triggerTiming: "随时可查，对局结束后自动收录。",
    applicableConditions: "未启动游戏时可查看本地已缓存对局。",
    requiresNetwork: false,
    requiresGameClient: false,
    requiresHost: false,
    permissionScope: "本地数据库",
    resourceCost: "低",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后保留本地历史记录。",
    defaultEnabled: true,
    sharedDependencies: ["scoring-engine", "sqlite-store"],
    verification: "implemented-unverified",
    complianceNote: "仅读取本地缓存及公开战绩；缓存需实机连接客户端后写入。",
  },
  {
    id: "auto.accept",
    pageId: "automation",
    category: "assistant",
    name: "自动接受对局",
    aliases: ["自动接受", "ReadyCheck", "准备确认"],
    shortDescription: "匹配成功后自动确认，离开键盘也不会漏局",
    whatItDoes: "在准备确认阶段通过客户端标准接口自动点击接受。",
    purpose: "人不在电脑前时也能进局，省掉一次可能错过的确认。",
    triggerTiming: "准备确认阶段，仅执行一次（1 秒内随机延迟确认）。",
    applicableConditions: "客户端运行中且已登录；需要手动开启。",
    requiresNetwork: false,
    requiresGameClient: true,
    requiresHost: false,
    permissionScope: "客户端会话确认",
    resourceCost: "极低",
    modifiesGameOrSystem: "仅提交一次准备确认",
    disableRecovery: "关闭后立即停止，不再自动确认。",
    // 默认开启：只提交一次公开的准备确认接口，不替玩家做选择
    defaultEnabled: true,
    requiresConfirmationToEnable: false,
    sharedDependencies: ["client-bus"],
    applicablePhases: ["ready-check"],
    verification: "implemented-unverified",
    complianceNote: "只调用客户端公开的准备确认接口，不模拟键鼠。",
  },
  {
    id: "auto.pickBan",
    pageId: "automation",
    category: "assistant",
    name: "自动选人与禁用",
    aliases: ["自动选人", "自动Ban", "预选"],
    shortDescription: "按预设首选/备选自动选择，遇到队友已亮英雄自动顺延",
    whatItDoes: "读取队友预选，命中则跳过并顺延到安全目标，绝不误 Ban 队友。",
    purpose: "配一次省一个赛季，避免选人阶段手忙脚乱。",
    triggerTiming: "选人阶段我方行动回合。",
    applicableConditions: "需要在「选人与禁选预置」里配置候选英雄；需要手动开启。",
    requiresNetwork: false,
    requiresGameClient: true,
    requiresHost: false,
    permissionScope: "客户端选人会话",
    resourceCost: "低",
    modifiesGameOrSystem: "提交选人/禁用动作",
    disableRecovery: "关闭后不再提交任何选人动作。",
    defaultEnabled: false,
    requiresConfirmationToEnable: true,
    sharedDependencies: ["client-bus", "sqlite-store"],
    applicablePhases: ["champ-select"],
    verification: "implemented-unverified",
    complianceNote: "候选为空时不执行；不会操作他人选择。",
    hasConfigDrawer: true,
  },
  {
    id: "auto.aramGrab",
    pageId: "automation",
    category: "assistant",
    name: "大乱斗替补秒抢",
    aliases: ["ARAM", "替补席", "换人"],
    shortDescription: "替补席出现候选英雄时按设定延迟自动换入",
    whatItDoes: "轮询替补席列表，命中候选池且延迟到达后提交换人。",
    purpose: "只玩大乱斗时省掉盯替补席的注意力。",
    triggerTiming: "大乱斗选人阶段。",
    applicableConditions: "需要配置候选英雄；需要手动开启。",
    requiresNetwork: false,
    requiresGameClient: true,
    requiresHost: false,
    permissionScope: "客户端替补席接口",
    resourceCost: "低",
    modifiesGameOrSystem: "提交一次换人动作",
    disableRecovery: "关闭后不再换人。",
    defaultEnabled: false,
    requiresConfirmationToEnable: true,
    sharedDependencies: ["client-bus"],
    applicablePhases: ["champ-select"],
    verification: "implemented-unverified",
    complianceNote: "仅在大乱斗/斗魂等允许换人的模式生效。",
  },
  {
    id: "guides.encyclopedia",
    pageId: "guides",
    category: "assistant",
    name: "出装宝典",
    aliases: ["出装", "符文", "克制", "装备合成"],
    shortDescription: "查询英雄技能、推荐出装路径、符文与克制搭档",
    whatItDoes: "提供英雄图鉴、出装图标路径、装备属性与基石符文查询。",
    purpose: "赛前快速查阅出装思路与克制关系。",
    triggerTiming: "随时打开查阅。",
    applicableConditions: "离线即可直接浏览。",
    requiresNetwork: false,
    requiresGameClient: false,
    requiresHost: false,
    permissionScope: "本地图鉴库",
    resourceCost: "极低",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后保留个人出装备忘。",
    defaultEnabled: true,
    sharedDependencies: ["sqlite-store"],
    verification: "verified-local",
    complianceNote: "支持保存个人出装备注。",
  },
  {
    id: "modes.special",
    pageId: "specialModes",
    category: "assistant",
    name: "乱斗实验室",
    aliases: ["大乱斗", "海克斯", "斗魂", "无限火力", "ARAM"],
    shortDescription: "海克斯/斗魂强化图鉴与大乱斗英雄增减伤数据",
    whatItDoes: "按棱彩/金色/银色检索强化效果，查看大乱斗平衡修正。",
    purpose: "了解娱乐模式强化定位与英雄数值改动。",
    triggerTiming: "随时打开查阅与收藏。",
    applicableConditions: "离线可用。",
    requiresNetwork: false,
    requiresGameClient: false,
    requiresHost: false,
    permissionScope: "本地读取与收藏",
    resourceCost: "极低",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后保留个人强化收藏。",
    defaultEnabled: true,
    sharedDependencies: ["sqlite-store"],
    verification: "verified-local",
    complianceNote: "静态图鉴与强化收藏。",
  },
  {
    id: "tools.utilities",
    pageId: "tools",
    category: "assistant",
    name: "键位保险箱",
    aliases: ["启动器", "按键备份", "好友提醒", "置顶小窗"],
    shortDescription: "自动识别游戏目录，一键备份/恢复按键与设置",
    whatItDoes: "支持手动指定安装目录、快速诊断以及多存档备份。",
    purpose: "换号或重装时保留个人按键习惯。",
    triggerTiming: "手动点击探测或备份时执行。",
    applicableConditions: "本机 Windows 环境。",
    requiresNetwork: false,
    requiresGameClient: false,
    requiresHost: false,
    permissionScope: "游戏配置目录读写",
    resourceCost: "极低",
    modifiesGameOrSystem: "仅在点击恢复时还原按键配置",
    disableRecovery: "恢复前会自动保留原存档快照。",
    defaultEnabled: true,
    sharedDependencies: ["sqlite-store"],
    verification: "implemented-unverified",
    complianceNote: "只读写客户端 Config/PersistedSettings.json，不改主程序文件；恢复前自动留存回滚点。",
  },
  {
    id: "collection.news",
    pageId: "collection",
    category: "extensions",
    name: "皮肤与生涯背景",
    aliases: ["皮肤", "生涯背景", "壁纸", "原画"],
    shortDescription: "浏览全英雄皮肤原画，并设为客户端生涯背景或工具箱壁纸",
    whatItDoes: "按英雄浏览皮肤原画，支持设生涯背景、设壁纸与收藏心愿单。",
    purpose: "方便查阅收藏皮肤与近期公告。",
    triggerTiming: "随时查看。",
    applicableConditions: "本地心愿单离线可用。",
    requiresNetwork: true,
    requiresGameClient: false,
    requiresHost: false,
    permissionScope: "公开资讯只读",
    resourceCost: "极低",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后停止拉取资讯。",
    defaultEnabled: true,
    sharedDependencies: ["sqlite-store"],
    verification: "verified-local",
    complianceNote: "仅管理本地皮肤心愿单。",
  },
  {
    id: "ai.coach",
    pageId: "aiCoach",
    category: "extensions",
    name: "AI 战术复盘",
    aliases: ["复盘", "训练计划", "Ollama", "OpenAI"],
    shortDescription: "接入大模型或本地 Ollama 生成单局复盘与改进建议",
    whatItDoes: "根据单局 KDA、补刀与出装生成结构化复盘分析。",
    purpose: "快速定位对线、发育与出装改进点。",
    triggerTiming: "点击「生成复盘」时运行。",
    applicableConditions: "需配置本地 Ollama 或自有 API Key。",
    requiresNetwork: true,
    requiresGameClient: false,
    requiresHost: false,
    permissionScope: "加密存储 API Key",
    resourceCost: "按需",
    modifiesGameOrSystem: "不修改游戏设置",
    disableRecovery: "关闭后停止分析请求。",
    defaultEnabled: false,
    requiresConfirmationToEnable: true,
    sharedDependencies: ["sqlite-store"],
    verification: "implemented-unverified",
    complianceNote: "API Key 经 DPAPI 加密存放；远程接口强制 https，明文 http 仅允许本机回环。",
    hasConfigDrawer: true,
  },
];

export function resolveFeatureRuntimeState(
  feature: FeatureDefinition,
  enabled: boolean,
  clientPhase: ClientPhase,
  hostConnected: boolean,
  hasError?: boolean,
): FeatureRuntimeState {
  if (hasError) return "error";
  if (!enabled) return "disabled";
  if (feature.requiresHost && !hostConnected) return "unavailable";
  if (feature.requiresGameClient) {
    if (clientPhase === "not-installed") return "unavailable";
    if (clientPhase === "stopped" || clientPhase === "launching") return "waiting-client";
    if (clientPhase === "login") return "waiting-login";
    if (
      feature.applicablePhases &&
      feature.applicablePhases.length > 0 &&
      !feature.applicablePhases.includes(clientPhase)
    ) {
      return "waiting-phase";
    }
    return "running";
  }
  return "running";
}

export function runtimeStateLabel(state: FeatureRuntimeState): {
  text: string;
  tone: "neutral" | "blue" | "success" | "warning" | "danger";
} {
  switch (state) {
    case "disabled":
      return { text: "已关闭", tone: "neutral" };
    case "enabled":
      return { text: "已启用", tone: "blue" };
    case "waiting-client":
      return { text: "待机 · 等游戏启动", tone: "neutral" };
    case "waiting-login":
      return { text: "待机 · 等登录", tone: "neutral" };
    case "waiting-phase":
      return { text: "待机 · 等进对局", tone: "blue" };
    case "running":
      return { text: "已就绪", tone: "success" };
    case "paused":
      return { text: "已暂停", tone: "neutral" };
    case "unavailable":
      return { text: "待识别游戏目录", tone: "neutral" };
    case "permission-denied":
      return { text: "未获授权", tone: "danger" };
    case "incompatible":
      return { text: "版本不兼容", tone: "danger" };
    case "error":
      return { text: "异常", tone: "danger" };
  }
}
