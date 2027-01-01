import type { Association } from "@artiflow/plugin-core/association-list";
import { relativeTime, viewerUrl, type GuiConfig } from "../gui-core.ts";
import { bannerFor, type Banner, type BannerAction } from "../gui-banner.ts";
import type { ConsentStatus } from "../gui-auth.ts";
import { artifactIcon } from "../gui-tab-model.ts";
import type { ViewerEmbedSnapshot } from "./viewer-embed.ts";

export type ArtifactUi = Pick<UiLibrary, "icon" | "text" | "frame" | "button" | "iconButton" | "embed">;

export interface ArtifactEmbedProps {
  snapshot: ViewerEmbedSnapshot;
  consent: ConsentStatus;
  consentError: string;
  onReload: () => void;
  onSignIn: () => void;
  onCancel: () => void;
}

export interface ArtifactViewProps {
  ui: ArtifactUi;
  artifactId: string;
  entry: Association | undefined;
  config: GuiConfig;
  now: number;
  onOpen: (url: string) => void;
  onReload: () => void;
  embed?: ArtifactEmbedProps;
}

type BannerActions = Record<BannerAction, () => void>;

function renderBanner(ui: ArtifactUi, banner: Banner, actions: BannerActions): UiNode {
  const buttons = banner.buttons.map((button) =>
    ui.button({
      text: button.label,
      variant: button.primary ? "primary" : "neutral",
      onPress: () => actions[button.action](),
    }),
  );
  return ui.frame({ direction: "col", gap: 12, pad: 16, grow: 1, align: "start", role: banner.role }, [
    ui.text(banner.text, { color: banner.role === "alert" ? "status-danger" : "text-base" }),
    ui.frame({ direction: "row", gap: 8, align: "center" }, buttons),
  ]);
}

export function renderArtifactView(props: ArtifactViewProps): UiNode {
  const { ui, entry, config } = props;
  const title = entry?.title ?? props.artifactId.slice(0, 8);
  const kind = entry?.kind ?? "artifact";
  const openBrowser = () => {
    if (config.base) props.onOpen(viewerUrl(config.base, props.artifactId));
  };
  if (props.embed) {
    const embed = props.embed;
    const snapshot = embed.snapshot;
    const header: UiNode[] = [ui.text(title, { size: 13, weight: "semibold", grow: 1, truncate: true })];
    if (entry) {
      header.push(ui.text(`${entry.action} · ${relativeTime(entry.at, props.now)}`, { size: 12, color: "text-weak" }));
    }
    header.push(
      ui.iconButton({ icon: "refresh", label: "Reload", onPress: () => embed.onReload() }),
      ui.iconButton({ icon: "arrow-up-right", label: "Open in browser", onPress: () => openBrowser() }),
    );
    const children: UiNode[] = [
      ui.frame({ direction: "row", align: "center", gap: 8, px: 12, py: 8, w: "full", border: "border-weak" }, header),
    ];
    const blocked =
      snapshot.phase === "login" ||
      snapshot.phase === "missing" ||
      snapshot.phase === "denied" ||
      snapshot.phase === "error";
    if (blocked) {
      const banner = bannerFor({
        consent: embed.consent,
        consentError: embed.consentError,
        phase: snapshot.phase,
        message: snapshot.message,
      });
      if (banner) {
        children.push(
          renderBanner(ui, banner, {
            "sign-in": embed.onSignIn,
            reload: embed.onReload,
            cancel: embed.onCancel,
            open: openBrowser,
          }),
        );
      }
    } else {
      const loading = snapshot.phase === "opening" || snapshot.phase === "loading";
      if (loading) {
        children.push(ui.text("Loading artifact…", { role: "status", size: 12, color: "text-weak", px: 12, py: 6 }));
      }
      if (snapshot.embed !== undefined && (loading || snapshot.phase === "ready")) {
        children.push(ui.embed({ key: "viewer", embed: snapshot.embed, grow: 1, w: "full", label: title }));
      } else {
        children.push(ui.frame({ grow: 1, w: "full" }, []));
      }
    }
    return ui.frame({ direction: "col", gap: 0, grow: 1, w: "full", align: "stretch" }, children);
  }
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
