import type { ArtboardTreeValue } from "@artiflow/domain/artboard-tree";
import type { DesignComponent, DesignToken } from "@artiflow/domain/design-system";
import type {
  ArtboardMode,
  ArtboardSource,
  DeliveryStatus,
  Scene,
  SceneGuides,
  SceneNode,
  SceneOutlineEntry,
  SceneV2,
} from "@artiflow/domain/scene";
import type { SceneDeliveryTally } from "@artiflow/domain/scene-delivery";
import type { SceneNodeBox, SceneOperation, SceneViolation } from "@artiflow/domain/scene-operations";
import type { VersionState } from "@artiflow/domain/version-state";
import type { GenerationBatchView, GenerationBlockInput } from "@artiflow/contracts/generation";

export type SceneRefusalBody = { error: string; message: string } & Record<string, unknown>;

export type SceneOutcome<T> = { ok: true; value: T } | { ok: false; refusal: SceneRefusalBody };

export type LoadedScene = {
  revisionId: string;
  kind: string;
  seq: number;
  publishedSeq: number;
  scene: Scene | SceneV2;
};

export type ScenePageOutlineEntry = {
  id: string;
  name: string;
  frameCount: number;
  noteCount: number;
};

export type SceneOutlineFrame = SceneOutlineEntry & { delivery?: DeliveryStatus; htmlBytes?: number };

export type SceneDeliveryOutline = {
  startFrameId: string | null;
  notes: string | null;
  tally: SceneDeliveryTally;
  summary: string;
};

export type SceneOutlineValue = {
  artifactId: string;
  revisionId: string;
  seq: number;
  versionState: VersionState;
  formatVersion: number;
  frameCount: number;
  looseNodeCount: number;
  frames: SceneOutlineFrame[];
  pageCount: number;
  pages: ScenePageOutlineEntry[];
  guides: SceneGuides | null;
  delivery?: SceneDeliveryOutline;
};

export type SceneOutlineRequest = { artifactId: string; ownerId: string };

export type SceneArtboardState = {
  artifactId: string;
  revisionId: string;
  status: "ready" | "unavailable" | "missing" | "not_html";
  revisionNumber: number | null;
  currentRevisionId: string | null;
  currentRevisionNumber: number | null;
};

export type SceneFrameRead = {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  bbox: SceneOutlineEntry["bbox"];
  nodeCount: number;
  nodes: SceneNode[];
  source?: ArtboardSource;
  sourceState?: SceneArtboardState;
  mode?: ArtboardMode;
  html?: string;
  htmlSha256?: string;
  htmlBytes?: number;
  page?: string;
  locked?: boolean;
  delivery?: DeliveryStatus;
  elements?: ArtboardTreeValue;
};

export type SceneReadValue =
  | {
      artifactId: string;
      revisionId: string;
      seq: number;
      versionState: VersionState;
      canvas: { nodeCount: number; nodes: SceneNode[] };
    }
  | {
      artifactId: string;
      revisionId: string;
      seq: number;
      versionState: VersionState;
      frame: SceneFrameRead;
    };

export type SceneReadRequest = {
  artifactId: string;
  ownerId: string;
  frameId?: string;
  nodeIds?: string[];
  includeHtml?: boolean;
  includeElements?: boolean;
  elementId?: string;
};

export type SceneSystemComponent = {
  id: string;
  name: string;
  entries: DesignComponent["entries"];
  usedBy: { frameId: string; frameName: string }[];
};

export type SceneSystemValue = {
  artifactId: string;
  revisionId: string;
  seq: number;
  formatVersion: number;
  tokens: DesignToken[];
  css: string;
  components: SceneSystemComponent[];
  dangling: { frameId: string; frameName: string; componentId: string }[];
};

export type SceneSystemRequest = { artifactId: string; ownerId: string };

export type SceneActor = { ownerId: string; authorKind: "person" | "agent"; authorId: string };

export type SceneApplyValue = {
  artifactId: string;
  baseSeq: number;
  seq: number;
  applied: number;
  replayed: boolean;
  published: boolean;
  revisionId: string | null;
  publishedSeq: number;
  publish: "published" | "pending" | "failed";
  publishFailure: string | null;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
  frames?: { id: string; htmlSha256: string }[];
  notices?: readonly { code: string; ids?: string[] }[];
  stored?: boolean;
  generation?: GenerationBatchView;
};

export type SceneApplyCommand = {
  artifactId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: SceneOperation[];
  generation?: GenerationBlockInput;
};

export type SceneHandlers = {
  load: (ownerId: string, artifactId: string) => Promise<SceneOutcome<LoadedScene>>;
  outline: (input: SceneOutlineRequest) => Promise<SceneOutcome<SceneOutlineValue>>;
  read: (input: SceneReadRequest) => Promise<SceneOutcome<SceneReadValue>>;
  system: (input: SceneSystemRequest) => Promise<SceneOutcome<SceneSystemValue>>;
  deliver: (actor: SceneActor, input: SceneApplyCommand) => Promise<SceneOutcome<SceneApplyValue>>;
};
