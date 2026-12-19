import { useRef } from "react";
import { CircleHelp, X } from "lucide-react";
import type { aggregatePlayerScore } from "./engine";

type Sample = Pick<ReturnType<typeof aggregatePlayerScore>,
  "validCount" | "sampleCount" | "adjustedScore" | "power" | "calculation">;

export function PowerNote({ sample }: { sample?: Sample }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const calc = sample?.calculation;
  return <>
    <button type="button" className="power-note" onClick={() => dialog.current?.showModal()}
      aria-label="查看战力计算说明" title="战力怎么算">
      <CircleHelp size={14} />战力说明
    </button>
    <dialog ref={dialog} className="power-dialog" aria-label="战力怎么算">
      <header><strong>战力怎么算</strong>
        <button aria-label="关闭战力说明" onClick={() => dialog.current?.close()}><X size={16} /></button>
      </header>
      <div className="power-equation">
        <b>战力 =（加权总分 + 500 × 1.6）÷（有效权重和 + 1.6）</b>
        {calc && sample ? <>
          <div>（{Math.round(calc.sum)} + 800）÷（{Number(calc.weight.toFixed(2))} + 1.6）≈ {sample.adjustedScore}</div>
          <strong>{sample.validCount} 场有效 · 排除 {sample.sampleCount - sample.validCount} 场短局 · 战力 {sample.power}</strong>
        </> : <div>每场评分乘以时间权重后相加，得到加权总分。</div>}
      </div>
      <p><b>时间权重</b> 单局评分乘权重后相加。6 小时内 100%，超过 6 至 24 小时 75%，超过 24 至 72 小时 45%，更早 25%，时间未知 50%。</p>
      <p><b>单局战力（150~999 分）</b> 以 500 分为基准，结合 S 型区分曲线放大 KDA、参团、输出占比、承伤、治疗与视野差值，拉开强弱区分又保持三位紧凑显示。胜利加 42 分，零死参团与四杀/五杀另有加分。</p>
      <p><b>样本修正</b> 排除短局后，加入 1.6 场 500 分先验基准，避免 1 局波动过大又让 3~5 场连胜强手迅速脱颖而出。仅供参考。</p>
    </dialog>
  </>;
}
