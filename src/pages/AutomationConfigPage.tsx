import { PowerNote } from "@/features/scoring/PowerNote";
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button, InfoHint, Input, SectionCard, Switch } from "@/design-system/components";
import { ChampionPicker } from "@/components/ChampionPicker";
import { PickBanQuickConfig } from "@/features/automation/PickBanQuickConfig";
import { ReportPreviewModal } from "@/features/automation/ReportPreviewModal";
import { reportFormatLabel } from "@/features/prophet/chatReportFormatter";
import {
  applyHorseTierPreset,
  HORSE_TIER_LABEL_PRESETS,
} from "@/features/scoring/engine";
import { hotkeyLabel } from "@/features/hud/hotkeys";
import { getActiveAccount, useAppStore } from "@/stores/appStore";

/**
 * 选禁与自动化：从原「战局洞察」里的配置视图独立出来的主入口。
 * 这里只改行为（开关、预置、档位），查看对局数据请去「战局洞察」。
 */
export const AutomationConfigPage = () => {
  const account = useAppStore(getActiveAccount);
  const updateActiveAccount = useAppStore((s) => s.updateActiveAccount);
  const hudHotkeys = useAppStore((s) => s.hudHotkeys);
  const setHudHotkeys = useAppStore((s) => s.setHudHotkeys);
  const pushToast = useAppStore((s) => s.pushToast);

  const cfg = account.prophetConfig;
  const [tierDrafts, setTierDrafts] = useState(account.horseTiers);
  const [previewOpen, setPreviewOpen] = useState(false);
  const updateProphetCfg = (patch: Partial<typeof cfg>) => {
    updateActiveAccount((a) => ({
      ...a,
      prophetConfig: { ...a.prophetConfig, ...patch },
    }));
  };

  const handleToggle = (
    key:
      | "autoAccept"
      | "autoSendLobbyMsg"
      | "includeSelfHorse"
      | "teamHud"
      | "haidouHud"
      | "rankLookupEnabled"
      | "autoOpenOverview"
      | "aramAutoGrab"
      | "autoApplyLoadout",
    next: boolean,
    label: string,
  ) => {
    updateProphetCfg({
      [key]: next,
      ...(key === "autoSendLobbyMsg" && next ? { rankLookupEnabled: true } : {}),
    });
    pushToast({
      tone: next ? "success" : "info",
      title: `${label}已${next ? "开启" : "关闭"}`,
    });
  };

  return (
    <div className="automation-grid grid min-h-0 flex-1 content-start items-start gap-2.5">
      <div className="automation-column flex min-w-0 flex-col gap-2.5">
      <SectionCard title="选禁与自动化">
        <div className="grid gap-x-4 gap-y-2 rounded-[10px] bg-[var(--sg-glass-bg-soft)] p-2.5 text-[13px] md:grid-cols-2">
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1">
              自动接受对局
              <InfoHint text="检测到对局就绪后会在 1 秒内随机延迟确认（约 0.26~0.86 秒），避免每次都零延迟秒接受；绝不模拟键鼠点击。" />
            </span>
            <Switch
              checked={cfg.autoAccept}
              onChange={(v) => handleToggle("autoAccept", v, "自动接受对局")}
              ariaLabel="是否自动接受对局"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <span>选人时展开队伍面板</span>
            <Switch
              checked={cfg.autoOpenOverview}
              onChange={(v) => handleToggle("autoOpenOverview", v, "选人时展开队伍面板")}
              ariaLabel="进入对局自动唤醒面板"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1">
              查询队友段位
              <InfoHint text="开启后才会向客户端请求队友排位段位；关闭时不发送任何 ranked-stats 请求，段位显示为「未查询」。自动播报需要队友数据，开启播报会自动打开这一项。" />
            </span>
            <Switch
              checked={cfg.rankLookupEnabled}
              onChange={(v) => handleToggle("rankLookupEnabled", v, "队友段位查询")}
              ariaLabel="是否查询队友段位"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1">
              导入全部装备与符文
              <InfoHint text="选人阶段检测到你选中或锁定英雄后，自动将全部流派配装（含备选）与主推符文导入客户端。" />
            </span>
            <Switch
              checked={cfg.autoApplyLoadout}
              onChange={(v) => handleToggle("autoApplyLoadout", v, "选定自动导入")}
              ariaLabel="选定自动导入装备与符文"
            />
          </div>
        </div>
      </SectionCard>

      <SectionCard title="游戏内提示">
        <div className="grid gap-x-4 gap-y-2 rounded-[10px] bg-[var(--sg-glass-bg-soft)] p-2.5 text-[13px] md:grid-cols-2">
          {([
            [
              "teamHud",
              "选人界面战绩",
              "仅选人阶段显示队友近期双胜率，点击头像可看近 30 场战绩；进入对局自动隐藏。",
            ],
            [
              "haidouHud",
              "海克斯强化推荐",
              "海克斯大乱斗选人或局内弹出三选一卡片时，自动识别并标注评级与胜率（建议无边框模式）。",
            ],
          ] as const).map(([key, label, hint]) => (
            <div key={key} className="flex items-center justify-between gap-3 whitespace-nowrap">
              <span className="inline-flex items-center gap-1">
                {label}
                <InfoHint text={hint} label={`${label}说明`} />
              </span>
              <Switch checked={cfg[key]} onChange={(v) => handleToggle(key, v, label)} ariaLabel={label} />
            </div>
          ))}
          <div className="flex items-center justify-between gap-3 whitespace-nowrap">
            <span className="inline-flex items-center gap-1">
              Tab 战况提示
              <InfoHint
                text={`按住快捷键 ${hotkeyLabel(hudHotkeys.scoreboardVk)} 打开计分板时，显示段位/档位徽章与底部战况洞察条（含胜率、经济差、战术与针对出装）。`}
                label="Tab 战况提示说明"
              />
            </span>
            <Switch
              checked={hudHotkeys.inGameTipsEnabled && hudHotkeys.tabBadgesEnabled}
              onChange={(next) => {
                setHudHotkeys({
                  ...hudHotkeys,
                  inGameTipsEnabled: next,
                  tabBadgesEnabled: next,
                });
                pushToast({
                  tone: next ? "success" : "info",
                  title: `Tab 战况提示已${next ? "开启" : "关闭"}`,
                });
              }}
              ariaLabel="Tab 战况提示"
            />
          </div>
          <div className="flex items-center justify-between gap-2 whitespace-nowrap">
            <span className="inline-flex items-center gap-1">
              闪现计时
              <InfoHint
                text={
                  !hudHotkeys.spellTimerEnabled
                    ? "已关闭敌方闪现等技能计时。"
                    : hudHotkeys.spellTimerMode === "tab"
                      ? `仅在按住 ${hotkeyLabel(hudHotkeys.scoreboardVk)} 打开计分板时显示敌方技能计时，松开收起。`
                      : `进局后直接在小地图旁显示敌方技能计时（按 ${hotkeyLabel(hudHotkeys.spellTimerVk)} 收起/展开），按住 ${hotkeyLabel(hudHotkeys.scoreboardVk)} 也会显示。`
                }
                label="闪现计时说明"
              />
            </span>
            <div className="flex items-center gap-2">
              <select
                aria-label="闪现计时显示模式"
                disabled={!hudHotkeys.spellTimerEnabled}
                value={hudHotkeys.spellTimerMode}
                onChange={(e) => {
                  const mode = e.target.value === "tab" ? "tab" : "direct";
                  setHudHotkeys({ ...hudHotkeys, spellTimerMode: mode });
                  pushToast({
                    tone: "success",
                    title: `闪现计时：${mode === "tab" ? "跟随 TAB" : "直接浮现"}`,
                  });
                }}
                className="h-7 rounded-[8px] border border-[var(--sg-hairline)] bg-[var(--sg-glass-bg-strong)] px-2 text-[12px] text-[var(--sg-ink-0)] outline-none focus:border-[var(--sg-blue)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="direct">直接浮现</option>
                <option value="tab">跟随 TAB</option>
              </select>
              <Switch
                checked={hudHotkeys.spellTimerEnabled}
                onChange={(next) => {
                  setHudHotkeys({ ...hudHotkeys, spellTimerEnabled: next });
                  pushToast({
                    tone: next ? "success" : "info",
                    title: `闪现计时已${next ? "开启" : "关闭"}`,
                  });
                }}
                ariaLabel="闪现计时开关"
              />
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="选人与禁选预置"
      >
        <PickBanQuickConfig />
        <div className="mt-2 border-t border-[var(--sg-divider)] pt-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--sg-ink-0)]">大乱斗替补秒抢</span>
            <Switch
              checked={cfg.aramAutoGrab}
              onChange={(v) => handleToggle("aramAutoGrab", v, "大乱斗替补自动换人")}
              ariaLabel="是否开启大乱斗自动换人"
            />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="shrink-0 text-[12px] text-[var(--sg-ink-1)]">候选英雄</span>
            <div className="grid min-w-0 flex-1 grid-cols-3 gap-1.5">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="min-w-0">
                  <ChampionPicker
                    ariaLabel={`大乱斗候选英雄 ${idx + 1}`}
                    value={cfg.aramWishlist[idx] ?? 0}
                    allowClear
                    emptyLabel="留空（不抢该顺位）"
                    onChange={(championId) => {
                      const next = [0, 1, 2].map((i) => cfg.aramWishlist[i] ?? 0);
                      next[idx] = championId;
                      const seen = new Set<number>();
                      const cleaned = next.map((id) => {
                        if (!id || seen.has(id)) return 0;
                        seen.add(id);
                        return id;
                      });
                      updateProphetCfg({ aramWishlist: cleaned });
                    }}
                    className="h-8 text-[12px]"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>

      </SectionCard>

      </div>

      <div className="automation-column flex min-w-0 flex-col gap-3">
      <SectionCard
        title="战力评价标签"
        headerAction={
          <div className="flex items-center justify-end gap-1.5">
            <PowerNote />
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                updateActiveAccount((a) => ({ ...a, horseTiers: tierDrafts }));
                pushToast({ tone: "success", title: "已保存 6 档战力标签配置" });
              }}
            >
              保存
            </Button>
          </div>
        }
      >
        <div className="mb-2.5 flex items-center justify-between gap-2 rounded-[10px] bg-[var(--sg-glass-bg-soft)] px-2.5 py-1.5">
          <span className="shrink-0 text-[11px] font-medium text-[var(--sg-ink-2)]">预设风格</span>
          <div className="flex items-center gap-1.5">
            {HORSE_TIER_LABEL_PRESETS.map((preset) => {
              const active = preset.labels.every((lbl, idx) => tierDrafts[idx]?.label === lbl);
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    const next = applyHorseTierPreset(tierDrafts, preset.labels);
                    setTierDrafts(next);
                    updateActiveAccount((a) => ({ ...a, horseTiers: next }));
                    pushToast({ tone: "success", title: `已切换为「${preset.label}」称号` });
                  }}
                  className={`rounded-[7px] border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "border-[var(--sg-blue)]/45 bg-[var(--sg-blue-soft)] text-[var(--sg-blue-deep)]"
                      : "border-transparent bg-white/65 text-[var(--sg-ink-1)] hover:bg-white hover:text-[var(--sg-ink-0)]"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {tierDrafts.map((tier, idx) => {
            const checked = cfg.sendTierIds.includes(tier.id);
            return (
              <div key={tier.id} className="flex items-start gap-1.5">
                <label
                  className="mt-[9px] inline-flex shrink-0 cursor-pointer items-center justify-center"
                  title="勾选后该档位才会写进队内战报"
                >
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 cursor-pointer accent-[var(--sg-blue)]"
                    aria-label={`队内战报发送「${tier.label || `档位 ${idx + 1}`}」`}
                    checked={checked}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? Array.from(new Set([...cfg.sendTierIds, tier.id]))
                        : cfg.sendTierIds.filter((id) => id !== tier.id);
                      updateProphetCfg({ sendTierIds: next });
                    }}
                  />
                </label>
                <div className="min-w-0 flex-1 space-y-1">
                  <Input
                    value={tier.label}
                    aria-label={`战力档位 ${idx + 1}`}
                    onChange={(e) =>
                      setTierDrafts((prev) =>
                        prev.map((t) => (t.id === tier.id ? { ...t, label: e.target.value } : t)),
                      )
                    }
                    className="h-8 text-center text-[12px] font-semibold"
                  />
                  <div className="text-center tabular-nums text-[11px] text-[var(--sg-ink-2)]">
                    ≥ {tier.minScore} 分
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-2.5 border-t border-[var(--sg-divider)] pt-2.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-[12px] font-semibold text-[var(--sg-ink-0)]">队内战报</span>
            <span className="rounded-[5px] bg-[var(--sg-blue-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sg-blue-deep)]">
              {reportFormatLabel(cfg.lobbyReportFormat)}
            </span>
            <Button size="sm" variant="primary" onClick={() => setPreviewOpen(true)}>
              <SlidersHorizontal className="h-3.5 w-3.5" /> 格式设置与预览
            </Button>
          </div>
          <div className="mb-2.5 grid gap-x-4 gap-y-2 rounded-[10px] bg-[var(--sg-glass-bg-soft)] px-3 py-2 text-[12px] md:grid-cols-2">
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-medium text-[var(--sg-ink-0)]"
                title="进入选人后自动发送一次队内战报；连接上号后，同一频道同一局只会由一个人发送，不会重复刷屏。"
              >
                自动播报
              </span>
              <Switch
                checked={cfg.autoSendLobbyMsg}
                onChange={(v) => handleToggle("autoSendLobbyMsg", v, "自动播报")}
                ariaLabel="自动播报"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-medium text-[var(--sg-ink-0)]"
                title="开启后，队内战报里会包含你自己那一行（楼层 + 你的战力/评价标签）；关闭则只发其他队友，不含自己。"
              >
                战报里也包含我自己
              </span>
              <Switch
                checked={cfg.includeSelfHorse}
                onChange={(v) => handleToggle("includeSelfHorse", v, "自身标签")}
                ariaLabel="战报里是否包含自己"
              />
            </div>
          </div>
        </div>

      </SectionCard>

      <SectionCard
        title="阵亡刷视频"
        headerAction={
          <Switch
            checked={hudHotkeys.deathDouyinEnabled}
            onChange={(next) => {
              setHudHotkeys({ ...hudHotkeys, deathDouyinEnabled: next });
              pushToast({
                tone: next ? "success" : "info",
                title: `阵亡刷视频已${next ? "开启" : "关闭"}`,
              });
            }}
            ariaLabel="阵亡刷视频"
          />
        }
      >
        <div className="space-y-2 rounded-[10px] bg-[var(--sg-glass-bg-soft)] p-2.5 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="shrink-0 text-[var(--sg-ink-1)]">视频网页</span>
            <select
              aria-label="选择视频网页预设"
              value={
                [
                  "https://www.douyin.com/?recommend=1",
                  "https://www.bilibili.com/",
                  "https://www.kuaishou.com/",
                  "https://www.xiaohongshu.com/",
                ].includes(hudHotkeys.deathDouyinUrl)
                  ? hudHotkeys.deathDouyinUrl
                  : "custom"
              }
              onChange={(e) => {
                const val = e.target.value;
                if (val === "custom") return;
                setHudHotkeys({ ...hudHotkeys, deathDouyinUrl: val });
              }}
              className="h-7 shrink-0 rounded-[8px] border border-[var(--sg-hairline)] bg-[var(--sg-glass-bg-strong)] px-2 text-[12px] text-[var(--sg-ink-0)] outline-none focus:border-[var(--sg-blue)]"
            >
              <option value="https://www.douyin.com/?recommend=1">抖音推荐</option>
              <option value="https://www.bilibili.com/">B站</option>
              <option value="https://www.kuaishou.com/">快手</option>
              <option value="https://www.xiaohongshu.com/">小红书</option>
              <option value="custom">自定义</option>
            </select>
            <input
              type="url"
              value={hudHotkeys.deathDouyinUrl}
              onChange={(e) => setHudHotkeys({ ...hudHotkeys, deathDouyinUrl: e.target.value })}
              placeholder="https://www.douyin.com/?recommend=1"
              aria-label="阵亡刷视频网址"
              className="h-7 min-w-[160px] flex-1 rounded-[8px] border border-[var(--sg-hairline)] bg-[var(--sg-glass-bg-strong)] px-2.5 text-[12px] text-[var(--sg-ink-0)] outline-none focus:border-[var(--sg-blue)]"
            />
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--sg-ink-2)]">
            阵亡时自动用默认浏览器打开，复活后先暂停视频再切回游戏，保留标签页方便下次接着看。
          </p>
        </div>
      </SectionCard>
      </div>
      <ReportPreviewModal open={previewOpen} onClose={() => setPreviewOpen(false)} />
    </div>
  );
};
