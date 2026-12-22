import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { useScenePins } from "./scene-comments.tsx";

export function SceneCommentChrome() {
  const pins = useScenePins();
  useDismissLayer(
    pins?.selecting === true && pins.openId === null && pins.draft === null,
    () => pins?.setSelecting(false),
    DISMISS_LEVEL.commentPick,
  );
  if (pins === null) return null;
  return (
    <>
      {pins.notice !== null && pins.draft === null && pins.openId === null && !pins.interiorComposing ? (
        <p className="scene-comment-notice" role="status">
          {pins.notice}
        </p>
      ) : null}
    </>
  );
}
