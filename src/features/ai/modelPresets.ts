/**
 * AI 复盘模型的常用预设。
 *
 * 目的就一个：让用户少想。默认仍是 DeepSeek；想零成本可以先选 GLM-4-Flash 免费版
 * （智谱开放平台注册领取免费 Key）；想本地跑再切 Ollama。
 */
interface AiModelPreset {
  id: string;
  /** 展示名 */
  name: string;
  endpoint: string;
  model: string;
  /** 是否需要 API Key */
  needsKey: boolean;
  /** Key 在哪申请（一句话，够用就行） */
  keyHint?: string;
  /** Key 申请网站（点击 keyHint 里的域名直接用系统浏览器打开） */
  keyUrl?: string;
}

export const AI_MODEL_PRESETS: AiModelPreset[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    endpoint: "https://api.deepseek.com/v1/chat/completions",
    model: "deepseek-chat",
    needsKey: true,
    keyHint: "在 platform.deepseek.com → API Keys 创建，形如 sk-…",
    keyUrl: "https://platform.deepseek.com",
  },
  {
    id: "glm",
    name: "GLM-4-Flash 免费",
    endpoint: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    model: "glm-4-flash",
    needsKey: true,
    keyHint: "免费推荐：open.bigmodel.cn 注册领取官方 API Key，模型 glm-4-flash 为免费版",
    keyUrl: "https://open.bigmodel.cn",
  },
  {
    id: "ollama",
    name: "本地 Ollama",
    endpoint: "http://127.0.0.1:11434/v1/chat/completions",
    model: "qwen2.5:7b",
    needsKey: false,
    keyHint: "本地模型不需要 Key，先在本机跑 ollama serve",
  },
];

/** 默认选中 DeepSeek：地址与模型都填好，用户只差一个 Key */
export const DEFAULT_AI_PRESET = AI_MODEL_PRESETS[0];

/** 当前配置命中哪个预设（用于高亮） */
export function matchPreset(endpoint: string, model: string): AiModelPreset | null {
  const normalized = endpoint.trim().replace(/\/$/, "");
  return (
    AI_MODEL_PRESETS.find(
      (p) => p.endpoint.replace(/\/$/, "") === normalized && p.model === model.trim(),
    ) ?? null
  );
}

/** 判断是否为本地回环地址（本地模型不需要 Key） */
export function isLoopbackEndpoint(endpoint: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(endpoint.trim());
}
