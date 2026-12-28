import { type RefObject, useCallback, useRef, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";

import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";

import type { BlockActionResult } from "./doc-actions.ts";
import { docImageNodeOf, insertImageBlockAfter, updateImageBlock } from "./doc-image-actions.ts";
import { docAssetUrl, importDocImageUrl, uploadDocImage } from "./doc-image-api.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type DocImagesInput = {
  artifactId: string;
  editableNowRef: RefObject<boolean>;
  callbacksRef: RefObject<EditorCallbacks>;
  localState: DocState;
  activeBlockId: string | null;
  feedback: DocFeedback;
  runAction: (
    action: (state: DocState) => BlockActionResult,
    options?: { focusNew?: boolean; restoreFocus?: boolean; silentError?: boolean },
  ) => BlockActionResult | null;
};

export function useDocImages({
  artifactId,
  editableNowRef,
  callbacksRef,
  localState,
  activeBlockId,
  feedback,
  runAction,
}: DocImagesInput) {
  const uploadSequenceRef = useRef(0);
  const [imageDialog, setImageDialog] = useState<
    { mode: "insert"; afterId: string | null } | { mode: "replace"; nodeId: string } | null
  >(null);

  const imageResize = useCallback(
    (nodeId: string, width: number): void => {
      runAction((state) => updateImageBlock(state, nodeId, { width }), { restoreFocus: false });
    },
    [runAction],
  );
  callbacksRef.current.imageResize = imageResize;

  const insertImageFromSource = useCallback(
    async (
      load: () => Promise<{ ok: true; asset: { sha256: string } } | { ok: false; error: string }>,
      afterNodeId: string | null,
      key: string,
    ): Promise<string | null> => {
      feedback.notify("Uploading image…", { tone: "progress", key });
      const loaded = await load();
      if (!loaded.ok) {
        feedback.notify(`That image could not be used. Try PNG, JPEG, WebP or GIF.`, { tone: "error", key });
        return null;
      }
      const applied = runAction(
        (state) => insertImageBlockAfter(state, afterNodeId, { sha256: loaded.asset.sha256 }, { replaceEmpty: true }),
        { focusNew: true, silentError: true },
      );
      if (applied === null || !applied.ok) {
        feedback.notify("The image could not be inserted.", { tone: "error", key });
        return null;
      }
      feedback.notify("Image inserted.", { tone: "success", key });
      return applied.newNodeId ?? afterNodeId;
    },
    [feedback, runAction],
  );

  callbacksRef.current.imageFiles = (files, afterNodeId) => {
    void (async () => {
      let target = afterNodeId;
      for (const file of files) {
        if (!editableNowRef.current) break;
        uploadSequenceRef.current += 1;
        const key = `doc:upload:${uploadSequenceRef.current}`;
        const next = await insertImageFromSource(() => uploadDocImage(artifactId, file), target, key);
        if (next !== null) target = next;
      }
    })();
  };

  callbacksRef.current.imageUrl = (url, afterNodeId) => {
    void (async () => {
      uploadSequenceRef.current += 1;
      await insertImageFromSource(
        () => importDocImageUrl(artifactId, url),
        afterNodeId,
        `doc:upload:${uploadSequenceRef.current}`,
      );
    })();
  };

  const activeImageNode = docImageNodeOf(localState, activeBlockId);
  const activeImageUrl = activeImageNode === null ? "" : docAssetUrl(artifactId, activeImageNode.attrs.sha256);
  const downloadActiveImage = (): void => {
    if (activeImageNode === null) return;
    const url = docAssetUrl(artifactId, activeImageNode.attrs.sha256);
    void (async () => {
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) {
          feedback.notify("The image could not be downloaded.", {
            tone: "error",
            key: DOC_TOAST_KEYS.imageDownload,
          });
          return;
        }
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        const extension = (blob.type.split("/")[1] ?? "img").replace("jpeg", "jpg");
        anchor.download = `image-${activeImageNode.attrs.sha256.slice(0, 8)}.${extension}`;
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(objectUrl);
        feedback.notify("Image downloaded.", { tone: "success", key: DOC_TOAST_KEYS.imageDownload });
      } catch {
        feedback.notify("The image could not be downloaded.", { tone: "error", key: DOC_TOAST_KEYS.imageDownload });
      }
    })();
  };
  const imageDialogNode = imageDialog?.mode === "replace" ? docImageNodeOf(localState, imageDialog.nodeId) : null;

  return { imageDialog, setImageDialog, activeImageNode, activeImageUrl, downloadActiveImage, imageDialogNode };
}
