export type GenerationLiveReservationPlacement = {
  pageId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type GenerationLiveReservation = {
  id: string;
  label: string;
  state: "pending" | "completed" | "withdrawn";
  placement?: GenerationLiveReservationPlacement;
  withdrawnExplicitly?: boolean;
};

export type GenerationLiveIntent = { label: string; reservationId?: string } | null;

export type GenerationLiveAnnouncementPlacement = {
  pageId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type GenerationLiveAnnouncementTarget =
  | { kind: "insert-block"; afterBlockId?: string }
  | { kind: "replace-block"; blockId: string }
  | { kind: "add-frame"; pageId?: string; placement?: GenerationLiveAnnouncementPlacement }
  | { kind: "edit-frame"; frameId: string }
  | { kind: "move-frame"; frameId: string };

export type GenerationLiveAnnouncement = {
  announcementId: string;
  artifactId: string;
  tabId: string;
  kind: "markdown" | "canvas";
  target: GenerationLiveAnnouncementTarget;
  createdAt: string;
  expiresAt: string;
};

export type GenerationLiveGeneration = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: "markdown" | "canvas";
  title: string | null;
  status: "active" | "completed" | "cancelled" | "failed";
  activity: "working" | "idle";
  currentIntent: GenerationLiveIntent;
  progressSeq: number;
  shareableSeq: number;
  reservations: readonly GenerationLiveReservation[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  closedAt: string | null;
};

export type GenerationLiveShareableBlock = {
  blockId: string;
  kind: string;
  ordinal: number;
  line: number;
  endLine: number;
  hash: string;
  rev?: number;
  origin: "shared" | "generation";
};

export type GenerationLiveShareableFrame = {
  frameId: string;
  htmlDigest: string | null;
  origin: "shared" | "generation";
};

export type GenerationLiveShareable =
  | {
      kind: "markdown";
      formatVersion: number;
      text: string;
      blocks: readonly GenerationLiveShareableBlock[];
    }
  | {
      kind: "canvas";
      scene: {
        formatVersion: number;
        frames: readonly Record<string, unknown>[];
        pages?: readonly Record<string, unknown>[];
      } & Record<string, unknown>;
      frames: readonly GenerationLiveShareableFrame[];
    };

export type GenerationLiveSnapshot = {
  progressSeq: number;
  shareableSeq: number;
  generation: GenerationLiveGeneration | null;
  shareable: GenerationLiveShareable | null;
  announcement?: GenerationLiveAnnouncement | null;
};

export type GenerationLiveParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isString = (value: unknown): value is string => typeof value === "string";
const isNullableString = (value: unknown): value is string | null => value === null || typeof value === "string";

const parsePlacement = (value: unknown): GenerationLiveReservationPlacement | null | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  const { pageId, x, y, w, h } = value;
  if (pageId !== undefined && !isString(pageId)) return null;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof w !== "number" ||
    typeof h !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w <= 0 ||
    h <= 0
  )
    return null;
  return { ...(pageId === undefined ? {} : { pageId }), x, y, w, h };
};

const parseReservation = (value: unknown): GenerationLiveReservation | null => {
  if (!isRecord(value)) return null;
  const { id, label, state, placement, withdrawnExplicitly } = value;
  if (!isString(id) || id.length === 0 || !isString(label)) return null;
  if (state !== "pending" && state !== "completed" && state !== "withdrawn") return null;
  const parsedPlacement = parsePlacement(placement);
  if (parsedPlacement === null) return null;
  return {
    id,
    label,
    state,
    ...(parsedPlacement === undefined ? {} : { placement: parsedPlacement }),
    ...(withdrawnExplicitly === true ? { withdrawnExplicitly: true } : {}),
  };
};

const parseIntent = (value: unknown): GenerationLiveIntent | null | undefined => {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { label, reservationId } = value;
  if (!isString(label)) return undefined;
  if (reservationId !== undefined && !isString(reservationId)) return undefined;
  return { label, ...(reservationId === undefined ? {} : { reservationId }) };
};

const parseBlock = (value: unknown): GenerationLiveShareableBlock | null => {
  if (!isRecord(value)) return null;
  const { blockId, kind, ordinal, line, endLine, hash, rev, origin } = value;
  if (
    !isString(blockId) ||
    !isString(kind) ||
    !isNonNegativeInt(ordinal) ||
    !isNonNegativeInt(line) ||
    !isNonNegativeInt(endLine) ||
    !isString(hash) ||
    (origin !== "shared" && origin !== "generation") ||
    (rev !== undefined && typeof rev !== "number")
  )
    return null;
  return {
    blockId,
    kind,
    ordinal,
    line,
    endLine,
    hash,
    ...(rev === undefined ? {} : { rev }),
    origin,
  };
};

const parseFrame = (value: unknown): GenerationLiveShareableFrame | null => {
  if (!isRecord(value)) return null;
  const { frameId, htmlDigest, origin } = value;
  if (
    !isString(frameId) ||
    (htmlDigest !== null && !isString(htmlDigest)) ||
    (origin !== "shared" && origin !== "generation")
  )
    return null;
  return { frameId, htmlDigest, origin };
};

const parseAnnouncementPlacement = (value: unknown): GenerationLiveAnnouncementPlacement | null | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  const { pageId, x, y, w, h } = value;
  if (pageId !== undefined && !isString(pageId)) return null;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof w !== "number" ||
    typeof h !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w <= 0 ||
    h <= 0
  )
    return null;
  return { ...(pageId === undefined ? {} : { pageId }), x, y, w, h };
};

const parseAnnouncementTarget = (value: unknown): GenerationLiveAnnouncementTarget | null => {
  if (!isRecord(value) || !isString(value.kind)) return null;
  if (value.kind === "insert-block") {
    if (value.afterBlockId !== undefined && !isString(value.afterBlockId)) return null;
    return { kind: "insert-block", ...(value.afterBlockId === undefined ? {} : { afterBlockId: value.afterBlockId }) };
  }
  if (value.kind === "replace-block") {
    if (!isString(value.blockId)) return null;
    return { kind: "replace-block", blockId: value.blockId };
  }
  if (value.kind === "add-frame") {
    if (value.pageId !== undefined && !isString(value.pageId)) return null;
    const placement = parseAnnouncementPlacement(value.placement);
    if (placement === null) return null;
    return {
      kind: "add-frame",
      ...(value.pageId === undefined ? {} : { pageId: value.pageId }),
      ...(placement === undefined ? {} : { placement }),
    };
  }
  if (value.kind === "edit-frame" || value.kind === "move-frame") {
    if (!isString(value.frameId)) return null;
    return { kind: value.kind, frameId: value.frameId };
  }
  return null;
};

const parseAnnouncement = (value: unknown): GenerationLiveAnnouncement | null | undefined => {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return undefined;
  const { announcementId, artifactId, tabId, kind, target, createdAt, expiresAt } = value;
  if (
    !isString(announcementId) ||
    announcementId.length === 0 ||
    !isString(artifactId) ||
    artifactId.length === 0 ||
    !isString(tabId) ||
    tabId.length === 0
  )
    return undefined;
  if (kind !== "markdown" && kind !== "canvas") return undefined;
  if (!isString(createdAt) || !isString(expiresAt)) return undefined;
  const parsedTarget = parseAnnouncementTarget(target);
  if (parsedTarget === null) return undefined;
  return { announcementId, artifactId, tabId, kind, target: parsedTarget, createdAt, expiresAt };
};

const parseShareable = (kind: "markdown" | "canvas", value: unknown): GenerationLiveShareable | null => {
  if (!isRecord(value) || value.kind !== kind) return null;
  if (kind === "markdown") {
    if (!isNonNegativeInt(value.formatVersion) || !isString(value.text) || !Array.isArray(value.blocks)) return null;
    const blocks: GenerationLiveShareableBlock[] = [];
    for (const entry of value.blocks) {
      const block = parseBlock(entry);
      if (block === null) return null;
      blocks.push(block);
    }
    return { kind: "markdown", formatVersion: value.formatVersion, text: value.text, blocks };
  }
  if (!isRecord(value.scene) || !Array.isArray(value.scene.frames) || !Array.isArray(value.frames)) return null;
  const { formatVersion, frames: sceneFrames, pages } = value.scene;
  if (!isNonNegativeInt(formatVersion)) return null;
  if (pages !== undefined && !Array.isArray(pages)) return null;
  const frames: GenerationLiveShareableFrame[] = [];
  for (const entry of value.frames) {
    const frame = parseFrame(entry);
    if (frame === null) return null;
    frames.push(frame);
  }
  const scene: Extract<GenerationLiveShareable, { kind: "canvas" }>["scene"] = {
    ...value.scene,
    formatVersion,
    frames: sceneFrames as Record<string, unknown>[],
    ...(pages === undefined ? {} : { pages: pages as Record<string, unknown>[] }),
  };
  return { kind: "canvas", scene, frames };
};

export function parseGenerationLiveSnapshot(value: unknown): GenerationLiveParseResult<GenerationLiveSnapshot> {
  if (!isRecord(value)) return { ok: false, reason: "snapshot_not_object" };
  if (!isNonNegativeInt(value.progressSeq) || !isNonNegativeInt(value.shareableSeq))
    return { ok: false, reason: "snapshot_sequences_invalid" };
  const announcement = parseAnnouncement(value.announcement);
  if (announcement === undefined) return { ok: false, reason: "snapshot_announcement_invalid" };
  if (value.generation === null) {
    if (value.shareable !== null && value.shareable !== undefined)
      return { ok: false, reason: "snapshot_shareable_invalid" };
    return {
      ok: true,
      value: {
        progressSeq: value.progressSeq,
        shareableSeq: value.shareableSeq,
        generation: null,
        shareable: null,
        announcement,
      },
    };
  }
  if (!isRecord(value.generation)) return { ok: false, reason: "snapshot_generation_invalid" };
  const generationRecord = value.generation;
  const {
    sessionId,
    artifactId,
    tabId,
    kind,
    title,
    status,
    activity,
    currentIntent,
    progressSeq,
    shareableSeq,
    reservations,
    createdAt,
    updatedAt,
    lastActivityAt,
    closedAt,
  } = generationRecord;
  if (!isString(sessionId) || !isString(artifactId) || !isString(tabId)) {
    return { ok: false, reason: "snapshot_identity_invalid" };
  }
  if (kind !== "markdown" && kind !== "canvas") return { ok: false, reason: "snapshot_kind_invalid" };
  if (!isNullableString(title)) return { ok: false, reason: "snapshot_title_invalid" };
  if (status !== "active" && status !== "completed" && status !== "cancelled" && status !== "failed")
    return { ok: false, reason: "snapshot_status_invalid" };
  if (activity !== "working" && activity !== "idle") return { ok: false, reason: "snapshot_activity_invalid" };
  const intent = parseIntent(currentIntent);
  if (intent === undefined) return { ok: false, reason: "snapshot_intent_invalid" };
  if (!isNonNegativeInt(progressSeq) || !isNonNegativeInt(shareableSeq))
    return { ok: false, reason: "snapshot_sequences_invalid" };
  if (!Array.isArray(reservations)) return { ok: false, reason: "snapshot_reservations_invalid" };
  const parsedReservations: GenerationLiveReservation[] = [];
  for (const entry of reservations) {
    const reservation = parseReservation(entry);
    if (reservation === null) return { ok: false, reason: "snapshot_reservations_invalid" };
    parsedReservations.push(reservation);
  }
  if (!isString(createdAt) || !isString(updatedAt) || !isString(lastActivityAt) || !isNullableString(closedAt))
    return { ok: false, reason: "snapshot_timestamps_invalid" };
  const shareable = parseShareable(kind, value.shareable);
  if (shareable === null) return { ok: false, reason: "snapshot_shareable_invalid" };
  return {
    ok: true,
    value: {
      progressSeq: value.progressSeq,
      shareableSeq: value.shareableSeq,
      generation: {
        sessionId,
        artifactId,
        tabId,
        kind,
        title,
        status,
        activity,
        currentIntent: intent,
        progressSeq,
        shareableSeq,
        reservations: parsedReservations,
        createdAt,
        updatedAt,
        lastActivityAt,
        closedAt,
      },
      shareable,
      announcement,
    },
  };
}

export function parseGenerationLiveEventData(data: string): GenerationLiveParseResult<GenerationLiveSnapshot> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { ok: false, reason: "event_data_not_json" };
  }
  return parseGenerationLiveSnapshot(parsed);
}

export type GenerationLiveSseFrame = { id: string | null; event: string | null; data: string };

export class GenerationLiveSseParser {
  private lineBuffer = "";
  private current: { id: string | null; event: string | null; data: string[] } = {
    id: null,
    event: null,
    data: [],
  };

  push(chunk: string): GenerationLiveSseFrame[] {
    const frames: GenerationLiveSseFrame[] = [];
    this.lineBuffer += chunk;
    for (;;) {
      const newline = this.lineBuffer.indexOf("\n");
      if (newline === -1) break;
      let line = this.lineBuffer.slice(0, newline);
      this.lineBuffer = this.lineBuffer.slice(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line === "") {
        if (this.current.id !== null || this.current.event !== null || this.current.data.length > 0) {
          frames.push({ id: this.current.id, event: this.current.event, data: this.current.data.join("\n") });
          this.current = { id: null, event: null, data: [] };
        }
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "id") this.current.id = value;
      else if (field === "event") this.current.event = value;
      else if (field === "data") this.current.data.push(value);
    }
    return frames;
  }

  reset(): void {
    this.lineBuffer = "";
    this.current = { id: null, event: null, data: [] };
  }
}

export type GenerationLiveUpdate = {
  accepted: boolean;
  duplicate: boolean;
  stale: boolean;
  gap: boolean;
  initial: boolean;
  snapshot: GenerationLiveSnapshot;
  lastEventId: string | null;
};

const announcementKeyOf = (snapshot: GenerationLiveSnapshot): string => {
  const announcement = snapshot.announcement;
  if (announcement === undefined || announcement === null) return "";
  return `${announcement.announcementId}|${announcement.expiresAt}|${JSON.stringify(announcement.target)}`;
};

export class GenerationLiveTracker {
  private lastProgress: number | null = null;
  private lastShareable: number | null = null;
  private lastAnnouncement: string | null = null;
  private lastId: string | null = null;

  constructor(lastEventId?: string | number | null) {
    if (lastEventId === undefined || lastEventId === null || `${lastEventId}`.length === 0) return;
    const parsed = Number(lastEventId);
    if (!Number.isSafeInteger(parsed) || parsed < 0) return;
    this.lastProgress = parsed;
    this.lastId = String(parsed);
  }

  get lastEventId(): string | null {
    return this.lastId;
  }

  get progressSeq(): number | null {
    return this.lastProgress;
  }

  accept(snapshot: GenerationLiveSnapshot): GenerationLiveUpdate {
    const announcement = announcementKeyOf(snapshot);
    if (this.lastProgress === null) {
      this.lastProgress = snapshot.progressSeq;
      this.lastShareable = snapshot.shareableSeq;
      this.lastAnnouncement = announcement;
      this.lastId = String(snapshot.progressSeq);
      return {
        accepted: true,
        duplicate: false,
        stale: false,
        gap: false,
        initial: true,
        snapshot,
        lastEventId: this.lastId,
      };
    }
    const priorProgress = this.lastProgress;
    const priorShareable = this.lastShareable;
    if (
      snapshot.progressSeq < priorProgress ||
      (snapshot.progressSeq === priorProgress && priorShareable !== null && snapshot.shareableSeq < priorShareable)
    ) {
      return {
        accepted: false,
        duplicate: false,
        stale: true,
        gap: false,
        initial: false,
        snapshot,
        lastEventId: this.lastId,
      };
    }
    if (
      snapshot.progressSeq === priorProgress &&
      priorShareable !== null &&
      snapshot.shareableSeq === priorShareable &&
      announcement === this.lastAnnouncement
    ) {
      return {
        accepted: false,
        duplicate: true,
        stale: false,
        gap: false,
        initial: false,
        snapshot,
        lastEventId: this.lastId,
      };
    }
    const gap = snapshot.progressSeq > priorProgress + 1;
    this.lastProgress = snapshot.progressSeq;
    this.lastShareable = snapshot.shareableSeq;
    this.lastAnnouncement = announcement;
    this.lastId = String(snapshot.progressSeq);
    return {
      accepted: true,
      duplicate: false,
      stale: false,
      gap,
      initial: false,
      snapshot,
      lastEventId: this.lastId,
    };
  }
}

export type GenerationLiveChunkResult = {
  frames: GenerationLiveSseFrame[];
  updates: GenerationLiveUpdate[];
  errors: string[];
};

export function consumeGenerationLiveChunk(
  tracker: GenerationLiveTracker,
  parser: GenerationLiveSseParser,
  chunk: string,
): GenerationLiveChunkResult {
  const frames = parser.push(chunk);
  const updates: GenerationLiveUpdate[] = [];
  const errors: string[] = [];
  for (const frame of frames) {
    if (frame.data.length === 0) continue;
    const parsed = parseGenerationLiveEventData(frame.data);
    if (!parsed.ok) {
      errors.push(parsed.reason);
      continue;
    }
    updates.push(tracker.accept(parsed.value));
  }
  return { frames, updates, errors };
}

export function generationLiveReconnectDelay(
  attempt: number,
  options: { baseMs?: number; maxMs?: number } = {},
): number {
  const baseMs = options.baseMs ?? 500;
  const maxMs = options.maxMs ?? 15_000;
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const delay = baseMs * 2 ** Math.min(safeAttempt, 10);
  return Math.min(maxMs, Math.max(baseMs, Number.isFinite(delay) ? delay : maxMs));
}

export function generationLiveUrl(
  path: string,
  options: { tabId?: string; after?: number | string | null } = {},
): string {
  const query = new URLSearchParams();
  if (options.tabId !== undefined && options.tabId.length > 0) query.set("tab", options.tabId);
  if (options.after !== undefined && options.after !== null && `${options.after}`.length > 0)
    query.set("after", `${options.after}`);
  const suffix = query.toString();
  return suffix.length === 0 ? path : `${path}?${suffix}`;
}
