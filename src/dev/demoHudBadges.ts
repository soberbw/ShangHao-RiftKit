/** 选人 HUD 徽章预览用的示例规格，直接喂给真实的 teamCard / badge 绘制函数。 */
import {
  augmentCardBox,
  augmentCardInfoLabel,
  augmentTipLabel,
  benchBox,
  benchCorner,
  benchCornerBox,
  benchRate,
  champSkinInfoLabel,
  skinInfoBox,
  teamBox,
  type TeamCardSpec,
} from "@/features/augments/hudBadge";
import { benchGradeOf, benchToneOf, rateToneOf } from "@/features/augments/benchGrade";
import { demoNote, demoRankTag, demoTierTag, type TabNotePart } from "@/features/augments/tabNotes";
import { lobbyCard } from "@/features/augments/lobbyCard";

/** 2560×1440 选人画面 */
export const DEMO_BOUNDS = { width: 2560, height: 1440, draft: true };
/** 三张海克斯候选卡的中心（归一化），与真实 OCR 返回一致 */
const DEMO_CARD_ANCHORS = [
  { centerX: 0.2, centerY: 0.5 },
  { centerX: 0.5, centerY: 0.5 },
  { centerX: 0.8, centerY: 0.5 },
];

const TEAM_ROWS = [
  { floor: 1, games: 11, rate: "58.4%", tone: "gold" as const, dots: [true, true, false, true, true], kda: "6.2" },
  { floor: 2, games: 11, rate: "54.1%", tone: "aqua" as const, dots: [true, false, true, true, false], kda: "4.8" },
  { floor: 3, games: 8, rate: "49.8%", tone: "slate" as const, dots: [false, true, false, true, false], kda: "3.8" },
  { floor: 4, games: 13, rate: "61.2%", tone: "gold" as const, dots: [true, true, true, false, true], kda: "7.4" },
  { floor: 5, games: 10, rate: "52.6%", tone: "aqua" as const, dots: [true, false, true, true, true], kda: "4.1" },
];

export function demoTTeamCards(): TeamCardSpec[] {
  return TEAM_ROWS.map((r) => ({
    ...teamBox(DEMO_BOUNDS, r.floor),
    tone: r.tone,
    games: r.games,
    rate: r.rate,
    dots: r.dots,
    kda: r.kda,
  }));
}

// 覆盖 T1~T5 五档，便于预览确认每档配色与字形
const BENCH_RATES = [58.3, 53.2, 50.8, 47.6, 44.2, 56.8, 51.7, 49.1, 61.5, 45.4];
/** 备战席：每个头像返回「左上角档位角标 + 下方小胜率」两个绘制结果。 */
export function demoBenchBadges() {
  return BENCH_RATES.flatMap((rate, i) => [
    benchCorner({ ...benchCornerBox(DEMO_BOUNDS, i), grade: benchGradeOf(rate), color: benchToneOf(rate) }),
    benchRate({ ...benchBox(DEMO_BOUNDS, i), rate, color: rateToneOf(rate) }),
  ]);
}

const CARD_DATA = [
  {
    grade: "S",
    color: "gold",
    pickText: "选取率 68.4%",
    note: "本英雄强势强化，优先考虑",
    brief: "攻击与技能会灼烧目标，持续造成最大生命值伤害。",
  },
  {
    grade: "A",
    color: "danger",
    pickText: "选取率 41.2%",
    note: "强度均衡，按阵容选择",
    brief: "参与击杀后永久获得适应之力，越战越强。",
  },
  {
    grade: "B",
    color: "aqua",
    pickText: "选取率 22.6%",
    note: "低于本英雄平均，谨慎选择",
    brief: "减少终极技能冷却时间，更频繁地开团。",
  },
];
/** 局内海克斯三选一：每张卡「卡内下方评级块 + 卡正上方短说明框」两层，喂给真实绘制函数 */
export function demoCardBadges() {
  return CARD_DATA.flatMap((c, i) => {
    const box = augmentCardBox(DEMO_BOUNDS, DEMO_CARD_ANCHORS, i);
    if (!box) return [];
    const tip = augmentTipLabel({ ...box.tip, brief: c.brief, color: c.color });
    const info = augmentCardInfoLabel({ ...box.info, grade: c.grade, color: c.color, pickText: c.pickText, note: c.note });
    return [
      { ...tip, label: `卡上说明：${c.brief}` },
      { ...info, label: `${c.grade} · ${c.pickText} · ${c.note}` },
    ];
  });
}

/** 选人锁定英雄后皮肤展示区的英雄简要说明浮层 */
export function demoSkinInfo(onIconReady?: () => void) {
  return [
    {
      ...champSkinInfoLabel({
        ...skinInfoBox(DEMO_BOUNDS),
        title: "虚幻武器法坦流",
        tier: "T1",
        winRate: 54.32,
        picksLabel: "高选取率海克斯",
        picks: [
          { name: "大法师", iconUrl: "/lol-assets/augments/eureka_large.webp" },
          { name: "回归基本功", iconUrl: "/lol-assets/augments/backtobasics_large.webp" },
          { name: "利刃华尔兹", iconUrl: "/lol-assets/augments/bladewaltz_large.webp" },
        ],
        summary: "围绕虚幻武器叠层，靠心之钢堆血量后转AP装备收割。",
        onIconReady,
      }),
      label: "皮肤展示区 · 英雄简要说明（玩法 / 层级胜率 / 高选取率海克斯或主推符文）",
    },
  ];
}

/** 局内按住计分板键：名字线上 ID 与头像之间的「胜率 + KD」简述、行首外侧留白的档位称号示例（几何与实机一致） */
export function demoTabNotes(onIconReady?: () => void) {
  const rows: Array<{
    name: string;
    tier: string;
    rate: number;
    kd: string;
    rank: string;
  }> = [
    { name: "不进女色", tier: "纯大腿", rate: 58, kd: "10.8", rank: "翡翠 IV" },
    { name: "Hide on bush", tier: "上等马", rate: 54, kd: "6.2", rank: "钻石 II" },
    { name: "上分机器", tier: "中等马", rate: 49, kd: "4.1", rank: "铂金 I" },
    { name: "小猫咪", tier: "下等马", rate: 46, kd: "2.6", rank: "黄金 III" },
    { name: "阿狸", tier: "上等马", rate: 52, kd: "5.4", rank: "翡翠 II" },
  ];
  const enemies: Array<{
    name: string;
    tier: string;
    rate: number;
    kd: string;
    rank: string;
  }> = [
    { name: "Faker", tier: "通天代", rate: 62, kd: "12.4", rank: "王者" },
    { name: "T1 Gumayusi", tier: "上等马", rate: 55, kd: "7.1", rank: "宗师" },
    { name: "通天代玩家", tier: "中等马", rate: 50, kd: "4.8", rank: "大师" },
    { name: "敌方辅助", tier: "下等马", rate: 47, kd: "2.9", rank: "钻石 IV" },
    { name: "中路选手", tier: "中等马", rate: 51, kd: "5.0", rank: "翡翠 I" },
  ];
  const noteOf = (r: { rate: number; kd: string }): TabNotePart[] => [
    { text: "胜率 ", color: "sub" },
    { text: `${r.rate}%`, color: r.rate >= 50 ? "aqua" : "danger" },
    { text: " · KD ", color: "sub" },
    { text: r.kd, color: "ink" },
  ];
  const build = (side: "left" | "right", rowIndex: number, r: { name: string; tier: string; rate: number; kd: string; rank: string }) => {
    const note = demoNote(DEMO_BOUNDS, side, rowIndex, noteOf(r));
    const tag = demoTierTag(DEMO_BOUNDS, side, rowIndex, r.name, r.tier);
    const rank = demoRankTag(DEMO_BOUNDS, side, rowIndex, r.name, r.tier, r.rank, onIconReady);
    const out = [];
    if (note) out.push({ ...note, label: `${r.name} · 名字线简述：胜率 ${r.rate}% · KD ${r.kd}` });
    if (tag) out.push({ ...tag, label: `${r.name} · 行首称号：${r.tier}` });
    if (rank) out.push({ ...rank, label: `${r.name} · 段位：${r.rank}` });
    return out;
  };
  return [
    ...rows.flatMap((r, i) => build("left", i, r)),
    ...enemies.flatMap((r, i) => build("right", i, r)),
  ];
}

/** 客户端匹配大厅：自己玩家卡牌下方的战绩卡（胜率 / KD / 最近 5 场红绿点） */
export function demoLobbyCard() {
  return [
    {
      ...lobbyCard(DEMO_BOUNDS, { winRate: 58.4, kd: 6.2, dots: [true, true, false, true, true] }),
      label: "大厅战绩卡 · 胜率 58% · KD 6.2 · 近 5 场 4 胜 1 负",
    },
  ];
}
