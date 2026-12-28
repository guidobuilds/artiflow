import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useRef, useState } from "react";

import type { Document } from "../lib/editor-api.ts";
import { saveDocProtection } from "./doc-api.ts";
import { protectionKey } from "./use-doc-editor-instance.ts";

export type DocProtectionInput = {
  canEdit: boolean;
  artifactId: string;
  tabId: string;
  initialDocument: Document;
  editorRef: RefObject<Editor | null>;
  setNotice: Dispatch<SetStateAction<string>>;
  targetBlockIds: () => string[];
};

export function useDocProtection({
  canEdit,
  artifactId,
  tabId,
  initialDocument,
  editorRef,
  setNotice,
  targetBlockIds,
}: DocProtectionInput) {
  const protectedNodesRef = useRef<string[]>(initialDocument.protectedNodes);
  const [protectedNodes, setProtectedNodesState] = useState<string[]>(initialDocument.protectedNodes);

  const setProtectedNodes = useCallback((next: string[]): void => {
    protectedNodesRef.current = next;
    setProtectedNodesState(next);
    const editor = editorRef.current;
    if (editor !== null && !editor.isDestroyed) {
      editor.view.dispatch(editor.state.tr.setMeta(protectionKey, true));
    }
  }, []);

  const updateProtection = useCallback(
    async (add: string[], remove: string[]): Promise<void> => {
      if (!canEdit || (add.length === 0 && remove.length === 0)) return;
      const result = await saveDocProtection(artifactId, { tabId, add, remove });
      if (!result.ok) {
        setNotice("Protection could not be updated.");
        return;
      }
      setProtectedNodes(result.protectedNodes);
    },
    [artifactId, canEdit, setProtectedNodes, tabId],
  );

  const toggleProtectionForTarget = (targets: string[] = targetBlockIds()): void => {
    if (targets.length === 0 || !canEdit) return;
    const currentlyProtected = targets.filter((id) => protectedNodesRef.current.includes(id));
    const unprotected = targets.filter((id) => !protectedNodesRef.current.includes(id));
    if (currentlyProtected.length === targets.length) void updateProtection([], targets);
    else void updateProtection(unprotected, []);
  };

  return { protectedNodesRef, protectedNodes, toggleProtectionForTarget };
}
