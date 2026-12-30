import { canonicalScene, type Scene } from "@artiflow/domain/scene";

import type { ManageResult } from "../lib/auth-client.ts";
import { AUTOSAVE_MS } from "./autosave.ts";
import type { SavedScene, ScenePublishState } from "./scene-api.ts";
import { sceneSaveStepOf } from "./scene-save-step.ts";

export type UncertainResolution = "none" | "settled" | "refused" | "unresolved";

export type SceneSaveStatus =
  "saved" | "unsaved" | "saving" | "conflict" | "readonly" | "error" | "restoring" | "stale";

export type SceneSaveState = {
  revisionId: string;
  seq: number;
  seenSeq: number;
  headSeq: number;
  publishedSeq: number;
  scene: Scene;
  status: SceneSaveStatus;
  dirty: boolean;
  code?: string;
  publish: ScenePublishState;
  publishFailure: string | null;
};

export type SceneAutosaveDocument = {
  revisionId: string;
  seq: number;
  publishedSeq: number;
  scene: Scene;
};

type UncertainAttempt = {
  readonly requestId: string;
  readonly scene: Scene;
  readonly payload: string;
  readonly seq: number;
};

const MAY_HAVE_LANDED = (code: string): boolean =>
  code === "network" || code === "timeout" || code === "unreadable_answer" || /^http_5\d\d$/.test(code);

const IN_FLIGHT: readonly SceneSaveStatus[] = ["saving", "restoring"];
const FLUSHABLE: readonly SceneSaveStatus[] = ["unsaved", "saved"];
const IGNORED_EDITS: readonly SceneSaveStatus[] = ["readonly", "restoring"];
const HELD_EDITS: readonly SceneSaveStatus[] = ["conflict", "error", "saving", "stale"];
const unlocksSavedFrame = (saved: Scene, next: Scene): boolean =>
  saved.frames.some(
    (frame) => frame.locked === true && next.frames.find((entry) => entry.id === frame.id)?.locked !== true,
  );
const publishStateOf = (seq: number, publishedSeq: number): ScenePublishState =>
  seq > publishedSeq ? "pending" : "published";
const BLOCKED_RELOAD: readonly SceneSaveStatus[] = [...IN_FLIGHT];
const ABSORBABLE: readonly SceneSaveStatus[] = ["saved", "unsaved", "stale"];

const inStates = (states: readonly SceneSaveStatus[], status: SceneSaveStatus): boolean => states.includes(status);

export class SceneAutosave {
  state: SceneSaveState;
  private baseline: string;
  private savedScene: Scene;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private forbidden = false;
  private holds = 0;
  private suspended = false;
  private uncertain: UncertainAttempt | null = null;
  private pending: Promise<void> | null = null;
  private requestId: string = crypto.randomUUID();
  private identityPayload: string | null = null;
  private save: (scene: Scene, expectedSeq: number, requestId: string) => Promise<ManageResult<SavedScene>>;
  private changed: (state: SceneSaveState) => void;
  private committed: () => void;
  constructor(
    document: SceneAutosaveDocument,
    save: (scene: Scene, expectedSeq: number, requestId: string) => Promise<ManageResult<SavedScene>>,
    changed: (state: SceneSaveState) => void,
    committed: () => void,
  ) {
    this.save = save;
    this.changed = changed;
    this.committed = committed;
    this.baseline = canonicalScene(document.scene);
    this.savedScene = document.scene;
    this.state = {
      revisionId: document.revisionId,
      seq: document.seq,
      seenSeq: document.seq,
      headSeq: document.seq,
      publishedSeq: document.publishedSeq,
      scene: document.scene,
      status: "saved",
      dirty: false,
      publish: publishStateOf(document.seq, document.publishedSeq),
      publishFailure: null,
    };
  }
  private publish(patch: Partial<SceneSaveState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    this.changed(this.state);
  }
  private paused(): boolean {
    return this.holds > 0 || this.suspended;
  }
  private schedule() {
    clearTimeout(this.timer);
    if (this.paused()) return;
    if (this.state.dirty || this.uncertain !== null)
      this.timer = setTimeout(() => {
        void this.flush();
      }, AUTOSAVE_MS);
  }
  change(scene: Scene) {
    if (this.disposed || inStates(IGNORED_EDITS, this.state.status)) return;
    const serialized = canonicalScene(scene);
    if (serialized === this.baseline && !this.state.dirty && this.state.status === "saved") return;
    const dirty = serialized !== this.baseline;
    const blocked = inStates(HELD_EDITS, this.state.status);
    this.publish({
      scene: dirty ? scene : this.savedScene,
      dirty,
      ...(blocked ? {} : { status: dirty ? "unsaved" : "saved" }),
    });
    if (blocked) return;
    if (unlocksSavedFrame(this.savedScene, scene)) void this.flush();
    else this.schedule();
  }
  flush(force = false): Promise<void> {
    const run = this.runFlush(force);
    const tracked: Promise<void> = run.finally(() => {
      if (this.pending === tracked) this.pending = null;
    });
    this.pending = tracked;
    return run;
  }
  hold() {
    this.holds += 1;
    clearTimeout(this.timer);
  }
  private async runFlush(force = false) {
    if (this.pending !== null) await this.pending;
    if (this.disposed || this.forbidden || this.paused()) return;
    const replay = this.uncertain;
    if (
      replay === null &&
      (force ? !inStates(FLUSHABLE, this.state.status) : !this.state.dirty || !inStates(FLUSHABLE, this.state.status))
    )
      return;
    clearTimeout(this.timer);
    if (replay !== null) {
      await this.replayUncertain();
      return;
    }
    const scene = sceneSaveStepOf(this.savedScene, force ? this.savedScene : this.state.scene);
    const serialized = canonicalScene(scene);
    if (this.identityPayload !== serialized) {
      this.requestId = crypto.randomUUID();
      this.identityPayload = serialized;
    }
    const requestId = this.requestId;
    const expectedSeq = this.state.seq;
    this.publish({ status: "saving", code: undefined });
    let result: ManageResult<SavedScene>;
    try {
      result = await this.save(scene, expectedSeq, requestId);
    } catch {
      result = { ok: false, code: "network", error: "Save failed", signInRequired: false };
    }
    if (this.disposed) return;
    if (!result.ok) {
      if (MAY_HAVE_LANDED(result.code)) this.uncertain = { requestId, scene, payload: serialized, seq: expectedSeq };
      this.reject(result.code);
      return;
    }
    this.confirmed(scene, serialized, requestId, result.value);
  }
  private async replayUncertain(): Promise<boolean | null> {
    const attempt = this.uncertain;
    if (attempt === null) return null;
    clearTimeout(this.timer);
    this.publish({ status: "saving", code: undefined });
    let result: ManageResult<SavedScene>;
    try {
      result = await this.save(attempt.scene, attempt.seq, attempt.requestId);
    } catch {
      result = { ok: false, code: "network", error: "Save failed", signInRequired: false };
    }
    if (this.disposed) return null;
    if (!result.ok) {
      this.reject(result.code);
      return false;
    }
    this.confirmed(attempt.scene, attempt.payload, attempt.requestId, result.value);
    return true;
  }
  private confirmed(scene: Scene, serialized: string, requestId: string, value: SavedScene) {
    this.requestId = requestId;
    this.identityPayload = serialized;
    this.uncertain = null;
    this.baseline = serialized;
    this.savedScene = scene;
    const dirty = canonicalScene(this.state.scene) !== serialized;
    const seq = Math.max(this.state.seq, value.seq);
    const seenSeq = value.seq === this.state.seenSeq + 1 ? value.seq : this.state.seenSeq;
    const headSeq = Math.max(seq, value.headSeq ?? value.seq);
    const behind = headSeq > seq;
    this.publish({
      revisionId: value.revisionId,
      seq,
      seenSeq,
      headSeq,
      publishedSeq: value.publishedSeq,
      dirty,
      status: behind ? "stale" : dirty ? "unsaved" : "saved",
      publish: value.publish,
      publishFailure: value.publishFailure,
      ...(behind ? { code: "head_moved" } : {}),
    });
    this.committed();
    this.schedule();
  }
  async resolveUncertain(): Promise<UncertainResolution> {
    if (this.disposed || this.forbidden) return "none";
    if (this.pending !== null) await this.pending;
    if (this.uncertain === null) return "none";
    const run = this.replayUncertain();
    this.pending = run.then(
      () => {},
      () => {},
    );
    try {
      const settled = await run;
      if (settled === null) return "none";
      if (settled) return "settled";
      return this.uncertain === null ? "refused" : "unresolved";
    } finally {
      this.pending = null;
    }
  }
  reattach(changed: (state: SceneSaveState) => void, committed: () => void) {
    this.changed = changed;
    this.committed = committed;
    this.changed(this.state);
    if (this.state.dirty || this.uncertain !== null) this.schedule();
  }
  park() {
    clearTimeout(this.timer);
    this.changed = () => {};
    this.committed = () => {};
  }
  release() {
    if (this.holds > 0) this.holds -= 1;
    if (!this.paused()) this.schedule();
  }
  suspend() {
    this.suspended = true;
    clearTimeout(this.timer);
  }
  resumeWriting() {
    this.suspended = false;
    this.schedule();
  }
  withdraw(code: string) {
    clearTimeout(this.timer);
    this.suspended = true;
    this.uncertain = null;
    this.publish({ status: "readonly", code });
  }
  async retryNow() {
    if (this.state.status !== "error") return;
    this.publish({ status: "unsaved", code: undefined });
    await this.flush();
  }
  retry() {
    void this.retryNow();
  }
  retryPublish(): void {
    if (this.state.publish !== "failed") return;
    void this.flush(true);
  }
  private raiseBase(seq: number, seenSeq: number) {
    if (this.disposed || !Number.isSafeInteger(seq) || seq <= this.state.seq) return;
    if (this.state.status === "conflict" || this.state.status === "readonly") return;
    this.publish({
      seq,
      seenSeq,
      headSeq: Math.max(seq, this.state.headSeq),
      ...(this.state.publish === "failed" ? {} : { publish: publishStateOf(seq, this.state.publishedSeq) }),
    });
  }
  raiseWriteBase(seq: number) {
    this.raiseBase(seq, this.state.seenSeq);
  }
  adoptSeq(seq: number) {
    const next = seq;
    const seenSeq = next === this.state.seenSeq + 1 ? next : this.state.seenSeq;
    this.raiseBase(seq, seenSeq);
  }
  reject(code: string) {
    clearTimeout(this.timer);
    if (!MAY_HAVE_LANDED(code)) this.uncertain = null;
    if (code === "forbidden") this.forbidden = true;
    this.publish({
      code,
      status: code === "forbidden" ? "readonly" : code === "concurrent_edit" ? "conflict" : "error",
    });
  }
  beginReload(): boolean {
    if (this.disposed || inStates(BLOCKED_RELOAD, this.state.status)) return false;
    clearTimeout(this.timer);
    this.publish({ status: "restoring" });
    return true;
  }
  get savedBase(): Scene {
    return this.savedScene;
  }
  get settledBase(): Scene | null {
    if (this.disposed || this.forbidden || this.uncertain !== null || this.pending !== null) return null;
    if (this.holds > 0 || this.suspended) return null;
    const agentConflict = this.state.status === "conflict" && this.state.code === "concurrent_edit";
    if (!agentConflict && !inStates(ABSORBABLE, this.state.status)) return null;
    return this.savedScene;
  }
  absorb(document: SceneAutosaveDocument, scene: Scene): boolean {
    if (this.settledBase === null || document.seq <= this.state.seq) return false;
    clearTimeout(this.timer);
    this.baseline = canonicalScene(document.scene);
    this.savedScene = document.scene;
    const dirty = canonicalScene(scene) !== this.baseline;
    const headSeq = Math.max(document.seq, this.state.headSeq);
    const behind = headSeq > document.seq;
    this.publish({
      scene,
      seq: document.seq,
      seenSeq: document.seq,
      headSeq,
      publishedSeq: document.publishedSeq,
      revisionId: document.revisionId,
      dirty,
      code: behind ? "head_moved" : undefined,
      status: behind ? "stale" : dirty ? "unsaved" : "saved",
      publish: publishStateOf(document.seq, document.publishedSeq),
      publishFailure: null,
    });
    this.schedule();
    return true;
  }
  replace(document: SceneAutosaveDocument) {
    clearTimeout(this.timer);
    this.baseline = canonicalScene(document.scene);
    this.savedScene = document.scene;
    this.requestId = crypto.randomUUID();
    this.identityPayload = null;
    this.uncertain = null;
    this.publish({
      scene: document.scene,
      seq: document.seq,
      seenSeq: document.seq,
      headSeq: document.seq,
      publishedSeq: document.publishedSeq,
      revisionId: document.revisionId,
      dirty: false,
      code: undefined,
      publish: publishStateOf(document.seq, document.publishedSeq),
      publishFailure: null,
      status: this.forbidden ? "readonly" : "saved",
    });
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
  }
}
