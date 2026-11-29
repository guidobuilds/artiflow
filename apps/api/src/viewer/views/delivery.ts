import { designLookupOf } from "@artiflow/domain/design-system";
import { deliverySummary, deliverySummaryText, includedDeliveryFrames } from "@artiflow/domain/scene-delivery";
import {
  artboardViewportWidth,
  type ArtboardViewportWidth,
  type DeliveryStatus,
  type Scene,
  type SceneV2,
} from "@artiflow/domain/scene";
import { appliedArtboardOverridesOf, appliedOverridesOf } from "@artiflow/domain/scene-overrides";

import { withDocumentPolicy } from "../artifact.ts";
import { escapeAttribute } from "../chrome/theme.ts";
import { designSystemStyleTag, overridesBridgeScript } from "../overrides-bridge-script.ts";
import { artboardIdentityOf, htmlDigestOf, renderSceneOf, type SceneRenderFrame } from "../render-scene.ts";
import type { SceneArtboardContent, SceneArtboards } from "./scene.ts";

export const DELIVERY_MANIFEST_FORMAT = "artiflow.delivery/1";

const DELIVERY_ARTBOARD_VIEWPORT: ArtboardViewportWidth = 1280;

export const DELIVERY_DOCUMENT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src data:; base-uri 'none'; form-action 'none'";

export type DeliveryManifestSource = {
  readonly artifactId: string;
  readonly revisionId: string;
  readonly sha256: string | null;
};

export type DeliveryManifestFrame = {
  readonly frameId: string;
  readonly name: string;
  readonly status: DeliveryStatus;
  readonly source: DeliveryManifestSource | null;
  readonly htmlSha256: string | null;
};

export type DeliveryManifest = {
  readonly format: typeof DELIVERY_MANIFEST_FORMAT;
  readonly artifactId: string;
  readonly title: string;
  readonly revisionId: string;
  readonly revisionNumber: number | null;
  readonly seq: number;
  readonly startFrameId: string | null;
  readonly notes: string | null;
  readonly summary: string;
  readonly frames: readonly DeliveryManifestFrame[];
};

export type DeliveryIncludedFrame = {
  readonly frame: SceneRenderFrame;
  readonly status: DeliveryStatus;
  readonly content: Extract<SceneArtboardContent, { kind: "ready" }> | null;
  readonly sha256: string | null;
  readonly htmlSha256: string | null;
};

export type DeliveryDocumentInput = {
  readonly artifactId: string;
  readonly title: string;
  readonly scene: Scene | SceneV2;
  readonly revisionId: string;
  readonly revisionNumber: number | null;
  readonly seq: number;
  readonly artboards: SceneArtboards;
  readonly digests: Readonly<Record<string, string>>;
};

const ASSET_FREE_CSS = `:root{color-scheme:light dark;--ink:#16181d;--muted:#5c6270;--line:#d8dbe2;--paper:#f6f7f9;--card:#ffffff;--approved:#18794e;--exploratory:#9a5b00}
*{box-sizing:border-box}
body{margin:0;padding:40px 32px 56px;background:var(--paper);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.delivery{max-width:1100px;margin:0 auto;display:grid;gap:28px}
.delivery-kicker{margin:0;font:600 11px/1 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
h1{margin:6px 0 0;font-size:30px;line-height:1.15}
.delivery-meta{margin:10px 0 0;display:flex;flex-wrap:wrap;gap:8px 18px;font-size:13px;color:var(--muted)}
.delivery-meta code{font:500 12px/1 ui-monospace,SFMono-Regular,Consolas,monospace}
.delivery-counts{display:flex;flex-wrap:wrap;gap:10px;margin:0}
.chip{display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border:1px solid var(--line);border-radius:999px;background:var(--card);font:600 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif}
.chip-approved{color:var(--approved);border-color:#b7dfc8}
.chip-exploratory{color:var(--exploratory);border-color:#e8cf9c}
.delivery-notes{margin:0;padding:16px 18px;border:1px solid var(--line);border-radius:12px;background:var(--card);white-space:pre-wrap}
.delivery-notes h2{margin:0 0 6px;font-size:13px;text-transform:uppercase;letter-spacing:.1em;color:var(--muted)}
.delivery-frames{display:grid;gap:24px}
.delivery-frame{margin:0;padding:16px;border:1px solid var(--line);border-radius:14px;background:var(--card)}
.delivery-frame-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:12px}
.delivery-frame-head h2{margin:0;font-size:17px}
.delivery-start{padding:3px 8px;border-radius:6px;background:#eef2ff;color:#2b3f8f;font:600 11px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;text-transform:uppercase;letter-spacing:.08em}
.delivery-artboard{overflow:auto;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.delivery-artboard iframe{display:block;border:0;background:var(--card)}
.delivery-summary{margin:0;padding:16px 18px;border:1px solid var(--line);border-radius:12px;background:var(--card);overflow:auto}
.delivery-summary pre{margin:0;font:500 12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap}
.delivery-empty{margin:0;color:var(--muted)}
@media (prefers-color-scheme:dark){:root{--ink:#e8eaee;--muted:#a3a9b6;--line:#333a46;--paper:#14171c;--card:#1b1f26;--approved:#7bd6a4;--exploratory:#f0c274}.delivery-start{background:#232a3d;color:#c3cdf4}}`;

const statusLabel = (status: DeliveryStatus): string => (status === "approved" ? "Approved" : "Exploratory");

type ReadyArtboard = Extract<SceneArtboardContent, { kind: "ready" }>;

const readyContentOf = (frame: SceneRenderFrame, artboards: SceneArtboards): ReadyArtboard | null => {
  const inline = frame.artboard;
  if (inline !== undefined)
    return inline.html === "" ? null : { kind: "ready", html: inline.html, revisionNumber: null, origin: null };
  const content = artboards[frame.id];
  return content !== undefined && content.kind === "ready" ? content : null;
};

const includedFramesOf = (input: DeliveryDocumentInput): DeliveryIncludedFrame[] => {
  const frames = renderSceneOf(input.scene).frames;
  return includedDeliveryFrames({ frames }).flatMap((marked) => {
    const status = marked.delivery;
    if (status === undefined) return [];
    const frame: SceneRenderFrame = frames.find((entry) => entry.id === marked.id) ?? (marked as SceneRenderFrame);
    const inline = frame.artboard;
    return [
      {
        frame,
        status,
        content: readyContentOf(frame, input.artboards),
        sha256: inline === undefined ? (input.digests[frame.id] ?? null) : null,
        htmlSha256: inline === undefined ? null : inline.digest,
      },
    ];
  });
};

export type DeliveryRefusal = {
  readonly ok: false;
  readonly reason: "frame_without_html";
  readonly frameId: string;
};

export const deliveryRefusalOf = (input: DeliveryDocumentInput): DeliveryRefusal | null => {
  for (const entry of includedFramesOf(input)) {
    if (entry.content === null) return { ok: false, reason: "frame_without_html", frameId: entry.frame.id };
  }
  return null;
};

const deliveredSceneOf = (input: DeliveryDocumentInput): Scene =>
  ({
    ...renderSceneOf(input.scene),
    frames: includedFramesOf(input).map((entry) => entry.frame),
  }) as Scene;

export function deliveryManifestOf(input: DeliveryDocumentInput): DeliveryManifest {
  const summary = deliverySummary(deliveredSceneOf(input));
  return {
    format: DELIVERY_MANIFEST_FORMAT,
    artifactId: input.artifactId,
    title: input.title,
    revisionId: input.revisionId,
    revisionNumber: input.revisionNumber,
    seq: input.seq,
    startFrameId: summary.startFrameId,
    notes: summary.notes,
    summary: deliverySummaryText(summary),
    frames: includedFramesOf(input).map((entry) => ({
      frameId: entry.frame.id,
      name: entry.frame.name,
      status: entry.status,
      source:
        entry.frame.source === undefined
          ? null
          : {
              artifactId: entry.frame.source.artifactId,
              revisionId: entry.frame.source.revisionId,
              sha256: entry.sha256,
            },
      htmlSha256: entry.htmlSha256,
    })),
  };
}

const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

const sealedArtboard = (entry: DeliveryIncludedFrame, scene: Scene | SceneV2): string => {
  if (entry.content === null) return "";
  const render = renderSceneOf(scene);
  const inline = entry.frame.artboard;
  const lookup = designLookupOf(render.system);
  const overrides =
    inline === undefined
      ? appliedOverridesOf(entry.frame, lookup)
      : inline.overrides === undefined
        ? []
        : appliedArtboardOverridesOf({ html: inline.html, overrides: inline.overrides }, htmlDigestOf, lookup);
  const bridge = overrides.length === 0 ? "" : overridesBridgeScript({ overrides });
  const sealed = `${withDocumentPolicy(entry.content.html)}${designSystemStyleTag(render.system)}${bridge}`;
  const bytes = Buffer.from(sealed, "utf8").toString("base64");
  const identity = artboardIdentityOf(entry.frame);
  const width =
    identity === null ? entry.frame.w : artboardViewportWidth(identity, DELIVERY_ARTBOARD_VIEWPORT, entry.frame.w);
  return `<div class="delivery-artboard" style="width:${entry.frame.w}px;height:${entry.frame.h}px"><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="${escapeAttribute(entry.frame.name)}" width="${width}" height="${entry.frame.h}" style="width:${width}px;height:${entry.frame.h}px" src="data:text/html;base64,${bytes}"></iframe></div>`;
};

export function renderDeliveryDocument(input: DeliveryDocumentInput): string {
  const included = includedFramesOf(input);
  const manifest = deliveryManifestOf(input);
  const summary = deliverySummary(deliveredSceneOf(input));
  const start = included.find((entry) => entry.frame.id === manifest.startFrameId);
  const revisionText = input.revisionNumber === null ? "Revision unknown" : `Revision v${input.revisionNumber}`;
  const counts = [
    `<span class="chip chip-approved">Approved ${summary.tally.approved}</span>`,
    `<span class="chip chip-exploratory">Exploratory ${summary.tally.exploratory}</span>`,
  ].join("");
  const requestedStart = renderSceneOf(input.scene).delivery?.startFrameId ?? null;
  const startLine =
    start !== undefined
      ? `<span>Start: <strong>${escapeAttribute(start.frame.name)}</strong></span>`
      : requestedStart === null
        ? `<span>Start: none.</span>`
        : `<span>Start: no start.</span>`;
  const notes =
    summary.notes === null || summary.notes === ""
      ? ""
      : `<section class="delivery-notes"><h2>Handoff notes</h2><div>${escapeAttribute(summary.notes)}</div></section>`;
  const frames =
    included.length === 0
      ? `<p class="delivery-empty">This delivery carries no marked frame yet.</p>`
      : included
          .map((entry) => {
            const isStart = entry.frame.id === manifest.startFrameId;
            return [
              `<article class="delivery-frame" id="frame-${escapeAttribute(entry.frame.id)}">`,
              `<div class="delivery-frame-head"><h2>${escapeAttribute(entry.frame.name)}</h2>`,
              `<span class="chip chip-${entry.status}">${statusLabel(entry.status)}</span>`,
              isStart ? `<span class="delivery-start">Starts here</span>` : "",
              `</div>`,
              sealedArtboard(entry, input.scene),
              `</article>`,
            ].join("");
          })
          .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeAttribute(input.title)} — delivery</title>
<meta http-equiv="content-security-policy" content="${escapeAttribute(DELIVERY_DOCUMENT_CSP)}">
<style>${ASSET_FREE_CSS}</style>
</head>
<body>
<div class="delivery">
<header>
<p class="delivery-kicker">Delivery · ${escapeAttribute(input.artifactId)}</p>
<h1>${escapeAttribute(input.title)}</h1>
<p class="delivery-meta">${startLine}<span>${revisionText} <code>${escapeAttribute(input.revisionId)}</code></span><span>Draft seq ${input.seq}</span></p>
<p class="delivery-counts">${counts}</p>
</header>
${notes}
<main class="delivery-frames">${frames}</main>
<section class="delivery-summary"><pre>${escapeAttribute(deliverySummaryText(summary))}</pre></section>
</div>
<script type="application/json" id="artiflow-delivery-manifest">${scriptJson(manifest)}</script>
</body>
</html>
`;
}
