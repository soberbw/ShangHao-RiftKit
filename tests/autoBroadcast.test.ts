import { describe, expect, it } from "vitest";
import { buildAutoBroadcastLines, buildAutoBroadcastReport } from "@/features/prophet/autoBroadcast";
import {
  buildLobbyCompTip,
  estimateDisplayUnits,
  LOBBY_REPORT_PRESETS,
  resolveEffectiveReportFormat,
  type LobbyReportFormatConfig,
} from "@/features/prophet/chatReportFormatter";
import { DEFAULT_ACCOUNT_CONFIG, normalizeAccount } from "@/stores/slices/automationSlice";
import type { LobbySlotAnalysis } from "@/features/prophet/types";
import { DEFAULT_HORSE_TIERS } from "@/features/scoring/engine";
import type { MatchParticipantStats } from "@/types/domain";

function match(index: number): MatchParticipantStats {
  return {
    puuid: `p-${index}`,
    summonerName: `玩家${index}`,
    tag: "CN",
    teamId: 100,
    championId: 103,
    championName: "阿狸",
    role: "MID",
    archetype: "mage",
    mode: "ranked_solo",
    win: true,
    durationSec: 1800,
    kills: 8,
    deaths: 3,
    assists: 10,
    cs: 210,
    gold: 13000,
    damageDealt: 28000,
    damageTaken: 15000,
    healingDone: 0,
    shieldDone: 0,
    ccScore: 20,
    visionScore: 26,
    teamKills: 26,
    teamDamage: 95000,
    items: [],
    summonerSpells: [4, 14],
    keystoneRune: 8112,
    playedAt: "2026-12-10T10:00:00Z",
  };
}

function slot(index: number, role: string, isSelf = false): LobbySlotAnalysis {
  return {
    slotId: `b${index}`,
    floorIndex: index + 1,
    team: "blue",
    puuid: `p-${index}`,
    displayName: `玩家${index}#CN`,
    isAnonymous: false,
    isSelf,
    championId: 103,
    championName: "阿狸",
    roleLabel: role,
    rankTier: "EMERALD IV",
    damageType: "AP",
    summonerSpells: [4, 14],
    keystoneRune: 8112,
    matches: Array.from({ length: 6 }, (_, k) => match(k)),
  };
}

describe("自动播报结构化报告", () => {
  it("每行都带 puuid 和席位信息，方便后台发送前按当前选人会话核对换位", () => {
    const slots = [slot(0, "TOP", true), slot(1, "JUNGLE"), slot(2, "MID")];
    const report = buildAutoBroadcastReport(slots, {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
    });
    expect(report.header).toBe("【RiftKit｜峡谷工具箱】");
    expect(report.entries.map((e) => [e.slotId, e.puuid, e.floorIndex])).toEqual([
      ["b0", "p-0", 1],
      ["b1", "p-1", 2],
      ["b2", "p-2", 3],
    ]);
    for (const entry of report.entries) {
      expect(entry.line).toMatch(new RegExp(`^${entry.floorIndex}楼｜`));
    }
    // 扁平版和结构化版逐行一致
    const flat = buildAutoBroadcastLines(slots, {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
    });
    expect(flat).toEqual([report.header, ...report.entries.map((e) => e.line)]);
  });
});

describe("自动播报内容", () => {
  it("极简单行只显示楼层、战力、档位、带「胜率」前缀的百分比与单值 KDA，不再输出分路", () => {
    const slots = [
      slot(0, "TOP", true),
      slot(1, "JUNGLE"),
      slot(2, "MID"),
      slot(3, "ADC"),
      slot(4, "SUPPORT"),
    ];
    const lines = buildAutoBroadcastLines(slots, {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
      format: { preset: "standard" },
    });

    expect(lines[0].length).toBeLessThanOrEqual(15);
    // 固定首行品牌标题（不暴露后台查询场次）
    expect(lines[0]).toBe("【RiftKit｜峡谷工具箱】");
    // 显式选择「极简单行」：表头 + 5 人各 1 行
    expect(lines).toHaveLength(6);
    expect(lines[1]).toMatch(/^1楼｜/);
    expect(lines[2]).toMatch(/^2楼｜/);
    for (const line of lines.slice(1)) {
      expect(line).toMatch(/^\d楼｜/);
      expect(line).toContain("战力 ");
      expect(line).toContain("胜率");
      expect(line).toContain("%");
      expect(line).not.toMatch(/[\r\n]/);
      // 分路已从战报中删除
      for (const role of ["上单", "打野", "中单", "下路", "辅助"]) {
        expect(line).not.toContain(role);
      }
      // KD 只展示一个比值，保留 1 位小数
      expect(line).toMatch(/KD \d+\.\d/);
      expect(line).not.toMatch(/KD \d+\.\d{2}/);
      expect(line).not.toMatch(/KD \d+\/\d+/);
      expect(line).not.toContain("评分");
    }
  });

  it("没有对局数据时不生成任何行（不会发空消息）", () => {
    expect(buildAutoBroadcastLines([], { horseTiers: DEFAULT_HORSE_TIERS, includeSelf: true })).toEqual(
      [],
    );
  });
});

it("战报保留补位玩家的原楼层，且不再输出分路", () => {
  const lines = buildAutoBroadcastLines([slot(0, "TOP"), slot(2, "FLEX")], {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    format: { preset: "standard" },
  });
  expect(lines[1]).toMatch(/^1楼｜/);
  expect(lines[2]).toMatch(/^3楼｜/);
  expect(lines[1]).not.toContain("上单");
});

it("战报中时间只影响战力，普通胜率排除短局", () => {
  const player = slot(0, "TOP");
  player.matches = [
    { ...match(1), win:true, playedAt:new Date().toISOString() },
    { ...match(2), win:false, playedAt:"2020-01-01T00:00:00Z" },
    { ...match(3), win:true, durationSec:50 },
  ];
  const lines = buildAutoBroadcastLines([player], { horseTiers: DEFAULT_HORSE_TIERS, includeSelf: true });
  expect(lines[0]).toBe("【RiftKit｜峡谷工具箱】");
  // 默认模板是五字概括，胜率保留 1 位小数
  expect(lines[1]).toContain("胜率50.0%");
});

const legacyFormat = (raw: Record<string, unknown>) =>
  raw as unknown as LobbyReportFormatConfig;

it("旧预设名（自定义拼图/双行战绩等）统一回落到当前默认的五字概括，且固定保留首行标题", () => {
  const players = [slot(0, "TOP", true), slot(1, "JUNGLE")];
  const standard = buildAutoBroadcastLines(players, {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    format: { preset: "standard" },
  });
  expect(standard[0]).toBe("【RiftKit｜峡谷工具箱】");
  expect(standard[1]).toMatch(/^1楼｜战力 /);
  expect(standard[1]).toContain("胜率");
  expect(standard[1]).toContain("KD ");
  expect(standard[1]).not.toMatch(/[★◆▲●▽]/);

  const defaultCommentary = buildAutoBroadcastLines(players, {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
  });
  expect(defaultCommentary[1]).toMatch(/^1楼｜\S+ [\u4e00-\u9fa5]{5}｜胜率/);

  // 旧自定义拼图字段全部忽略，输出与默认五字概括完全一致
  const legacyCustom = buildAutoBroadcastLines(players, {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    format: legacyFormat({
      preset: "custom",
      showRole: true,
      blockOrder: ["role", "floor", "tier", "winRate"],
      separator: "·",
    }),
  });
  expect(legacyCustom).toEqual(defaultCommentary);

  // 旧 detail 不再追加第二行，同样回落到默认五字概括
  const legacyDetail = buildAutoBroadcastLines(players, {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    format: legacyFormat({ preset: "detail" }),
  });
  expect(legacyDetail).toEqual(defaultCommentary);
});

it("预设列表保留三个模板，默认是五字概括", () => {
  expect(LOBBY_REPORT_PRESETS.map((p) => p.id)).toEqual(["commentary", "standard", "circles"]);
  expect(LOBBY_REPORT_PRESETS.map((p) => p.label)).toEqual(["五字概括", "极简单行", "胜负圈圈"]);
  expect(LOBBY_REPORT_PRESETS[0].badge).toBe("默认");
  expect(resolveEffectiveReportFormat(undefined).preset).toBe("commentary");
  expect(resolveEffectiveReportFormat().preset).toBe("commentary");
  expect(LOBBY_REPORT_PRESETS.some((p) => p.label === "双行战绩")).toBe(false);
});

it("按当前队列隔离战绩池：同类有效局足够时隔离，样本不足 3 场时回退全模式", () => {
  const player = slot(0, "MID", true);
  player.matches = [
    { ...match(1), mode: "ranked_solo", win: true },
    { ...match(2), mode: "aram_hex", win: false },
    { ...match(3), mode: "aram_hex", win: false },
    { ...match(4), mode: "aram_hex", win: false },
  ];
  // 进单双排(420)：排位只有 1 场有效局，样本不足 3 场，回退全部模式有效局(1胜3负 -> 25%)；
  // 避免用单场战绩给出 100% / 0% 这种误导结果
  const rankedLines = buildAutoBroadcastLines([player], {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    queueId: 420,
    format: { preset: "standard" },
  });
  expect(rankedLines[1]).toContain("25%");

  // 进海斗(2400)：有3场海斗有效局，只算海斗战绩(0%胜率)
  const hexLines = buildAutoBroadcastLines([player], {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    queueId: 2400,
    format: { preset: "standard" },
  });
  expect(hexLines[1]).toContain("0%");

  // 进斗魂竞技场(1700)：没有斗魂记录时兜底全模式(1胜3负 -> 25%)
  const arenaFallback = buildAutoBroadcastLines([player], {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    queueId: 1700,
    format: { preset: "standard" },
  });
  expect(arenaFallback[1]).toContain("25%");

  // 排位有 3 场有效局时保持队列隔离：3 胜排位 + 3 负海斗只算排位 -> 100%
  player.matches = [
    { ...match(1), mode: "ranked_solo", win: true },
    { ...match(2), mode: "ranked_solo", win: true },
    { ...match(5), mode: "ranked_solo", win: true },
    { ...match(3), mode: "aram_hex", win: false },
    { ...match(4), mode: "aram_hex", win: false },
    { ...match(6), mode: "aram_hex", win: false },
  ];
  const isolated = buildAutoBroadcastLines([player], {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    queueId: 420,
    format: { preset: "standard" },
  });
  expect(isolated[1]).toContain("100%");
});

it("双行战绩模板已删除：旧 detail 配置也只输出每名玩家 1 行五字概括", () => {
  const players = [0, 1, 2, 3, 4].map((i) => {
    const p = slot(i, i === 0 ? "JUNGLE" : "MID", i === 0);
    p.matches = [
      { ...match(1), kills: 8, deaths: 2, assists: 7, win: true },
      { ...match(2), kills: 12, deaths: 1, assists: 6, win: true },
      { ...match(3), kills: 5, deaths: 4, assists: 9, win: false },
      { ...match(4), kills: 9, deaths: 3, assists: 11, win: true },
      { ...match(5), kills: 4, deaths: 5, assists: 6, win: false },
    ];
    return p;
  });

  const lines = buildAutoBroadcastLines(players, {
    horseTiers: DEFAULT_HORSE_TIERS,
    includeSelf: true,
    format: legacyFormat({ preset: "detail" }),
  });

  // 1 行标题 + 5 名玩家各 1 行 = 6 行，不再出现第二行近期战绩
  expect(lines).toHaveLength(6);
  expect(lines[0]).toBe("【RiftKit｜峡谷工具箱】");
  expect(lines[1]).toMatch(/^1楼｜\S+ [\u4e00-\u9fa5]{5}｜胜率/);
  for (const line of lines.slice(1)) {
    expect(line).toMatch(/^\d楼｜/);
    expect(line).not.toMatch(/^(近期|🔥\d+连胜|💔\d+连败) /);
    expect(estimateDisplayUnits(line)).toBeLessThanOrEqual(46);
  }
});

it("悬浮窗阵容提示：不足 3 人亮英雄时不提示，3 名 AD 缺 AP 时给出发送提示", () => {
  expect(buildLobbyCompTip([slot(0, "TOP"), { ...slot(1, "JUNGLE"), championId: 0 }])).toBeNull();

  const allAd = [
    { ...slot(0, "TOP"), championId: 122, damageType: "AD" as const },
    { ...slot(1, "JUNGLE"), championId: 64, damageType: "AD" as const },
    { ...slot(2, "MID"), championId: 157, damageType: "AD" as const },
    { ...slot(3, "ADC"), championId: 222, damageType: "AD" as const },
  ];
  const tip = buildLobbyCompTip(allAd);
  expect(tip?.tone).toBe("warning");
  expect(tip?.summary).toContain("AD");
  expect(tip?.chatLine).toContain("【RiftKit｜阵容提示】");
});

describe("五字概括战报模板", () => {
  it("每行由楼层、表情、5 个汉字概括、胜率与保留 1 位小数的 KD 组成", () => {
    const slots = [
      slot(0, "TOP", true),
      slot(1, "JUNGLE"),
      slot(2, "MID"),
      slot(3, "ADC"),
      slot(4, "SUPPORT"),
    ];
    const lines = buildAutoBroadcastLines(slots, {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
      format: { preset: "commentary" },
    });
    expect(lines[0]).toBe("【RiftKit｜峡谷工具箱】");
    expect(lines).toHaveLength(6);
    for (const line of lines.slice(1)) {
      expect(line).toMatch(/^\d楼｜\S+ [\u4e00-\u9fa5]{5}｜胜率\d+\.\d%｜KD \d+\.\d$/);
      expect(line).not.toMatch(/KDA \d+\.\d{2}/);
    }
    expect(resolveEffectiveReportFormat({ preset: "commentary" }).preset).toBe("commentary");
    expect(LOBBY_REPORT_PRESETS.map((p) => p.id)).toContain("commentary");
  });

  it("低胜率低 KDA 的队友也会得到友好调侃而不是空白", () => {
    const weak = slot(1, "MID");
    weak.matches = Array.from({ length: 6 }, (_, k) => ({
      ...match(k),
      win: false,
      kills: 1,
      deaths: 8,
      assists: 2,
    }));
    const lines = buildAutoBroadcastLines([weak], {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
      format: { preset: "commentary" },
    });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^2楼｜🍜 干饭小能手｜胜率0\.0%｜KD 1\.1$/);
  });

  it("强势队友会按分路得到不同的五字称号（上路推土机 / 野区掌控者 / 中路定海针 / 下路炮台王 / 辅助真核心）", () => {
    const cases: Array<[string, string]> = [
      ["TOP", "上路推土机"],
      ["JUNGLE", "野区掌控者"],
      ["MID", "中路定海针"],
      ["ADC", "下路炮台王"],
      ["SUPPORT", "辅助真核心"],
    ];
    for (const [role, label] of cases) {
      const player = slot(0, role, true);
      // 7 场 4 胜 3 负（57.1%），胜负交替不触发挥连胜，KDA 18.0：落在强势区间，走分路专属称号
      player.matches = [true, false, true, false, true, true, false].map((win, k) => ({
        ...match(k),
        win,
        kills: 8,
        deaths: 3,
        assists: 10,
      }));
      const lines = buildAutoBroadcastLines([player], {
        horseTiers: DEFAULT_HORSE_TIERS,
        includeSelf: true,
        format: { preset: "commentary" },
      });
      expect(lines[1]).toContain(` ${label}｜胜率57.1%｜KD 18.0`);
    }
  });

  it("所有五字概括标签都是恰好 5 个汉字，表情与文案组合更丰富", () => {
    const cases = [
      { wr: 1, kda: 12, role: "JUNGLE", tier: 0 },
      { wr: 1, kda: 9, role: "TOP", tier: 1 },
      { wr: 1, kda: 6, role: "FLEX", tier: 2 },
      { wr: 0, kda: 0.8, role: "MID", tier: 5 },
    ];
    for (const c of cases) {
      const p = slot(0, c.role, true);
      p.matches = Array.from({ length: 6 }, (_, k) => ({
        ...match(k),
        win: k < Math.round(c.wr * 6),
        kills: c.kda >= 4 ? 9 : 1,
        deaths: c.kda >= 4 ? 2 : 7,
        assists: c.kda >= 4 ? 8 : 2,
      }));
      const lines = buildAutoBroadcastLines([p], {
        horseTiers: DEFAULT_HORSE_TIERS,
        includeSelf: true,
        format: { preset: "commentary" },
      });
      expect(lines[1]).toMatch(/^\d楼｜\S+ [\u4e00-\u9fa5]{5}｜胜率/);
    }
  });
});

describe("胜负圈圈战报模板", () => {
  it("按楼层｜档位｜胜率｜最近 5 场胜负圆圈用竖线分隔输出", () => {
    const player = slot(1, "MID");
    player.matches = [true, false, true, true, false].map((win, k) => ({
      ...match(k),
      win,
    }));
    const lines = buildAutoBroadcastLines([player], {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
      format: { preset: "circles" },
    });
    expect(lines[0]).toBe("【RiftKit｜峡谷工具箱】");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^2楼｜\S{2,4}｜胜率\d+\.\d%｜🟢🔴🟢🟢🔴$/);
    expect(lines[1].split("｜")).toHaveLength(4);
    expect(resolveEffectiveReportFormat({ preset: "circles" }).preset).toBe("circles");
    expect(LOBBY_REPORT_PRESETS.find((p) => p.id === "circles")?.label).toBe("胜负圈圈");
  });

  it("全胜最近 5 场输出 5 个绿圈，数据不足 5 场时按实际场次输出", () => {
    const strong = slot(0, "TOP", true);
    const lines = buildAutoBroadcastLines([strong], {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
      format: { preset: "circles" },
    });
    expect(lines[1]).toMatch(/^1楼｜\S{2,4}｜胜率100\.0%｜🟢🟢🟢🟢🟢$/);

    const short = slot(2, "ADC");
    short.matches = [true, false, true].map((win, k) => ({ ...match(k), win }));
    const shortLines = buildAutoBroadcastLines([short], {
      horseTiers: DEFAULT_HORSE_TIERS,
      includeSelf: true,
      format: { preset: "circles" },
    });
    expect(shortLines[1]).toMatch(/｜🟢🔴🟢$/);
  });
});

describe("旧战报配置归一化", () => {
  it("旧双行战绩 / 自定义拼图 / 旧默认极简单行配置一次性归一为五字概括", () => {
    const legacy = normalizeAccount({
      prophetConfig: {
        ...DEFAULT_ACCOUNT_CONFIG.prophetConfig,
        lobbyReportFormat: legacyFormat({ preset: "detail" }),
      },
    });
    expect(legacy.prophetConfig.lobbyReportFormat?.preset).toBe("commentary");

    const custom = normalizeAccount({
      prophetConfig: {
        ...DEFAULT_ACCOUNT_CONFIG.prophetConfig,
        lobbyReportFormat: legacyFormat({ preset: "custom", blockOrder: ["role", "floor"] }),
      },
    });
    expect(custom.prophetConfig.lobbyReportFormat?.preset).toBe("commentary");

    const oldDefault = normalizeAccount({
      prophetConfig: {
        ...DEFAULT_ACCOUNT_CONFIG.prophetConfig,
        lobbyReportFormat: resolveEffectiveReportFormat({ preset: "standard" }),
      },
    });
    expect(oldDefault.prophetConfig.lobbyReportFormat?.preset).toBe("commentary");
    expect(oldDefault.commentaryDefaultMigrated).toBe(true);
  });

  it("迁移只做一次：用户手动切回极简单行后不会被再次改回五字概括", () => {
    const chosen = normalizeAccount({
      ...DEFAULT_ACCOUNT_CONFIG,
      commentaryDefaultMigrated: true,
      prophetConfig: {
        ...DEFAULT_ACCOUNT_CONFIG.prophetConfig,
        lobbyReportFormat: resolveEffectiveReportFormat({ preset: "standard" }),
      },
    });
    expect(chosen.prophetConfig.lobbyReportFormat?.preset).toBe("standard");
    expect(normalizeAccount(chosen).prophetConfig.lobbyReportFormat?.preset).toBe("standard");
  });

  it("五字概括与胜负圈圈配置归一化后保持不变", () => {
    const commentary = normalizeAccount({
      prophetConfig: {
        ...DEFAULT_ACCOUNT_CONFIG.prophetConfig,
        lobbyReportFormat: resolveEffectiveReportFormat({ preset: "commentary" }),
      },
    });
    expect(commentary.prophetConfig.lobbyReportFormat?.preset).toBe("commentary");

    const circles = normalizeAccount({
      prophetConfig: {
        ...DEFAULT_ACCOUNT_CONFIG.prophetConfig,
        lobbyReportFormat: resolveEffectiveReportFormat({ preset: "circles" }),
      },
    });
    expect(circles.prophetConfig.lobbyReportFormat?.preset).toBe("circles");
  });
});
