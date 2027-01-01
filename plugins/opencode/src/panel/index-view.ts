import type { Association } from "@artiflow/plugin-core/association-list";
import { relativeTime } from "../gui-core.ts";
import { artifactIcon } from "../gui-tab-model.ts";

export type IndexUi = Pick<UiLibrary, "segmented" | "icon" | "text" | "frame" | "button">;

export interface IndexViewProps {
  ui: IndexUi;
  width: number;
  mode: "grid" | "list";
  rows: readonly Association[];
  error: string;
  now: number;
  recent: (row: Association) => boolean;
  onMode: (mode: "grid" | "list") => void;
  onOpen: (row: Association) => void;
  onRetry: () => void;
}

const CARD_MIN_WIDTH = 160;
const GAP = 12;
const PADDING = 12;

export function renderIndexView(props: IndexViewProps): UiNode {
  const { ui, rows, mode, error, now } = props;
  const layout = ui.segmented({
    label: "Artifact layout",
    showLabels: true,
    items: [
      { id: "grid", label: "Grid" },
      { id: "list", label: "List" },
    ],
    value: mode,
    onChange: (event) => props.onMode(event.value === "list" ? "list" : "grid"),
  });
  const card = (row: Association) => {
    const title = row.title ?? row.artifactId.slice(0, 8);
    const kind = row.kind ?? "artifact";
    const meta = `${row.action} · ${relativeTime(row.at, now)}`;
    const list = mode === "list";
    const children = [
      ui.icon(artifactIcon(row.kind), { size: list ? 24 : 40 }),
      ui.text(title, { weight: "medium", maxLines: 2, wrap: true, ...(list ? { grow: 1 } : {}) }),
      ui.text(kind, { size: 12, color: "text-weak" }),
      ui.text(meta, { size: 12, color: "text-weak" }),
      props.recent(row)
        ? ui.frame({ w: 6, h: 6, radius: 3, fill: "accent", role: "img", label: "Recent write" })
        : null,
    ];
    return ui.frame(
      {
        key: row.artifactId,
        role: "button",
        label: title,
        onPress: () => props.onOpen(row),
        fill: "surface-1",
        hover: "surface-hover",
        border: "border-weak",
        radius: 8,
        pad: 12,
        gap: 8,
        direction: list ? "row" : "col",
        align: list ? "center" : "start",
        shrink: true,
        ...(list ? {} : { minW: CARD_MIN_WIDTH }),
      },
      children,
    );
  };
  const content = (() => {
    if (error) {
      return ui.frame({ direction: "col", gap: 8, align: "start" }, [
        ui.text(error, { color: "status-danger" }),
        ui.button({ text: "Try again", variant: "neutral", onPress: () => props.onRetry() }),
      ]);
    }
    if (rows.length === 0) return ui.text("No artifacts yet in this session", { color: "text-weak" });
    const cards = rows.map(card);
    if (mode === "list") return ui.frame({ direction: "col", gap: 6 }, cards);
    const available = Math.max(CARD_MIN_WIDTH, props.width - PADDING * 2);
    const cols = Math.max(1, Math.floor((available + GAP) / (CARD_MIN_WIDTH + GAP)));
    return ui.frame({ cols, gap: GAP }, cards);
  })();
  return ui.frame({ direction: "col", gap: GAP, pad: PADDING, grow: 1, scrollY: true, align: "stretch", w: "full" }, [
    layout,
    content,
  ]);
}
