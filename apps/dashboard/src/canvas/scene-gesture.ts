import { canonicalScene, type Scene } from "@artiflow/domain/scene";

export type GestureOffset = { readonly x: number; readonly y: number };

export type GesturePaint = {
  readonly scene: Scene;
  readonly offset: GestureOffset;
  readonly size: { readonly w: number; readonly h: number } | null;
};

export type GestureWriter = {
  readonly hold: () => void;
  readonly release: () => void;
  readonly change: (scene: Scene) => void;
};

export type GestureSettlement = {
  readonly changed: boolean;
  readonly before: Scene;
  readonly after: Scene;
};

export class SceneGesture {
  private readonly before: Scene;
  private readonly writer: GestureWriter;
  private readonly paint: (frame: GesturePaint) => void;
  private latest: Scene;
  private moved = false;
  private held = false;
  private closed = false;

  constructor({ scene, writer, paint }: { scene: Scene; writer: GestureWriter; paint: (frame: GesturePaint) => void }) {
    this.before = scene;
    this.latest = scene;
    this.writer = writer;
    this.paint = paint;
  }

  get scene(): Scene {
    return this.latest;
  }

  get dragging(): boolean {
    return this.moved;
  }

  move(scene: Scene, offset: GestureOffset, size: { readonly w: number; readonly h: number } | null = null): void {
    if (this.closed) return;
    this.latest = scene;
    if (offset.x !== 0 || offset.y !== 0) this.moved = true;
    if (!this.held) {
      this.held = true;
      this.writer.hold();
    }
    this.paint({ scene, offset, size });
  }

  settle(): GestureSettlement {
    if (this.closed) return { changed: false, before: this.before, after: this.before };
    this.closed = true;
    const changed =
      this.moved && this.latest !== this.before && canonicalScene(this.before) !== canonicalScene(this.latest);
    if (changed) this.writer.change(this.latest);
    if (this.held) {
      this.held = false;
      this.writer.release();
    }
    return { changed, before: this.before, after: this.latest };
  }

  cancel(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.held) {
      this.held = false;
      this.writer.release();
    }
  }
}
