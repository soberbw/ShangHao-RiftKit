import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Sparkles, WandSparkles } from "lucide-react";
import { RuneBadge } from "@/components/LoLAssets";
import { PresetSelect } from "@/components/PresetSelect";
import { Button } from "@/design-system/components";
import { getSpellDisplayName, getSpellIconUrl } from "@/data/lolAssets";
import { desktopBridge, isTauriRuntime } from "@/services/bridge";
import { getActiveAccount, useAppStore } from "@/stores/appStore";
import type { ChampionMeta } from "@/types/domain";
import { buildRunePresets, pairRunesAndBuilds, spellPair } from "./loadout";
import { buildPresets, ITEM_SET_TITLE, shopBlocks, suggestComplementaryBuild } from "./shop";
import { BuildStyleList, BuildStyleNote } from "./BuildStyleList";

/** 下拉预览固定 6 个 20px 槽位：不管这套方案有几件，所有选项一样大、一样齐 */
function previewSlots(nodes: ReactNode[]) {
  return (
    <span className="flex h-5 items-center gap-1">
      {Array.from({ length: 6 }, (_, i) =>
        nodes[i] ? (
          <span key={i} className="flex h-5 w-5 shrink-0 items-center justify-center">
            {nodes[i]}
          </span>
        ) : (
          <span key={i} className="h-5 w-5 shrink-0 rounded-[5px] bg-[var(--sg-fill-2)]/50" />
        ),
      )}
    </span>
  );
}

export function LoadoutPanel({
  hero,
  sea,
  lane,
  selected,
}: {
  hero: ChampionMeta;
  sea: boolean;
  lane?: string;
  selected: boolean;
}) {
  const runePlans = useMemo(() => buildRunePresets(hero), [hero]);
  // 峡谷只列峡谷方案，海斗只列海斗方案
  const buildList = useMemo(
    () => buildPresets(hero, sea).filter((b) => b.isSea === sea),
    [hero, sea],
  );
  const activeAccount = useAppStore(getActiveAccount);
  const savedLoadout = activeAccount.championLoadouts?.[hero.id];
  const autoApply = activeAccount.prophetConfig.autoApplyLoadout;
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);
  const liveLobbySlots = useAppStore((s) => s.liveLobbySlots);
  // 符文页 ↔ 出装流派 双向配对：切出装时符文跟着换，切符文时出装跟着换
  const pairing = useMemo(() => pairRunesAndBuilds(hero, runePlans, buildList), [hero, runePlans, buildList]);

  const [runeId, setRuneId] = useState<string>(() => {
    const saved = savedLoadout?.runeId;
    if (saved && runePlans.some((r) => r.id === saved)) return saved;
    if (!sea) {
      const savedBuild = savedLoadout?.buildId;
      const defaultBuildId =
        savedBuild && buildList.some((b) => b.id === savedBuild) ? savedBuild : buildList[0]?.id;
      const paired = defaultBuildId ? pairing.runeForBuild(defaultBuildId) : null;
      if (paired && runePlans.some((r) => r.id === paired)) return paired;
    }
    return runePlans[0]?.id ?? "";
  });
  const [buildId, setBuildId] = useState<string>(() => {
    const saved = savedLoadout?.buildId;
    return saved && buildList.some((b) => b.id === saved) ? saved : (buildList[0]?.id ?? "");
  });

  useEffect(() => {
    const saved = savedLoadout?.runeId;
    setRuneId((prev) => {
      if (saved && runePlans.some((r) => r.id === saved)) return saved;
      return runePlans.some((r) => r.id === prev) ? prev : (runePlans[0]?.id ?? "");
    });
  }, [runePlans, savedLoadout?.runeId]);

  useEffect(() => {
    const saved = savedLoadout?.buildId;
    setBuildId((prev) => {
      if (saved && buildList.some((b) => b.id === saved)) return saved;
      return buildList.some((b) => b.id === prev) ? prev : (buildList[0]?.id ?? "");
    });
  }, [buildList, savedLoadout?.buildId]);

  // 符文只在排位 / 匹配 / 大乱斗（非海斗）需要选择；海斗不显示符文、导入时也不写符文
  const runesEnabled = !sea;
  const activeRune = runesEnabled ? (runePlans.find((r) => r.id === runeId) ?? runePlans[0] ?? null) : null;
  const activeBuild = buildList.find((b) => b.id === buildId) ?? buildList[0] ?? null;
  const spells = spellPair(hero, lane, sea);
  const skillOrder = hero.recommendedBuilds.skillOrder || "暂无可靠加点";

  const selfTeam = liveLobbySlots.find((s) => s.isSelf)?.team ?? "blue";
  const allyDamageTypes = useMemo(
    () => liveLobbySlots.filter((s) => s.team === selfTeam).map((s) => s.damageType),
    [liveLobbySlots, selfTeam],
  );
  const compSuggestion = useMemo(
    () => suggestComplementaryBuild(allyDamageTypes, buildList, activeBuild?.id),
    [allyDamageTypes, buildList, activeBuild?.id],
  );

  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string[]>([]);

  const savePreferredLoadout = (nextBuildId: string, nextRuneId: string) => {
    updateActiveAccount((acc) => ({
      ...acc,
      championLoadouts: {
        ...(acc.championLoadouts ?? {}),
        [hero.id]: { buildId: nextBuildId, runeId: nextRuneId },
      },
    }));
  };

  const equip = async (withRunes: boolean, overrideBuildId?: string, overrideRuneId?: string) => {
    if (busy) return;
    if (!isTauriRuntime()) {
      setOutcome(["请在桌面版连接游戏客户端"]);
      return;
    }
    const targetBuildId = overrideBuildId ?? activeBuild?.id;
    const targetRune = runesEnabled
      ? (runePlans.find((r) => r.id === (overrideRuneId ?? activeRune?.id)) ?? activeRune)
      : null;
    setBusy(true);
    setOutcome([]);
    const status: string[] = [];
    try {
      if (withRunes && runesEnabled && targetRune) {
        try {
          await desktopBridge.applyRunes(
            hero.id,
            targetRune.primary,
            targetRune.secondary,
            targetRune.perks,
            !selected,
          );
          status.push(`${targetRune.keystone}符文已启用`);
        } catch {
          status.push("符文写入失败，请确认客户端处于选人阶段");
        }
      }
      const set = await desktopBridge.applyItemSet(
        ITEM_SET_TITLE,
        hero.id,
        shopBlocks(hero, targetBuildId, sea),
      );
      status.push(set ? "已导入商店（当前流派置顶）" : "配装未确认");
    } catch {
      status.push("配装导入失败，请确认客户端已连接");
    } finally {
      setBusy(false);
      setOutcome(status);
    }
  };

  const handleRuneChange = (nextRuneId: string) => {
    setRuneId(nextRuneId);
    let nextBuildId = activeBuild?.id ?? buildId;
    if (runesEnabled && nextBuildId && !pairing.fits(nextRuneId, nextBuildId)) {
      const matchedBuild = pairing.buildForRune(nextRuneId);
      if (matchedBuild && buildList.some((b) => b.id === matchedBuild)) {
        nextBuildId = matchedBuild;
        setBuildId(matchedBuild);
      }
    }
    savePreferredLoadout(nextBuildId, nextRuneId);
    if (selected && autoApply && isTauriRuntime()) {
      void equip(true, nextBuildId, nextRuneId);
    }
  };

  const handleBuildChange = (nextId: string) => {
    setBuildId(nextId);
    let nextRuneId = activeRune?.id ?? runeId;
    if (runesEnabled && nextRuneId && !pairing.fits(nextRuneId, nextId)) {
      const matchedRune = pairing.runeForBuild(nextId);
      if (matchedRune && runePlans.some((r) => r.id === matchedRune)) {
        nextRuneId = matchedRune;
        setRuneId(matchedRune);
      }
    }
    savePreferredLoadout(nextId, nextRuneId);
    if (selected && autoApply && isTauriRuntime()) {
      void equip(runesEnabled, nextId, nextRuneId);
    } else {
      const label = buildList.find((b) => b.id === nextId)?.label;
      if (label) setOutcome([`已选「${label}」· 点下方按钮即可导入商店`]);
    }
  };

  return (
    <>
      <div className="rk-loadout">
        {activeRune ? (
          <div className="rk-loadout-section">
            <div className="rk-section-head">
              <span className="rk-section-title">符文</span>
              <div className="min-w-0 flex-1">
                <PresetSelect
                  inline
                  ariaLabel="选择符文流派"
                  value={activeRune.id}
                  onChange={handleRuneChange}
                  icons={activeRune.runes.slice(0, 6).map((r, i) => (
                    <Fragment key={r.id}>
                      {i === 4 ? <span className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--sg-divider)]" /> : null}
                      <span title={r.name + " · " + r.summary} className="flex shrink-0 items-center">
                        <RuneBadge runeRef={r.id} size="2xs" />
                      </span>
                    </Fragment>
                  ))}
                  options={runePlans.map((r) => ({
                    id: r.id,
                    label: r.label,
                    tag: r.styleTag,
                    preview: previewSlots(
                      r.runes.slice(0, 6).map((rune) => (
                        <RuneBadge key={rune.id} runeRef={rune.id} size="2xs" />
                      )),
                    ),
                  }))}
                />
              </div>
            </div>
          </div>
        ) : null}

        {activeBuild ? (
          <div className="rk-loadout-section" title="选中的流派会排在第一栏导入商店，其他流派放在空行下方作为备选">
            <div className="rk-section-head">
              <span className="rk-section-title">出装流派</span>
              <BuildStyleNote preset={activeBuild} />
            </div>
            <div className="min-w-0 space-y-1.5">
              <BuildStyleList presets={buildList} activeId={activeBuild.id} onSelect={handleBuildChange} dense />
              {compSuggestion ? (
                <button
                  type="button"
                  onClick={() => handleBuildChange(compSuggestion.preset.id)}
                  className="flex h-7 w-full items-center gap-1.5 rounded-[8px] bg-[var(--sg-blue-soft)] px-2 text-left text-[11px] font-medium text-[var(--sg-blue-deep)] transition-colors hover:opacity-90"
                  title="点击切换至该流派及匹配符文"
                >
                  <Sparkles className="h-3 w-3 shrink-0" />
                  <span className="truncate">{compSuggestion.reason}</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="rk-loadout-section">
          <div className="rk-skill-row" title="按分路与英雄定位推荐，保留你的 D / F 设置">
            <span className="rk-section-title">技能</span>
            <div className="rk-skill-pills">
              <span className="rk-skill-pill rk-skill-pill--grow">
                <span className="rk-skill-tag">加点</span>
                <span className="rk-skill-text">{skillOrder}</span>
              </span>
              <span className="rk-skill-pill rk-spell-pill">
                {spells.map((id) => (
                  <span key={id} className="rk-spell-item">
                    <img
                      src={getSpellIconUrl(id)}
                      alt=""
                      width={20}
                      height={20}
                      className="h-5 w-5 shrink-0 rounded-[5px] object-cover"
                    />
                    <span className="rk-spell-name">{getSpellDisplayName(id)}</span>
                  </span>
                ))}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="flex gap-2">
        {activeRune ? (
          <Button
            size="sm"
            disabled={busy}
            variant="primary"
            className="flex-1"
            title="应用当前符文页，并将全部流派导入商店（当前选中的排在第一栏）"
            onClick={() => void equip(true)}
          >
            <WandSparkles size={14} />
            {busy ? "应用中…" : "一键应用"}
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={busy}
          variant={activeRune ? "secondary" : "primary"}
          className={activeRune ? "shrink-0" : "flex-1"}
          title="不改符文，仅将全部流派导入商店（当前选中的排在第一栏）"
          onClick={() => void equip(false)}
        >
          {busy ? "应用中…" : activeRune ? "仅导装备" : "导入商店配装"}
        </Button>
      </div>

      {outcome.length ? (
        <div className="break-words text-center text-[11px] text-[var(--sg-ink-2)]" role="status">
          {outcome.map((line) => (
            <div key={line}>
              {line.includes("已启用") || line.includes("已导入") ? <Check size={12} className="inline" /> : null}{" "}
              {line}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
