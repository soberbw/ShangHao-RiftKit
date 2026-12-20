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
      <p><b>KDA 字色</b> 红：本局击杀全队最多、阵亡全队最少、助攻全队最多（三项队内第一）；金：整局零阵亡或只阵亡 1 次；蓝：高 KDA（击杀+助攻 ≥ 10、阵亡 ≤ 3、KDA ≥ 4.5）。杀得多但阵亡也多不会变色。</p>
      <p><b>MVP / SVP 徽章</b> 按英雄定位系数比较队内综合贡献（输出、承伤、控制、治疗护盾、视野、参团、经济转化、推塔），不是官方 MVP；需要完整队友数据，数据不全的场次不标。</p>
    </dialog>
  </>;
}
