import { useCallback, useEffect, useState } from "react";
import { Bot, Play, Settings2, ShieldCheck } from "lucide-react";
import { Button, StatusPill } from "@/design-system/components";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import { aggregatePlayerScore, SCORING_RULE_VERSION } from "@/features/scoring/engine";
import { isFeatureEnabled } from "@/features/registry/featureState";
import { matchContextLabel } from "@/data/roleLabels";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import type { MatchParticipantStats } from "@/types/domain";

const AI_PROVIDER = "user_ai_provider";

interface StructuredAiReport {
  id: string;
  createdAt: string;
  model: string;
  /** 本地统计事实：完全来自本机数据，不经过模型 */
  facts: string[];
  inferences: string[];
  uncertainties: string[];
  drills: string[];
  /** 模型没有返回可解析 JSON 时的原始文本 */
  raw?: string;
}

/** 模型可能带 ```json 围栏，先剥离再解析 */
function parseModelJson(raw: string): {
  inferences: string[];
  uncertainties: string[];
  drills: string[];
} | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const pick = (key: string): string[] => {
      const value = parsed[key];
      return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
    };
    return {
      inferences: pick("inferences"),
      uncertainties: pick("uncertainties"),
      drills: pick("drills"),
    };
  } catch {
    return null;
  }
}

function isLoopbackEndpoint(endpoint: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(endpoint);
}

/**
 * 单局 AI 复盘面板。
 *
 * 归属在「战绩 → 单局详情」内部，不再单开一级菜单：
 * - 比赛身份用稳定 matchId，不用列表下标；
 * - 报告按「账号 + 比赛」持久化到 SQLite，换账号看不到别人的报告；
 * - 模型配置留在设置里，这里只做状态提示与跳转。
 */
export const MatchReviewPanel = ({ match }: { match: MatchParticipantStats }) => {
  const account = useAppStore(getActiveAccount);
  const clientStatus = useAppStore((s) => s.clientStatus);
  const pushToast = useAppStore((s) => s.pushToast);
  const setPrimaryAndTab = useAppStore((s) => s.setPrimaryAndTab);

  const aiConfig = account.aiReview;
  const aiEnabled = isFeatureEnabled(account, "ai.coach");
  const [reports, setReports] = useState<StructuredAiReport[]>([]);
  const [running, setRunning] = useState(false);
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [consent, setConsent] = useState(aiConfig.consentAccepted);

  const accountPuuid = clientStatus.puuid ?? "";
  const matchId = match.matchId ?? "";

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void desktopBridge.getAiKeyStatus(AI_PROVIDER).then((s) => setKeyConfigured(s.configured));
  }, []);

  const loadReports = useCallback(async () => {
    if (!isTauriRuntime() || !accountPuuid || !matchId) {
      setReports([]);
      return;
    }
    const rows = await desktopBridge.listAiReports(accountPuuid, matchId);
    setReports(
      rows.map((row) => {
        const payload = (row.report ?? {}) as Partial<StructuredAiReport>;
        return {
          id: row.id,
          createdAt: payload.createdAt ?? row.createdAt.slice(11, 19),
          model: row.model,
          facts: payload.facts ?? [],
          inferences: payload.inferences ?? [],
          uncertainties: payload.uncertainties ?? [],
          drills: payload.drills ?? [],
          raw: payload.raw,
        };
      }),
    );
  }, [accountPuuid, matchId]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const goToModelSettings = () => {
    // 模型配置在设置里，这里只跳转，不重复摆一套表单
    setPrimaryAndTab("settings", "data");
  };

  const runAnalysis = async (consentGranted = false) => {
    if (!aiEnabled) {
      pushToast({
        tone: "warning",
        title: "AI 复盘还没启用",
        detail: "到「设置 → 数据」或功能管理里打开后再生成本局复盘。",
        action: { label: "去设置", onClick: goToModelSettings },
      });
      return;
    }
    if (!matchId) {
      pushToast({
        tone: "warning",
        title: "这场比赛没有比赛标识",
        detail: "旧缓存数据缺少 matchId，重新同步一次战绩即可。",
      });
      return;
    }
    if (!aiConfig.model.trim()) {
      pushToast({
        tone: "warning",
        title: "还没有选择复盘模型",
        detail: "到「设置 → 数据 → AI 复盘模型」选 GLM-4-Flash 免费版或 DeepSeek，贴一个 Key 再保存。",
        action: { label: "去设置", onClick: goToModelSettings },
      });
      return;
    }
    if (!keyConfigured && !isLoopbackEndpoint(aiConfig.endpoint)) {
      pushToast({
        tone: "warning",
        title: "还没有配置 API Key",
        detail: "「设置 → 数据 → AI 复盘模型」粘贴 Key（推荐免费的 GLM-4-Flash），点一次保存即可。",
        action: { label: "去设置", onClick: goToModelSettings },
      });
      return;
    }
    if (clientStatus.phase === "in-game") {
      pushToast({ tone: "warning", title: "对局进行中", detail: "已延后模型推理以保护帧率。" });
      return;
    }
    if (!consent && !consentGranted) {
      // 勾选框不常驻（会挤占详情高度），改为点击时确认一次，并记住选择
      pushToast({
        tone: "info",
        title: "生成复盘需要上传本局脱敏数值",
        detail: "只包含 KDA / 补刀 / 经济 / 伤害，不含昵称、Token 或录音。",
        action: { label: "同意并生成", onClick: () => void runAnalysis(true) },
      });
      return;
    }
    if (!consent) setConsent(true);

    // 事实部分完全由本地计算，不经过模型
    const minutes = Math.max(1, Math.round(match.durationSec / 60));
    const facts = [
      `单局：${match.championName} · ${matchContextLabel(match.mode, match.role)} · ${match.win ? "胜" : "负"} · ${minutes} 分钟。`,
      `数据：${match.kills}/${match.deaths}/${match.assists}，补刀 ${match.cs}，经济 ${match.gold}，伤害 ${match.damageDealt}，承伤 ${match.damageTaken}。`,
      `评分：${aggregatePlayerScore([match], account.horseTiers).adjustedScore}（本地启发式，规则 ${SCORING_RULE_VERSION}）。`,
      `模式：${match.mode}；对局标识 ${matchId}。`,
      "以上只有结算统计，没有逐分钟事件，禁止推断具体对线/团战细节。",
    ];

    setRunning(true);
    try {
      const res = await desktopBridge.analyzeMatchWithAi(
        aiConfig.endpoint,
        aiConfig.model,
        facts.join("\n"),
      );
      if (!res.ok || !res.content) {
        pushToast({ tone: "warning", title: "模型调用失败", detail: res.message ?? "未获得响应" });
        return;
      }
      const parsed = parseModelJson(res.content);
      const report: StructuredAiReport = {
        id: `ai-${Date.now()}`,
        createdAt: new Date().toLocaleString("zh-CN", { hour12: false }),
        model: aiConfig.model.trim(),
        facts,
        inferences: parsed?.inferences ?? [],
        uncertainties: parsed?.uncertainties ?? [],
        drills: parsed?.drills ?? [],
        raw: parsed ? undefined : res.content,
      };
      if (isTauriRuntime()) {
        await desktopBridge.saveAiReport({
          id: report.id,
          accountPuuid,
          matchId,
          model: report.model,
          report,
        });
      }
      setReports((prev) => [report, ...prev]);
      pushToast({
        tone: parsed ? "success" : "info",
        title: parsed ? "已生成结构化复盘" : "模型返回不是标准结构，已按原文展示",
      });
    } finally {
      setRunning(false);
    }
  };

  const latest = reports[0];

  if (!aiEnabled) {
    return (
      <div className="mt-2 flex items-center justify-between gap-2 rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] px-2.5 py-2 text-[11px] whitespace-nowrap">
        <span className="flex min-w-0 items-center gap-1.5 text-[var(--sg-ink-2)]">
          <Bot className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">AI 复盘未启用，开启后可按单局生成报告</span>
        </span>
        <Button size="sm" variant="secondary" onClick={goToModelSettings}>
          去设置
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-glass-bg-soft)] p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
          <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--sg-blue)]" />
          <span className="text-[12px] font-semibold text-[var(--sg-ink-0)]">AI 复盘</span>
          <span className="truncate text-[11px] text-[var(--sg-ink-2)]">
            {accountsLabel(aiConfig.model, matchId)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={goToModelSettings} title="模型配置在设置中">
            <Settings2 className="h-3.5 w-3.5" /> 模型设置
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void runAnalysis(false)} disabled={running}>
            <Play className="h-3.5 w-3.5" /> {running ? "生成中…" : latest ? "重新生成" : "生成复盘"}
          </Button>
        </div>
      </div>

      <p className="mt-1 truncate text-[11px] text-[var(--sg-ink-2)]">
        仅上传本局脱敏数值；报告按账号保存在本地。
      </p>

      {reports.length === 0 ? (
        <p className="mt-1.5 text-[11px] text-[var(--sg-ink-2)]">
          还没有这场比赛的报告，生成后会保存在本地（按账号隔离）。
        </p>
      ) : (
        <ScrollEdgeFade className="mt-1.5 max-h-[220px]" innerClassName="sg-scroll space-y-1.5 pr-1">
          {reports.map((report, idx) => (
            <div key={report.id} className="rounded-[10px] bg-[var(--sg-fill-1)] px-2.5 py-2">
              <div className="flex items-center justify-between gap-2 text-[11px] whitespace-nowrap">
                <span className="truncate font-medium text-[var(--sg-ink-0)]">
                  {idx === 0 ? "最新报告" : "历史报告"} · {report.model}
                </span>
                <span className="shrink-0 tabular-nums text-[var(--sg-ink-2)]">
                  {report.createdAt}
                </span>
              </div>
              <ReportSection title="事实（本地计算）" tone="neutral" items={report.facts} />
              <ReportSection title="推断" tone="blue" items={report.inferences} />
              <ReportSection title="未知 / 不确定" tone="warning" items={report.uncertainties} />
              <ReportSection title="训练建议" tone="success" items={report.drills} />
              {report.raw ? (
                <p className="mt-1 whitespace-pre-wrap text-[11px] leading-[16px] text-[var(--sg-ink-1)]">
                  {report.raw}
                </p>
              ) : null}
            </div>
          ))}
        </ScrollEdgeFade>
      )}

      {!keyConfigured && !isLoopbackEndpoint(aiConfig.endpoint) ? (
        <div className="mt-1.5 flex items-center gap-1.5 whitespace-nowrap text-[11px] text-[var(--sg-warning)]">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          远程模型需要先保存密钥
        </div>
      ) : null}
    </div>
  );
};

function accountsLabel(model: string, matchId: string): string {
  const name = model.trim() || "未配置模型";
  return matchId ? `${name} · 对局 ${matchId.slice(-6)}` : name;
}

function ReportSection({
  title,
  tone,
  items,
}: {
  title: string;
  tone: "neutral" | "blue" | "warning" | "success";
  items: string[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="mt-1">
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <StatusPill tone={tone}>{title}</StatusPill>
      </div>
      <ul className="mt-0.5 space-y-0.5 text-[11px] leading-[16px] text-[var(--sg-ink-1)]">
        {items.map((item, i) => (
          <li key={`${title}-${i}`}>· {item}</li>
        ))}
      </ul>
    </div>
  );
}
