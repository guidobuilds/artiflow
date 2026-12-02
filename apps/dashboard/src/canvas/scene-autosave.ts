import { canonicalScene, type Scene } from "@artiflow/domain/scene";

import type { ManageResult } from "../auth-client.ts";
import { AUTOSAVE_MS } from "../editor-autosave.ts";
import type { SavedScene, ScenePublishState } from "./scene-api.ts";

export type SceneSaveStatus =
  "saved" | "unsaved" | "saving" | "conflict" | "readonly" | "error" | "restoring" | "stale";

export type SceneSaveState = {
  revisionId: string;
  seq: number;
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
const publishStateOf = (seq: number, publishedSeq: number): ScenePublishState =>
  seq > publishedSeq ? "pending" : "published";
const BLOCKED_RELOAD: readonly SceneSaveStatus[] = [...IN_FLIGHT];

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
    if (!blocked) this.schedule();
  }
  flush(force = false): Promise<void> {
    const run = this.runFlush(force);
    this.pending = run.finally(() => {
      if (this.pending === run) this.pending = null;
    });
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
    const scene = replay === null ? (force ? this.savedScene : this.state.scene) : replay.scene;
    const serialized = canonicalScene(scene);
    if (replay === null && this.identityPayload !== serialized) {
      this.requestId = crypto.randomUUID();
      this.identityPayload = serialized;
    }
    const requestId = replay?.requestId ?? this.requestId;
    const expectedSeq = replay?.seq ?? this.state.seq;
    this.publish({ status: "saving", code: undefined });
    let result: ManageResult<SavedScene>;
    try {
      result = await this.save(scene, expectedSeq, requestId);
    } catch {
      result = { ok: false, code: "network", error: "Save failed", signInRequired: false };
    }
    if (this.disposed) return;
    if (!result.ok) {
      if (replay === null && MAY_HAVE_LANDED(result.code))
        this.uncertain = { requestId, scene, payload: serialized, seq: expectedSeq };
      this.reject(result.code);
      return;
    }
    this.requestId = requestId;
    this.identityPayload = serialized;
    this.uncertain = null;
    this.baseline = serialized;
    this.savedScene = scene;
    const dirty = canonicalScene(this.state.scene) !== serialized;
    const seq = Math.max(this.state.seq, result.value.seq);
    const headSeq = Math.max(seq, result.value.headSeq ?? result.value.seq);
    const behind = headSeq > seq;
    this.publish({
      revisionId: result.value.revisionId,
      seq,
      headSeq,
      publishedSeq: result.value.publishedSeq,
      dirty,
      status: behind ? "stale" : dirty ? "unsaved" : "saved",
      publish: result.value.publish,
      publishFailure: result.value.publishFailure,
      ...(behind ? { code: "head_moved" } : {}),
    });
    this.committed();
    this.schedule();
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
  retry() {
    if (this.state.status !== "error") return;
    this.publish({ status: "unsaved", code: undefined });
    void this.flush();
  }
  retryPublish(): void {
    if (this.state.publish !== "failed") return;
    void this.flush(true);
  }
  adoptSeq(seq: number) {
    if (this.disposed || !Number.isSafeInteger(seq) || seq <= this.state.seq) return;
    if (this.state.status === "conflict" || this.state.status === "readonly") return;
    const next = Math.max(seq, this.state.seq);
    this.publish({
      seq: next,
      headSeq: Math.max(next, this.state.headSeq),
      ...(this.state.publish === "failed" ? {} : { publish: publishStateOf(next, this.state.publishedSeq) }),
    });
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
