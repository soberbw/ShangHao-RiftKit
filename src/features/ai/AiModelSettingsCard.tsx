import { useEffect, useState } from "react";
import { Check, ExternalLink, KeyRound, Sparkles } from "lucide-react";
import { Button, Input, SectionCard, StatusPill } from "@/design-system/components";
import {
  AI_MODEL_PRESETS,
  DEFAULT_AI_PRESET,
  isLoopbackEndpoint,
  matchPreset,
} from "@/features/ai/modelPresets";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { getActiveAccount, useAppStore } from "@/stores/appStore";

const AI_PROVIDER = "user_ai_provider";

/** 把 Key 申请提示里的域名渲染成可点击外链，点击后用系统浏览器打开 */
function renderKeyHint(preset: { keyHint?: string; keyUrl?: string }) {
  if (!preset.keyHint) return null;
  if (!preset.keyUrl) return preset.keyHint;
  const host = preset.keyUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const idx = preset.keyHint.indexOf(host);
  if (idx < 0) return preset.keyHint;
  const before = preset.keyHint.slice(0, idx);
  const after = preset.keyHint.slice(idx + host.length);
  return (
    <>
      {before}
      <a
        href={preset.keyUrl}
        target="_blank"
        rel="noreferrer"
        title={`打开 ${preset.keyUrl}`}
        onClick={(e) => {
          e.preventDefault();
          void desktopBridge.openExternal(preset.keyUrl!).catch(() => {});
        }}
        className="inline-flex items-center gap-0.5 align-baseline font-medium text-[var(--sg-blue-deep)] underline decoration-[var(--sg-blue)]/40 underline-offset-2 transition-colors hover:text-[var(--sg-blue)]"
      >
        {host}
        <ExternalLink className="h-2.5 w-2.5" />
      </a>
      {after}
    </>
  );
}

/**
 * AI 复盘模型配置。
 *
 * 只有一个「保存」：模型地址/名称写进本地配置，Key 写进系统凭据管理器——
 * 用户不需要理解这两者存在哪，只需要知道「点保存就行」。
 */
export const AiModelSettingsCard = () => {
  const account = useAppStore(getActiveAccount);
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);
  const pushToast = useAppStore((s) => s.pushToast);

  const ai = account.aiReview;
  const [endpoint, setEndpoint] = useState(ai.endpoint || DEFAULT_AI_PRESET.endpoint);
  const [model, setModel] = useState(ai.model || DEFAULT_AI_PRESET.model);
  const [apiKey, setApiKey] = useState("");
  const [keyState, setKeyState] = useState<{ configured: boolean; masked: string }>({
    configured: false,
    masked: "",
  });

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void desktopBridge.getAiKeyStatus(AI_PROVIDER).then(setKeyState);
  }, []);

  const activePreset = matchPreset(endpoint, model);
  const loopback = isLoopbackEndpoint(endpoint);
  const keyReady = keyState.configured || loopback;
  const dirty =
    endpoint.trim() !== ai.endpoint || model.trim() !== ai.model || apiKey.trim().length > 0;
  // 还差 Key 时按钮不能显示「已保存」——否则看起来像配好了，实际跑不了
  const needsKey = !loopback && !keyState.configured;
  const canSave = dirty || needsKey;

  const applyPreset = (id: string) => {
    const preset = AI_MODEL_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setEndpoint(preset.endpoint);
    setModel(preset.model);
  };

  /** 唯一保存入口：地址/模型进配置，Key 进系统凭据管理器 */
  const save = async () => {
    const ep = endpoint.trim();
    const md = model.trim();
    if (!ep) {
      pushToast({ tone: "warning", title: "还差模型地址", detail: "点上面的预设即可自动填好" });
      return;
    }
    if (!md) {
      pushToast({
        tone: "warning",
        title: "还差模型名称",
        detail: "DeepSeek 填 deepseek-chat；GLM 免费版填 glm-4-flash",
      });
      return;
    }

    const key = apiKey.trim();
    if (key) {
      const res = await desktopBridge.saveAiApiKey(AI_PROVIDER, key, ep);
      if (!res.ok) {
        pushToast({ tone: "warning", title: "保存失败", detail: "请在桌面客户端中保存密钥" });
        return;
      }
      setKeyState({ configured: true, masked: res.masked });
      setApiKey("");
    } else if (!isLoopbackEndpoint(ep) && !keyState.configured) {
      pushToast({
        tone: "warning",
        title: "这个地址需要 API Key",
        detail:
          "推荐免费的 GLM-4-Flash：到 open.bigmodel.cn 注册领取 Key；DeepSeek 在 platform.deepseek.com 创建",
      });
      return;
    }

    updateActiveAccount((acc) => ({
      ...acc,
      aiReview: { ...acc.aiReview, endpoint: ep, model: md },
    }));
    pushToast({
      tone: "success",
      title: "已保存",
      detail: key ? `密钥已保存（${keyState.masked || "已就绪"}），可去战绩页使用 AI 复盘` : "复盘配置已更新",
    });
  };

  return (
    <SectionCard
      title="AI 复盘模型"
      description="配置后，可在「战绩」页做 AI 复盘，并在局内按住 Tab 的战况分析里显示 2 条实时 AI 建议。"
      headerAction={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => applyPreset("glm")}
            title="填入智谱 GLM-4-Flash 免费版；到 open.bigmodel.cn 注册即可领取官方免费 API Key"
            className="inline-flex items-center gap-1 rounded-full border border-[var(--sg-success)]/30 bg-[var(--sg-success-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--sg-success)] transition hover:brightness-95"
          >
            <Sparkles className="h-3 w-3" />
            推荐免费：GLM-4-Flash
          </button>
          <StatusPill tone={keyReady ? "success" : "warning"}>
            {loopback ? "本地模型 · 无需 Key" : keyState.configured ? `Key ${keyState.masked}` : "缺少 Key"}
          </StatusPill>
        </div>
      }
    >
      {/* 预设按钮：点一下就把地址和模型名填好，不用你背 URL */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-[var(--sg-ink-2)]">常用：</span>
        {AI_MODEL_PRESETS.map((preset) => {
          const active = activePreset?.id === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset.id)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                active
                  ? "border-[var(--sg-blue)] bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
                  : "border-[var(--sg-hairline)] text-[var(--sg-ink-1)] hover:bg-[var(--sg-row-hover)]"
              }`}
            >
              {active ? <Check className="h-3 w-3" /> : null}
              {preset.name}
            </button>
          );
        })}
        {activePreset?.keyHint ? (
          <span className="text-[11px] text-[var(--sg-ink-2)]">{renderKeyHint(activePreset)}</span>
        ) : null}
      </div>

      <div className="mt-2 grid gap-2 text-[12px] md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <label className="flex items-center gap-2">
          <span className="w-[64px] shrink-0 whitespace-nowrap text-[var(--sg-ink-1)]">模型地址</span>
          <Input
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder={DEFAULT_AI_PRESET.endpoint}
            className="h-8 text-[12px]"
          />
        </label>
        <label className="flex items-center gap-2">
          <span className="w-[64px] shrink-0 whitespace-nowrap text-[var(--sg-ink-1)]">模型名称</span>
          <Input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={DEFAULT_AI_PRESET.model}
            className="h-8 text-[12px]"
          />
        </label>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
        <label className="flex min-w-0 flex-1 items-center gap-2">
          <span className="inline-flex w-[64px] shrink-0 items-center gap-1 whitespace-nowrap text-[var(--sg-ink-1)]">
            <KeyRound className="h-3 w-3" /> API Key
          </span>
          <Input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              loopback
                ? "本地模型不需要"
                : keyState.configured
                  ? `已保存 ${keyState.masked}，粘贴新 Key 可替换`
                  : "粘贴 API Key（推荐免费的 GLM-4-Flash）"
            }
            className="h-8 min-w-0 flex-1 text-[12px]"
          />
        </label>
        <Button size="sm" variant="primary" onClick={() => void save()} disabled={!canSave}>
          {canSave ? "保存" : "已保存"}
        </Button>
      </div>
    </SectionCard>
  );
};
