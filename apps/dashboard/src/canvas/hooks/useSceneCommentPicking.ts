import { useCallback, useRef, useState } from "react";

import type { SceneCommentPermission } from "@artiflow/domain/scene-thread-placement";

export function useSceneCommentPicking({ permission }: { permission: SceneCommentPermission }) {
  const [selecting, setSelecting] = useState(false);
  const [pickEpoch, setPickEpoch] = useState(0);
  const selectingRef = useRef(selecting);
  selectingRef.current = selecting;
  const setSelectingSafe = useCallback((on: boolean) => {
    if (selectingRef.current !== on) {
      selectingRef.current = on;
      setPickEpoch((value) => value + 1);
    }
    setSelecting(on);
  }, []);
  const expirePicks = useCallback(() => setPickEpoch((value) => value + 1), []);
  const clearPicking = () => {
    setSelecting(false);
    selectingRef.current = false;
  };
  const showSelecting = permission.create && selecting;
  return { setSelecting, setSelectingSafe, clearPicking, showSelecting, pickEpoch, expirePicks };
}
