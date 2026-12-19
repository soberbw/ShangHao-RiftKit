import fs from "node:fs";
import path from "node:path";
import { resolveSyncVersions } from "./sync-config.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_DIR = path.join(ROOT, "src", "data");

const OPGG_POS_TO_ROLE = {
  TOP: "TOP",
  JUNGLE: "JUNGLE",
  MID: "MID",
  ADC: "ADC",
  SUPPORT: "SUPPORT",
};

const SHARD_NAME_BY_ID = {
  5001: "成长生命",
  5005: "攻速",
  5007: "技能急速",
  5008: "适应之力",
  5010: "移动速度",
  5011: "固定生命",
  5013: "韧性",
};

const AP_INDICATORS = new Set([
  "卢登的回声",
  "残疫",
  "黯炎火炬",
  "影焰",
  "中娅沙漏",
  "灭世者的死亡之帽",
  "虚空之杖",
  "巫妖之祸",
  "纳什之牙",
  "裂隙制造者",
  "风暴狂涌",
  "兰德里的折磨",
  "瑞莱的冰晶节杖",
  "海克斯科技火箭腰带",
  "视界专注",
  "炽天使之拥",
  "时光之杖",
  "月石再生器",
  "帝国指令",
  "舒瑞娅的战歌",
  "流水法杖",
  "黎明核心",
]);

const AD_INDICATORS = new Set([
  "星蚀",
  "三相之力",
  "挺进破坏者",
  "黑色切割者",
  "死亡之舞",
  "无尽之刃",
  "海妖杀手",
  "破败王者之刃",
  "幽梦之灵",
  "收集者",
  "朔极之矛",
  "焚天",
  "贪欲九头蛇",
  "巨型九头蛇",
  "亵渎九头蛇",
  "斯特拉克的挑战护手",
  "育恩塔尔荒野箭",
  "多米尼克领主的致意",
  "界弓",
  "岚切",
  "饮血剑",
]);

const HYBRIDS = new Set([145, 10, 24, 96, 102, 77, 42, 81, 30, 17, 131, 887]);

async function fetchJson(url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        if (res.status === 404 || res.status === 422) return null;
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.json();
    } catch {
      if (i === retries - 1) return null;
      await new Promise((r) => setTimeout(r, 350 * (i + 1)));
    }
  }
  return null;
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.text();
}

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function cleanArenaDesc(raw, dataValues = {}) {
  if (!raw) return "";
  let s = String(raw)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/%i:[^%]+%/g, "")
    .replace(/@spell1KeyBind@/g, "Q技能")
    .replace(/@spell2KeyBind@/g, "W技能")
    .replace(/@spell3KeyBind@/g, "E技能")
    .replace(/@spell4KeyBind@/g, "R技能")
    .replace(/{{\s*Item_Keyword_OnHit\s*}}/g, "攻击特效");
  s = s.replace(/@([A-Za-z0-9_.*]+?)@/g, (_m, expr) => {
    const key = expr.split("*")[0];
    const val = dataValues[key];
    if (Array.isArray(val) && val.length > 0 && typeof val[0] === "number") {
      const n = expr.includes("*100") ? Math.round(val[0] * 100) : Math.round(val[0] * 10) / 10;
      return String(n);
    }
    return "适量";
  });
  return s.replace(/\s+/g, " ").trim();
}

function loadGeneratedJson(file, marker) {
  const raw = fs.readFileSync(path.join(DATA_DIR, file), "utf8");
  return JSON.parse(raw.split(marker)[1].trim().replace(/;\s*$/, ""));
}

// 判断装备是法伤 / 物伤成装，用来过滤「AP 核心里混进 AD 末件」这类跨流派污染
const itemHasAp = (it) => Boolean(it && (/法术强度/.test(it.stats ?? "") || (it.tags ?? []).includes("法术强度")));
const itemHasAd = (it) =>
  Boolean(
    it &&
      (/攻击力|暴击几率|穿甲|护甲穿透/.test(it.stats ?? "") ||
        (it.tags ?? []).some((t) => ["攻击力", "暴击", "护甲穿透"].includes(t))),
  );
function conflictsWithCore(it, coreNames, allItems) {
  if (!it) return false;
  const byName = (n) => [...allItems.values()].find((x) => x.name === n);
  const coreAp = coreNames.filter((n) => {
    const x = byName(n);
    return itemHasAp(x) && !itemHasAd(x);
  }).length;
  const coreAd = coreNames.filter((n) => {
    const x = byName(n);
    return itemHasAd(x) && !itemHasAp(x);
  }).length;
  const ap = itemHasAp(it);
  const ad = itemHasAd(it);
  if (coreAp >= 2 && coreAd === 0 && ad && !ap) return true;
  if (coreAd >= 2 && coreAp === 0 && ap && !ad) return true;
  return false;
}

function inferDamageType(cid, prevType, core, situational) {
  if (HYBRIDS.has(cid)) return "MIXED";
  const all = [...core, ...situational];
  const apHits = all.filter((n) => AP_INDICATORS.has(n)).length;
  const adHits = all.filter((n) => AD_INDICATORS.has(n)).length;
  if (apHits >= 2 && adHits === 0) return "AP";
  if (adHits >= 2 && apHits === 0) return "AD";
  if (apHits >= 1 && adHits >= 1) return "MIXED";
  return prevType;
}

async function main() {
  const versions = await resolveSyncVersions();
  const ddragonVer = versions.ddragon;
  const itemsArr = loadGeneratedJson("generatedItems.ts", "GENERATED_ITEMS_DB: GeneratedItemMeta[] = ");
  const itemById = new Map(itemsArr.map((i) => [i.id, { ...i }]));
  const overridesRaw = fs.readFileSync(path.join(DATA_DIR, "itemOverrides.ts"), "utf8");
  for (const m of overridesRaw.matchAll(/(\d+):\s*"([^"]+)"/g)) {
    const id = Number(m[1]);
    if (itemById.has(id)) itemById.get(id).name = m[2];
    else itemById.set(id, { id, name: m[2], tier: "传说", gold: 2500 });
  }

  const runesArr = loadGeneratedJson("generatedRunes.ts", "GENERATED_RUNES_DB: GeneratedRuneMeta[] = ");
  const runeById = new Map(runesArr.map((r) => [r.id, r]));
  const treeNameById = new Map();
  for (const r of runesArr) treeNameById.set(r.treeId, r.tree);

  const genChampsRaw = fs.readFileSync(path.join(DATA_DIR, "generatedChampions.ts"), "utf8");
  const genChampsPrefix = genChampsRaw.split("GENERATED_CHAMPIONS_META: ChampionMeta[] = ")[0];
  const genChamps = JSON.parse(
    genChampsRaw.split("GENERATED_CHAMPIONS_META: ChampionMeta[] = ")[1].trim().replace(/;\s*$/, ""),
  );

  const kbRaw = fs.readFileSync(path.join(DATA_DIR, "knowledgeBase.ts"), "utf8");
  const champNameById = new Map(genChamps.map((c) => [c.id, c.name]));
  const curatedIds = [103, 64, 145, 412, 122, 222, 777, 117];
  for (const cid of curatedIds) {
    const m = kbRaw.match(new RegExp(`id:\\s*${cid},[\\s\\S]*?name:\\s*"([^"]+)"`));
    if (m) champNameById.set(cid, m[1]);
  }

  // 1. 拉取 OP.GG 实时排位统计
  const [rankedEmerald, rankedAll] = await Promise.all([
    fetchJson("https://lol-api-champion.op.gg/api/kr/champions/ranked?tier=emerald_plus"),
    fetchJson("https://lol-api-champion.op.gg/api/global/champions/ranked?tier=all"),
  ]);
  const opggVersion = rankedEmerald?.meta?.version ?? rankedAll?.meta?.version ?? versions.patch;
  const summaryById = new Map();
  for (const row of rankedAll?.data ?? []) summaryById.set(row.id, row);
  for (const row of rankedEmerald?.data ?? []) {
    if ((row.positions?.length ?? 0) > 0 || !summaryById.has(row.id)) {
      summaryById.set(row.id, row);
    }
  }

  const isLegendary = (id) => {
    const it = itemById.get(id);
    return Boolean(it && (it.tier === "传说" || it.gold >= 2000));
  };

  const summarizeRole = (cid, row, sum) => {
    const d = row.d;
    const syn = { data: row.syn };
        const posTierNum = row.posSummary?.stats?.tier_data?.tier ?? sum?.average_stats?.tier ?? 3;
        const tier = posTierNum === 1 ? "T1" : posTierNum === 2 ? "T2" : "T3";

        const rawCounters = Array.isArray(d?.counters) ? d.counters : [];
        let validCounters = rawCounters.filter((x) => x.play >= 100 && champNameById.has(x.champion_id));
        if (validCounters.length < 3) {
          validCounters = rawCounters.filter((x) => x.play >= 20 && champNameById.has(x.champion_id));
        }
        const counters = [...validCounters]
          .sort((a, b) => a.win / a.play - b.win / b.play)
          .slice(0, 3)
          .map((x) => champNameById.get(x.champion_id));

        const rawSyn = Array.isArray(syn?.data) ? syn.data : [];
        let validSyn = rawSyn.filter(
          (x) => x.play >= 100 && x.synergy_champion_id !== cid && champNameById.has(x.synergy_champion_id),
        );
        if (validSyn.length < 3) {
          validSyn = rawSyn.filter(
            (x) => x.play >= 20 && x.synergy_champion_id !== cid && champNameById.has(x.synergy_champion_id),
          );
        }
        const seenSyn = new Set();
        const synergies = [...validSyn]
          .sort((a, b) => b.win / b.play - a.win / a.play)
          .map((x) => champNameById.get(x.synergy_champion_id))
          .filter((n) => {
            if (!n || seenSyn.has(n)) return false;
            seenSyn.add(n);
            return true;
          })
          .slice(0, 3);

        // Starter items
        const starterCounts = new Map();
        for (const id of d?.starter_items?.[0]?.ids ?? []) {
          const item = itemById.get(id);
          if (item) starterCounts.set(item.name, (starterCounts.get(item.name) ?? 0) + 1);
        }
        const starter = [...starterCounts.entries()].map(([name, cnt]) => (cnt > 1 ? `${name} x${cnt}` : name));

        // Core 3 legendary items (skip cheap <2000g components like Dark Seal / Tiamat when legendary presets exist)
        const bestCoreRow =
          (d?.core_items ?? []).find((row) => (row.ids ?? []).filter(isLegendary).length >= 3) ??
          d?.core_items?.[0];
        const coreIds = (bestCoreRow?.ids ?? []).filter(isLegendary);
        if (coreIds.length < 3) {
          for (const row of d?.core_items ?? []) {
            for (const id of row.ids ?? []) {
              if (isLegendary(id) && !coreIds.includes(id)) coreIds.push(id);
              if (coreIds.length >= 3) break;
            }
            if (coreIds.length >= 3) break;
          }
        }
        const core = coreIds.slice(0, 3).map((id) => itemById.get(id).name);

        // Situational: boot + 2 top legendary last_items not in core
        const bootId = d?.boots?.find((b) => itemById.has(b.ids?.[0]))?.ids?.[0];
        const sitNames = [];
        if (bootId) sitNames.push(itemById.get(bootId).name);
        for (const row of d?.last_items ?? []) {
          for (const id of row.ids ?? []) {
            if (!isLegendary(id)) continue;
            const it = itemById.get(id);
            if (it && !core.includes(it.name) && !sitNames.includes(it.name) && !conflictsWithCore(it, core, itemById)) {
              sitNames.push(it.name);
              break;
            }
          }
          if (sitNames.length >= 3) break;
        }
        if (sitNames.length < 3) {
          for (const row of d?.core_items ?? []) {
            for (const id of row.ids ?? []) {
              if (!isLegendary(id)) continue;
              const it = itemById.get(id);
              if (it && !core.includes(it.name) && !sitNames.includes(it.name) && !conflictsWithCore(it, core, itemById)) sitNames.push(it.name);
              if (sitNames.length >= 3) break;
            }
            if (sitNames.length >= 3) break;
          }
        }

        const skillIds = d?.skill_masteries?.[0]?.ids;
        const skillOrder =
          Array.isArray(skillIds) && skillIds.length >= 2
            ? `主${skillIds[0]}副${skillIds[1]}，有R点R`
            : undefined;

        let recommendedRunes = null;
        for (const r of d?.runes ?? []) {
          const pIds = r.primary_rune_ids ?? [];
          const sIds = r.secondary_rune_ids ?? [];
          const pRunes = pIds.map((id) => runeById.get(id)).filter(Boolean);
          const sRunes = sIds.map((id) => runeById.get(id)).filter(Boolean);
          const pTree = treeNameById.get(r.primary_page_id);
          const sTree = treeNameById.get(r.secondary_page_id);
          if (
            pTree &&
            sTree &&
            pTree !== sTree &&
            pRunes.length === 4 &&
            pRunes[0].isKeystone &&
            sRunes.length === 2 &&
            sRunes[0].slotIndex !== sRunes[1].slotIndex
          ) {
            const shards = (r.stat_mod_ids ?? []).map((id) => SHARD_NAME_BY_ID[id]).filter(Boolean);
            recommendedRunes = {
              primaryTree: pTree,
              keystone: pRunes[0].name,
              subRunes: pRunes.slice(1).map((x) => x.name),
              secondaryTree: sTree,
              secondaryRunes: sRunes.map((x) => x.name),
              shards: shards.length === 3 ? shards : ["适应之力", "适应之力", "固定生命"],
            };
            break;
          }
        }

    return { tier, counters, synergies, starter, core, situational: sitNames.slice(0, 3), skillOrder, recommendedRunes };
  };

  const opggHeroes = {};
  const allIds = [...champNameById.keys()];
  const BATCH = 10;
  for (let i = 0; i < allIds.length; i += BATCH) {
    const slice = allIds.slice(i, i + BATCH);
    await Promise.all(
      slice.map(async (cid) => {
        const sum = summaryById.get(cid);
        const positions = (sum?.positions ?? []).map((p) => p.name).filter((n) => n in OPGG_POS_TO_ROLE);
        // 没有分路数据就跳过该英雄，不再默认补成 MID
        if (!positions.length) return;

        // 每个分路独立抓取：KR 翡翠+ 优先，失败才回退 Global All，并记录实际来源
        const roleRows = [];
        for (const pos of positions) {
          const posSlug = pos.toLowerCase();
          let region = "KR";
          let rankTier = "emerald_plus";
          let detail = await fetchJson(
            `https://lol-api-champion.op.gg/api/kr/champions/ranked/${cid}/${posSlug}?tier=emerald_plus`,
          );
          let synRes = await fetchJson(
            `https://lol-api-champion.op.gg/api/kr/champions/ranked/${cid}/${posSlug}/synergies?tier=emerald_plus`,
          );
          if (!detail?.data?.core_items?.length) {
            region = "GLOBAL";
            rankTier = "all";
            detail = await fetchJson(
              `https://lol-api-champion.op.gg/api/global/champions/ranked/${cid}/${posSlug}?tier=all`,
            );
            synRes = await fetchJson(
              `https://lol-api-champion.op.gg/api/global/champions/ranked/${cid}/${posSlug}/synergies?tier=all`,
            );
          }
          // 该分路没有有效数据就跳过，不借用其它分路冒充
          if (!detail?.data?.core_items?.length) continue;
          const posSummary = (sum?.positions ?? []).find((p) => p.name === pos);
          roleRows.push({ pos, region, rankTier, d: detail.data, syn: Array.isArray(synRes?.data) ? synRes.data : [], posSummary });
        }
        if (!roleRows.length) return;

        const roles = positions.map((p) => OPGG_POS_TO_ROLE[p]);
        const detailByRole = roleRows.map((row) => ({ row, ...summarizeRole(cid, row, sum) }));
        const main = detailByRole[0];
        const { tier, counters, synergies, starter, core, situational, skillOrder, recommendedRunes } = main;

        opggHeroes[cid] = {
          tier,
          roles,
          counters,
          synergies,
          starter,
          core,
          situational,
          skillOrder,
          recommendedRunes,
          provenance: {
            source: "OP.GG",
            sourceUrl: `https://lol-api-champion.op.gg/api/${main.row.region === "KR" ? "kr" : "global"}/champions/ranked/${cid}/${main.row.pos.toLowerCase()}`,
            region: main.row.region,
            patch: String(opggVersion),
            mode: "ranked_solo",
            role: OPGG_POS_TO_ROLE[main.row.pos],
            rankTier: main.row.rankTier,
            sampleUnit: "unknown",
            updatedAt: new Date().toISOString(),
            authorization: "public",
            ttlSeconds: 86400,
            isStale: false,
          },
          roleBuilds: detailByRole.map((r) => ({
            role: OPGG_POS_TO_ROLE[r.row.pos],
            region: r.row.region,
            rankTier: r.row.rankTier,
            sampleSize: r.row.d?.play_count ?? r.row.d?.sample_count ?? null,
            winRate: r.row.d?.win_rate ?? r.row.d?.winRate ?? null,
            pickRate: r.row.d?.pick_rate ?? r.row.d?.pickRate ?? null,
            tier: r.tier,
            starter: r.starter,
            core: r.core,
            situational: r.situational,
            skillOrder: r.skillOrder ?? null,
            recommendedRunes: r.recommendedRunes,
          })),
        };
      }),
    );
  }

  // 2. 更新 generatedChampions.ts (全部 165 个英雄)
  for (const champ of genChamps) {
    const row = opggHeroes[champ.id];
    if (!row) continue;
    champ.tier = row.tier;
    if (row.roles?.length) champ.roles = row.roles;
    if (row.counters?.length) champ.counters = row.counters;
    if (row.synergies?.length) champ.synergies = row.synergies;
    if (row.provenance) champ.provenance = row.provenance;
    if (row.roleBuilds) champ.roleBuilds = row.roleBuilds;
    if (row.core.length >= 3) {
      champ.recommendedBuilds = {
        starter: row.starter.length ? row.starter : champ.recommendedBuilds.starter,
        core: row.core,
        situational: row.situational.length ? row.situational : champ.recommendedBuilds.situational,
        skillOrder: row.skillOrder ?? "暂无可靠加点",
      };
      champ.damageType = inferDamageType(
        champ.id,
        champ.damageType,
        champ.recommendedBuilds.core,
        champ.recommendedBuilds.situational,
      );
    }
    if (row.recommendedRunes) {
      champ.recommendedRunes = row.recommendedRunes;
    }
    champ.patchNotes = `数据来源 Data Dragon ${ddragonVer} & OP.GG ${opggVersion} 排位统计（${row.provenance?.region === "KR" ? "KR 翡翠+" : "Global All"} · ${row.provenance?.role ?? "未知分路"}${row.skillOrder ? "" : " · 加点未更新"}）。`;
  }

  fs.writeFileSync(
    path.join(DATA_DIR, "generatedChampions.ts"),
    genChampsPrefix + "GENERATED_CHAMPIONS_META: ChampionMeta[] = " + JSON.stringify(genChamps, null, 2) + ";\n",
    "utf8",
  );
  console.log(`Updated generatedChampions.ts (${genChamps.length} heroes).`);

  // 3. 更新 knowledgeBase.ts 中 8 个精编英雄的 counters / synergies / tier / roles / builds / runes
  let nextKb = kbRaw;
  for (const cid of curatedIds) {
    const row = opggHeroes[cid];
    if (!row) continue;
    const blockRe = new RegExp(`(\\{\\s*id:\\s*${cid},[\\s\\S]*?\\r?\\n  \\},)`, "m");
    nextKb = nextKb.replace(blockRe, (block) => {
      let updated = block
        .replace(/tier:\s*"T[123]"/, `tier: "${row.tier}"`)
        .replace(/counters:\s*\[[^\]]*\]/, `counters: ${JSON.stringify(row.counters)}`)
        .replace(/synergies:\s*\[[^\]]*\]/, `synergies: ${JSON.stringify(row.synergies)}`);
      if (row.roles?.length) {
        updated = updated.replace(/roles:\s*\[[^\]]*\]/, `roles: ${JSON.stringify(row.roles)}`);
      }
      if (row.recommendedRunes) {
        updated = updated.replace(
          /recommendedRunes:\s*\{[\s\S]*?\}/,
          `recommendedRunes: ${JSON.stringify(row.recommendedRunes, null, 6).replace(/\n/g, "\n    ")}`,
        );
      }
      if (row.core.length >= 3) {
        const b = {
          starter: row.starter.length ? row.starter : ["多兰之戒", "生命药水"],
          core: row.core,
          situational: row.situational,
          skillOrder: row.skillOrder ?? "暂无可靠加点",
        };
        updated = updated.replace(
          /recommendedBuilds:\s*\{[\s\S]*?\}/,
          `recommendedBuilds: ${JSON.stringify(b, null, 6).replace(/\n/g, "\n    ")}`,
        );
      }
      return updated;
    });
  }
  nextKb = nextKb.replace(
    /source:\s*"[^"]+"/,
    `source: "Data Dragon ${ddragonVer} · OP.GG ${opggVersion} 排位统计 · 阿伦海斗 ${versions.patch}"`,
  );

  // 4. 拉取 Alunhex + CDragon latest 更新海克斯说明（修复 45 张空缺与 @spell*KeyBind@ / 若干）
  const [alunHtml, arenaLatest] = await Promise.all([
    fetchText("https://alunhex.com/augments/"),
    fetchJson("https://raw.communitydragon.org/latest/cdragon/arena/zh_cn.json"),
  ]);

  const mayhemDescs = {};
  for (const m of alunHtml.matchAll(/<tr\s+data-name="([^"]*)"[^>]*>[\s\S]*?<b>([^<]+)<\/b>/g)) {
    const rawAttr = decodeHtmlEntities(m[1]).trim();
    const zhName = decodeHtmlEntities(m[2]).trim();
    let desc = rawAttr;
    if (desc.startsWith(zhName)) desc = desc.slice(zhName.length);
    desc = desc
      .replace(/^[A-Za-z0-9\s:'\-.,!?&/]+(?=\S)/, (prefix) =>
        /[\u4e00-\u9fff]/.test(desc.slice(prefix.length)) ? "" : prefix,
      )
      .trim();
    if (zhName && desc && desc !== zhName) mayhemDescs[zhName] = desc;
  }

  const arenaByName = new Map();
  for (const a of arenaLatest?.augments ?? []) {
    if (!a.name) continue;
    const text = cleanArenaDesc(a.desc || a.tooltip || "", a.dataValues);
    if (text && !arenaByName.has(a.name)) arenaByName.set(a.name, text);
  }

  const augsRaw = fs.readFileSync(path.join(DATA_DIR, "generatedAugments.ts"), "utf8");
  const augsPrefix = augsRaw.split("GENERATED_AUGMENTS_DB: AugmentMeta[] = ")[0];
  const augs = JSON.parse(augsRaw.split("GENERATED_AUGMENTS_DB: AugmentMeta[] = ")[1].trim().replace(/;\s*$/, ""));

  let improvedAugs = 0;
  for (const aug of augs) {
    const cleanOrig = cleanArenaDesc(aug.description);
    const alun = mayhemDescs[aug.name];
    const arena = arenaByName.get(aug.name);
    if (aug.mode === "海克斯大乱斗" && alun && (cleanOrig.includes("对局内提供对应强化") || cleanOrig.includes("若干") || cleanOrig.includes("{{"))) {
      aug.description = alun;
      improvedAugs++;
    } else if (arena && (cleanOrig.includes("对局内提供对应强化") || cleanOrig.includes("{{") || cleanOrig.includes("若干"))) {
      aug.description = arena;
      improvedAugs++;
    } else if (alun && cleanOrig.includes("对局内提供对应强化")) {
      aug.description = alun;
      improvedAugs++;
    } else {
      aug.description = cleanOrig;
    }
  }

  fs.writeFileSync(
    path.join(DATA_DIR, "generatedAugments.ts"),
    augsPrefix + "GENERATED_AUGMENTS_DB: AugmentMeta[] = " + JSON.stringify(augs, null, 2) + ";\n",
    "utf8",
  );
  console.log(`Updated generatedAugments.ts (${improvedAugs} placeholder/incomplete descriptions fixed).`);

  // Inject mayhemDescriptions map fallback into knowledgeBase describe() cleanly
  // Actually also replace any remaining 海斗 matches cleanly using MAYHEM_AUGMENT_DESC if HAIDOU_AUGMENT_STATS lacks it
  const mayhemExtra = {};
  const mayhemJson = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "generatedMayhem.json"), "utf8"));
  for (const name of Object.keys(mayhemJson.tiers)) {
    if (mayhemDescs[name]) mayhemExtra[name] = mayhemDescs[name];
  }
  fs.writeFileSync(
    path.join(DATA_DIR, "mayhemAugmentDescs.ts"),
    `// Auto-generated from alunhex.com/augments/ (${opggVersion})\n` +
      `export const MAYHEM_AUGMENT_DESCS: Record<string, string> = ${JSON.stringify(mayhemExtra, null, 2)};\n`,
    "utf8",
  );

  if (!nextKb.includes("MAYHEM_AUGMENT_DESCS")) {
    nextKb = nextKb.replace(
      'import { HAIDOU_AUGMENT_STATS } from "./generatedHaidou";',
      'import { HAIDOU_AUGMENT_STATS } from "./generatedHaidou";\nimport { MAYHEM_AUGMENT_DESCS } from "./mayhemAugmentDescs";',
    );
    nextKb = nextKb.replace(
      'return HAIDOU_AUGMENT_STATS[a.name]?.description || "暂无完整说明，请以局内文字为准。";',
      'return MAYHEM_AUGMENT_DESCS[a.name] || HAIDOU_AUGMENT_STATS[a.name]?.description || "暂无完整说明，请以局内文字为准。";',
    );
  }
  fs.writeFileSync(path.join(DATA_DIR, "knowledgeBase.ts"), nextKb, "utf8");
  console.log("Updated knowledgeBase.ts + mayhemAugmentDescs.ts cleanly!");

  // Cleanup intermediate snapshot file if present
  const snapPath = path.join(DATA_DIR, "opggSnapshot.json");
  if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
