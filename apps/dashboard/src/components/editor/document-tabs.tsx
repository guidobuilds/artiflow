import { Icon } from "@/components/ui/icon.tsx";
import { Menu, MenuItem } from "@/components/ui/menu.tsx";
import {
  EXPORT_OFFERINGS,
  exportUrl,
  tabLabel,
  withTab,
  type DocumentTab,
  type ExportFormat,
} from "@/viewer-tabs.ts";

export function DocumentTabs({ tabs, activeTabId }: { tabs: readonly DocumentTab[]; activeTabId: string }) {
  if (tabs.length === 0) return null;
  return (
    <nav aria-label="Document tabs" className="editor-tablist">
      {tabs.map((tab) => (
        <button
          key={tab.tabId}
          type="button"
          className="editor-tab"
          aria-current={tab.tabId === activeTabId ? "page" : undefined}
          title={tabLabel(tab)}
          onClick={() => {
            if (tab.tabId === activeTabId) return;
            window.location.assign(withTab(window.location.search, tab.tabId));
          }}
        >
          {tabLabel(tab)}
        </button>
      ))}
    </nav>
  );
}

const ICONS: Record<ExportFormat, "markdown" | "doc" | "ext"> = { markdown: "markdown", docx: "doc", pdf: "ext" };

export function ExportMenu({ artifactId, tabId }: { artifactId: string; tabId: string }) {
  return (
    <Menu
      label="Export format"
      align="end"
      trigger={
        <button type="button" className="editor-tab-action" aria-label="Export">
          <Icon name="down" />
          <span>Export</span>
        </button>
      }
    >
      {EXPORT_OFFERINGS.map((offering) => (
        <MenuItem
          key={offering.format}
          icon={ICONS[offering.format]}
          onClick={() => window.location.assign(exportUrl(artifactId, offering.format, tabId))}
        >
          {offering.label}
        </MenuItem>
      ))}
    </Menu>
  );
}
