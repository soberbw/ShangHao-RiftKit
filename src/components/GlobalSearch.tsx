import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";
import { CHAMPIONS_DB, ITEMS_DB, RUNES_DB, AUGMENTS_DB } from "@/data/knowledgeBase";
import { useAppStore } from "@/stores/appStore";
import type { NavPageId } from "@/features/registry/featureRegistry";
import { MODE_LABELS } from "@/data/modeLabels";
import { formatPlayedAt } from "@/lib/format";

type Group = "英雄" | "装备" | "符文" | "海克斯" | "对局" | "设置" | "页面";

interface Result {
  id: string;
  group: Group;
  title: string;
  subtitle: string;
  run: () => void;
}

const PAGE_TARGETS: Array<{ title: string; keywords: string; page: NavPageId }> = [
  { title: "对局", keywords: "对局 战局 队伍 选人", page: "prophet" },
  { title: "我的战绩", keywords: "战绩 对局记录", page: "matches" },
  { title: "玩家查询", keywords: "查人 玩家 搜索召唤师", page: "players" },
  { title: "个人分析", keywords: "分析 画像 成长", page: "analysis" },
  { title: "开黑档案", keywords: "开黑 好友 车队", page: "squad" },
  { title: "英雄", keywords: "攻略 英雄", page: "guides" },
  { title: "装备", keywords: "装备 出装", page: "guides" },
  { title: "符文", keywords: "符文", page: "guides" },
  { title: "海克斯", keywords: "海克斯 强化 augment", page: "specialModes" },
  { title: "辅助", keywords: "辅助 自动化 自动接受 选人 大乱斗 闪现 提示", page: "autoRules" },
  { title: "设置", keywords: "设置", page: "settings" },
];

/** 直达具体设置分类（避免只落到「通用」） */
const SETTING_TARGETS: Array<{ title: string; keywords: string; tab: string }> = [
  { title: "通用与客户端连接", keywords: "连接 客户端 路径 区域 lcu 窗口 关闭 托盘", tab: "general" },
  { title: "数据与 AI 模型", keywords: "数据 ai 模型 密钥 endpoint 游戏资料 数据来源 权重 研究 掌盟 aramhex 海克斯榜 网友玩法 md 总表 文案", tab: "data" },
  { title: "上号联动", keywords: "上号 宿主 联动 语音房 授权", tab: "host" },
  { title: "关于与更新", keywords: "关于 更新 版本", tab: "about" },
];

/**
 * 全局搜索（Ctrl+K）。
 *
 * 只检索本地静态资料与页面，不发任何网络请求；玩家远程查询仍在「战绩 → 玩家查询」里显式提交。
 */
export const GlobalSearch = () => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useAppStore((s) => s.navigate);
  const setFocusChampionId = useAppStore((s) => s.setFocusChampionId);
  const setFocusTarget = useAppStore((s) => s.setFocusTarget);
  const setPrimaryAndTab = useAppStore((s) => s.setPrimaryAndTab);
  const recentMatches = useAppStore((s) => s.cachedMatches);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
        setQuery("");
        setActiveIndex(0);
      } else if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const results = useMemo<Result[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const list: Result[] = [];

    const match = (haystack: string[]) => haystack.some((h) => h.toLowerCase().includes(q));

    for (const c of CHAMPIONS_DB) {
      if (list.length > 60) break;
      if (match([c.name, c.title ?? "", String(c.id)])) {
        list.push({
          id: `champ-${c.id}`,
          group: "英雄",
          title: c.name,
          subtitle: c.title ?? "",
          run: () => {
            setFocusChampionId(c.id);
            setFocusTarget({ kind: "champion", id: c.id });
            setPrimaryAndTab("library", "heroes");
          },
        });
      }
    }
    for (const item of ITEMS_DB) {
      if (match([item.name])) {
        list.push({
          id: `item-${item.id}`,
          group: "装备",
          title: item.name,
          subtitle: `${item.tier} · ${item.gold} 金`,
          run: () => {
            setFocusTarget({ kind: "item", id: String(item.id) });
            setPrimaryAndTab("library", "items");
          },
        });
      }
    }
    for (const r of RUNES_DB) {
      if (match([r.name, r.tree])) {
        list.push({
          id: `rune-${r.id}`,
          group: "符文",
          title: r.name,
          subtitle: r.tree,
          run: () => {
            setFocusTarget({ kind: "rune", id: String(r.id), tree: r.tree });
            setPrimaryAndTab("library", "runes");
          },
        });
      }
    }
    for (const a of AUGMENTS_DB) {
      if (match([a.name, a.mode])) {
        list.push({
          id: `aug-${a.id}`,
          group: "海克斯",
          title: a.name,
          subtitle: `${a.mode} · ${a.tier}`,
          run: () => {
            setFocusTarget({ kind: "augment", id: a.id });
            setPrimaryAndTab("library", "augments");
          },
        });
      }
    }
    // 历史对局：按英雄名 / 模式名 / 时间找得到那一局
    for (const m of recentMatches.slice(0, 80)) {
      if (list.length > 80) break;
      const when = formatPlayedAt(m.playedAt);
      if (match([m.championName, MODE_LABELS[m.mode] ?? m.mode, when])) {
        list.push({
          id: `match-${m.matchId ?? `${m.playedAt}-${m.championId}`}`,
          group: "对局",
          title: `${m.championName} ${m.kills}/${m.deaths}/${m.assists}`,
          subtitle: `${when} · ${MODE_LABELS[m.mode] ?? m.mode}`,
          run: () => {
            setPrimaryAndTab("records", "matches");
            if (m.matchId) setFocusTarget({ kind: "match", id: m.matchId });
          },
        });
      }
    }

    for (const st of SETTING_TARGETS) {
      if (match([st.title, st.keywords])) {
        list.push({
          id: `setting-${st.tab}`,
          group: "设置",
          title: st.title,
          subtitle: "设置项",
          run: () => {
            setFocusTarget({ kind: "setting", tab: st.tab });
            setPrimaryAndTab("settings", st.tab);
          },
        });
      }
    }

    for (const p of PAGE_TARGETS) {
      if (match([p.title, p.keywords])) {
        list.push({
          id: `page-${p.title}`,
          group: "页面",
          title: p.title,
          subtitle: "跳转",
          run: () => navigate(p.page),
        });
      }
    }
    return list.slice(0, 40);
  }, [
    navigate,
    query,
    recentMatches,
    setFocusChampionId,
    setFocusTarget,
    setPrimaryAndTab,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const grouped = results.reduce<Record<string, Result[]>>((acc, item) => {
    (acc[item.group] ??= []).push(item);
    return acc;
  }, {});

  const flat = Object.values(grouped).flat();

  return createPortal(
    <div
      className="sg-modal-backdrop fixed inset-0 z-[220] flex items-start justify-center pt-[12vh]"
      onClick={() => setOpen(false)}
    >
      <div
        className="sg-glass-panel-strong sg-liquid-rim sg-liquid-refract-soft w-[min(720px,92vw)] overflow-hidden rounded-[16px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[var(--sg-divider)] px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--sg-ink-2)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) => Math.min(flat.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                const target = flat[activeIndex];
                if (target) {
                  target.run();
                  setOpen(false);
                }
              }
            }}
            placeholder="搜索英雄、装备、符文、海克斯或页面…"
            className="h-8 min-w-0 flex-1 bg-transparent text-[13px] text-[var(--sg-ink-0)] outline-none placeholder:text-[var(--sg-ink-2)]"
          />
          <kbd className="shrink-0 rounded border border-[var(--sg-hairline)] px-1.5 py-0.5 text-[10px] text-[var(--sg-ink-2)]">
            Esc
          </kbd>
        </div>

        <div className="sg-scroll max-h-[58vh] overflow-y-auto p-1.5">
          {query.trim() && flat.length === 0 ? (
            <p className="px-3 py-6 text-center text-[12px] text-[var(--sg-ink-2)]">
              没有匹配结果。只检索本地资料与页面，玩家战绩请到「战绩 → 玩家查询」。
            </p>
          ) : null}

          {Object.entries(grouped).map(([group, items]) => (
            <div key={group} className="mb-1">
              <div className="px-2 py-1 text-[10px] uppercase tracking-wide text-[var(--sg-ink-2)]">{group}</div>
              {items.map((item) => {
                const index = flat.indexOf(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => {
                      item.run();
                      setOpen(false);
                    }}
                    className={
                      index === activeIndex
                        ? "flex w-full items-center justify-between gap-2 rounded-[6px] bg-[var(--sg-row-hover)] px-2.5 py-1.5 text-left"
                        : "flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left hover:bg-[var(--sg-row-hover)]"
                    }
                  >
                    <span className="truncate text-[12.5px] text-[var(--sg-ink-0)]">{item.title}</span>
                    <span className="shrink-0 truncate text-[11px] text-[var(--sg-ink-2)]">{item.subtitle}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
};
