import { createContext, useContext, type ReactNode, type RefObject } from "react";

import type {
  AnyCommentAnchor,
  ArtboardPointAnchor,
  BoardPointAnchor,
  SlidePointAnchor,
} from "@artiflow/domain/comment-anchors";
import type {
  SceneCommentPermission,
  SceneThreadOrphan,
  SceneThreadPin,
} from "@artiflow/domain/scene-thread-placement";

import type { CommentAnchorPosition } from "@/components/comments/comments-order.ts";
import type { CommentThread as PanelCommentThread } from "@/components/comments/comment-types.ts";
import type { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";

import type { CommentThread } from "../lib/comments-api.ts";

export type SceneCommentKind = "canvas" | "deck";

export type ScenePinDraft = {
  readonly frameId: string;
  readonly left: number;
  readonly top: number;
  readonly label: string;
  readonly anchor: BoardPointAnchor | SlidePointAnchor | ArtboardPointAnchor;
};

export type ArtboardOverlayPin = {
  readonly id: string;
  readonly number: number;
  readonly left: number;
  readonly top: number;
};

export type SceneInteriorPin = {
  readonly id: string;
  readonly number: number;
  readonly left: number;
  readonly top: number;
  readonly changed: boolean;
};

export type ScenePinContextValue = {
  readonly kind: SceneCommentKind;
  readonly permission: SceneCommentPermission;
  readonly selecting: boolean;
  readonly setSelecting: (on: boolean) => void;
  readonly pickEpoch: number;
  readonly expirePicks: () => void;
  readonly threads: readonly CommentThread[];
  readonly panelThreads: readonly PanelCommentThread[];
  readonly placements: Readonly<Record<string, CommentAnchorPosition>>;
  readonly status: ReturnType<typeof useArtifactComments>["status"];
  readonly pins: readonly SceneThreadPin[];
  readonly orphans: readonly SceneThreadOrphan[];
  readonly artboardPins: Readonly<Record<string, readonly ArtboardOverlayPin[]>>;
  readonly reportArtboardPins: (frameId: string, pins: readonly ArtboardOverlayPin[]) => void;
  readonly interiorPins: readonly SceneInteriorPin[];
  readonly interiorChanged: ReadonlySet<string>;
  readonly interiorFrameId: string | null;
  readonly openId: string | null;
  readonly openThread: (id: string) => void;
  readonly closeThread: () => void;
  readonly draft: ScenePinDraft | null;
  readonly interiorComposing: boolean;
  readonly setInteriorComposing: (on: boolean) => void;
  readonly beginDraft: (draft: ScenePinDraft) => void;
  readonly cancelDraft: () => void;
  readonly submitDraft: (body: string) => Promise<string | null>;
  readonly createThread: (anchor: AnyCommentAnchor, body: string) => Promise<string | null>;
  readonly reply: (id: string, body: string) => Promise<string | null>;
  readonly resolveThread: (id: string, resolved: boolean) => Promise<string | null>;
  readonly removeThread: (id: string, replyId?: string) => Promise<string | null>;
  readonly refresh: () => Promise<void>;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly layoutKey: string;
  readonly revisionId: string;
  readonly showResolved: boolean;
  readonly setShowResolved: (next: boolean) => void;
  readonly commentCount: number;
  readonly commentsOpen: boolean;
  readonly openComments: () => void;
  readonly toggleComments: () => void;
  readonly closeComments: () => void;
  readonly stageRef?: RefObject<HTMLElement | null>;
};

const ScenePinContext = createContext<ScenePinContextValue | null>(null);

export const useScenePins = (): ScenePinContextValue | null => useContext(ScenePinContext);

export const toggleSceneCommenting = (pins: ScenePinContextValue): void => {
  pins.cancelDraft();
  pins.closeThread();
  pins.setSelecting(!pins.selecting);
};

export function SceneComments({ value, children }: { value: ScenePinContextValue; children: ReactNode }) {
  return <ScenePinContext.Provider value={value}>{children}</ScenePinContext.Provider>;
}

export function ScenePinsSuppressed({ children }: { children: ReactNode }) {
  return <ScenePinContext.Provider value={null}>{children}</ScenePinContext.Provider>;
}
