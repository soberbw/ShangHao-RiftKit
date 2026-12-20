import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, ExternalLink, Search, X } from "lucide-react";
import { Button, Input, SegmentedControl, StatusPill } from "@/design-system/components";
import {
  COMMUNITY_BUILDS,
  COMMUNITY_META,
  CONSENSUS_AUGMENTS,
  CONSENSUS_META,
  PALM_HEROES,
  PALM_PARTNERS,
  RESEARCH_META,
} from "@/data/researchSnapshot";
import { desktopBridge } from "@/services/bridge";

type ResearchTab = "sources" | "data" | "ideas";
type DataTab = "heroes" | "augments" | "community" | "partners" | "items";

interface SourceRow {
  group: string;
  name: string;
  url?: string;
  sample: string;
  use: string;
  weight: string;
  status: string;
  tone: "success" | "blue" | "warning" | "neutral";
}

const SOURCES: SourceRow[] = [
  {
    group: "主统计源",
    name: "ARAMHex 数据仓库",
    url: "https://github.com/czgreat/aramhex-data",
    sample: "16.24 常规 · 截至 12-18 · 3,843 万有效对局（国服 7 区合并）",
    use: "海斗英雄/海克斯客观胜率、选取热度；英雄×海克斯条件胜率",
    weight: "英雄胜率 30% · 海克斯客观胜率主源",
    status: "已校验，待升级接入",
    tone: "warning",
  },
  {
    group: "主统计源",
    name: "掌上英雄联盟（掌盟）",
    url: undefined,
    sample: "腾讯官方 App · 页面更新 12-19 · 录屏 OCR 抽取：173 英雄 / 234 海克斯 / 最佳拍档 6 组",
    use: "国服权威口径对照、英雄 T0–T4、海克斯顶级适配、掌盟指数（仅分位）",
    weight: "英雄胜率 35% · 海克斯综合指数 20%",
    status: "已入库研究快照",
    tone: "success",
  },
  {
    group: "主统计源",
    name: "ARAMKit",
    url: "https://aramkit.cn",
    sample: "v16.24 · 12-17 · 3,457 万局（全分段 + 高分段）",
    use: "英雄/海克斯/装备排行、阶段胜率、出装与加点；当前软件内置快照为 12-12（待升级）",
    weight: "英雄胜率 25%",
    status: "已接入（旧快照 12-12）",
    tone: "blue",
  },
  {
    group: "交叉验证",
    name: "海斗实验室",
    url: "https://haidoulab.cn",
    sample: "16.24 · 12-15 · 1,556 万场",
    use: "英雄/海克斯/搭配的第三方交叉核验，不计权重",
    weight: "共识核对",
    status: "仅调研",
    tone: "neutral",
  },
  {
    group: "交叉验证",
    name: "Hexdata",
    url: "https://hexdata.com.cn",
    sample: "16.24 · 约 4,011 万场（站点口径）",
    use: "人工/公开页交叉验证（遵守 robots，不抓受禁接口）",
    weight: "共识核对",
    status: "仅调研",
    tone: "neutral",
  },
  {
    group: "交叉验证",
    name: "MayhemTier / ARAMLab",
    url: "https://mayhemtier.com",
    sample: "MayhemTier 12-19 · 1,283 万场；ARAMLab 与 ARAMKit 数字一致",
    use: "更新时效与同源镜像核对",
    weight: "共识核对",
    status: "仅调研",
    tone: "neutral",
  },
  {
    group: "观点层 / 已接入",
    name: "虎牙海斗助手",
    url: "https://gametool.huya.com/lolhex/",
    sample: "12-11 抓取 · 173 英雄 / 221 海克斯 / 21 组合",
    use: "special / trap 避坑观点、流派组合（观点，不是统计胜率）",
    weight: "不计入统计权重（仅攻略观点）",
    status: "已接入（当前攻略观点）",
    tone: "blue",
  },
  {
    group: "观点层 / 已接入",
    name: "阿伦海斗 Alunhex",
    url: "https://alunhex.com",
    sample: "16.24 · 12-11 · 合计 1,375 万场（含国服 47.5 万）",
    use: "当前局内三选一的英雄×海克斯条件胜率来源（样本偏旧，待升级）",
    weight: "补充源（待替换）",
    status: "已接入（12-11）",
    tone: "blue",
  },
  {
    group: "观点层 / 已接入",
    name: "ARAMGG / LOLHex",
    url: "https://aramgg.com",
    sample: "攻略文章与观点；LOLHex 更新滞后约一个月",
    use: "玩法思路/机制解释参考，不作统计依据",
    weight: "仅参考",
    status: "仅调研",
    tone: "neutral",
  },
  {
    group: "权威补录",
    name: "掌盟「玩法流派」网友投稿",
    url: undefined,
    sample: "录屏 OCR 38 条可见 · 精选 9 条做二次校验 · 6 条采纳 / 2 条降级或不采纳 / 1 条娱乐",
    use: "出装顺序与套路思路；海克斯按英雄×海克斯条件胜率二次筛选",
    weight: "只提供玩法观点；不作为强度权重",
    status: "已校验入库",
    tone: "success",
  },
  {
    group: "基础字典",
    name: "Data Dragon / CommunityDragon",
    url: "https://developer.riotgames.com/docs/lol",
    sample: "16.24.1 · 英雄/装备/符文/海克斯文本与图标；装备 609 件（经典 248 / 大乱斗 284 / 斗魂 204）",
    use: "基础资料与图标；同名装备按模式分开",
    weight: "基础字典",
    status: "已接入",
    tone: "success",
  },
  {
    group: "国际参照",
    name: "OP.GG / Blitz / HexMayhem",
    url: "https://op.gg/lol/modes/aram-mayhem",
    sample: "全球聚合数据，无 CN 区",
    use: "只作全球侧对照，不与国服口径混算",
    weight: "不参与国服权重",
    status: "仅参考",
    tone: "neutral",
  },
];

const HERO_WEIGHTS = [
  { name: "掌盟（国服官方）", pct: 35, cls: "bg-[var(--sg-success)]" },
  { name: "ARAMHex（最大样本）", pct: 30, cls: "bg-[var(--sg-blue)]" },
  { name: "ARAMKit", pct: 25, cls: "bg-[var(--sg-purple)]" },
  { name: "其他交叉源", pct: 10, cls: "bg-[var(--sg-warning)]" },
];

const INDEX_WEIGHTS = [
  { name: "Wilson 95% 置信下界（压低小样本）", pct: 55, cls: "bg-[var(--sg-blue)]" },
  { name: "选取热度分位", pct: 25, cls: "bg-[var(--sg-success)]" },
  { name: "掌盟指数分位（不直接平均胜率）", pct: 20, cls: "bg-[var(--sg-purple)]" },
];

const DECISION_LABEL: Record<string, { label: string; tone: "success" | "warning" | "danger" | "blue" }> = {
  adopt_core: { label: "采纳 · 核心", tone: "success" },
  adopt_trimmed: { label: "采纳 · 按统计删减", tone: "success" },
  caution_entertainment: { label: "仅娱乐 / 不进默认推荐", tone: "warning" },
  reject_data_conflict: { label: "数据冲突 · 不采纳", tone: "danger" },
};

const RARITY_LABEL: Record<string, string> = {
  prismatic: "棱彩",
  gold: "金色",
  silver: "银色",
};

const IDEAS: Array<{ tag: string; title: string; body: string; tone: "blue" | "success" | "warning" | "neutral" }> = [
  {
    tag: "已确认",
    title: "英雄胜率口径可以放心合并",
    body: "掌盟 173 个英雄胜率与 ARAMHex 12-18 平均只差 0.13 个百分点，最大差 1.34pp（风暴之怒）。说明录屏 OCR 数值可靠，后续英雄强度/档位可以用「掌盟 T0–T4 + 多源共识胜率」展示，并在卡片上标明来源日期。",
    tone: "success",
  },
  {
    tag: "最大短板",
    title: "局内海克斯推荐还没吃上今天的新数据",
    body: "现在局内三选一与英雄推荐仍是阿伦海斗 12-11 的旧条件胜率 + 虎牙观点；ARAMKit 也还是 12-12 快照。今天整理好的 ARAMHex 12-18（3,843 万局）共识和掌盟 12-19 还没真正进入推荐排序。建议下一步优先升级数据层，再改推荐算法。",
    tone: "warning",
  },
  {
    tag: "口径注意",
    title: "掌盟「胜率」列不能和客观胜率直接平均",
    body: "同一海克斯掌盟显示 62.33%，ARAMHex/ARAMKit/海斗实验室 三家一致在 49.7% 左右；高选取率符文普遍偏高 8–13pp，前 20 名只重合 7 个。所以掌盟胜率列只做分位归一占综合指数 20%，不参与数值平均。",
    tone: "blue",
  },
  {
    tag: "已固化",
    title: "网友评分只当口碑，不参与强度",
    body: "掌盟★评分/英雄评分与强度没有正相关（强的英雄也可能被讨厌）。页面和推荐里只展示客观统计：共识胜率、样本量、置信区间、英雄×海克斯条件胜率、阶段与阵容联动。",
    tone: "blue",
  },
  {
    tag: "避坑",
    title: "网友流派不能整单照搬",
    body: "9 条精选里 2 条降级/拒绝：女枪大法师流 633 赞但大法师 -2.02、超负荷 -7.78；韦鲁斯穿甲转AP 416 赞但核心海克斯为负。红凯、塔姆作者标必选的海克斯也有 -4.47/-8.28。适合做「玩法思路卡」，海克斯必须按英雄条件胜率二次筛选。",
    tone: "warning",
  },
  {
    tag: "出装",
    title: "装备路线用多源互证，而不是写死核心装",
    body: "装备三分类（经典 248 / 大乱斗 284 / 斗魂 204）已落地。下一步把网友出装顺序与 ARAMHex 三件套/命运之武器、掌盟出装图标互相印证，在攻略页呈现为「流派路线 + 数据依据」，而不是所有人同一套核心装。",
    tone: "neutral",
  },
  {
    tag: "呈现",
    title: "每条推荐都要能看到依据与置信度",
    body: "推荐卡至少显示：客观胜率、样本量、参与源数量、源间分歧度、综合指数；局内三选一给一句「为什么推荐它」（当前英雄×海克斯条件胜率、已选联动、阶段、阵容）。样本不足标「待核验」，不给强推荐。",
    tone: "blue",
  },
  {
    tag: "合规",
    title: "数据授权与口径边界",
    body: "ARAMHex 为 CC BY-NC 4.0：注明来源、不商用；掌盟为录屏 OCR 抽取，需随版本复核；国际站只作参照，不与国服数据混算。每个源都记录版本、更新时间、样本量与采集时间。",
    tone: "neutral",
  },
];

const NEXT_STEPS = [
  { p: "P0", text: "升级海斗主数据：ARAMHex 12-18 + ARAMKit 12-17 + 掌盟 12-19，替换旧的 12-11/12-12 快照。", done: false },
  { p: "P0", text: "局内三选一 / 英雄攻略推荐改为多源共识 + 英雄×海克斯条件胜率 + 已选/阶段/阵容联动，并展示理由与置信度。", done: false },
  { p: "P1", text: "英雄页展示掌盟 T0–T4、顶级海克斯适配与多源胜率（带来源日期与样本量）。", done: false },
  { p: "P1", text: "把已校验的网友流派（卢锡安/卡牌/男枪/剑姬/寒冰/红凯/塔姆）做成「玩法思路卡」，只展示正收益海克斯。", done: false },
  { p: "已做", text: "装备三分类 609 件、掌盟录屏 OCR 入库（173 英雄 / 234 海克斯）、网友玩法二次校验、海克斯综合指数、本数据面板。", done: true },
];

const fmtInt = (n: number) => Math.round(n).toLocaleString("zh-CN");
const pct = (n: number) => `${n.toFixed(1)}%`;

/**
 * 海斗数据研究预览窗口（从设置 → 数据的入口条点开后弹出）：
 * 把 2026-12-20 调研的数据来源网站、实际快照数据、权重公式、我的判断与攻略改进建议
 * 全部放在独立弹窗里，只有弹窗内容区一个滚动条。
 */
function ResearchPreviewModal({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<ResearchTab>("sources");
  const [dataTab, setDataTab] = useState<DataTab>("heroes");
  const [heroQuery, setHeroQuery] = useState("");
  const [augQuery, setAugQuery] = useState("");

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const filteredHeroes = useMemo(() => {
    const q = heroQuery.trim().toLowerCase();
    if (!q) return PALM_HEROES;
    return PALM_HEROES.filter((h) =>
      [h.name, h.title, h.key, ...h.roles].some((s) => s.toLowerCase().includes(q)),
    );
  }, [heroQuery]);

  const filteredAugments = useMemo(() => {
    const q = augQuery.trim().toLowerCase();
    if (!q) return CONSENSUS_AUGMENTS;
    return CONSENSUS_AUGMENTS.filter((a) => a.name.toLowerCase().includes(q));
  }, [augQuery]);

  const sourceGroups = useMemo(() => {
    const map = new Map<string, SourceRow[]>();
    for (const s of SOURCES) {
      const arr = map.get(s.group) ?? [];
      arr.push(s);
      map.set(s.group, arr);
    }
    return [...map.entries()];
  }, []);

  return (
    <div
      className="sg-modal-backdrop fixed inset-0 z-[220] flex items-center justify-center p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="海斗数据研究预览"
    >
      <div
        className="flex h-[min(720px,calc(100vh-72px))] w-full max-w-[980px] flex-col overflow-hidden rounded-[18px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-surface-elevated)] shadow-[var(--sg-shadow-popover)] backdrop-blur-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--sg-divider)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Eye className="h-4 w-4 shrink-0 text-[var(--sg-blue-deep)]" />
            <h3 className="shrink-0 text-[14px] font-semibold text-[var(--sg-ink-0)]">
              海斗数据研究预览
            </h3>
            <span className="shrink-0">
              <StatusPill tone="blue">
                掌盟 {RESEARCH_META.dataUpdatedLabel} · 补丁 {RESEARCH_META.patch}
              </StatusPill>
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭数据研究预览"
            className="shrink-0 rounded-lg p-1 text-[var(--sg-ink-2)] transition-colors hover:bg-[var(--sg-row-hover)] hover:text-[var(--sg-ink-0)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3">
          <SegmentedControl
            value={tab}
            onChange={setTab}
            options={[
              { value: "sources", label: "数据源与权重" },
              { value: "data", label: "数据明细" },
              { value: "ideas", label: "结论与建议" },
            ]}
          />
          <span className="text-[10px] text-[var(--sg-ink-2)]">滚轮只作用于本预览窗口</span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-2.5">

      {tab === "sources" ? (
        <div className="mt-2.5 flex flex-col gap-2.5">
          <div className="grid gap-2 lg:grid-cols-2">
            <div className="rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--sg-ink-0)]">英雄胜率权重（建议方案）</span>
                <span className="text-[10px] text-[var(--sg-ink-2)]">按样本量 × 可信度动态加权</span>
              </div>
              <div className="mt-2 flex flex-col gap-1.5">
                {HERO_WEIGHTS.map((w) => (
                  <div key={w.name} className="flex items-center gap-2">
                    <span className="w-[136px] shrink-0 truncate text-[10.5px] text-[var(--sg-ink-1)]">{w.name}</span>
                    <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--sg-fill-2)]">
                      <span className={`block h-full rounded-full ${w.cls}`} style={{ width: `${w.pct}%` }} />
                    </span>
                    <span className="w-[32px] shrink-0 text-right text-[10.5px] font-semibold tabular-nums text-[var(--sg-ink-0)]">{w.pct}%</span>
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-[10px] leading-[15px] text-[var(--sg-ink-2)]">
                依据：掌盟为国服官方全量口径（12-19），ARAMHex 样本最大（3,843 万局，12-18），ARAMKit 覆盖装备/分段。掌盟英雄胜率与 ARAMHex 平均只差 {RESEARCH_META.heroWinRateDiffPct}pp，口径一致可合并。
              </p>
            </div>
            <div className="rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--sg-ink-0)]">海克斯综合指数（已计算）</span>
                <span className="text-[10px] text-[var(--sg-ink-2)]">0–100 · 见 augment-consensus.json</span>
              </div>
              <div className="mt-2 flex flex-col gap-1.5">
                {INDEX_WEIGHTS.map((w) => (
                  <div key={w.name} className="flex items-center gap-2">
                    <span className="w-[190px] shrink-0 truncate text-[10.5px] text-[var(--sg-ink-1)]">{w.name}</span>
                    <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--sg-fill-2)]">
                      <span className={`block h-full rounded-full ${w.cls}`} style={{ width: `${w.pct}%` }} />
                    </span>
                    <span className="w-[32px] shrink-0 text-right text-[10.5px] font-semibold tabular-nums text-[var(--sg-ink-0)]">{w.pct}%</span>
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-[10px] leading-[15px] text-[var(--sg-ink-2)]">
                平滑：{CONSENSUS_META.formula.smoothedWinRate}；{CONSENSUS_META.formula.wilsonLowerBound}。掌盟胜率列因口径不同，只通过分位参与 20%，不直接做数值平均。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            {sourceGroups.map(([group, rows]) => (
              <div key={group}>
                <div className="mb-1 text-[10.5px] font-semibold text-[var(--sg-blue-deep)]">{group}</div>
                <div className="flex flex-col gap-1">
                  {rows.map((s) => (
                    <div
                      key={s.name}
                      className="rounded-[10px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)] px-2.5 py-1.5"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11.5px] font-semibold text-[var(--sg-ink-0)]">{s.name}</span>
                        {s.url ? (
                          <button
                            type="button"
                            onClick={() => void desktopBridge.openExternal(s.url!).catch(() => {})}
                            className="inline-flex items-center gap-0.5 text-[10px] text-[var(--sg-blue-deep)] hover:underline"
                          >
                            {s.url.replace(/^https?:\/\//, "").replace(/\/.*$/, "")}
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        ) : (
                          <span className="text-[10px] text-[var(--sg-ink-2)]">录屏 OCR 抽取（无公开 Web）</span>
                        )}
                        <span className="ml-auto">
                          <StatusPill tone={s.tone}>{s.status}</StatusPill>
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] leading-[15px] text-[var(--sg-ink-2)]">
                        <span>样本/更新：{s.sample}</span>
                        <span>用途：{s.use}</span>
                        <span className="font-medium text-[var(--sg-ink-1)]">权重：{s.weight}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {tab === "data" ? (
        <div className="mt-2.5 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              value={dataTab}
              onChange={setDataTab}
              options={[
                { value: "heroes", label: `英雄榜 ${PALM_HEROES.length}` },
                { value: "augments", label: `海克斯榜 ${CONSENSUS_AUGMENTS.length}` },
                { value: "community", label: `网友玩法 ${COMMUNITY_BUILDS.length}` },
                { value: "partners", label: `最佳拍档 ${PALM_PARTNERS.length}` },
                { value: "items", label: "装备三分类" },
              ]}
            />
          </div>

          {dataTab === "heroes" ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[180px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--sg-ink-2)]" />
                  <Input
                    value={heroQuery}
                    onChange={(e) => setHeroQuery(e.target.value)}
                    placeholder="搜索英雄名 / 称号 / 定位…"
                    className="h-8 pl-8 text-[11.5px]"
                  />
                </div>
                <span className="text-[10px] text-[var(--sg-ink-2)]">
                  掌盟海克斯大乱斗英雄榜 · 更新 {RESEARCH_META.dataUpdatedLabel} · 共 {PALM_HEROES.length} 位（T0–T4，数字越小越强）
                </span>
              </div>
              <div className="rounded-[10px] border border-[var(--sg-divider)]">
                <table className="w-full border-collapse text-[11px]">
                  <thead className="sticky top-0 z-10 bg-[var(--sg-fill-2)] text-[10px] text-[var(--sg-ink-2)]">
                    <tr>
                      <th className="px-2 py-1.5 text-left font-medium">#</th>
                      <th className="px-2 py-1.5 text-left font-medium">英雄</th>
                      <th className="px-2 py-1.5 text-left font-medium">定位</th>
                      <th className="px-2 py-1.5 text-center font-medium">掌盟 T</th>
                      <th className="px-2 py-1.5 text-right font-medium">胜率</th>
                      <th className="px-2 py-1.5 text-right font-medium">网友评分（仅口碑）</th>
                      <th className="px-2 py-1.5 text-left font-medium">掌盟顶级海克斯</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredHeroes.map((h, i) => (
                      <tr key={h.championId} className={i % 2 ? "bg-[var(--sg-fill-1)]/50" : ""}>
                        <td className="px-2 py-1 tabular-nums text-[var(--sg-ink-2)]">{h.rank}</td>
                        <td className="px-2 py-1 font-medium text-[var(--sg-ink-0)]">
                          {h.name}
                          <span className="ml-1 text-[10px] font-normal text-[var(--sg-ink-2)]">{h.title}</span>
                        </td>
                        <td className="px-2 py-1 text-[10px] text-[var(--sg-ink-1)]">{h.roles.join(" / ")}</td>
                        <td className="px-2 py-1 text-center">
                          <span className="inline-flex min-w-[26px] justify-center rounded bg-[var(--sg-blue-soft)] px-1 text-[10px] font-semibold text-[var(--sg-blue-deep)]">
                            T{h.tier}
                          </span>
                        </td>
                        <td className="px-2 py-1 text-right font-semibold tabular-nums text-[var(--sg-ink-0)]">{pct(h.winRate)}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-[var(--sg-ink-2)]">{h.score.toFixed(1)}</td>
                        <td className="px-2 py-1 text-[10px] text-[var(--sg-ink-1)]">
                          {h.topAugments.slice(0, 3).join(" / ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          {dataTab === "augments" ? (
            <>
              <div className="rounded-[10px] border border-[var(--sg-blue)]/25 bg-[var(--sg-blue)]/5 px-2.5 py-1.5 text-[10.5px] leading-[16px] text-[var(--sg-ink-1)]">
                综合指数 = 55%×Wilson 95% 下界分位 + 25%×选取热度分位 + 20%×掌盟指数分位。
                「客观胜率」为 ARAMHex 英雄×海克斯聚合口径；「掌盟胜率」列与其他源口径不同，只作独立参考，不参与数值平均。
              </div>
              <div className="relative min-w-[180px]">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--sg-ink-2)]" />
                <Input
                  value={augQuery}
                  onChange={(e) => setAugQuery(e.target.value)}
                  placeholder="搜索海克斯名称…"
                  className="h-8 pl-8 text-[11.5px]"
                />
              </div>
              <div className="rounded-[10px] border border-[var(--sg-divider)]">
                <table className="w-full border-collapse text-[11px]">
                  <thead className="sticky top-0 z-10 bg-[var(--sg-fill-2)] text-[10px] text-[var(--sg-ink-2)]">
                    <tr>
                      <th className="px-2 py-1.5 text-left font-medium">综合#</th>
                      <th className="px-2 py-1.5 text-left font-medium">海克斯</th>
                      <th className="px-2 py-1.5 text-center font-medium">品质</th>
                      <th className="px-2 py-1.5 text-right font-medium">客观胜率</th>
                      <th className="px-2 py-1.5 text-right font-medium">样本场次</th>
                      <th className="px-2 py-1.5 text-right font-medium">Wilson 下界</th>
                      <th className="px-2 py-1.5 text-right font-medium">选取热度</th>
                      <th className="px-2 py-1.5 text-right font-medium">掌盟胜率*</th>
                      <th className="px-2 py-1.5 text-right font-medium">综合指数</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAugments.map((a, i) => (
                      <tr key={a.name} className={i % 2 ? "bg-[var(--sg-fill-1)]/50" : ""}>
                        <td className="px-2 py-1 tabular-nums text-[var(--sg-ink-2)]">{a.rank ?? "—"}</td>
                        <td className="px-2 py-1 font-medium text-[var(--sg-ink-0)]">{a.name}</td>
                        <td className="px-2 py-1 text-center text-[10px] text-[var(--sg-ink-1)]">{RARITY_LABEL[a.rarity] ?? a.rarity}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-[var(--sg-ink-0)]">{typeof a.objectiveWinRate !== "number" ? "—" : pct(a.objectiveWinRate)}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-[var(--sg-ink-2)]">{fmtInt(a.games)}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-[var(--sg-ink-2)]">{typeof a.wilsonLowerBound !== "number" ? "—" : a.wilsonLowerBound.toFixed(2)}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-[var(--sg-ink-2)]">{typeof a.popularityPct !== "number" ? "—" : `${a.popularityPct.toFixed(2)}%`}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-[var(--sg-ink-2)]">{pct(a.palmWinRate)}</td>
                        <td className="px-2 py-1 text-right font-semibold tabular-nums text-[var(--sg-blue-deep)]">{typeof a.recommendIndex !== "number" ? "—" : a.recommendIndex.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-[10px] text-[var(--sg-ink-2)]">
                * 掌盟胜率列口径不同（高选取率普遍偏高 8–13pp），仅作独立参考；网友评分不在此表参与任何排序。
              </div>
            </>
          ) : null}

          {dataTab === "community" ? (
            <div className="flex flex-col gap-2">
              <div className="rounded-[10px] border border-[var(--sg-blue)]/25 bg-[var(--sg-blue)]/5 px-2.5 py-1.5 text-[10.5px] leading-[16px] text-[var(--sg-ink-1)]">
                {COMMUNITY_META.source} · {COMMUNITY_META.selection.visiblePosts} 条可见投稿中精选 {COMMUNITY_META.selection.curated} 条；用 ARAMHex 16.24 英雄×海克斯条件胜率对比该英雄基础胜率做二次校验。{COMMUNITY_META.keyFindings[0]}
              </div>
              <div className="grid gap-2 lg:grid-cols-2">
                {COMMUNITY_BUILDS.map((b) => {
                  const meta = DECISION_LABEL[b.decision] ?? { label: b.decision, tone: "neutral" as const };
                  const scored = b.validated.filter((v): v is { name: string; delta: number; games: number } => typeof v.delta === "number");
                  const best = [...scored].sort((x, y) => y.delta - x.delta).slice(0, 3);
                  const worst = [...scored].sort((x, y) => x.delta - y.delta).slice(0, 2);
                  return (
                    <div key={b.id} className="rounded-[12px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)] p-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11.5px] font-semibold text-[var(--sg-ink-0)]">{b.champion} · {b.title}</span>
                        <span className="ml-auto">
                          <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--sg-ink-2)]">
                        作者 {b.author} · 评分 {b.rating.toFixed(1)}（{fmtInt(b.ratingCount)} 人）· 点赞 {fmtInt(b.likes)} · 英雄基础胜率 {b.baseline.toFixed(2)}%
                      </div>
                      <p className="mt-1 text-[10.5px] leading-[16px] text-[var(--sg-ink-1)]">{b.note}</p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {b.keep.slice(0, 8).map((n) => (
                          <span key={n} className="rounded bg-[var(--sg-success)]/12 px-1.5 py-0.5 text-[10px] text-[var(--sg-success)]">+ {n}</span>
                        ))}
                        {b.drop.slice(0, 6).map((n) => (
                          <span key={n} className="rounded bg-[var(--sg-danger)]/12 px-1.5 py-0.5 text-[10px] text-[var(--sg-danger)] line-through">{n}</span>
                        ))}
                      </div>
                      {b.validated.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] tabular-nums text-[var(--sg-ink-2)]">
                          {best.map((v) => (
                            <span key={`best-${v.name}`} className="text-[var(--sg-success)]">
                              {v.name} {v.delta > 0 ? "+" : ""}{v.delta.toFixed(2)}pp
                            </span>
                          ))}
                          {worst.map((v) => (
                            <span key={`worst-${v.name}`} className="text-[var(--sg-danger)]">
                              {v.name} {v.delta.toFixed(2)}pp
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {dataTab === "partners" ? (
            <div className="rounded-[10px] border border-[var(--sg-divider)]">
              <table className="w-full border-collapse text-[11px]">
                <thead className="bg-[var(--sg-fill-2)] text-[10px] text-[var(--sg-ink-2)]">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-medium">#</th>
                    <th className="px-2 py-1.5 text-left font-medium">英雄 A</th>
                    <th className="px-2 py-1.5 text-left font-medium">英雄 B</th>
                    <th className="px-2 py-1.5 text-right font-medium">组合胜率</th>
                    <th className="px-2 py-1.5 text-right font-medium">选取率</th>
                  </tr>
                </thead>
                <tbody>
                  {PALM_PARTNERS.map((p) => (
                    <tr key={p.rank} className="border-t border-[var(--sg-divider)]">
                      <td className="px-2 py-1 tabular-nums text-[var(--sg-ink-2)]">{p.rank}</td>
                      <td className="px-2 py-1 text-[var(--sg-ink-0)]">{p.championA}</td>
                      <td className="px-2 py-1 text-[var(--sg-ink-0)]">{p.championB}</td>
                      <td className="px-2 py-1 text-right font-semibold tabular-nums text-[var(--sg-ink-0)]">{p.winRate.toFixed(2)}%</td>
                      <td className="px-2 py-1 text-right tabular-nums text-[var(--sg-ink-2)]">{p.pickRate.toFixed(2)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="px-2.5 py-1.5 text-[10px] text-[var(--sg-ink-2)]">
                仅录屏中可见的前 6 组「最佳拍档」；掌盟 12-19 页面口径，样本量未展示，仅作参考。
              </div>
            </div>
          ) : null}

          {dataTab === "items" ? (
            <div className="grid gap-2 sm:grid-cols-3">
              {[
                { name: "经典", count: 248, note: "召唤师峡谷 · Data Dragon map 11" },
                { name: "大乱斗", count: 284, note: "极地大乱斗 / 海克斯大乱斗 · map 12" },
                { name: "斗魂", count: 204, note: "斗魂竞技场 · map 30" },
              ].map((x) => (
                <div key={x.name} className="rounded-[12px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)] p-2.5">
                  <div className="text-[10.5px] text-[var(--sg-ink-2)]">{x.name}</div>
                  <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-[var(--sg-ink-0)]">{x.count} 件</div>
                  <div className="mt-0.5 text-[10px] text-[var(--sg-ink-2)]">{x.note}</div>
                </div>
              ))}
              <div className="sm:col-span-3 rounded-[10px] bg-[var(--sg-fill-1)] px-2.5 py-2 text-[10.5px] leading-[16px] text-[var(--sg-ink-1)]">
                装备百科按 Data Dragon 16.24.1 的 map 11/12/30 分为经典 / 大乱斗 / 斗魂三类，同名优先当前模式专属版本（经典优先基础 ID），合计 609 件；图标已转为 48px WebP。来源：Data Dragon、CommunityDragon，同步脚本 scripts/sync_items.mjs。
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "ideas" ? (
        <div className="mt-2.5 flex flex-col gap-2.5">
          <div className="grid gap-2 lg:grid-cols-2">
            {IDEAS.map((idea) => (
              <div key={idea.title} className="rounded-[12px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)] p-2.5">
                <div className="flex items-center gap-1.5">
                  <StatusPill tone={idea.tone}>{idea.tag}</StatusPill>
                  <span className="text-[11.5px] font-semibold text-[var(--sg-ink-0)]">{idea.title}</span>
                </div>
                <p className="mt-1.5 text-[10.5px] leading-[17px] text-[var(--sg-ink-1)]">{idea.body}</p>
              </div>
            ))}
          </div>
          <div className="rounded-[12px] border border-[var(--sg-glass-stroke)] bg-[var(--sg-fill-1)] p-2.5">
            <div className="mb-1.5 text-[11px] font-semibold text-[var(--sg-ink-0)]">下一步路线（攻略提升优先级）</div>
            <div className="flex flex-col gap-1">
              {NEXT_STEPS.map((s) => (
                <div key={s.text} className="flex items-start gap-2 text-[10.5px] leading-[17px]">
                  <span
                    className={`mt-0.5 inline-flex w-[34px] shrink-0 justify-center rounded px-1 text-[10px] font-semibold ${
                      s.done
                        ? "bg-[var(--sg-success)]/15 text-[var(--sg-success)]"
                        : s.p === "P0"
                          ? "bg-[var(--sg-danger)]/15 text-[var(--sg-danger)]"
                          : "bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
                    }`}
                  >
                    {s.p}
                  </span>
                  <span className={s.done ? "text-[var(--sg-ink-1)]" : "text-[var(--sg-ink-0)]"}>{s.text}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="text-[10px] leading-[15px] text-[var(--sg-ink-2)]">
            研究快照：{RESEARCH_META.source}（{RESEARCH_META.recordedAt}，{RESEARCH_META.frames} 帧 OCR → {RESEARCH_META.heroRows} 英雄 / {RESEARCH_META.augmentRows} 海克斯）。口径：{RESEARCH_META.modeScope}；补丁 {RESEARCH_META.patch}；页面更新 {RESEARCH_META.dataUpdatedLabel}。
          </div>
        </div>
      ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * 设置 → 数据页「数据来源与可信度」卡片内的海斗研究入口条：
 * 只保留一行摘要 + 主按钮，点击后在独立预览窗口查看全部内容，
 * 避免设置页和表格各自带滚动条导致滚轮误触。
 */
export const ResearchPanel = () => {
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--sg-blue)]/30 bg-[var(--sg-blue-soft)]/45 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2.5 overflow-hidden whitespace-nowrap">
          <span className="shrink-0 text-[12px] font-semibold text-[var(--sg-ink-0)]">
            海斗数据研究（2026-12-20）
          </span>
          <span className="min-w-0 truncate text-[10.5px] text-[var(--sg-ink-2)]">
            来源 {SOURCES.length} · 英雄 {PALM_HEROES.length} · 海克斯 {CONSENSUS_AUGMENTS.length} · 网友玩法 {COMMUNITY_BUILDS.length} · 最佳拍档 {PALM_PARTNERS.length}
          </span>
        </div>
        <Button
          size="sm"
          variant="primary"
          onClick={() => setOpen(true)}
          aria-label="打开海斗数据研究预览"
        >
          <Eye className="h-3.5 w-3.5" />
          打开预览
        </Button>
      </div>
      {open ? createPortal(<ResearchPreviewModal onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
};
