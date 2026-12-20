import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, Coffee, RefreshCw, X } from "lucide-react";
import { BrandMark, Button, SectionCard, StatusPill } from "@/design-system/components";
import { gameDataStatus } from "@/data/gameDataPackage";
import { desktopBridge, isTauriRuntime, type UpdateStatus } from "@/services/bridge";
import { useAppStore } from "@/stores/appStore";

const AUTHOR_LICENSE_NOTICE = "AGPL-3.0 · 上号 · 峡谷工具箱 (soberbw/ShangHao-RiftKit)";
const SPONSOR_QR_ASSET = "/sponsor-qr.jpg";

export const AboutUpdatePage = () => {
  const pushToast = useAppStore((s) => s.pushToast);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [sponsorOpen, setSponsorOpen] = useState(false);

  useEffect(() => {
    void desktopBridge.getRuntimeInfo().then((info) => {
      setAppVersion(info?.appVersion ?? null);
    });
  }, []);

  // 后台静默更新的状态不是点按钮才有的：进入页面先拉一次，之后轻量轮询
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    const pull = async () => {
      const status = await desktopBridge.updateStatus();
      if (alive && status) setUpdateStatus(status);
    };
    void pull();
    const timer = window.setInterval(() => void pull(), 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!sponsorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSponsorOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sponsorOpen]);

  const runUpdateCheck = async () => {
    if (!isTauriRuntime()) {
      pushToast({
        tone: "warning",
        title: "浏览器预览模式无法检查更新",
        detail: "请在桌面客户端中使用。",
      });
      return;
    }
    setChecking(true);
    try {
      const checked = await desktopBridge.updateCheck();
      if (!checked) {
        pushToast({ tone: "warning", title: "暂时无法获取版本信息", detail: "请稍后重试。" });
        return;
      }
      setUpdateStatus(checked);
      if (checked.phase === "failed") {
        pushToast({
          tone: "warning",
          title: "检查更新失败",
          detail: checked.message ?? "请检查网络后重试。",
        });
        return;
      }
      if (checked.phase !== "available") {
        pushToast({
          tone: "success",
          title: `当前已是最新版本（v${checked.currentVersion}）`,
        });
        return;
      }
      pushToast({
        tone: "info",
        title: `发现新版本 ${checked.latestVersion}`,
        detail: "正在后台下载…",
      });
      const staged = await desktopBridge.updateDownload();
      if (staged) setUpdateStatus(staged);
      pushToast({
        tone: "success",
        title: "新版本已下载并校验",
        detail: staged?.message ?? "退出或空闲时会自动生效。",
      });
    } finally {
      setChecking(false);
    }
  };

  /** 应用已下载的更新：重启工具箱 */
  const applyStagedUpdate = async () => {
    setRestarting(true);
    const res = await desktopBridge.updateRestart();
    pushToast({ tone: res.ok ? "success" : "warning", title: res.message });
    if (!res.ok) setRestarting(false);
  };

  const data = gameDataStatus();

  return (
    <div className="sg-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <SectionCard
        title="上号 · 峡谷工具箱"
        description="英雄联盟国服对局助手，聚焦实战战局分析、自动选禁与大乱斗辅助。"
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            {updateStatus?.phase === "staged" ? (
              <Button size="sm" variant="primary" disabled={restarting} onClick={() => void applyStagedUpdate()}>
                <RefreshCw className="h-3.5 w-3.5" /> 立即重启更新
              </Button>
            ) : (
              <Button variant="primary" size="sm" disabled={checking} onClick={() => void runUpdateCheck()}>
                <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} /> 检查更新
              </Button>
            )}
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-[14px] bg-[var(--sg-fill-1)] p-3.5">
          <div className="flex items-center gap-3.5">
            <BrandMark size="lg" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[16px] font-bold tracking-tight text-[var(--sg-ink-0)]">
                  上号 · 峡谷工具箱
                </span>
                <CheckCircle2
                  className="h-4 w-4 shrink-0 text-[var(--sg-success)]"
                  aria-label="自动更新已开启"
                />
                <StatusPill tone="blue">v{appVersion ?? "—"}</StatusPill>
                <StatusPill tone="neutral">
                  资料 {data.patch ?? "内置版"}
                </StatusPill>
              </div>
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="赞赏与支持"
        description={`完全开源免费；遵循 ${AUTHOR_LICENSE_NOTICE}。`}
        headerAction={
          <Button variant="primary" size="sm" onClick={() => setSponsorOpen(true)}>
            <Coffee className="h-3.5 w-3.5" /> 请作者喝一瓶红药水
          </Button>
        }
      >
        <p className="text-[12px] leading-[18px] text-[var(--sg-ink-1)]">
          软件开源免费，觉得顺手可以请作者喝一瓶红药水。
        </p>
      </SectionCard>

      {sponsorOpen ? (
        createPortal(
        <div
          className="sg-modal-backdrop fixed inset-0 z-[220] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="请作者喝一瓶红药水"
          onClick={() => setSponsorOpen(false)}
        >
          <div
            className="relative w-full max-w-[348px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="rk-local-blur-card relative rounded-[22px] p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-[12px] bg-[var(--sg-warning-soft)] text-[var(--sg-warning)]">
                    <Coffee className="h-5 w-5" />
                  </span>
                  <div>
                    <div className="text-[15px] font-bold text-[var(--sg-ink-0)]">请作者喝一瓶红药水</div>
                    <div className="text-[11px] text-[var(--sg-ink-2)]">开源免费 · 感谢支持</div>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="关闭赞赏弹窗"
                  onClick={() => setSponsorOpen(false)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--sg-ink-2)] transition-colors hover:bg-[var(--sg-fill-2)] hover:text-[var(--sg-ink-0)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 flex flex-col items-center rounded-[16px] bg-white/95 p-4 shadow-[inset_0_0_0_1px_rgba(15,23,42,0.06)]">
                <img
                  src={SPONSOR_QR_ASSET}
                  alt="微信赞赏收款码 · 请作者喝一瓶红药水"
                  className="h-[220px] w-[220px] rounded-[10px] object-contain"
                />
                <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--sg-success-soft)] px-3 py-0.5 text-[11px] font-semibold text-[var(--sg-success)]">
                  微信扫一扫 · 感谢投喂
                </div>
              </div>
              <div className="mt-2.5 text-center text-[10px] text-[var(--sg-ink-2)]">
                {AUTHOR_LICENSE_NOTICE}
              </div>
            </div>
          </div>
        </div>,
        document.body,
        )
      ) : null}
    </div>
  );
};
