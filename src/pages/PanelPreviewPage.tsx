import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Crosshair,
  Info,
  LayoutGrid,
  Monitor,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Swords,
  Users,
} from "lucide-react";
import { Button } from "@/design-system/components";
import { teamCard } from "@/features/augments/hudBadge";
import { tabDetailRect } from "@/features/augments/tabNotes";
import { DraftStageBackdrop, InGameStageBackdrop, LobbyStageBackdrop } from "@/features/hud/GameStageBackdrop";
import { HudCanvasPreview } from "@/features/hud/HudCanvasPreview";
import {
  DEMO_BOUNDS,
  demoBenchBadges,
  demoCardBadges,
  demoLobbyCard,
  demoSkinInfo,
  demoTabNotes,
  demoTTeamCards,
} from "@/dev/demoHudBadges";

/**
 * 界面预览中心：把跟随游戏出现的界面集中列出，不用开局就能验收。
 * 关键：徽章/面板按真实屏幕坐标叠加在「游戏界面结构示意」底图上，
 * 让人一眼看懂「它贴在游戏里的哪个位置、由什么触发」。
 */
type PreviewId =
  | "lobby-card"
  | "team-cards"
  | "augment-badges"
  | "skin-info"
  | "bench-badges"
  | "tab-compact"
  | "tab-detail"
  | "build-follow";

type Group = {
  label: string;
  icon: React.ReactNode;
  items: { id: PreviewId; name: string; when: string; icon: React.ReactNode }[];
};

const GROUPS: Group[] = [
  {
    label: "客户端大厅",
    icon: <Monitor className="h-3.5 w-3.5" />,
    items: [
      { id: "lobby-card", name: "大厅战绩卡", when: "匹配大厅 · 玩家卡牌下方", icon: <Monitor className="h-4 w-4" /> },
    ],
  },
  {
    label: "选人阶段",
    icon: <Users className="h-3.5 w-3.5" />,
    items: [
      { id: "team-cards", name: "队友卡片", when: "选人时 · 左侧队友栏", icon: <Users className="h-4 w-4" /> },
      { id: "augment-badges", name: "海克斯三选一", when: "三选一出现时 · 卡内评级 + 卡上说明", icon: <Sparkles className="h-4 w-4" /> },
      { id: "skin-info", name: "皮肤区英雄说明", when: "锁定英雄后 · 皮肤展示区居中浮层", icon: <Info className="h-4 w-4" /> },
      { id: "bench-badges", name: "备战席胜率", when: "大乱斗/斗魂 · 头像下方", icon: <LayoutGrid className="h-4 w-4" /> },
    ],
  },
  {
    label: "局内对局",
    icon: <Swords className="h-3.5 w-3.5" />,
    items: [
      { id: "tab-compact", name: "本局战力", when: "按住 Tab · 名字线简述 + 行首称号与段位（同时显示下方战况分析）", icon: <ShieldCheck className="h-4 w-4" /> },
      { id: "tab-detail", name: "战况分析", when: "按住 Tab · 计分板下方同宽长框（与名字线注释同屏）", icon: <Crosshair className="h-4 w-4" /> },
      { id: "build-follow", name: "出装跟随", when: "回城 / 阵亡 / 复活后 15 秒 / 商店 · 左侧中部空区浮窗", icon: <ShoppingBag className="h-4 w-4" /> },
    ],
  },
];

/** 每项的一句话说明：贴在哪个界面、对应游戏里的什么区块、怎么触发 */
const BRIEF: Record<PreviewId, string> = {
  "lobby-card": "客户端匹配大厅里贴在自己玩家卡牌（头像 / 名字 / 称号 / 三个徽章）下方：左边胜率、中间 KD、右边最近 5 场红绿点，按当前队列筛选战绩。只在匹配制大厅出现，主页 / 自定义 / 云顶不叠加。",
  "team-cards": "选人阶段贴在左侧队友栏每一行：近 N 场胜率 / 最近 5 场红绿点 / KDA，三块横向排开。",
  "augment-badges": "局内海克斯三选一出现时：每张卡内下方有细分隔线 + 大号评级（‹S› 金色 / ‹A› 红色 / ‹B› 青色 / ‹C› 灰色）+ 选取率 + 最次要的一行提示，卡片正上方浮一个短说明框（星标 + 最多两行玩法要点）。主字大、次要字小，一眼看出该选哪张；数据不足时回退到全英雄均值。",
  "skin-info": "选人锁定英雄后的皮肤展示区：居中一块半透明深色说明浮层，左列右对齐「T 级 · 胜率」+「对局建议」（这个英雄的通用玩法思路，不绑定出装，也不写玩法流派/核心装），右列左对齐「高选取率海克斯」（非海斗模式显示「主推符文」）；海斗按流派核心海克斯取前三个，峡谷按当前符文方案取基石与常用符文。",
  "bench-badges": "大乱斗/斗魂备战席里，每个头像左上角是 T1~T5 档位角标，正下方一行小胜率（绿高红低），一眼看出该抢哪个。",
  "tab-compact": "局内按住 Tab 时，计分板上出现名字线注释（不弹独立窗口）：胜率与 KD 写在玩家 ID 与英雄头像之间（左列贴 ID 右侧、右列镜像贴 ID 左侧），档位称号固定在每行行首外侧留白（敌方行左右镜像），称号内侧紧跟段位徽章（单双排看单双段位、灵活组排看灵活段位，其它模式取最高段位），不越出面板、不挡头像与召唤师技能。同一时间下方还会展开战况分析长框，松开 Tab 一起收起。",
  "tab-detail": "局内按住 Tab 时，与计分板名字线注释同屏展开：在计分板正下方展开一个比计分板略窄的长框，显示胜率预测、人头/经济/等级/存活/龙塔差值、现在怎么打、重点人物、针对出装、资源计时、选手成色（选人前侦察的大腿与软肋）以及带「我」标记和选人前胜率的五路对位。配置了 AI 模型后，「现在怎么打」下方还会显示 2 条实时 AI 建议；大乱斗 / 海斗 / 斗魂模式自动隐藏并过滤小龙、大龙、野怪等无关内容。窗口为纯展示层，右键不会弹出菜单。",
  "build-follow": "回城到达泉水、阵亡、复活后 15 秒内或打开商店时自动弹出（死亡期间一直在；Esc 收起商店/回城来源，F8 也可手动开关），浮在左侧中部空区，不挡顶部计时条、队友栏、技能栏与小地图；顶部提示行固定预留空间，复活/回城后在原地待满 5 秒才淡入提醒离开泉水；按局势/海克斯逐件推荐下一件装备。",
};

/**
 * 面板尺寸按实际内容量定（2026-12-18 用户要求"有多少内容就开多大窗口，美观最重要"）。
 * 测量：战况分析内容仅占 ~328px，原窗口 1123px 高严重空旷 → 压到 420px。
 */
const TAB_DETAIL = tabDetailRect(2560, 1440);
const BUILD_W = Math.round(2560 * 0.135);
const PANEL_SIZES: Record<string, { w: number; h: number }> = {
  "tab-detail": { w: TAB_DETAIL.w, h: TAB_DETAIL.h },
  "build-follow": { w: BUILD_W, h: Math.round((BUILD_W * 188) / 320) },
};

/** 面板在 2560×1440 屏幕上的真实左上角（与 hud.rs place_tactics/place_build_panel 一致） */
const PANEL_RECT: Record<string, { x: number; y: number }> = {
  "tab-detail": { x: TAB_DETAIL.x, y: TAB_DETAIL.y },
  "build-follow": { x: Math.round(2560 * 0.012), y: Math.round(1440 * 0.44) },
};

/** 逻辑画布 1600×900，映射到真实屏幕（DEMO_BOUNDS 与实机一致）的统一缩放系数 */
const F = 1600 / DEMO_BOUNDS.width;

type StageKind = "draft" | "ingame" | "lobby";
type PreviewPage = "overview" | "closeup";

/** 16:9 舞台：内部固定 1600×900 逻辑坐标，随容器等比缩放 */
function StageFrame({ children, kind, highlight }: {
  children: React.ReactNode;
  kind: StageKind;
  highlight: "team" | "bench" | "augment" | "skin" | "panel" | "tabnotes" | "detail" | "lobby-card";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setScale(el.clientWidth / 1600);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="relative w-full overflow-hidden rounded-[12px] border border-[var(--sg-divider)]"
      style={{ aspectRatio: "16 / 9" }}
    >
      <div
        className="absolute left-0 top-0"
        style={{ width: 1600, height: 900, transform: `scale(${scale})`, transformOrigin: "top left" }}
      >
        {kind === "draft"
          ? <DraftStageBackdrop highlight={highlight} />
          : kind === "lobby"
            ? <LobbyStageBackdrop highlight={highlight} />
            : <InGameStageBackdrop highlight={highlight} />}
        {children}
      </div>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[10px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)] px-3 py-2 text-[11px] leading-[17px] text-[var(--sg-ink-2)]">
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-2.5 w-5 rounded-sm border border-dashed border-[var(--hud-gold)]" />
        金色虚线框 = 该界面/徽章出现的位置
      </span>
      <span>灰蓝区块为游戏界面结构示意（非官方美术），只用于说明叠加关系。</span>
    </div>
  );
}

/** 徽章按原始像素 1:1 展示，方便看清字形与配色（实际游戏里就是这个尺寸） */
function BadgeCloseup({ specs }: { specs: { x: number; y: number; w: number; h: number; pixels: string; label: string }[] }) {
  return (
    <div className="max-w-full rounded-[12px] border border-[var(--sg-divider)] bg-[var(--hud-start)] p-4">
      <div className="flex flex-wrap items-start gap-3">
        {specs.map((spec, i) => (
          <div key={i} style={{ width: spec.w }} title={spec.label}>
            <HudCanvasPreview spec={spec} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** 第一页「全景」：舞台按可视高度收缩，保证整页不出现滚动条 */
function StageWrap({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <div className="w-full" style={{ maxWidth: "min(100%, calc((100vh - 300px) * 16 / 9))" }}>
        {children}
      </div>
    </div>
  );
}

/** 第二页「局部」：面板原尺寸在容器内自动等比缩放，保证完整显示不裁切 */
function PanelCloseup({ url, titleText, size }: { url: string; titleText: string; size: { w: number; h: number } }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setScale(Math.min(1, Math.max(120, r.width - 4) / size.w, Math.max(120, r.height - 4) / size.h));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [size.w, size.h]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={ref} className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        <div
          className="shrink-0 overflow-hidden rounded-[8px] border-2 border-[var(--hud-divider)] bg-[var(--hud-start)]"
          style={{ width: Math.round(size.w * scale), height: Math.round(size.h * scale) }}
        >
          <iframe
            title={`${titleText} 原尺寸`}
            src={url}
            style={{ width: size.w, height: size.h, transform: `scale(${scale})`, transformOrigin: "top left" }}
            className="block border-0 bg-[var(--hud-start)]"
          />
        </div>
      </div>
    </div>
  );
}

export const PanelPreviewPage = () => {
  const [active, setActive] = useState<PreviewId>("team-cards");
  const [page, setPage] = useState<PreviewPage>("overview");
  const [iconTick, setIconTick] = useState(0);
  const base = typeof window !== "undefined" ? window.location.pathname : "/";

  useEffect(() => {
    document.title = "界面预览中心 · 上号";
  }, []);

  const canvasSpecs = useMemo(() => {
    if (active === "lobby-card") {
      return demoLobbyCard();
    }
    if (active === "team-cards") {
      return demoTTeamCards().map((spec) => ({ ...teamCard(spec), label: `近 ${spec.games} 场 ${spec.rate} · KDA ${spec.kda}` }));
    }
    if (active === "augment-badges") {
      return demoCardBadges();
    }
    if (active === "skin-info") {
      return demoSkinInfo(() => setIconTick((tick) => tick + 1));
    }
    if (active === "bench-badges") {
      // demoBenchBadges 已直接返回绘制结果（角标 + 胜率），无需再过 badge()
      return demoBenchBadges().map((spec) => ({ ...spec, label: "备战席档位/胜率" }));
    }
    if (active === "tab-compact") {
      return demoTabNotes(() => setIconTick((tick) => tick + 1));
    }
    return [];
  }, [active, iconTick]);

  const renderPreview = () => {
    const isBadge = active === "lobby-card" || active === "team-cards" || active === "augment-badges" || active === "skin-info" || active === "bench-badges" || active === "tab-compact";
    if (isBadge) {
      const highlight = active === "lobby-card" ? "lobby-card" : active === "team-cards" ? "team" : active === "augment-badges" ? "augment" : active === "skin-info" ? "skin" : active === "bench-badges" ? "bench" : "tabnotes";
      if (page === "closeup") {
        return (
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
            <BadgeCloseup specs={canvasSpecs} />
          </div>
        );
      }
      const kind: StageKind = active === "lobby-card" ? "lobby" : active === "tab-compact" ? "ingame" : "draft";
      return (
        <StageWrap>
          <StageFrame kind={kind} highlight={highlight}>
            {canvasSpecs.map((spec, i) => (
              <div
                key={i}
                className="absolute"
                style={{
                  left: spec.x * F,
                  top: spec.y * F,
                  width: spec.w * F,
                }}
                title={spec.label}
              >
                <HudCanvasPreview spec={spec} />
              </div>
            ))}
          </StageFrame>
        </StageWrap>
      );
    }

    const size = PANEL_SIZES[active];
    const rect = PANEL_RECT[active];
    const url =
      active === "tab-detail"
        ? `${base}?mode=tactics-overlay&demo=1`
        : `${base}?mode=build-overlay&demo=1`;
    if (page === "closeup") {
      return <PanelCloseup url={url} titleText={current?.name ?? active} size={size} />;
    }
    return (
      <StageWrap>
        <StageFrame kind="ingame" highlight={active === "tab-detail" ? "detail" : "panel"}>
          <div
            className="absolute overflow-hidden rounded-[6px] border-2 border-[var(--hud-divider)]"
            style={{
              left: rect.x * F,
              top: rect.y * F,
              width: size.w * F,
              height: size.h * F,
            }}
          >
            <iframe
              title={`${active} 预览`}
              src={url}
              style={{ width: size.w, height: size.h, transform: `scale(${F})`, transformOrigin: "top left" }}
              className="block border-0 bg-[var(--hud-start)]"
            />
          </div>
        </StageFrame>
      </StageWrap>
    );
  };

  const current = GROUPS.flatMap((g) => g.items).find((i) => i.id === active);

  return (
    <div className="flex h-screen gap-5 overflow-hidden bg-[var(--background)] p-5 text-[var(--foreground)]">
      <aside className="flex w-[280px] shrink-0 flex-col gap-5">
        <div>
          <Button size="sm" variant="secondary" onClick={() => { window.location.href = base; }}>
            <ArrowLeft className="h-4 w-4" /> 返回主界面
          </Button>
        </div>
        <div>
          <h1 className="text-[15px] font-medium">界面预览中心</h1>
          <p className="mt-1 text-[12px] leading-[18px] text-[var(--muted-foreground)]">
            所有跟随游戏出现的界面都在这里。点选查看，不用开局核实。
          </p>
        </div>
        {GROUPS.map((group) => (
          <div key={group.label} className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-[var(--muted-foreground)]">
              {group.icon} {group.label}
            </div>
            {group.items.map((item) => {
              const selected = active === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActive(item.id)}
                  aria-current={selected ? "true" : undefined}
                  className={`group relative flex items-center gap-3 overflow-hidden rounded-[12px] border px-3 py-3 text-left transition ${
                    selected
                      ? "border-[var(--sg-blue)]/50 bg-[var(--sg-blue)]/10 shadow-sm"
                      : "border-[var(--sg-divider)] bg-[var(--card)] hover:border-[var(--sg-blue)]/40 hover:bg-[var(--muted)]"
                  }`}
                >
                  {selected ? <span className="absolute inset-y-0 left-0 w-1 bg-[var(--sg-blue)]" /> : null}
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] transition ${
                      selected
                        ? "bg-[var(--sg-blue)] text-[var(--card)]"
                        : "bg-[var(--muted)] text-[var(--muted-foreground)] group-hover:text-[var(--foreground)]"
                    }`}
                  >
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-[13px] font-medium ${selected ? "text-[var(--sg-blue-deep)]" : "text-[var(--foreground)]"}`}>
                      {item.name}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[var(--muted-foreground)]">{item.when}</span>
                  </span>
                  {selected ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--sg-blue)]" /> : null}
                </button>
              );
            })}
          </div>
        ))}
      </aside>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-medium">{current?.name}</h2>
            <p className="text-[12px] text-[var(--muted-foreground)]">{current?.when}</p>
          </div>
          <div className="flex items-center gap-1 rounded-[10px] border border-[var(--sg-divider)] bg-[var(--sg-fill-1)] p-1">
            {([
              { id: "overview", label: "第一页 · 全景" },
              { id: "closeup", label: "第二页 · 局部" },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPage(tab.id)}
                aria-pressed={page === tab.id}
                className={`rounded-[8px] px-3 py-1.5 text-[12px] font-medium transition ${
                  page === tab.id
                    ? "bg-[var(--sg-blue)] text-[var(--card)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* 这是什么 / 在哪出现 / 怎么触发 */}
        <div className="flex items-start gap-2 rounded-[10px] border border-[var(--sg-blue)]/30 bg-[var(--sg-blue)]/5 px-3 py-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sg-blue)]" />
          <p className="text-[12px] leading-[19px] text-[var(--foreground)]">{BRIEF[active]}</p>
        </div>

        {page === "overview" ? <Legend /> : null}
        {renderPreview()}
      </main>
    </div>
  );
};
