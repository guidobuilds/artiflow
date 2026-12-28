import { CommentsPanel } from "@/components/comments/comments-panel.tsx";
import { useSessionUser } from "@/query/session.ts";

import { useScenePins } from "./scene-comments.tsx";

export function SceneCommentsPanel() {
  const pins = useScenePins();
  const viewerId = useSessionUser()?.id ?? null;
  if (pins === null) return null;
  return (
    <CommentsPanel
      threads={pins.panelThreads}
      placements={pins.placements}
      status={pins.status}
      activeId={pins.openId}
      onActivate={(id) => {
        if (id === null) pins.closeThread();
        else pins.openThread(id);
      }}
      onResolve={pins.permission.resolve ? (thread, resolved) => pins.resolveThread(thread.id, resolved) : undefined}
      onReply={pins.permission.reply ? (thread, body) => pins.reply(thread.id, body) : undefined}
      onDelete={pins.permission.reply ? (thread, reply) => pins.removeThread(thread.id, reply?.id) : undefined}
      onRetry={() => {
        void pins.refresh();
      }}
      canComment={pins.permission.reply}
      showResolved={pins.showResolved}
      onShowResolvedChange={pins.setShowResolved}
      onClose={pins.closeComments}
      viewerId={viewerId}
    />
  );
}
