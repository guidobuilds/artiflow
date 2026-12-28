#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const probePath = path.join(root, "test", "html-pdf-runtime-probe.ts");
const profilePath = path.join(root, "docker", "print-seccomp.json");
const composePath = path.join(root, "docker-compose.prod.yml");

const fail = (message, output) => {
  console.error(`verify-print-runtime: ${message}`);
  if (output !== undefined && output.trim().length > 0) {
    const lines = output.trim().split("\n");
    for (const line of lines.slice(-40)) console.error(line);
  }
};

const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

const parseArgs = (argv) => {
  let printImage = null;
  let apiImage = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const take = (name) => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${name} requires a tag`);
      index += 1;
      return value;
    };
    if (arg === "--print-image") {
      printImage = take("--print-image");
      continue;
    }
    if (arg === "--api-image") {
      apiImage = take("--api-image");
      continue;
    }
    if (arg.startsWith("--print-image=")) {
      printImage = arg.slice("--print-image=".length);
      if (printImage.length === 0) throw new Error("--print-image requires a tag");
      continue;
    }
    if (arg.startsWith("--api-image=")) {
      apiImage = arg.slice("--api-image=".length);
      if (apiImage.length === 0) throw new Error("--api-image requires a tag");
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return { printImage, apiImage };
};

const docker = (args, options = {}) =>
  spawnSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });

const outputOf = (result) => [result.stdout ?? "", result.stderr ?? ""].filter(Boolean).join("\n");

const lastJson = (stdout, label) => {
  const lines = (stdout ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1);
  if (last === undefined) throw new Error(`${label} produced no result`);
  try {
    return JSON.parse(last);
  } catch (error) {
    throw new Error(`${label} returned invalid JSON: ${error.message}`);
  }
};

const sleep = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const verifyPolicy = () => {
  const apiDockerfile = readFileSync(path.join(root, "docker", "api.Dockerfile"), "utf8");
  const printDockerfile = readFileSync(path.join(root, "docker", "print.Dockerfile"), "utf8");
  const htmlPdf = readFileSync(path.join(root, "apps", "api", "src", "adapters", "print", "html-pdf.ts"), "utf8");
  const service = readFileSync(path.join(root, "apps", "api", "src", "adapters", "print", "service.ts"), "utf8");
  const contract = readFileSync(path.join(root, "apps", "api", "src", "adapters", "print", "contract.ts"), "utf8");
  const chromium = readFileSync(path.join(root, "apps", "api", "src", "adapters", "print", "chromium.ts"), "utf8");
  expect(
    !/ms-playwright|playwright-core\/cli|chromium|ARTIFLOW_PDF_CHROMIUM_SANDBOX/i.test(apiDockerfile),
    "the API Dockerfile must not provision Chromium or disable the sandbox",
  );
  expect(
    printDockerfile.includes("playwright-core/cli.js install") && printDockerfile.includes("fonts-noto-cjk"),
    "the print Dockerfile must provision Chromium and fonts",
  );
  expect(
    !/ARTIFLOW_PDF_CHROMIUM_SANDBOX|--no-sandbox/.test(printDockerfile),
    "the print image must not disable the Chromium sandbox",
  );
  expect(
    htmlPdf.includes("chromiumLaunchOptions(target, timeoutMs)") &&
      !htmlPdf.includes("ARTIFLOW_PDF_CHROMIUM_SANDBOX") &&
      !contract.includes("chromiumSandbox"),
    "the print engine must always launch Chromium with the sandbox and expose no override",
  );
  expect(!service.includes("chromiumSandbox"), "the print service must not carry a sandbox override");
  expect(
    chromium.includes("chromiumSandbox: true") && !chromium.includes("--no-sandbox"),
    "Chromium must always launch with the sandbox and never with --no-sandbox",
  );

  const config = docker(["compose", "-f", composePath, "config", "--format", "json"], {
    env: {
      ...process.env,
      ARTIFLOW_PROD_ENV_FILE: "/dev/null",
      ARTIFLOW_VERSION: "check",
      ARTIFLOW_SITE_ADDRESS: ":80",
    },
  });
  if (config.status !== 0) throw new Error(`docker compose config failed: ${outputOf(config)}`);
  let parsed;
  try {
    parsed = JSON.parse(config.stdout);
  } catch (error) {
    throw new Error(`docker compose config returned invalid JSON: ${error.message}`);
  }
  const print = parsed.services?.print;
  const api = parsed.services?.api;
  expect(print, "docker-compose.prod.yml is missing the print service");
  expect(api, "docker-compose.prod.yml is missing the api service");
  expect(print.user === "1000:1000", "the print service must run as uid 1000");
  expect(print.network_mode === "none", "the print service must run with network_mode: none");
  expect(print.read_only === true, "the print service must have a read-only root filesystem");
  expect(
    Array.isArray(print.cap_drop) && print.cap_drop.includes("ALL"),
    "the print service must drop all capabilities",
  );
  expect(print.privileged !== true, "the print service must not be privileged");
  expect(
    Array.isArray(print.security_opt) &&
      print.security_opt.some((entry) => {
        if (typeof entry !== "string" || !entry.startsWith("seccomp=")) return false;
        return path.resolve(root, entry.slice("seccomp=".length)) === profilePath;
      }),
    "the print service must use the scoped seccomp profile",
  );
  expect(
    Array.isArray(print.tmpfs) && print.tmpfs.includes("/tmp:rw,noexec,nosuid,nodev,size=128m"),
    "the print service must mount a bounded, non-executable /tmp tmpfs",
  );
  expect(
    Array.isArray(print.volumes) &&
      print.volumes.length === 1 &&
      print.volumes[0].type === "volume" &&
      print.volumes[0].source === "print-socket" &&
      print.volumes[0].target === "/run/artiflow-print",
    "the print service must mount only the dedicated socket volume",
  );
  expect(print.env_file === undefined && print.environment === undefined, "the print service must have no secrets");
  expect(print.ports === undefined && print.expose === undefined, "the print service must publish no ports");
  expect(Number(print.mem_limit) === 512 * 1024 * 1024, "the print service memory limit must be 512 MiB");
  expect(Number(print.memswap_limit) === 512 * 1024 * 1024, "the print service swap limit must be 512 MiB");
  expect(Number(print.cpus) === 1, "the print service CPU limit must be 1");
  expect(Number(print.pids_limit) === 128, "the print service pids limit must be 128");
  expect(
    Array.isArray(print.healthcheck?.test) && print.healthcheck.test[0] === "CMD-SHELL",
    "the print service must define a socket healthcheck",
  );
  expect(
    api.environment?.ARTIFLOW_PRINT_SOCKET === "/run/artiflow-print/print.sock",
    "the API service must point at the print socket",
  );
  expect(
    api.environment?.ARTIFLOW_PDF_CHROMIUM_SANDBOX === undefined,
    "the API service must not disable the Chromium sandbox",
  );
  expect(
    Array.isArray(api.volumes) &&
      api.volumes.some((entry) => entry.source === "print-socket" && entry.target === "/run/artiflow-print") &&
      api.volumes.some((entry) => entry.source === "storage-data"),
    "the API service must mount the socket volume alongside storage",
  );
  expect(api.depends_on?.print === undefined, "the API service must stay up without the print service");
};

const main = () => {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
    return 2;
  }

  const version = docker(["version", "--format", "{{.Server.Version}}"]);
  if (version.status !== 0) {
    fail("Docker daemon is not available", outputOf(version));
    return 1;
  }

  try {
    verifyPolicy();
  } catch (error) {
    fail(`policy check failed: ${error.message}`);
    return 1;
  }

  const suffix = `${process.pid}-${Date.now()}`;
  const builtPrint = options.printImage === null;
  const builtApi = options.apiImage === null;
  const printImage = options.printImage ?? `artiflow-print-check:${suffix}`;
  const apiImage = options.apiImage ?? `artiflow-api-check:${suffix}`;
  const serviceName = `artiflow-print-check-service-${suffix}`;
  const probeName = `artiflow-print-check-probe-${suffix}`;
  const failName = `artiflow-print-check-fail-${suffix}`;
  const volume = `artiflow-print-check-sock-${suffix}`;
  const failVolume = `artiflow-print-check-fail-${suffix}`;
  const bundled = spawnSync("bun", ["build", probePath, "--target=bun"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (bundled.status !== 0) {
    fail("could not bundle the probe; run bun install first", bundled.error?.message ?? bundled.stderr);
    return 1;
  }
  const probeSource = bundled.stdout;
  const restrictedDir = mkdtempSync(path.join(os.tmpdir(), "artiflow-print-seccomp-"));
  const restrictedProfile = path.join(restrictedDir, "seccomp.json");

  try {
    if (builtPrint) {
      const build = docker(
        ["build", "--file", path.join(root, "docker", "print.Dockerfile"), "--tag", printImage, root],
        {
          timeout: 900_000,
        },
      );
      if (build.status !== 0) {
        fail("print image build failed", outputOf(build));
        return 1;
      }
    } else if (docker(["image", "inspect", printImage]).status !== 0) {
      fail(`print image ${printImage} is not available locally`);
      return 1;
    }
    if (builtApi) {
      const build = docker(["build", "--file", path.join(root, "docker", "api.Dockerfile"), "--tag", apiImage, root], {
        timeout: 900_000,
      });
      if (build.status !== 0) {
        fail("API image build failed", outputOf(build));
        return 1;
      }
    } else if (docker(["image", "inspect", apiImage]).status !== 0) {
      fail(`API image ${apiImage} is not available locally`);
      return 1;
    }

    const volumeCreate = docker(["volume", "create", volume]);
    if (volumeCreate.status !== 0) {
      fail("could not create the socket volume", outputOf(volumeCreate));
      return 1;
    }
    const started = docker([
      "run",
      "-d",
      "--name",
      serviceName,
      "--label",
      "artiflow.print-check=1",
      "--user",
      "1000:1000",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      `seccomp=${profilePath}`,
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,nodev,size=128m",
      "--memory",
      "512m",
      "--memory-swap",
      "512m",
      "--cpus",
      "1",
      "--pids-limit",
      "128",
      "-v",
      `${volume}:/run/artiflow-print`,
      printImage,
    ]);
    if (started.status !== 0) {
      fail("could not start the print service", outputOf(started));
      return 1;
    }

    const inspected = docker(["inspect", "--format", "{{json .HostConfig}}", serviceName]);
    if (inspected.status !== 0) {
      fail("could not inspect the print service", outputOf(inspected));
      return 1;
    }
    const hostConfig = JSON.parse(inspected.stdout.trim());
    expect(hostConfig.Privileged === false, "runtime print container must not be privileged");
    expect(hostConfig.ReadonlyRootfs === true, "runtime print container must be read-only");
    expect(hostConfig.NetworkMode === "none", "runtime print container must have no network");
    expect(Number(hostConfig.Memory) === 512 * 1024 * 1024, "runtime memory limit not applied");
    expect(Number(hostConfig.MemorySwap) === 512 * 1024 * 1024, "runtime swap limit not applied");
    expect(Number(hostConfig.NanoCpus) === 1_000_000_000, "runtime CPU limit not applied");
    expect(Number(hostConfig.PidsLimit) === 128, "runtime pids limit not applied");
    expect(
      Array.isArray(hostConfig.CapDrop) && hostConfig.CapDrop.includes("ALL"),
      "runtime capabilities were not dropped",
    );

    let ready = false;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (docker(["exec", serviceName, "test", "-S", "/run/artiflow-print/print.sock"]).status === 0) {
        ready = true;
        break;
      }
      const running = docker(["inspect", "-f", "{{.State.Running}}", serviceName]);
      if (running.stdout.trim() !== "true") {
        const logs = docker(["logs", serviceName]);
        fail("the print service exited before creating its socket", outputOf(logs));
        return 1;
      }
      sleep(250);
    }
    if (!ready) {
      const logs = docker(["logs", serviceName]);
      fail("the print service did not create its socket in time", outputOf(logs));
      return 1;
    }

    const modes = docker([
      "exec",
      serviceName,
      "stat",
      "-c",
      "%a %u:%g",
      "/run/artiflow-print/print.sock",
      "/run/artiflow-print",
    ]);
    if (modes.status !== 0) {
      fail("could not read socket permissions", outputOf(modes));
      return 1;
    }
    const [socketMode, directoryMode] = modes.stdout.trim().split("\n");
    expect(socketMode === "600 1000:1000", `unexpected socket ownership/mode: ${socketMode}`);
    expect(directoryMode === "700 1000:1000", `unexpected socket directory ownership/mode: ${directoryMode}`);

    const fontsForChar = (codepoint) => {
      const result = docker(["exec", serviceName, "fc-list", `:charset=${codepoint}`, "-f", "%{file}\n"]);
      if (result.status !== 0) throw new Error(`fc-list failed for ${codepoint}: ${outputOf(result)}`);
      return (result.stdout ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    };
    const latinFonts = fontsForChar("00f1");
    const cjkFonts = fontsForChar("65e5");
    const greekFonts = fontsForChar("03b5");
    const emojiFonts = fontsForChar("1f680");
    expect(latinFonts.length > 0, "no font covers ñ");
    expect(
      cjkFonts.some((file) => /noto|cjk|wqy|ipa/i.test(file)),
      "no CJK font covers 日",
    );
    expect(greekFonts.length > 0, "no font covers ε");
    expect(
      emojiFonts.some((file) => /emoji/i.test(file)),
      "no emoji font covers 🚀",
    );

    const probeRun = docker(
      [
        "run",
        "--rm",
        "-i",
        "--name",
        probeName,
        "--label",
        "artiflow.print-check=1",
        "--user",
        "1000:1000",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=64m",
        "-e",
        "ARTIFLOW_PRINT_SOCKET=/run/artiflow-print/print.sock",
        "-v",
        `${volume}:/run/artiflow-print`,
        apiImage,
        "bun",
        "-",
      ],
      { input: probeSource, timeout: 240_000 },
    );
    if (probeRun.error !== undefined) {
      fail(`probe container failed: ${probeRun.error.message}`, outputOf(probeRun));
      return 1;
    }
    if (probeRun.status !== 0) {
      fail(`in-container print probe exited with ${String(probeRun.status)}`, outputOf(probeRun));
      return 1;
    }
    const summary = lastJson(probeRun.stdout, "in-container print probe");
    expect(summary.ok === true, `probe result is not ok: ${JSON.stringify(summary)}`);
    expect(summary.uid !== 0 && summary.uid !== undefined, "probe ran as root");
    expect(summary.apiImage?.chromiumExecutableAbsent === true, "API image exposed Chromium");
    expect(summary.apiImage?.sandboxDisabledEnv === false, "API image disabled the sandbox");
    expect(summary.apiImage?.playwrightPathAbsent === true, "API image exposed a Playwright browser path");
    expect(summary.document?.pages >= 3 && summary.document?.bytes > 0, "probe PDF was not valid");

    const cleanupScript = `
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
const pids = [];
for (const entry of readdirSync("/proc")) {
  if (!/^\\d+$/.test(entry)) continue;
  let exe = "";
  let comm = "";
  try { exe = readlinkSync("/proc/" + entry + "/exe"); } catch {}
  try { comm = readFileSync("/proc/" + entry + "/comm", "utf8").trim(); } catch {}
  if (exe.includes("/ms-playwright") || exe.includes("chrome-headless-shell") || comm.includes("chrome")) {
    pids.push(Number(entry));
  }
}
const profiles = readdirSync("/tmp").filter((name) => name.startsWith("playwright_chromiumdev_profile-"));
console.log(JSON.stringify({ pids, profiles }));
`;
    let cleanup = { pids: [-1], profiles: ["pending"] };
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const check = docker(["exec", serviceName, "node", "--input-type=module", "-e", cleanupScript]);
      if (check.status !== 0) {
        fail("could not inspect print service cleanup state", outputOf(check));
        return 1;
      }
      cleanup = lastJson(check.stdout, "cleanup check");
      if (cleanup.pids.length === 0 && cleanup.profiles.length === 0) break;
      sleep(250);
    }
    expect(cleanup.pids.length === 0, `leftover Chromium processes: ${cleanup.pids.join(",")}`);
    expect(cleanup.profiles.length === 0, `leftover Chromium profiles: ${cleanup.profiles.join(",")}`);

    const stopped = docker(["stop", "-t", "15", serviceName]);
    if (stopped.status !== 0) {
      fail("could not stop the print service", outputOf(stopped));
      return 1;
    }
    docker(["rm", "-f", serviceName]);
    const socketRemoved = docker([
      "run",
      "--rm",
      "--user",
      "1000:1000",
      "-v",
      `${volume}:/run/artiflow-print`,
      apiImage,
      "sh",
      "-c",
      "test ! -e /run/artiflow-print/print.sock",
    ]);
    if (socketRemoved.status !== 0) {
      fail("the print service left its socket behind after shutdown", outputOf(socketRemoved));
      return 1;
    }

    const unavailableScript = `
import { createPrintClient, HtmlPdfError } from "/app/apps/api/src/adapters/print/client.ts";
const client = createPrintClient({ timeoutMs: 2000 });
let ok = false;
let code = null;
try {
  await client.print("<p>x</p>");
} catch (error) {
  ok = error instanceof HtmlPdfError && error.code === "unavailable";
  code = error instanceof HtmlPdfError ? error.code : String(error);
}
await client.close();
console.log(JSON.stringify({ ok, code }));
`;
    const unavailableRun = docker(
      [
        "run",
        "--rm",
        "-i",
        "--user",
        "1000:1000",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=64m",
        "-e",
        "ARTIFLOW_PRINT_SOCKET=/run/artiflow-print/print.sock",
        "-v",
        `${volume}:/run/artiflow-print`,
        apiImage,
        "bun",
        "-",
      ],
      { input: unavailableScript, timeout: 60_000 },
    );
    if (unavailableRun.status !== 0) {
      fail("unavailable-service check failed to run", outputOf(unavailableRun));
      return 1;
    }
    const unavailable = lastJson(unavailableRun.stdout, "unavailable-service check");
    expect(unavailable.ok === true, `unavailable service did not map to unavailable: ${JSON.stringify(unavailable)}`);

    const policyProfile = JSON.parse(readFileSync(profilePath, "utf8"));
    policyProfile.syscalls = policyProfile.syscalls
      .map((rule) => ({
        ...rule,
        names: rule.names.filter((name) => name !== "unshare" && name !== "chroot"),
      }))
      .filter((rule) => rule.names.length > 0);
    writeFileSync(restrictedProfile, JSON.stringify(policyProfile));
    const failVolumeCreate = docker(["volume", "create", failVolume]);
    if (failVolumeCreate.status !== 0) {
      fail("could not create the fail-closed volume", outputOf(failVolumeCreate));
      return 1;
    }
    const failClosed = docker(
      [
        "run",
        "--rm",
        "--name",
        failName,
        "--label",
        "artiflow.print-check=1",
        "--user",
        "1000:1000",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        `seccomp=${restrictedProfile}`,
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=128m",
        "--memory",
        "512m",
        "--memory-swap",
        "512m",
        "--cpus",
        "1",
        "--pids-limit",
        "128",
        "-v",
        `${failVolume}:/run/artiflow-print`,
        printImage,
      ],
      { timeout: 45_000 },
    );
    const failOutput = outputOf(failClosed);
    expect(
      failClosed.status !== 0 && failClosed.status !== null,
      "the print service started without a working sandbox instead of failing closed",
    );
    expect(
      failOutput.includes("refusing to start without a working Chromium sandbox"),
      `the print service did not report the sandbox failure explicitly: ${failOutput.trim().split("\n").slice(-5).join(" | ")}`,
    );
    expect(!failOutput.includes("ready on"), "the print service became ready without a working sandbox");
    const failSocket = docker([
      "run",
      "--rm",
      "--user",
      "1000:1000",
      "-v",
      `${failVolume}:/run/artiflow-print`,
      apiImage,
      "sh",
      "-c",
      "test ! -e /run/artiflow-print/print.sock",
    ]);
    expect(failSocket.status === 0, "the print service created a socket without a working sandbox");

    console.log(
      `verify-print-runtime: ok — print ${printImage}, api ${apiImage}; uid ${summary.uid}, socket 600, ` +
        `service policy enforced (network none, read-only, cap drop ALL, seccomp ${path.basename(profilePath)}, ` +
        `512 MiB / 1 CPU / 128 pids), ` +
        `fonts latin=${path.basename(latinFonts[0])} cjk=${path.basename(cjkFonts.find((file) => /noto/i.test(file)) ?? cjkFonts[0])} ` +
        `greek=${path.basename(greekFonts[0])} emoji=${path.basename(emojiFonts.find((file) => /emoji/i.test(file)) ?? emojiFonts[0])}, ` +
        `${summary.document.pages} pages in ${summary.document.durationMs} ms (${summary.document.bytes} bytes), ` +
        `queue and timeout recovery ok, 0 leaked processes or profiles, socket removed, ` +
        `unavailable mapped, sandbox fail-closed ok`,
    );
    return 0;
  } catch (error) {
    fail(error.message);
    const logs = docker(["logs", serviceName]);
    if (logs.status === 0 && outputOf(logs).trim().length > 0) fail("print service logs", outputOf(logs));
    return 1;
  } finally {
    docker(["rm", "-f", serviceName]);
    docker(["rm", "-f", probeName]);
    docker(["rm", "-f", failName]);
    docker(["volume", "rm", "-f", volume]);
    docker(["volume", "rm", "-f", failVolume]);
    rmSync(restrictedDir, { recursive: true, force: true });
    if (builtPrint) docker(["image", "rm", "-f", printImage]);
    if (builtApi) docker(["image", "rm", "-f", apiImage]);
  }
};

process.exitCode = main();
