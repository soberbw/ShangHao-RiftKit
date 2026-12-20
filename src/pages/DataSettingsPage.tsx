import { Button, SectionCard, StatusPill } from "@/design-system/components";
import { gameDataStatus } from "@/data/gameDataPackage";
import { AiModelSettingsCard } from "@/features/ai/AiModelSettingsCard";
import { DataUpdateBlock } from "@/features/gamedata/DataUpdateBlock";
import { ResearchPanel } from "@/features/research/ResearchPanel";
import { dataQualityReport, datasetStatuses } from "@/features/data-quality/datasets";
import { QUALITY_STATUS_LABEL } from "@/features/data-quality/quality";
import { desktopBridge } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";
import type { DataQualityStatus } from "@/types/domain";

const QUALITY_TONE: Record<DataQualityStatus, "success" | "blue" | "warning" | "danger" | "neutral"> = {
  trusted: "success",
  normal: "blue",
  review: "warning",
  anomaly: "danger",
  conflict: "danger",
};

const REGION_LABEL: Record<string, string> = {
  CN: "国服",
  KR: "韩服",
  GLOBAL: "全球",
  MIXED: "混合",
  UNKNOWN: "未标注",
};

/** 数据：游戏资料更新 + AI 复盘模型配置 */
export const DataSettingsPage = () => {
  const data = gameDataStatus();
  const pushToast = useAppStore((s) => s.pushToast);
  const report = dataQualityReport();

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
      <SectionCard
        title="游戏资料"
        description="管理英雄、装备、符文与海克斯图鉴数据版本，支持在线更新或放入离线资料包。"
        headerAction={
          <DataUpdateBlock
            extraAction={
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  void desktopBridge.gameDataDir().then((dir) => {
                    if (dir) {
                      pushToast({ tone: "info", title: "资料目录", detail: dir });
                    }
                  })
                }
              >
                打开数据目录
              </Button>
            }
          />
        }
      >
        <div className="grid grid-cols-2 gap-3 rounded-[12px] bg-[var(--sg-fill-1)] px-3.5 py-2.5 text-[12px] sm:grid-cols-4">
          <div>
            <div className="text-[11px] text-[var(--sg-ink-2)]">数据来源</div>
            <div className="mt-0.5 whitespace-nowrap font-medium text-[var(--sg-ink-0)]">
              {data.source === "package" ? "外部资料包" : "内置数据"}
              {data.version ? ` v${data.version}` : ""}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--sg-ink-2)]">适用版本</div>
            <div className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-[var(--sg-ink-0)]">
              {data.patch ?? "随应用内置"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--sg-ink-2)]">收录内容</div>
            <div className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-[var(--sg-ink-0)]">
              {data.source === "package"
                ? `英雄 ${data.counts.champions} · 装备 ${data.counts.items}`
                : "全英雄 / 装备 / 符文 / 海克斯"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--sg-ink-2)]">离线导入</div>
            <div className="mt-0.5 whitespace-nowrap font-medium text-[var(--sg-ink-0)]">支持本地目录</div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="数据来源与可信度"
        description="本软件用到的数据集与海斗研究快照都标明来源、地区、版本与样本口径；未核验地区的来源不冒充国服统计。"
        headerAction={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              title="打开 DATA_AND_COPY_AUDIT.md：全部数据来源、权重、攻略、海克斯推荐理由与提示文案总表"
              onClick={() =>
                void desktopBridge.openAuditDoc().then((res) => {
                  if (res.ok) {
                    pushToast({ tone: "success", title: "已打开数据与文案总表 (MD)", detail: res.message });
                  } else {
                    pushToast({ tone: "warning", title: "打开总表失败", detail: res.message });
                  }
                })
              }
            >
              打开数据与文案总表 (MD)
            </Button>
            <span title={report.issues.length ? report.issues.join("\n") : `已检查 ${report.checked} 条数据，未发现异常`}>
              <StatusPill tone={report.issues.length ? "warning" : "success"}>
                数据质量 {report.issues.length ? `${report.issues.length} 项待看` : "正常"}
              </StatusPill>
            </span>
          </div>
        }
      >
        <div className="flex flex-col gap-1.5">
          <ResearchPanel />
          {/* 紧凑单行列表：整页在一屏内显示完整，长说明收进悬停提示，避免换行撑高页面 */}
          <div className="flex flex-col gap-0.5">
            {datasetStatuses().map((ds) => (
              <div
                key={ds.id}
                title={`${ds.name}\n状态：${QUALITY_STATUS_LABEL[ds.status]}\n来源：${ds.source} · ${ds.patch} · ${REGION_LABEL[ds.region] ?? ds.region} · ${ds.updatedAt}\n样本口径：${ds.sampleUnit}\n${ds.note}\n核验：${ds.verifiedAt} · ${ds.verified}`}
                className="flex h-[24px] items-center gap-1.5 rounded-[8px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)] px-2"
              >
                <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--sg-ink-0)]">
                  {ds.name}
                </span>
                <span className="shrink-0 scale-90">
                  <StatusPill tone={QUALITY_TONE[ds.status]}>{QUALITY_STATUS_LABEL[ds.status]}</StatusPill>
                </span>
                <span className="max-w-[58%] shrink-0 truncate whitespace-nowrap text-[10px] tabular-nums text-[var(--sg-ink-2)]">
                  {ds.source} · {ds.patch} · {REGION_LABEL[ds.region] ?? ds.region} · {ds.updatedAt}
                </span>
              </div>
            ))}
          </div>
        </div>
      </SectionCard>

      <AiModelSettingsCard />
    </div>
  );
};
