import { useEffect, useId, useRef, useState } from "react";

import { Icon } from "@/components/ui/icon.tsx";

import {
  DOC_IMAGE_MAX_WIDTH,
  DOC_IMAGE_MIN_WIDTH,
  DOC_IMAGE_TYPES,
  clampImageWidth,
  safeImageLink,
  safeImageSourceUrl,
} from "./doc-image-actions.ts";
import { docAssetUrl, importDocImageUrl, listDocAssets, uploadDocImage, type DocAssetInfo } from "./doc-image-api.ts";

export type DocImageDetails = {
  alt: string;
  caption: string | null;
  link: string | null;
};

export type DocImageDialogInitial = {
  alt?: string;
  caption?: string | null;
  link?: string | null;
};

export type DocImageDialogProps = {
  artifactId: string;
  mode: "insert" | "replace";
  initial?: DocImageDialogInitial;
  onCancel: () => void;
  onInsert?: (input: { asset: DocAssetInfo } & DocImageDetails) => string | null;
  onReplace?: (input: { asset: DocAssetInfo } & DocImageDetails) => string | null;
};

type SourceKind = "file" | "url" | "asset";

const sourceLabel = (kind: SourceKind): string =>
  kind === "file" ? "Upload file" : kind === "url" ? "From URL" : "Authorized asset";

export function DocImageDialog({ artifactId, mode, initial, onCancel, onInsert, onReplace }: DocImageDialogProps) {
  const idPrefix = useId();
  const [source, setSource] = useState<SourceKind>("file");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [assets, setAssets] = useState<DocAssetInfo[]>([]);
  const [assetsLoaded, setAssetsLoaded] = useState(false);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsError, setAssetsError] = useState("");
  const [selectedAsset, setSelectedAsset] = useState("");
  const [alt, setAlt] = useState(initial?.alt ?? "");
  const [caption, setCaption] = useState(initial?.caption ?? "");
  const [link, setLink] = useState(initial?.link ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  const cancelRef = useRef(onCancel);
  const closingRef = useRef(false);
  busyRef.current = busy;
  cancelRef.current = onCancel;
  const closeDialog = (): void => {
    closingRef.current = true;
    onCancel();
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const focusable = (): HTMLElement[] =>
      Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
    const first = focusable()[0] ?? dialog;
    first.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) {
          closingRef.current = true;
          cancelRef.current();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const controls = focusable();
      if (controls.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const index = controls.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey
        ? index <= 0
          ? controls[controls.length - 1]
          : controls[index - 1]
        : index === -1 || index >= controls.length - 1
          ? controls[0]
          : controls[index + 1];
      if (next === undefined) return;
      event.preventDefault();
      next.focus();
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (closingRef.current) return;
      if (event.target instanceof Node && !dialog.contains(event.target)) {
        (focusable()[0] ?? dialog).focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);

  const loadAssets = (): void => {
    if (assetsLoaded || assetsLoading) return;
    setAssetsLoading(true);
    void listDocAssets(artifactId).then((result) => {
      setAssetsLoading(false);
      setAssetsLoaded(true);
      if (result.ok) {
        setAssets(result.assets);
        setAssetsError("");
      } else {
        setAssetsError(result.error);
      }
    });
  };

  const title = mode === "insert" ? "Insert image" : "Replace image";

  const submit = async (): Promise<void> => {
    if (busy) return;
    setError("");
    let asset: DocAssetInfo | null = null;
    if (source === "file") {
      if (file === null) {
        setError("Choose a raster image file.");
        return;
      }
      setBusy(true);
      const uploaded = await uploadDocImage(artifactId, file);
      setBusy(false);
      if (!uploaded.ok) {
        setError("That image could not be used. Try PNG, JPEG, WebP or GIF.");
        return;
      }
      asset = uploaded.asset;
    } else if (source === "url") {
      const safe = safeImageSourceUrl(url);
      if (safe === null) {
        setError("Use an http(s) URL or a raster data image.");
        return;
      }
      setBusy(true);
      const imported = await importDocImageUrl(artifactId, safe);
      setBusy(false);
      if (!imported.ok) {
        setError("That image could not be used. Try PNG, JPEG, WebP or GIF.");
        return;
      }
      asset = imported.asset;
    } else {
      asset = assets.find((entry) => entry.sha256 === selectedAsset) ?? null;
      if (asset === null) {
        setError("Select an authorized asset.");
        return;
      }
    }
    let normalizedLink: string | null = null;
    if (link.trim() !== "") {
      normalizedLink = safeImageLink(link);
      if (normalizedLink === null) {
        setError("Use a relative, http, https or mailto image link.");
        return;
      }
    }
    const details: DocImageDetails = {
      alt: alt.trim(),
      caption: caption.trim() === "" ? null : caption.trim(),
      link: normalizedLink,
    };
    const failure =
      mode === "insert"
        ? (onInsert?.({ asset, ...details }) ?? "insert_unavailable")
        : (onReplace?.({ asset, ...details }) ?? "replace_unavailable");
    if (failure !== null) setError("The image could not be saved.");
  };

  return (
    <div className="doc-image-dialog-backdrop">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="doc-image-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) onCancel();
          }
        }}
      >
        <p className="doc-image-dialog-title">{title}</p>
        <div role="group" aria-label="Image source" className="doc-image-source-group">
          {(["file", "url", "asset"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={`doc-secondary-button ${source === kind ? "is-active" : ""}`}
              aria-pressed={source === kind}
              onClick={() => {
                setSource(kind);
                setError("");
                if (kind === "asset") loadAssets();
              }}
            >
              {sourceLabel(kind)}
            </button>
          ))}
        </div>
        {source === "file" ? (
          <label className="doc-image-dialog-field" htmlFor={`${idPrefix}-file`}>
            <span>Image file</span>
            <input
              id={`${idPrefix}-file`}
              aria-label="Image file"
              type="file"
              accept={DOC_IMAGE_TYPES.join(",")}
              onChange={(event) => {
                const chosen = event.target.files?.[0] ?? null;
                setFile(chosen);
                if (chosen !== null && alt.trim() === "") setAlt(chosen.name.replace(/\.[^.]+$/, ""));
                setError("");
              }}
            />
          </label>
        ) : null}
        {source === "url" ? (
          <label className="doc-image-dialog-field" htmlFor={`${idPrefix}-url`}>
            <span>Image URL</span>
            <input
              id={`${idPrefix}-url`}
              aria-label="Image URL"
              type="url"
              value={url}
              placeholder="https://example.com/image.png"
              autoFocus
              onChange={(event) => {
                setUrl(event.target.value);
                setError("");
              }}
            />
          </label>
        ) : null}
        {source === "asset" ? (
          <label className="doc-image-dialog-field" htmlFor={`${idPrefix}-asset`}>
            <span>Authorized asset</span>
            <select
              id={`${idPrefix}-asset`}
              aria-label="Authorized asset"
              value={selectedAsset}
              onChange={(event) => {
                setSelectedAsset(event.target.value);
                setError("");
              }}
            >
              <option value="">Select an image asset</option>
              {assets.map((asset) => (
                <option key={asset.sha256} value={asset.sha256}>
                  Image {asset.sha256.slice(0, 8)} · {asset.contentType} · {asset.sizeBytes} bytes
                </option>
              ))}
            </select>
            {assetsLoading ? (
              <span role="status" className="doc-image-dialog-status">
                Loading authorized assets…
              </span>
            ) : null}
            {!assetsLoading && assetsError !== "" ? (
              <span role="status" className="doc-image-dialog-status">
                Authorized assets could not be loaded ({assetsError}).
              </span>
            ) : null}
            {!assetsLoading && assetsLoaded && assets.length === 0 && assetsError === "" ? (
              <span className="doc-image-dialog-status">No authorized assets yet.</span>
            ) : null}
          </label>
        ) : null}
        <label className="doc-image-dialog-field" htmlFor={`${idPrefix}-alt`}>
          <span>Alt text</span>
          <input
            id={`${idPrefix}-alt`}
            aria-label="Alt text"
            type="text"
            value={alt}
            onChange={(event) => setAlt(event.target.value)}
          />
        </label>
        <label className="doc-image-dialog-field" htmlFor={`${idPrefix}-caption`}>
          <span>Caption</span>
          <input
            id={`${idPrefix}-caption`}
            aria-label="Caption"
            type="text"
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
          />
        </label>
        <label className="doc-image-dialog-field" htmlFor={`${idPrefix}-link`}>
          <span>Image link</span>
          <input
            id={`${idPrefix}-link`}
            aria-label="Image link"
            type="text"
            value={link}
            placeholder="https://example.com"
            onChange={(event) => setLink(event.target.value)}
          />
        </label>
        {error === "" ? null : (
          <p role="alert" className="doc-image-dialog-error">
            {error}
          </p>
        )}
        <div className="doc-image-dialog-actions">
          <button type="button" className="doc-secondary-button" disabled={busy} onClick={closeDialog}>
            Cancel
          </button>
          <button
            type="button"
            className="doc-primary-button"
            disabled={busy}
            aria-busy={busy}
            onClick={() => void submit()}
          >
            {busy ? "Working…" : title}
          </button>
        </div>
      </div>
    </div>
  );
}

export type DocImagePanelImage = {
  nodeId: string;
  sha256: string;
  alt: string;
  caption: string | null;
  width: number | null;
  alignment: "left" | "center" | "right" | null;
  link: string | null;
};

export type DocImagePanelProps = {
  artifactId: string;
  image: DocImagePanelImage;
  disabledReason?: string;
  onApply: (details: { alt: string; caption: string | null; link: string | null }) => string | null;
  onWidth: (width: number | null) => void;
  onAlign?: (alignment: "left" | "center" | "right") => void;
  onReplace: () => void;
  onRemove: () => void;
  onOpen: () => void;
  onCopyLink: () => void;
  onDownload: () => void;
};

export function DocImagePanel({
  artifactId,
  image,
  disabledReason,
  onApply,
  onWidth,
  onAlign,
  onReplace,
  onRemove,
  onOpen,
  onCopyLink,
  onDownload,
}: DocImagePanelProps) {
  const idPrefix = useId();
  const [alt, setAlt] = useState(image.alt);
  const [caption, setCaption] = useState(image.caption ?? "");
  const [link, setLink] = useState(image.link ?? "");
  const [width, setWidth] = useState(image.width === null ? "" : String(image.width));
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [error, setError] = useState("");
  const locked = disabledReason !== undefined;

  useEffect(() => {
    setAlt(image.alt);
    setCaption(image.caption ?? "");
    setLink(image.link ?? "");
    setWidth(image.width === null ? "" : String(image.width));
    setError("");
  }, [image.nodeId, image.alt, image.caption, image.link, image.width]);

  const applyDetails = (): void => {
    if (locked) return;
    const result = onApply({
      alt: alt.trim(),
      caption: caption.trim() === "" ? null : caption.trim(),
      link: link.trim() === "" ? null : link,
    });
    setError(result === null ? "" : "The image details could not be saved.");
  };

  const applyWidth = (): void => {
    if (locked) return;
    const raw = width.trim();
    if (raw === "") {
      onWidth(null);
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setError("Width must be a number between 32 and 8192 pixels.");
      return;
    }
    const clamped = clampImageWidth(parsed);
    setWidth(String(clamped));
    onWidth(clamped);
    setError("");
  };

  const aligned = (alignment: "left" | "center" | "right"): boolean =>
    alignment === "left" ? image.alignment === null || image.alignment === "left" : image.alignment === alignment;

  return (
    <section role="region" aria-label="Image settings" className="doc-image-bar">
      <div className="doc-image-bar-row">
        <img
          src={docAssetUrl(artifactId, image.sha256)}
          alt={image.alt}
          className="doc-image-bar-thumb"
          width={34}
          height={34}
        />
        <div role="group" aria-label="Image alignment" className="doc-image-bar-group">
          {(["left", "center", "right"] as const).map((alignment) => (
            <button
              key={alignment}
              type="button"
              className={`doc-image-bar-button${aligned(alignment) ? " is-active" : ""}`}
              aria-label={`Align image ${alignment}`}
              aria-pressed={aligned(alignment)}
              disabled={locked || onAlign === undefined}
              onClick={() => onAlign?.(alignment)}
            >
              <Icon
                name={alignment === "left" ? "align-left" : alignment === "center" ? "align-center" : "align-right"}
                className="size-4"
              />
            </button>
          ))}
        </div>
        <span aria-hidden="true" className="doc-image-bar-sep" />
        <button
          type="button"
          className="doc-image-bar-button"
          aria-label="Open full size"
          title="Open full size"
          onClick={onOpen}
        >
          <Icon name="ext" className="size-4" />
        </button>
        <button
          type="button"
          className="doc-image-bar-button"
          aria-label="Copy image link"
          title="Copy image link"
          onClick={onCopyLink}
        >
          <Icon name="link" className="size-4" />
        </button>
        <button
          type="button"
          className="doc-image-bar-button"
          aria-label="Download image"
          title="Download image"
          onClick={onDownload}
        >
          <Icon name="down" className="size-4" />
        </button>
        <button
          type="button"
          className="doc-image-bar-button"
          aria-label="Replace image"
          title="Replace image"
          disabled={locked}
          onClick={onReplace}
        >
          <Icon name="refresh" className="size-4" />
        </button>
        <button
          type="button"
          className="doc-image-bar-button is-danger"
          aria-label="Remove image"
          title="Remove image"
          disabled={locked}
          onClick={onRemove}
        >
          <Icon name="trash" className="size-4" />
        </button>
        <span aria-hidden="true" className="doc-image-bar-sep" />
        <button
          type="button"
          className="doc-image-bar-details"
          aria-expanded={detailsOpen}
          aria-label="Image details"
          onClick={() => setDetailsOpen((open) => !open)}
        >
          <Icon name="sliders" className="size-4" />
          <span>Details</span>
        </button>
      </div>
      {detailsOpen ? (
        <div className="doc-image-bar-details-row">
          <div className="doc-image-panel-fields">
            <label className="doc-image-panel-field" htmlFor={`${idPrefix}-alt`}>
              <span>Alt text</span>
              <input
                id={`${idPrefix}-alt`}
                aria-label="Image alt text"
                type="text"
                placeholder="Describe the image"
                value={alt}
                disabled={locked}
                onChange={(event) => setAlt(event.target.value)}
              />
            </label>
            <label className="doc-image-panel-field" htmlFor={`${idPrefix}-caption`}>
              <span>Caption</span>
              <input
                id={`${idPrefix}-caption`}
                aria-label="Image caption"
                type="text"
                value={caption}
                disabled={locked}
                onChange={(event) => setCaption(event.target.value)}
              />
            </label>
            <label className="doc-image-panel-field" htmlFor={`${idPrefix}-link`}>
              <span>Image link</span>
              <input
                id={`${idPrefix}-link`}
                aria-label="Image link"
                type="text"
                value={link}
                placeholder="https://example.com"
                disabled={locked}
                onChange={(event) => setLink(event.target.value)}
              />
            </label>
            <label className="doc-image-panel-field doc-image-panel-width" htmlFor={`${idPrefix}-width`}>
              <span>Width (px)</span>
              <div className="flex items-center gap-1.5">
                <input
                  id={`${idPrefix}-width`}
                  aria-label="Image width"
                  type="number"
                  min={DOC_IMAGE_MIN_WIDTH}
                  max={DOC_IMAGE_MAX_WIDTH}
                  placeholder="Auto"
                  value={width}
                  disabled={locked}
                  onChange={(event) => setWidth(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      applyWidth();
                    }
                  }}
                />
                <button type="button" className="doc-secondary-button" disabled={locked} onClick={applyWidth}>
                  Apply width
                </button>
              </div>
            </label>
          </div>
          <div className="doc-image-panel-actions">
            <button type="button" className="doc-primary-button" disabled={locked} onClick={applyDetails}>
              Apply image details
            </button>
          </div>
        </div>
      ) : null}
      {error === "" ? null : (
        <p role="alert" className="doc-image-panel-error">
          {error}
        </p>
      )}
    </section>
  );
}
