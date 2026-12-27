import { spawn } from "node:child_process";

const SHIELDED_TIMEOUT = 60_000;

function signalGroup(child, signal) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
  }
}

export function createSupervisor({ env: baseEnv, cwd: baseCwd }) {
  const running = new Set();
  let interrupted = null;
  let containerId = null;

  function launch(command, args, options = {}) {
    const { env = baseEnv, cwd = baseCwd, stdio = ["ignore", "inherit", "inherit"], shielded = false } = options;
    const child = spawn(command, args, {
      cwd,
      env,
      stdio,
      detached: true,
      ...(shielded ? { timeout: SHIELDED_TIMEOUT, killSignal: "SIGKILL" } : {}),
    });
    const entry = { child, stopping: null };
    entry.closed = new Promise((resolve) => {
      child.once("error", (error) => resolve({ code: 1, error }));
      child.once("close", (code, signal) => resolve({ code: code ?? 1, signal }));
    }).finally(() => running.delete(entry));
    if (!shielded) running.add(entry);
    return entry;
  }

  function stop(entry) {
    entry.stopping ??= (async () => {
      signalGroup(entry.child, "SIGINT");
      const force = setTimeout(() => signalGroup(entry.child, "SIGKILL"), 10_000);
      await entry.closed;
      clearTimeout(force);
    })();
    return entry.stopping;
  }

  const stopAll = () => Promise.all([...running].map(stop));

  function throwIfInterrupted() {
    if (interrupted) throw new Error(`interrupted by ${interrupted}`);
  }

  function failure(label, { code, error }) {
    return Object.assign(new Error(`${label} failed: ${error?.message ?? `exit ${code}`}`), { exitCode: code });
  }

  async function run(label, command, args, options) {
    throwIfInterrupted();
    const result = await launch(command, args, options).closed;
    throwIfInterrupted();
    if (result.code !== 0) throw failure(label, result);
  }

  async function shielded(label, command, args) {
    const entry = launch(command, args, { stdio: ["ignore", "pipe", "inherit"], shielded: true });
    let text = "";
    entry.child.stdout?.on("data", (chunk) => (text += chunk));
    const result = await entry.closed;
    if (result.code !== 0) throw failure(label, result);
    return text.trim();
  }

  async function createContainer(image, args) {
    throwIfInterrupted();
    const present = await launch("docker", ["image", "inspect", image], { stdio: "ignore" }).closed;
    if (present.code !== 0) await run("docker pull", "docker", ["pull", image]);
    throwIfInterrupted();
    containerId = await shielded("docker create", "docker", ["create", "--pull=never", ...args, image]);
    throwIfInterrupted();
    return containerId;
  }

  async function close() {
    await stopAll();
    if (containerId !== null) {
      await shielded(`removing the container ${containerId}`, "docker", ["rm", "--force", "--volumes", containerId]);
      containerId = null;
    }
    if (interrupted) process.exitCode ||= 1;
  }

  function handleSignals() {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(signal, () => {
        if (interrupted) return;
        interrupted = signal;
        void stopAll();
      });
    }
  }

  return {
    launch,
    run,
    shielded,
    createContainer,
    close,
    handleSignals,
    throwIfInterrupted,
    get interrupted() {
      return interrupted;
    },
  };
}
