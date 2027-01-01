import type { Association } from "@artiflow/plugin-core/association-list";
import { relativeTime, viewerUrl, type GuiConfig } from "../gui-core.ts";
import { artifactIcon } from "../gui-tab-model.ts";

export type ArtifactUi = Pick<UiLibrary, "icon" | "text" | "frame" | "button">;

export interface ArtifactViewProps {
  ui: ArtifactUi;
  artifactId: string;
  entry: Association | undefined;
  config: GuiConfig;
  now: number;
  onOpen: (url: string) => void;
  onReload: () => void;
}

export function renderArtifactView(props: ArtifactViewProps): UiNode {
  const { ui, entry, config } = props;
  const title = entry?.title ?? props.artifactId.slice(0, 8);
  const kind = entry?.kind ?? "artifact";
  const children: UiNode[] = [
    ui.icon(artifactIcon(entry?.kind), { size: 40 }),
    ui.text(title, { size: 16, weight: "semibold", maxLines: 2, wrap: true }),
    ui.text(kind, { size: 12, color: "text-weak" }),
  ];
  if (entry) {
    children.push(ui.text(`${entry.action} · ${relativeTime(entry.at, props.now)}`, { size: 12, color: "text-weak" }));
  }
  if (!entry) {
    children.push(ui.text("This artifact is not in this session's list.", { color: "status-danger" }));
  }
  const base = config.base;
  if (base) {
    children.push(
      ui.button({
        text: "Open in Artiflow",
        variant: "primary",
        onPress: () => props.onOpen(viewerUrl(base, props.artifactId)),
      }),
    );
  } else {
    children.push(ui.text(config.error ?? "", { color: "text-weak" }));
  }
  children.push(ui.button({ text: "Reload", variant: "neutral", onPress: () => props.onReload() }));
  return ui.frame({ direction: "col", gap: 12, pad: 16, grow: 1, scrollY: true, align: "start" }, children);
}
