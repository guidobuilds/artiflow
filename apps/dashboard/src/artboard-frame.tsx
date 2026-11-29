import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { createMessageBudget, encodeCommand, parseBridgeMessage } from "@artiflow/domain/html-bridge";
import { encodeInteriorAppearanceCommand, type InteriorAppearance, type InteriorStylePatch } from "@artiflow/domain/interior-appearance";
import { encodeInteriorCommand } from "@artiflow/domain/interior-protocol";
import { encodeInteriorInsertCommand } from "@artiflow/domain/interior-insert";
import type { InteriorTextFormat } from "@artiflow/domain/interior-text";
import type { SceneFrame, TextAlign } from "@artiflow/domain/scene";
import { designLookupOf, type DesignSystem } from "@artiflow/domain/design-system";
import {
  SCENE_MAX_OVERRIDES,
  SCENE_MAX_OVERRIDE_TEXT,
  SCENE_OVERRIDE_FONT_SIZE_MAX,
  SCENE_OVERRIDE_FONT_SIZE_MIN,
  SCENE_OVERRIDE_SPACING_MAX,
  SCENE_VARIANTS,
  isEditableTarget,
  isResolvableLocator,
  isSceneOverrideAlign,
  isSceneOverrideText,
  overridesStatusOf,
  resolvedStyleOf,
  type ConcreteOverrideStyle,
  type SceneOverride,
  type SceneOverrideStyle,
  type SceneOverrideTarget,
  type SceneVariantId,
} from "@artiflow/domain/scene-overrides";

import { sceneViewHref } from "@artiflow/domain/scene-link";

import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";

import {
  overrideColorCommit,
  overrideDraftOf,
  overrideNumberCommit,
  overrideShownStylesOf,
  type NumberField,
} from "./artboard-override-draft.ts";
import { fetchArtboardPick, type ArtboardPick } from "./artboard-source.ts";
import {
  ARTBOARD_PREVIEW_LOADING,
  artboardPreviewKeyOf,
  loadArtboardPreview,
  type ArtboardPreviewState,
} from "./artboard-preview.ts";
import {
  INTERIOR_COMING_SOON,
  interiorBridgeReplyOf,
  interiorDocumentOf,
  interiorPanelTargetOf,
  type InteriorBridgeChannel,
  type InteriorBridgeReply,
  type InteriorQuickAction,
} from "./interior-selection.ts";
import { INTERIOR_APPEARANCE_NO_ELEMENT, interiorAppearancePanelMarkup, interiorAppearanceSectionOf } from "./interior-appearance-panel.ts";

const ALIGN_OPTIONS = ["left", "center", "right"] as const satisfies readonly TextAlign[];

export function ArtboardCard({
  designId,
  frame,
  seq,
  interactive,
  textEditing,
  interiorChannel,
  onInteriorReply,
  onInteractionToggle,
}: {
  designId: string;
  frame: SceneFrame;
  seq: number;
  interactive: boolean;
  textEditing: boolean;
  interiorChannel?: RefObject<InteriorBridgeChannel | null>;
  onInteriorReply?: (reply: InteriorBridgeReply) => void;
  onInteractionToggle: () => void;
}) {
  const key = artboardPreviewKeyOf(designId, frame, seq);
  const [preview, setPreview] = useState<ArtboardPreviewState>(ARTBOARD_PREVIEW_LOADING);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const replyRef = useRef<((reply: InteriorBridgeReply) => void) | undefined>(onInteriorReply);
  useEffect(() => {
    replyRef.current = onInteriorReply;
  }, [onInteriorReply]);
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    void loadArtboardPreview(designId, frame.id).then((next) => {
      if (!cancelled) setPreview(next);
    });
    return () => {
      cancelled = true;
    };
  }, [key, designId, frame.id]);
  const source = preview.status === "ready" ? preview.preview.html : "";
  const session = useMemo(() => ({ html: source, nonce: crypto.randomUUID() }), [source]);
  const srcDoc = useMemo(() => interiorDocumentOf(session.html, session.nonce), [session]);
  useEffect(() => {
    const channel = interiorChannel;
    if (channel === undefined) return;
    if (source === "") {
      channel.current = null;
      return;
    }
    const nonce = session.nonce;
    const post = (command: Parameters<typeof encodeInteriorCommand>[0]) => {
      frameRef.current?.contentWindow?.postMessage(encodeInteriorCommand(command, nonce), "*");
    };
    const onMessage = (event: MessageEvent) => {
      const reply = interiorBridgeReplyOf(event.data, {
        nonce,
        source: event.source,
        frame: frameRef.current?.contentWindow ?? null,
      });
      if (reply === null || reply.kind === "ready") return;
      replyRef.current?.(reply);
    };
    const handler: InteriorBridgeChannel = {
      hitTest: (requestId, point) => {
        post({ type: "artboard:hit-test", requestId, x: point.x, y: point.y });
      },
      snapshot: (requestId) => {
        post({ type: "artboard:snapshot", requestId });
      },
      patch: (requestId, request) => {
        post({
          type: "artboard:patch",
          requestId,
          nodeId: request.nodeId,
          digest: request.digest,
          ops: request.ops,
        });
      },
      patchAppearance: (requestId: string, id: string, style: InteriorStylePatch) => {
        const message = encodeInteriorAppearanceCommand({ type: "artboard:patch", requestId, id, style }, nonce);
        frameRef.current?.contentWindow?.postMessage(message, "*");
      },
      move: (requestId, request) => {
        post({
          type: "artboard:move",
          requestId,
          nodeId: request.nodeId,
          parentId: request.parentId,
          index: request.index,
        });
      },
      editText: (requestId, command) => {
        post(
          command.on
            ? { type: "artboard:edit-text:start", requestId, id: command.id }
            : { type: "artboard:edit-text:stop", requestId },
        );
      },
      format: (requestId, format) => {
        post({ type: "artboard:format", requestId, format });
      },
      insert: (requestId, request) => {
        frameRef.current?.contentWindow?.postMessage(
          encodeInteriorInsertCommand(
            {
              type: "artboard:insert",
              requestId,
              kind: request.kind,
              anchorNodeId: request.anchorNodeId,
              position: request.position,
            },
            nonce,
          ),
          "*",
        );
      },
      focus: () => {
        frameRef.current?.focus();
      },
    };
    channel.current = handler;
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (channel.current === handler) channel.current = null;
    };
  }, [interiorChannel, session, source]);
  if (frame.source === undefined) return null;
  const viewerPath = `/artifact/${encodeURIComponent(designId)}`;
  const live = interactive && preview.status === "ready";
  return (
    <div
      className="canvas-artboard"
      aria-label={`Live artboard ${frame.name}`}
      data-artboard-preview={preview.status}
      data-interactive={live ? "true" : "false"}
      data-text-editing={textEditing ? "true" : "false"}
      onPointerDown={(event) => {
        if (live) event.stopPropagation();
      }}
    >
      {preview.status === "ready" ? (
        <iframe
          ref={frameRef}
          className="canvas-artboard-preview"
          title={`Artboard ${frame.name}`}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          loading="lazy"
          tabIndex={live ? 0 : -1}
          style={{ width: frame.w, height: frame.h }}
          srcDoc={srcDoc}
        />
      ) : (
        <p className="canvas-artboard-status" role="status">
          {preview.status === "loading"
            ? "Rendering this artboard…"
            : "This artboard could not be rendered here; open it with Focus or Play."}
        </p>
      )}
      <div className="canvas-artboard-links" onPointerDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          className="canvas-artboard-link canvas-artboard-interact"
          aria-pressed={live}
          disabled={preview.status !== "ready"}
          title={
            live
              ? "Back to editing: the artboard stops receiving clicks and keys."
              : "Interact: clicks and keys reach the artboard HTML instead of the canvas."
          }
          onClick={onInteractionToggle}
        >
          {live ? "Back to editing" : "Interact"}
        </button>
        <a
          className="canvas-artboard-link"
          href={sceneViewHref(viewerPath, { view: "focus", frameId: frame.id, width: 390, page: null })}
        >
          Focus
        </a>
        <a
          className="canvas-artboard-link"
          href={sceneViewHref(viewerPath, { view: "play", frameId: frame.id, width: 390, page: null })}
        >
          Play
        </a>
      </div>
    </div>
  );
}

type OverrideField = "text" | "size" | "spacing";

const HEX_SIX = /^#[0-9a-f]{6}$/i;

const colorInputValue = (value: string | undefined): string => {
  if (value === undefined) return "#111111";
  if (HEX_SIX.test(value)) return value;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  if (short !== null) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return "#111111";
};

function OverrideRow({
  entry,
  shown,
  disabled,
  onPatch,
  onRemove,
  onEndEdit,
}: {
  entry: SceneOverride;
  shown: ConcreteOverrideStyle;
  disabled: boolean;
  onPatch: (patch: { text?: string; style?: SceneOverrideStyle }) => void;
  onRemove: () => void;
  onEndEdit: () => void;
}) {
  const [draft, setDraft] = useState(() => overrideDraftOf(entry, shown));
  const [error, setError] = useState<{ field: OverrideField; message: string } | null>(null);
  useEffect(() => {
    setDraft((current) => ({ ...current, text: entry.text ?? "" }));
  }, [entry.text]);
  useEffect(() => {
    setDraft((current) => ({ ...current, fontSize: String(shown.fontSize ?? 16) }));
  }, [shown.fontSize]);
  useEffect(() => {
    setDraft((current) => ({ ...current, spacing: String(shown.spacing ?? 0) }));
  }, [shown.spacing]);
  const fail = (field: OverrideField, message: string) => {
    setError({ field, message });
  };
  const commitText = () => {
    const stored = entry.text ?? "";
    if (draft.text === stored) {
      setError(null);
      onEndEdit();
      return;
    }
    if (draft.text.trim() === "") {
      if (stored !== "") fail("text", "Text cannot be empty. Remove this edit to drop the text change.");
      else setError(null);
      onEndEdit();
      return;
    }
    if (!isSceneOverrideText(draft.text)) {
      fail("text", `Text must be at most ${SCENE_MAX_OVERRIDE_TEXT} characters.`);
      onEndEdit();
      return;
    }
    setError(null);
    onPatch({ text: draft.text });
    onEndEdit();
  };
  const commitNumber = (field: NumberField) => {
    const commit = overrideNumberCommit(shown, field, field === "size" ? draft.fontSize : draft.spacing);
    if (commit.status === "invalid") {
      fail(field, commit.message);
      return;
    }
    setError(null);
    if (commit.status === "patch") onPatch({ style: commit.style });
  };
  const preview = {
    color: shown.color ?? "#111111",
    fontSize: `${shown.fontSize ?? 16}px`,
    textAlign: shown.align ?? "left",
    letterSpacing: `${shown.spacing ?? 0}px`,
  } as const;
  return (
    <div className="canvas-override" role="group" aria-label={`Element ${entry.key}`}>
      <p className="canvas-override-key">
        <code>{entry.selector === "" ? `text “${entry.textHint}”` : entry.selector}</code>
      </p>
      <p className="canvas-override-preview" style={preview} aria-label="Preview of this element">
        {draft.text === "" ? "(no text change)" : draft.text}
      </p>
      <label className="canvas-field">
        <span>Text</span>
        <textarea
          aria-label="Element text"
          aria-invalid={error?.field === "text"}
          rows={2}
          maxLength={SCENE_MAX_OVERRIDE_TEXT}
          disabled={disabled}
          value={draft.text}
          onChange={(event) => setDraft((current) => ({ ...current, text: event.target.value }))}
          onBlur={commitText}
        />
      </label>
      {error?.field === "text" ? (
        <p className="canvas-field-error" role="alert">
          {error.message}
        </p>
      ) : null}
      <label className="canvas-field">
        <span>Colour</span>
        <input
          type="color"
          aria-label="Element colour"
          disabled={disabled}
          value={colorInputValue(shown.color)}
          onChange={(event) => {
            const patch = overrideColorCommit(shown, event.target.value);
            if (patch === null) return;
            setError(null);
            onPatch({ style: patch });
          }}
        />
      </label>
      <label className="canvas-field">
        <span>Size</span>
        <input
          type="number"
          aria-label="Element font size"
          aria-invalid={error?.field === "size"}
          min={SCENE_OVERRIDE_FONT_SIZE_MIN}
          max={SCENE_OVERRIDE_FONT_SIZE_MAX}
          disabled={disabled}
          value={draft.fontSize}
          onChange={(event) => setDraft((current) => ({ ...current, fontSize: event.target.value }))}
          onBlur={() => commitNumber("size")}
        />
      </label>
      {error?.field === "size" ? (
        <p className="canvas-field-error" role="alert">
          {error.message}
        </p>
      ) : null}
      <label className="canvas-field">
        <span>Alignment</span>
        <select
          aria-label="Element alignment"
          disabled={disabled}
          value={shown.align ?? "left"}
          onChange={(event) => {
            const align = event.target.value as TextAlign;
            if (!isSceneOverrideAlign(align)) return;
            onPatch({ style: { align } });
          }}
        >
          {ALIGN_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label className="canvas-field">
        <span>Spacing</span>
        <input
          type="number"
          aria-label="Element spacing"
          aria-invalid={error?.field === "spacing"}
          min={0}
          max={SCENE_OVERRIDE_SPACING_MAX}
          disabled={disabled}
          value={draft.spacing}
          onChange={(event) => setDraft((current) => ({ ...current, spacing: event.target.value }))}
          onBlur={() => commitNumber("spacing")}
        />
      </label>
      {error?.field === "spacing" ? (
        <p className="canvas-field-error" role="alert">
          {error.message}
        </p>
      ) : null}
      <Button variant="danger-ghost" size="sm" disabled={disabled} onClick={onRemove}>
        <Icon name="trash" className="size-3.5" />
        Remove this edit
      </Button>
    </div>
  );
}

type PickState = { status: "loading" } | { status: "error" } | { status: "ready"; pick: ArtboardPick };

function ArtboardPickDialog({
  designId,
  frameId,
  onPick,
  onClose,
}: {
  designId: string;
  frameId: string;
  onPick: (target: SceneOverrideTarget) => void;
  onClose: () => void;
}) {
  const [state, setState] = useState<PickState>({ status: "loading" });
  const [warning, setWarning] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchArtboardPick(designId, frameId).then((pick) => {
      if (cancelled) return;
      setState(pick === null ? { status: "error" } : { status: "ready", pick });
    });
    return () => {
      cancelled = true;
    };
  }, [designId, frameId]);
  useEffect(() => {
    if (state.status !== "ready") return;
    const nonce = state.pick.nonce;
    const budget = createMessageBudget();
    const selectMode = () => {
      frameRef.current?.contentWindow?.postMessage(encodeCommand({ type: "mode", on: true }, nonce), "*");
    };
    const onMessage = (event: MessageEvent) => {
      const parsed = parseBridgeMessage(event.data, {
        nonce,
        source: event.source,
        frame: frameRef.current?.contentWindow ?? undefined,
        budget,
      });
      if (!parsed.ok) return;
      if (parsed.message.type === "ready") {
        selectMode();
        return;
      }
      if (parsed.message.type !== "select") return;
      const target = { selector: parsed.message.selector, textHint: parsed.message.textHint };
      if (!isResolvableLocator(target)) {
        setWarning(
          "That element cannot be identified reliably. Pick it again, or choose one with an id or a data attribute.",
        );
        return;
      }
      onPick(target);
      onClose();
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [state, onPick, onClose]);
  const enter = () => {
    if (state.status !== "ready") return;
    frameRef.current?.contentWindow?.postMessage(encodeCommand({ type: "mode", on: true }, state.pick.nonce), "*");
  };
  return (
    <div
      className="canvas-pick-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Pick an element on the artboard"
      onKeyDown={(event) => {
        if (event.code === "Escape") onClose();
      }}
    >
      <div className="canvas-pick-dialog">
        <div className="canvas-pick-head">
          <h2 className="caps">Pick an element</h2>
          <p className="canvas-pick-hint" role="status">
            {state.status === "loading" ? "Opening the artboard…" : ""}
            {state.status === "error" ? "The artboard could not be opened to pick from." : ""}
            {state.status === "ready"
              ? "Click an element inside the artboard. Its text, colour, size, alignment and spacing become editable here."
              : ""}
          </p>
          <Button size="sm" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
        {warning === null ? null : (
          <p className="canvas-field-error" role="alert">
            {warning}
          </p>
        )}
        {state.status === "ready" ? (
          <iframe
            ref={frameRef}
            className="canvas-pick-frame"
            title="Artboard, pick an element"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={state.pick.html}
            onLoad={enter}
          />
        ) : null}
      </div>
    </div>
  );
}

export function ArtboardOverrideEditor({
  designId,
  frame,
  system,
  disabled,
  interiorAction,
  interiorNode,
  interiorAppearance,
  onInteriorAppearance,
  onAdd,
  onPatch,
  onRemove,
  onVariant,
  onEndEdit,
  children,
}: {
  designId: string;
  frame: SceneFrame;
  system: DesignSystem | undefined;
  disabled: boolean;
  interiorAction?: InteriorQuickAction | null;
  interiorNode?: { readonly id: string; readonly tag: string } | null;
  interiorAppearance?: InteriorAppearance | null;
  onInteriorAppearance?: (next: InteriorAppearance) => void;
  onAdd: (target: SceneOverrideTarget) => void;
  onPatch: (key: string, patch: { text?: string; style?: SceneOverrideStyle }) => void;
  onRemove: (key: string) => void;
  onVariant: (variant: SceneVariantId | null) => void;
  onEndEdit: () => void;
  children?: ReactNode;
}) {
  const [selector, setSelector] = useState("");
  const [hint, setHint] = useState("");
  const [picking, setPicking] = useState(false);
  const interiorPanel = useRef<HTMLDivElement | null>(null);
  const interiorTarget = interiorPanelTargetOf(interiorAction ?? null);
  const interiorSection = interiorAppearanceSectionOf(interiorTarget?.action ?? null);
  useEffect(() => {
    if (interiorAction === undefined || interiorAction === null) return;
    const node = interiorPanel.current;
    if (node === null) return;
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
    node.focus({ preventScroll: true });
  }, [interiorAction]);
  if (frame.source === undefined) return null;
  const status = overridesStatusOf(frame);
  const entries = frame.overrides?.entries ?? [];
  const variant = frame.overrides?.variant;
  const lookup = designLookupOf(system);
  const shownStyles = overrideShownStylesOf(frame, lookup);
  const shownStyleOf = (entry: SceneOverride): ConcreteOverrideStyle =>
    shownStyles.get(entry.key) ?? resolvedStyleOf(entry, variant, lookup);
  const target = { selector, textHint: hint };
  const filled = isEditableTarget(target);
  const resolvable = filled && isResolvableLocator(target);
  const canAdd = !disabled && resolvable && entries.length < SCENE_MAX_OVERRIDES;
  const add = (picked: SceneOverrideTarget) => {
    onAdd(picked);
    setSelector("");
    setHint("");
  };
  return (
    <aside
      aria-label="Artboard edits"
      className="canvas-inspector"
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        onEndEdit();
      }}
    >
      <h2 className="caps mb-3">Artboard edits</h2>
      {interiorTarget === null ? null : (
        <div
          key={interiorTarget.action}
          ref={interiorPanel}
          className="canvas-interior-panel"
          data-interior-section={interiorTarget.section}
          data-interior-action={interiorTarget.action}
          role="group"
          tabIndex={-1}
          aria-label={`${interiorTarget.label} for the selected element`}
        >
          <p className="canvas-interior-panel-title">{interiorTarget.label}</p>
          {interiorSection === null ? (
            interiorTarget.comingSoon ? (
              <p className="canvas-interior-coming">{INTERIOR_COMING_SOON}</p>
            ) : (
              <p className="canvas-interior-panel-note">
                Artboard properties: {frame.name} · {frame.w} × {frame.h}. The fields above apply to the whole artboard.
              </p>
            )
          ) : interiorAppearance === null ||
            interiorAppearance === undefined ||
            interiorNode === null ||
            interiorNode === undefined ||
            onInteriorAppearance === undefined ? (
            <p className="canvas-interior-panel-note">{INTERIOR_APPEARANCE_NO_ELEMENT}</p>
          ) : (
            interiorAppearancePanelMarkup({
              appearance: interiorAppearance,
              node: interiorNode,
              focus: interiorSection,
              disabled,
              onChange: onInteriorAppearance,
            })
          )}
        </div>
      )}
      {status === "stale" ? (
        <p className="canvas-override-stale" role="status">
          The source moved to a newer revision. These edits are kept but not applied; editing an element you already
          edited rebinds them to the revision on screen.
        </p>
      ) : null}
      {frame.locked === true ? (
        <p className="canvas-override-locked" role="status">
          This proposal is locked: it cannot move or be removed, but its text and style can still be edited.
        </p>
      ) : null}
      <label className="canvas-field">
        <span>Variant</span>
        <select
          aria-label="Variant"
          disabled={disabled || entries.length === 0}
          value={variant ?? ""}
          onChange={(event) => onVariant(event.target.value === "" ? null : (event.target.value as SceneVariantId))}
        >
          <option value="">No variant</option>
          {SCENE_VARIANTS.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      <p className="canvas-override-note">
        {entries.length === 0
          ? "A variant restyles the elements you edit here, so it stays unavailable until this proposal has at least one element edit."
          : "A variant restyles the elements you edited above; the values you set yourself win."}
      </p>
      {entries.map((entry) => (
        <OverrideRow
          key={entry.key}
          entry={entry}
          shown={shownStyleOf(entry)}
          disabled={disabled}
          onPatch={(patch) => onPatch(entry.key, patch)}
          onRemove={() => onRemove(entry.key)}
          onEndEdit={onEndEdit}
        />
      ))}
      <div className="canvas-override-add" role="group" aria-label="Add an element to edit">
        <Button size="sm" disabled={disabled || entries.length >= SCENE_MAX_OVERRIDES} onClick={() => setPicking(true)}>
          Pick an element on the artboard
        </Button>
        <label className="canvas-field">
          <span>or type its id</span>
          <input
            type="text"
            aria-label="Element selector"
            aria-invalid={filled && !resolvable}
            placeholder="#hero"
            disabled={disabled}
            value={selector}
            onChange={(event) => setSelector(event.target.value)}
          />
        </label>
        <label className="canvas-field">
          <span>or its text</span>
          <input
            type="text"
            aria-label="Element text hint"
            aria-invalid={filled && !resolvable}
            placeholder="Share this version"
            disabled={disabled}
            value={hint}
            onChange={(event) => setHint(event.target.value)}
          />
        </label>
        {filled && !resolvable ? (
          <p className="canvas-field-error" role="alert">
            Use an id (#hero), one attribute selector ([data-block=&quot;hero&quot;]) or the element&apos;s text. Other
            selectors are not editable, because the artboard cannot resolve them.
          </p>
        ) : null}
        <Button size="sm" disabled={!canAdd} onClick={() => add(target)}>
          Add element
        </Button>
      </div>
      <p className="canvas-override-note">
        Text, colour, size, alignment and spacing are editable here. Any other property is not editable, and an element
        the artboard no longer has stays stored without guessing which element it meant. A value that comes from a
        design-system token or component shows what applies there; confirming it unchanged keeps the shared definition,
        so changing the token or the component still reaches this element.
      </p>
      {picking ? (
        <ArtboardPickDialog designId={designId} frameId={frame.id} onPick={add} onClose={() => setPicking(false)} />
      ) : null}
      {children}
    </aside>
  );
}
