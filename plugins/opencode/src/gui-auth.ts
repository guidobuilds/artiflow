export type ConsentStatus = "idle" | "pending" | "authenticated" | "error";

export interface ConsentSnapshot {
  readonly status: ConsentStatus;
  readonly message: string;
}

export type ConsentRequest = (options: { signal: AbortSignal }) => Promise<{ ok: true } | { error: string }>;

export class ConsentFlow {
  private status: ConsentStatus = "idle";
  private message = "";
  private attempt: AbortController | undefined;
  private readonly request: ConsentRequest;
  private readonly reload: () => void | Promise<void>;
  private readonly changed: (snapshot: ConsentSnapshot) => void;
  constructor(
    request: ConsentRequest,
    reload: () => void | Promise<void>,
    changed: (snapshot: ConsentSnapshot) => void = () => {},
  ) {
    this.request = request;
    this.reload = reload;
    this.changed = changed;
  }
  snapshot(): ConsentSnapshot {
    return { status: this.status, message: this.message };
  }
  async signIn(): Promise<void> {
    if (this.status === "pending") return;
    const attempt = new AbortController();
    this.attempt = attempt;
    this.publish("pending", "");
    try {
      const result = await this.request({ signal: attempt.signal });
      if (this.attempt !== attempt) return;
      this.attempt = undefined;
      if ("error" in result) {
        this.publish("error", `Artiflow sign-in failed: ${result.error}`);
        return;
      }
      this.publish("authenticated", "");
    } catch {
      if (this.attempt !== attempt) return;
      this.attempt = undefined;
      this.publish("error", "Unable to open Artiflow sign-in.");
      return;
    }
    try {
      await this.reload();
    } catch {}
  }
  cancel(): void {
    if (this.status !== "pending") return;
    this.reset();
  }
  reset(): void {
    this.attempt?.abort();
    this.attempt = undefined;
    this.publish("idle", "");
  }
  dispose(): void {
    this.attempt?.abort();
    this.attempt = undefined;
    this.status = "idle";
    this.message = "";
  }
  private publish(status: ConsentStatus, message: string): void {
    if (this.status === status && this.message === message) return;
    this.status = status;
    this.message = message;
    this.changed({ status, message });
  }
}
