import { useEffect, useId, useRef, useState } from "react";

import {
  DOC_V2_IMAGE_MAX_WIDTH,
  DOC_V2_IMAGE_MIN_WIDTH,
  DOC_V2_IMAGE_TYPES,
  clampImageWidth,
  safeImageLink,
  safeImageSourceUrl,
} from "./doc-v2-image-actions.ts";
import {
  docV2AssetUrl,
  importDocV2ImageUrl,
  listDocV2Assets,
  uploadDocV2Image,
  type DocV2AssetInfo,
} from "./doc-v2-image-api.ts";

export type DocV2ImageDetails = {
  alt: string;
  caption: string | null;
  link: string | null;
};

export type DocV2ImageDialogInitial = {
  alt?: string;
  caption?: string | null;
  link?: string | null;
};

export type DocV2ImageDialogProps = {
  artifactId: string;
  mode: "insert" | "replace";
  initial?: DocV2ImageDialogInitial;
  onCancel: () => void;
  onInsert?: (input: { asset: DocV2AssetInfo } & DocV2ImageDetails) => string | null;
  onReplace?: (input: { asset: DocV2AssetInfo } & DocV2ImageDetails) => string | null;
};

type SourceKind = "file" | "url" | "asset";

const sourceLabel = (kind: SourceKind): string =>
  kind === "file" ? "Upload file" : kind === "url" ? "From URL" : "Authorized asset";

export function DocV2ImageDialog({ artifactId, mode, initial, onCancel, onInsert, onReplace }: DocV2ImageDialogProps) {
  const idPrefix = useId();
  const [source, setSource] = useState<SourceKind>("file");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [assets, setAssets] = useState<DocV2AssetInfo[]>([]);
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
    void listDocV2Assets(artifactId).then((result) => {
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
    let asset: DocV2AssetInfo | null = null;
    if (source === "file") {
      if (file === null) {
        setError("Choose a raster image file.");
        return;
      }
      setBusy(true);
      const uploaded = await uploadDocV2Image(artifactId, file);
      setBusy(false);
      if (!uploaded.ok) {
        setError(`Image upload failed (${uploaded.error}).`);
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
      const imported = await importDocV2ImageUrl(artifactId, safe);
      setBusy(false);
      if (!imported.ok) {
        setError(`Image URL import failed (${imported.error}).`);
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
    const details: DocV2ImageDetails = {
      alt: alt.trim(),
      caption: caption.trim() === "" ? null : caption.trim(),
      link: normalizedLink,
    };
    const failure =
      mode === "insert"
        ? (onInsert?.({ asset, ...details }) ?? "insert_unavailable")
        : (onReplace?.({ asset, ...details }) ?? "replace_unavailable");
    if (failure !== null) setError(`The image could not be saved (${failure}).`);
  };

  return (
    <div className="docv2-image-dialog-backdrop">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="docv2-image-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) onCancel();
          }
        }}
      >
        <p className="docv2-image-dialog-title">{title}</p>
        <div role="group" aria-label="Image source" className="docv2-image-source-group">
          {(["file", "url", "asset"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={`docv2-secondary-button ${source === kind ? "is-active" : ""}`}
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
          <label className="docv2-image-dialog-field" htmlFor={`${idPrefix}-file`}>
            <span>Image file</span>
            <input
              id={`${idPrefix}-file`}
              aria-label="Image file"
              type="file"
              accept={DOC_V2_IMAGE_TYPES.join(",")}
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
          <label className="docv2-image-dialog-field" htmlFor={`${idPrefix}-url`}>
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
          <label className="docv2-image-dialog-field" htmlFor={`${idPrefix}-asset`}>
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
              <span role="status" className="docv2-image-dialog-status">
                Loading authorized assets…
              </span>
            ) : null}
            {!assetsLoading && assetsError !== "" ? (
              <span role="status" className="docv2-image-dialog-status">
                Authorized assets could not be loaded ({assetsError}).
              </span>
            ) : null}
            {!assetsLoading && assetsLoaded && assets.length === 0 && assetsError === "" ? (
              <span className="docv2-image-dialog-status">No authorized assets yet.</span>
            ) : null}
          </label>
        ) : null}
        <label className="docv2-image-dialog-field" htmlFor={`${idPrefix}-alt`}>
          <span>Alt text</span>
          <input
            id={`${idPrefix}-alt`}
            aria-label="Alt text"
            type="text"
            value={alt}
            onChange={(event) => setAlt(event.target.value)}
          />
        </label>
        <label className="docv2-image-dialog-field" htmlFor={`${idPrefix}-caption`}>
          <span>Caption</span>
          <input
            id={`${idPrefix}-caption`}
            aria-label="Caption"
            type="text"
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
          />
        </label>
        <label className="docv2-image-dialog-field" htmlFor={`${idPrefix}-link`}>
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
          <p role="alert" className="docv2-image-dialog-error">
            {error}
          </p>
        )}
        <div className="docv2-image-dialog-actions">
          <button type="button" className="docv2-secondary-button" disabled={busy} onClick={closeDialog}>
            Cancel
          </button>
          <button
            type="button"
            className="docv2-primary-button"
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

export type DocV2ImagePanelImage = {
  nodeId: string;
  sha256: string;
  alt: string;
  caption: string | null;
  width: number | null;
  alignment: "left" | "center" | "right" | null;
  link: string | null;
};

export type DocV2ImagePanelProps = {
  artifactId: string;
  image: DocV2ImagePanelImage;
  disabledReason?: string;
  onApply: (details: { alt: string; caption: string | null; link: string | null }) => string | null;
  onWidth: (width: number | null) => void;
  onReplace: () => void;
  onRemove: () => void;
  onOpen: () => void;
  onCopyLink: () => void;
  onDownload: () => void;
};

export function DocV2ImagePanel({
  artifactId,
  image,
  disabledReason,
  onApply,
  onWidth,
  onReplace,
  onRemove,
  onOpen,
  onCopyLink,
  onDownload,
}: DocV2ImagePanelProps) {
  const idPrefix = useId();
  const [alt, setAlt] = useState(image.alt);
  const [caption, setCaption] = useState(image.caption ?? "");
  const [link, setLink] = useState(image.link ?? "");
  const [width, setWidth] = useState(image.width === null ? "" : String(image.width));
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
    setError(result === null ? "" : `The image details could not be saved (${result}).`);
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

  return (
    <section role="region" aria-label="Image settings" className="docv2-image-panel">
      <div className="docv2-image-panel-head">
        <img
          src={docV2AssetUrl(artifactId, image.sha256)}
          alt={image.alt}
          className="docv2-image-panel-thumb"
          width={48}
          height={48}
        />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[12.5px] font-medium text-fg">Image</p>
          <p className="m-0 truncate font-mono text-[11px] text-fg-subtle">{image.sha256.slice(0, 16)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="docv2-secondary-button" onClick={onOpen}>
            Open full size
          </button>
          <button type="button" className="docv2-secondary-button" onClick={onCopyLink}>
            Copy image link
          </button>
          <button type="button" className="docv2-secondary-button" onClick={onDownload}>
            Download image
          </button>
        </div>
      </div>
      <div className="docv2-image-panel-fields">
        <label className="docv2-image-panel-field" htmlFor={`${idPrefix}-alt`}>
          <span>Alt text</span>
          <input
            id={`${idPrefix}-alt`}
            aria-label="Image alt text"
            type="text"
            value={alt}
            disabled={locked}
            onChange={(event) => setAlt(event.target.value)}
          />
        </label>
        <label className="docv2-image-panel-field" htmlFor={`${idPrefix}-caption`}>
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
        <label className="docv2-image-panel-field" htmlFor={`${idPrefix}-link`}>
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
        <label className="docv2-image-panel-field docv2-image-panel-width" htmlFor={`${idPrefix}-width`}>
          <span>Width (px)</span>
          <div className="flex items-center gap-1.5">
            <input
              id={`${idPrefix}-width`}
              aria-label="Image width"
              type="number"
              min={DOC_V2_IMAGE_MIN_WIDTH}
              max={DOC_V2_IMAGE_MAX_WIDTH}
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
            <button type="button" className="docv2-secondary-button" disabled={locked} onClick={applyWidth}>
              Apply width
            </button>
          </div>
        </label>
      </div>
      {error === "" ? null : (
        <p role="alert" className="docv2-image-panel-error">
          {error}
        </p>
      )}
      <div className="docv2-image-panel-actions">
        <button type="button" className="docv2-primary-button" disabled={locked} onClick={applyDetails}>
          Apply image details
        </button>
        <button type="button" className="docv2-secondary-button" disabled={locked} onClick={onReplace}>
          Replace image
        </button>
        <button type="button" className="docv2-secondary-button" disabled={locked} onClick={onRemove}>
          Remove image
        </button>
      </div>
    </section>
  );
}
