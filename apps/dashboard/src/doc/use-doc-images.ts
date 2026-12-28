import { type Dispatch, type RefObject, type SetStateAction, useCallback, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";

import { useToast } from "@/components/ui/toast.tsx";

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
  setNotice: Dispatch<SetStateAction<string>>;
  runAction: (
    action: (state: DocState) => BlockActionResult,
    options?: { focusNew?: boolean; restoreFocus?: boolean },
  ) => BlockActionResult | null;
};

export function useDocImages({
  artifactId,
  editableNowRef,
  callbacksRef,
  localState,
  activeBlockId,
  setNotice,
  runAction,
}: DocImagesInput) {
  const { toast } = useToast();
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
    ): Promise<string | null> => {
      setNotice("Uploading image…");
      const loaded = await load();
      if (!loaded.ok) {
        setNotice(`That image could not be used. Try PNG, JPEG, WebP or GIF.`);
        return null;
      }
      const applied = runAction(
        (state) => insertImageBlockAfter(state, afterNodeId, { sha256: loaded.asset.sha256 }, { replaceEmpty: true }),
        { focusNew: true },
      );
      if (applied === null || !applied.ok) {
        setNotice("The image could not be inserted.");
        return null;
      }
      setNotice("Image inserted.");
      return applied.newNodeId ?? afterNodeId;
    },
    [runAction],
  );

  callbacksRef.current.imageFiles = (files, afterNodeId) => {
    void (async () => {
      let target = afterNodeId;
      for (const file of files) {
        if (!editableNowRef.current) break;
        const next = await insertImageFromSource(() => uploadDocImage(artifactId, file), target);
        if (next !== null) target = next;
      }
    })();
  };

  callbacksRef.current.imageUrl = (url, afterNodeId) => {
    void (async () => {
      await insertImageFromSource(() => importDocImageUrl(artifactId, url), afterNodeId);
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
          toast("The image could not be downloaded.", { tone: "error" });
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
        toast("Image downloaded.");
      } catch {
        toast("The image could not be downloaded.", { tone: "error" });
      }
    })();
  };
  const imageDialogNode = imageDialog?.mode === "replace" ? docImageNodeOf(localState, imageDialog.nodeId) : null;

  return { imageDialog, setImageDialog, activeImageNode, activeImageUrl, downloadActiveImage, imageDialogNode };
}
