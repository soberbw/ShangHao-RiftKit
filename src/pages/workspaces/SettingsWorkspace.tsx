import { SegmentedControl } from "@/design-system/components";
import { ScrollEdgeFade } from "@/design-system/ScrollEdgeFade";
import { SettingsAdBanner } from "@/features/settings/SettingsAdBanner";
import { AboutUpdatePage } from "@/pages/AboutUpdatePage";
import { DataSettingsPage } from "@/pages/DataSettingsPage";
import { HostLinkPage } from "@/pages/HostLinkPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { useAppStore } from "@/stores/appStore";

/** 设置：通用（客户端连接 + 路径 + 快捷键）/ 上号联动 / 数据 / 关于 */
export const SettingsWorkspace = () => {
  const section = useAppStore((s) => s.subTabs.settings);
  const setPrimaryAndTab = useAppStore((s) => s.setPrimaryAndTab);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center justify-between">
        <SegmentedControl
          value={section}
          onChange={(next) => setPrimaryAndTab("settings", next)}
          options={[
            { value: "general", label: "通用" },
            { value: "host", label: "上号联动" },
            { value: "data", label: "数据" },
            { value: "about", label: "关于" },
          ]}
        />
      </div>

      {/* 四个子页共用一个滚动容器：内容各自滚动，底部推荐位始终固定在相同位置 */}
      <ScrollEdgeFade className="min-h-0 flex-1" innerClassName="sg-scroll">
        {section === "host" ? (
          <HostLinkPage />
        ) : section === "data" ? (
          <DataSettingsPage />
        ) : section === "about" ? (
          <AboutUpdatePage />
        ) : (
          <SettingsPage />
        )}
      </ScrollEdgeFade>

      <SettingsAdBanner />
    </div>
  );
};
