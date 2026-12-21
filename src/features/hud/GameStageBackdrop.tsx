import type { ReactNode } from "react";
import { STAGE_COLORS as C } from "./stage-tokens";

/**
 * 游戏界面「结构示意」底图。
 *
 * 用来解决预览中心的真实痛点：单独看徽章/面板不知道它贴在游戏界面的哪个位置。
 * 这里用 SVG 画出选人界面与局内画面的关键区块（备战席、队友栏、海克斯三选一、
 * 小地图、技能栏、左侧面板区），坐标与 hudBadge.ts 的真实绘制坐标严格对齐：
 *   - 队友卡片 teamBox：x=10%，y=21.35% 起每行 +11.1%（对齐客户端名字行距，一楼不再偏低）
 *   - 备战席 benchLayout：首格左 0.2705W，槽宽 0.068H、间距 0.079H、顶 0.017H（2400×1350 实机标定）
 *   - 海克斯三选一 cardBox：卡中心按固定槽位居中
 *   - 局内 place_tactics：计分板下沿 0.965H×0.21H；place_build_panel：左侧中部空区 320×188 设计稿
 *
 * 这是结构示意而非伪装官方界面：只画区块轮廓与标注，不复制拳头美术。
 */

type StageProps = {
  children?: ReactNode;
  highlight?: "team" | "bench" | "augment" | "skin" | "panel" | "tabnotes" | "detail" | "lobby-card";
};

function Grid() {
  return (
    <defs>
      <linearGradient id="stage-bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={C.bgTop} />
        <stop offset="1" stopColor={C.bgBottom} />
      </linearGradient>
      <pattern id="stage-grid" width="40" height="40" patternUnits="userSpaceOnUse">
        <path d="M40 0H0V40" fill="none" stroke={C.grid} strokeWidth="1" />
      </pattern>
      <radialGradient id="stage-vignette" cx="50%" cy="46%" r="70%">
        <stop offset="60%" stopColor={C.black} stopOpacity="0" />
        <stop offset="100%" stopColor={C.black} stopOpacity="0.45" />
      </radialGradient>
    </defs>
  );
}

function ZoneLabel({ x, y, text, dim = false }: { x: number; y: number; text: string; dim?: boolean }) {
  const w = text.length * 15 + 26;
  return (
    <g>
      <rect x={x} y={y - 24} width={w} height={26} rx={6} fill={C.zone} stroke={C.goldDim} strokeWidth={1} />
      <text x={x + 13} y={y - 6} fontSize={15} fill={dim ? C.sub : C.gold} fontFamily="Microsoft YaHei UI, sans-serif">
        {text}
      </text>
    </g>
  );
}

/** 选人阶段：顶部备战席 + 左侧队友栏 + 中间海克斯三选一 */
export function DraftStageBackdrop({ children, highlight }: StageProps) {
  // 与 hudBadge.benchLayout 同一套比例：900 高舞台下槽宽 61.3、间距 71.3、首格左 432.8、顶 15.3
  const benchSlots = Array.from({ length: 10 }, (_, i) => 432.8 + i * 71.33);
  const teamRows = Array.from({ length: 5 }, (_, i) => 196 + i * 97.2);
  const cards = [454, 800, 1146];
  return (
    <div className="absolute inset-0 overflow-hidden">
      <svg viewBox="0 0 1600 900" preserveAspectRatio="none" className="h-full w-full">
        <Grid />
        <rect width="1600" height="900" fill="url(#stage-bg)" />
        <rect width="1600" height="900" fill="url(#stage-grid)" opacity="0.5" />

        {/* 顶部计分条 */}
        <rect x="600" y="8" width="400" height="40" rx="8" fill={C.panel} stroke={C.goldDim} />
        <text x="660" y="35" fontSize={18} fill={C.blue}>5</text>
        <text x="800" y="35" fontSize={20} fill={C.ink} textAnchor="middle" fontFamily="Microsoft YaHei UI, sans-serif">选择强化符文 · 0:24</text>
        <text x="940" y="35" fontSize={18} fill={C.red}>4</text>

        {/* 备战席 10 格：与 hudBadge.benchLayout 实机标定一致（首格左 0.2705W、槽宽 0.068H、间距 0.079H） */}
        {benchSlots.map((x, i) => (
          <g key={`bench-${i}`}>
            <rect x={x} y={15.3} width={61.3} height={60} rx={6} fill={C.slot} stroke={C.goldDim} strokeWidth={1} />
            <circle cx={x + 34} cy={45} r={21} fill={C.avatar} stroke={C.avatarEdge} />
          </g>
        ))}
        {highlight === "bench" && (
          <rect x="424" y="6" width="718" height="80" rx="10" fill="none" stroke={C.gold} strokeWidth={3} strokeDasharray="12 8" />
        )}
        <ZoneLabel x={432} y={128} text="备战席 · 头像左上角档位 + 下方小胜率" dim={highlight !== "bench"} />

        {/* 左侧队友栏 5 行（头像 + 血条，徽章落在 x=10% 起） */}
        {teamRows.map((y, i) => (
          <g key={`team-${i}`}>
            <circle cx={100} cy={y + 11} r={26} fill={C.avatar} stroke={i === 0 ? C.gold : C.avatarEdge} strokeWidth={2} />
            <rect x={58} y={y + 42} width={84} height={6} rx={3} fill={C.barBg} />
            <rect x={58} y={y + 42} width={58} height={6} rx={3} fill={C.blue} opacity="0.8" />
          </g>
        ))}
        {highlight === "team" && (
          <rect x="46" y="188" width="380" height="424" rx="10" fill="none" stroke={C.gold} strokeWidth={3} strokeDasharray="12 8" />
        )}
        <ZoneLabel x={56} y={640} text="队友栏 · 每行显示档位/胜率/红绿点" dim={highlight !== "team"} />

        {/* 海克斯三选一卡片（卡中心 x=28.4%/50%/71.6%）；锁定英雄后的皮肤展示区是另一套画面 */}
        {highlight === "skin" ? (
          <g>
            <rect x="420" y="286" width="760" height="330" rx="14" fill={C.panel} fillOpacity="0.55" stroke={C.goldDim} strokeWidth="2" />
            <circle cx="800" cy="388" r="46" fill={C.avatar} stroke={C.gold} strokeWidth="2" />
            <rect x="676" y="458" width="248" height="14" rx="7" fill={C.sub} opacity="0.35" />
            <rect x="496" y="441" width="608" height="109" rx="10" fill={C.gold} fillOpacity="0.08" stroke={C.gold} strokeWidth="2.5" strokeDasharray="10 7" />
            <ZoneLabel x={432} y={274} text="锁定英雄 · 皮肤展示区（居中英雄说明浮层）" dim={false} />
          </g>
        ) : (
          <>
            {cards.map((cx, i) => (
              <g key={`card-${i}`}>
                <rect x={cx - 135} y={352} width={270} height={164} rx={10} fill={C.slot} stroke={C.goldDim} strokeWidth={2} />
                <rect x={cx - 135} y={352} width={270} height={40} rx={10} fill={C.cardHead} />
                <circle cx={cx} cy={438} r={38} fill={C.avatar} stroke={C.goldDim} strokeWidth={2} />
                <path d={`M${cx - 14} 438 L${cx + 14} 438 M${cx} 424 L${cx} 452`} stroke={C.gold} strokeWidth={3} opacity="0.6" />
              </g>
            ))}
            {highlight === "augment" && (
              <rect x="304" y="136" width="992" height="522" rx="12" fill="none" stroke={C.gold} strokeWidth={3} strokeDasharray="12 8" />
            )}
            <ZoneLabel x={320} y={690} text="海克斯三选一 · 卡内评级/选取率" dim={highlight !== "augment"} />
          </>
        )}

        {/* 底部技能与装备 */}
        <rect x="640" y="796" width="320" height="72" rx="10" fill={C.panel} stroke={C.goldDim} />
        {[0, 1, 2, 3].map((i) => (
          <rect key={`skill-${i}`} x={656 + i * 74} y={810} width={60} height={44} rx={6} fill={C.structure} stroke={C.avatarEdge} />
        ))}
        <rect width="1600" height="900" fill="url(#stage-vignette)" />
      </svg>
      {children}
    </div>
  );
}

/** 局内对局：顶部计分 + 右侧小地图 + 底部技能/装备 + 左侧面板区 */
export function InGameStageBackdrop({ children, highlight }: StageProps) {
  const skills = [0, 1, 2, 3];
  const items = [0, 1, 2, 3, 4, 5];
  return (
    <div className="absolute inset-0 overflow-hidden">
      <svg viewBox="0 0 1600 900" preserveAspectRatio="none" className="h-full w-full">
        <Grid />
        {/* 战场底色：用渐变与多边形示意地形，不复制真实地图美术 */}
        <rect width="1600" height="900" fill="url(#stage-bg)" />
        <rect width="1600" height="900" fill="url(#stage-grid)" opacity="0.35" />
        <path d="M0 620 L420 520 L900 640 L1600 540 L1600 900 L0 900 Z" fill={C.terrain1} opacity="0.9" />
        <path d="M0 720 L520 640 L1100 760 L1600 680 L1600 900 L0 900 Z" fill={C.terrain2} opacity="0.8" />
        <path d="M640 300 L960 260 L1000 420 L700 460 Z" fill={C.structure} opacity="0.7" stroke={C.structureEdge} />

        {/* 顶部计分条 */}
        <rect x="560" y="6" width="480" height="42" rx="8" fill={C.panel} stroke={C.goldDim} />
        <text x="620" y="34" fontSize={20} fill={C.blue}>0</text>
        <text x="980" y="34" fontSize={20} fill={C.red} textAnchor="end">7</text>
        <text x="800" y="34" fontSize={19} fill={C.ink} textAnchor="middle" fontFamily="Microsoft YaHei UI, sans-serif">08:24</text>

        {/* 右侧小地图 */}
        <rect x="1370" y="600" width="200" height="200" rx="8" fill={C.mapBg} stroke={C.gold} strokeWidth={2} />
        <path d="M1370 700 H1570 M1470 600 V800" stroke={C.mapGrid} strokeWidth="1" />
        <circle cx="1450" cy="690" r={7} fill={C.blue} />
        <circle cx="1520" cy="750" r={7} fill={C.red} />
        <ZoneLabel x={1300} y={588} text="小地图" dim />

        {/* 底部：英雄状态 + 技能栏 + 装备栏 */}
        <circle cx="720" cy="790" r={44} fill={C.avatar} stroke={C.gold} strokeWidth={2} />
        <rect x="660" y="846" width="120" height={10} rx={5} fill={C.barBg} />
        <rect x="660" y="846" width="86" height={10} rx={5} fill={C.green} opacity="0.85" />
        {skills.map((i) => (
          <g key={`skill-${i}`}>
            <rect x={790 + i * 66} y="754" width={56} height={56} rx={8} fill={C.structure} stroke={C.goldDim} />
            <text x={818 + i * 66} y={789} fontSize={18} fill={C.ink} textAnchor="middle">{["Q", "W", "E", "R"][i]}</text>
          </g>
        ))}
        {items.map((i) => (
          <rect key={`item-${i}`} x={1080 + i * 62} y="806" width={52} height={52} rx={6} fill={C.item} stroke={C.avatarEdge} />
        ))}

        {/* 官方计分板结构示意（按住 Tab 出现；几何与 hud.rs/tabNotes.ts 一致：
            宽 1.07H、顶 0.228H、底 0.645H，左右各 5 行，行高 0.058H） */}
        {(highlight === "tabnotes" || highlight === "detail") && (
          <g>
            <rect x="318" y="205" width="964" height="376" rx="6" fill={C.panel} fillOpacity="0.72" stroke={C.gold} strokeWidth="2" />
            <line x1="318" y1="264" x2="1282" y2="264" stroke={C.goldDim} strokeWidth="1.5" />
            <line x1="800" y1="264" x2="800" y2="581" stroke={C.goldDim} strokeWidth="1" />
            {[0, 1, 2, 3, 4].map((i) => {
              const y = 291 + i * 52;
              return (
                <g key={`sb-row-${i}`}>
                  <line x1="326" y1={y + 22} x2="792" y2={y + 22} stroke={C.goldDim} strokeWidth="1" opacity="0.35" />
                  <line x1="808" y1={y + 22} x2="1274" y2={y + 22} stroke={C.goldDim} strokeWidth="1" opacity="0.35" />
                  {/* 头像靠计分板中线（0.421×面板宽），名字线在行上半行 */}
                  <rect x="711" y={y - 13} width="26" height="26" rx="13" fill={C.avatar} stroke={C.avatarEdge} />
                  <rect x="863" y={y - 13} width="26" height="26" rx="13" fill={C.avatar} stroke={C.avatarEdge} />
                  <rect x="504" y={y - 19} width="60" height="10" rx="4" fill={C.sub} opacity="0.45" />
                  <rect x="1036" y={y - 19} width="60" height="10" rx="4" fill={C.sub} opacity="0.45" />
                </g>
              );
            })}
            {highlight === "tabnotes" && (
              <>
                {[0, 1, 2, 3, 4].map((i) => {
                  const y = 291 + i * 52;
                  return (
                    <g key={`sb-note-${i}`}>
                      {/* 行首外侧留白：档位称号 */}
                      <rect x="330" y={y - 23} width="48" height="18" rx="4" fill={C.gold} fillOpacity="0.12" stroke={C.gold} strokeWidth="1.4" strokeDasharray="4 3" />
                      <rect x="1222" y={y - 23} width="48" height="18" rx="4" fill={C.gold} fillOpacity="0.12" stroke={C.gold} strokeWidth="1.4" strokeDasharray="4 3" />
                      {/* ID 与英雄头像之间的留白：胜率 + KD 简述 */}
                      <rect x="570" y={y - 23} width="118" height="18" rx="4" fill={C.gold} fillOpacity="0.12" stroke={C.gold} strokeWidth="1.4" strokeDasharray="4 3" />
                      <rect x="912" y={y - 23} width="118" height="18" rx="4" fill={C.gold} fillOpacity="0.12" stroke={C.gold} strokeWidth="1.4" strokeDasharray="4 3" />
                    </g>
                  );
                })}
              </>
            )}
            {highlight === "detail" && (
              <rect x="366" y="578" width="868" height="189" rx="6" fill={C.gold} fillOpacity="0.06" stroke={C.gold} strokeWidth="2.5" strokeDasharray="10 7" />
            )}
          </g>
        )}
        {highlight === "panel" && (
          <g>
            <rect x="19" y="396" width="216" height="127" rx="8" fill={C.gold} fillOpacity="0.05" stroke={C.gold} strokeWidth="2.5" strokeDasharray="10 7" />
            <ZoneLabel x={247} y={438} text="出装跟随 · 左侧中部空区" />
          </g>
        )}
        {highlight === "tabnotes" && <ZoneLabel x={40} y={248} text="按住 Tab · 名字线注释（与下方战况分析同屏）" dim={false} />}
        {highlight === "detail" && <ZoneLabel x={376} y={798} text="按住 Tab · 计分板下方长框（与名字线注释同屏）" dim={false} />}
        <rect width="1600" height="900" fill="url(#stage-vignette)" />
      </svg>
      {children}
    </div>
  );
}

/** 客户端匹配大厅：中央玩家卡牌列（头像/名字/称号/徽章）+ 右侧好友栏，战绩卡贴在徽章下方 */
export function LobbyStageBackdrop({ children, highlight }: StageProps) {
  const emblems = [614, 664, 714];
  return (
    <div className="absolute inset-0 overflow-hidden">
      <svg viewBox="0 0 1600 900" preserveAspectRatio="none" className="h-full w-full">
        <Grid />
        <rect width="1600" height="900" fill="url(#stage-bg)" />
        <rect width="1600" height="900" fill="url(#stage-grid)" opacity="0.25" />
        {/* 右侧好友栏 */}
        <rect x="1340" y="0" width="260" height="900" fill={C.panel} opacity="0.85" />
        <rect x="1364" y="96" width="120" height="12" rx="6" fill={C.sub} opacity="0.35" />
        {[0, 1, 2, 3].map((i) => (
          <g key={i}>
            <circle cx="1376" cy={170 + i * 46} r="12" fill={C.avatar} stroke={C.avatarEdge} />
            <rect x="1398" y={163 + i * 46} width="120" height="12" rx="6" fill={C.sub} opacity="0.22" />
          </g>
        ))}
        {/* 中央玩家卡牌列 */}
        <rect x="516" y="0" width="296" height="900" fill={C.panel} opacity="0.72" />
        <line x1="516" y1="0" x2="516" y2="900" stroke={C.goldDim} strokeWidth="1" />
        <line x1="812" y1="0" x2="812" y2="900" stroke={C.goldDim} strokeWidth="1" />
        <circle cx="664" cy="260" r="74" fill={C.avatar} stroke={C.gold} strokeWidth="2" />
        <rect x="612" y="360" width="104" height="18" rx="9" fill={C.sub} opacity="0.55" />
        <rect x="628" y="390" width="72" height="12" rx="6" fill={C.sub} opacity="0.3" />
        {emblems.map((x) => (
          <circle key={x} cx={x} cy="436" r="22" fill={C.slot} stroke={C.goldDim} strokeWidth="2" />
        ))}
        {/* 底座（段位装饰） */}
        <path d="M560 760 L664 704 L768 760 L742 792 L664 768 L586 792 Z" fill={C.structure} opacity="0.7" stroke={C.goldDim} />
        {/* 玩家卡牌下方的战绩卡位置（居中于卡牌列 0.41536W，垂直居中在徽章与底座之间 0.6995H） */}
        {highlight === "lobby-card" && (
          <rect x="540" y="592" width="249" height="76" rx="14" fill="none" stroke={C.gold} strokeWidth="3" strokeDasharray="10 7" />
        )}
        <rect width="1600" height="900" fill="url(#stage-vignette)" />
      </svg>
      {children}
    </div>
  );
}
