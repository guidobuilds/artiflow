import type { GenerationIntentView } from "@artiflow/contracts/generation";

export type GenerationPlacementView = {
  pageId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type GenerationReservationView = {
  id: string;
  label: string;
  state: "pending" | "completed" | "withdrawn";
  placement?: GenerationPlacementView;
  type?: string;
  level?: number;
  guard?: string;
};

export type GenerationView = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: "doc" | "canvas";
  formatVersion?: 2;
  title: string | null;
  status: "active" | "completed" | "cancelled" | "failed";
  activity: "working" | "idle";
  currentIntent: GenerationIntentView;
  progressSeq: number;
  shareableSeq: number;
  reservations: readonly GenerationReservationView[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  closedAt: string | null;
  draftSeq: number;
  publishedSeq: number;
};

export type GenerationMutationCommand =
  | { kind: "activity"; activity: string }
  | { kind: "intent"; intent: { label: string; reservationId?: string } | null }
  | {
      kind: "append";
      reservations: readonly {
        label: string;
        placement?: GenerationPlacementView;
        type?: string;
        level?: number;
      }[];
    }
  | { kind: "withdraw"; reservationIds: readonly string[] }
  | { kind: "cancel" }
  | { kind: "fail" }
  | { kind: "complete" }
  | { kind: "resume" };

export type GenerationStartCommand = {
  ownerId: string;
  title: string;
  kind?: "doc" | "canvas";
  outline?: readonly {
    label: string;
    placement?: { pageId?: string; x: number; y: number; w: number; h: number };
    type?: string;
    level?: number;
  }[];
  idempotencyKey: string;
};

export type GenerationGetCommand = {
  ownerId: string;
  sessionId?: string;
  artifactId?: string;
  tabId?: string;
};

export type GenerationUpdateCommand = GenerationGetCommand & {
  idempotencyKey: string;
  expectedProgressSeq?: number;
  mutation: GenerationMutationCommand;
  scopes?: readonly string[];
  channel?: "mcp" | "plugin";
};

export type GenerationUpdateView = GenerationView & {
  replayed: boolean;
  reservationsAdded: readonly GenerationReservationView[];
  reservationsWithdrawn: readonly string[];
};

export type GenerationRefusal = {
  ok: false;
  kind: string;
  reason: string;
  retryable?: boolean;
  currentSeq?: number;
  currentProgressSeq?: number;
  reservationId?: string;
  unavailable?: readonly { reservationId: string; reason: string }[];
  status?: string;
  opIndex?: number;
  projection?: unknown;
  generation?: unknown;
  remaining?: readonly string[];
  replayed?: boolean;
};

export type GenerationOutcome<T> = { ok: true; value: T } | GenerationRefusal;

export type GenerationHandlers = {
  start: (input: GenerationStartCommand) => Promise<GenerationOutcome<GenerationView>>;
  get: (input: GenerationGetCommand) => Promise<GenerationOutcome<GenerationView>>;
  update: (input: GenerationUpdateCommand) => Promise<GenerationOutcome<GenerationUpdateView>>;
};
