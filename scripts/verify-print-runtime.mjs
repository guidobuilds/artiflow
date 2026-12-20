#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const probePath = path.join(root, "test", "html-pdf-runtime-probe.ts");
const probe = readFileSync(probePath, "utf8");

const fail = (message, output) => {
  console.error(`verify-print-runtime: ${message}`);
  if (output !== undefined && output.trim().length > 0) {
    const lines = output.trim().split("\n");
    for (const line of lines.slice(-40)) console.error(line);
  }
};

const parseArgs = (argv) => {
  let image = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--image") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--image requires a tag");
      }
      image = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--image=")) {
      image = arg.slice("--image=".length);
      if (image.length === 0) throw new Error("--image requires a tag");
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return { image };
};

const docker = (args, options = {}) =>
  spawnSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });

const outputOf = (result) => [result.stdout ?? "", result.stderr ?? ""].filter(Boolean).join("\n");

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

  const suffix = `${process.pid}-${Date.now()}`;
  const image = options.image ?? `artiflow-api-print-check:${suffix}`;
  const container = `artiflow-print-check-${suffix}`;
  const built = options.image === null;

  try {
    if (built) {
      const build = docker(["build", "--file", path.join(root, "docker", "api.Dockerfile"), "--tag", image, root]);
      if (build.status !== 0) {
        fail("API image build failed", outputOf(build));
        return 1;
      }
      console.log(`verify-print-runtime: built ${image}`);
    } else {
      const inspect = docker(["image", "inspect", image]);
      if (inspect.status !== 0) {
        fail(`image ${image} is not available locally`, outputOf(inspect));
        return 1;
      }
    }

    const run = docker(
      [
        "run",
        "--rm",
        "-i",
        "--network",
        "none",
        "--name",
        container,
        "--label",
        "artiflow.print-check=1",
        "-w",
        "/app",
        image,
        "bun",
        "-",
      ],
      { input: probe, timeout: 180_000 },
    );
    if (run.error !== undefined) {
      fail(`container run failed: ${run.error.message}`, outputOf(run));
      return 1;
    }
    if (run.status !== 0) {
      fail(`in-container print check exited with ${String(run.status)}`, outputOf(run));
      return 1;
    }
    const lines = (run.stdout ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const last = lines.at(-1);
    if (last === undefined) {
      fail("in-container print check produced no result", outputOf(run));
      return 1;
    }
    let summary;
    try {
      summary = JSON.parse(last);
    } catch (error) {
      fail(`in-container print check returned invalid JSON: ${error.message}`, outputOf(run));
      return 1;
    }
    if (
      summary.ok !== true ||
      summary.uid === 0 ||
      summary.chromium?.source !== "playwright" ||
      summary.cleanup?.chromiumProcesses !== 0 ||
      summary.cleanup?.leftoverProfiles !== 0
    ) {
      fail("in-container print check result did not satisfy the runtime contract", JSON.stringify(summary));
      return 1;
    }
    console.log(
      `verify-print-runtime: ok — user uid ${summary.uid} on ${summary.platform}/${summary.arch}, ` +
        `chromium source ${summary.chromium.source}, fonts latin=${summary.fonts.latin} cjk=${summary.fonts.cjk} ` +
        `greek=${summary.fonts.greek} emoji=${summary.fonts.emoji}, ` +
        `${summary.document.pages} pages in ${summary.document.durationMs} ms (${summary.document.bytes} bytes), ` +
        `link annotation ok, limits ok, timeout recovery ok, no leaked processes or profiles`,
    );
    return 0;
  } finally {
    docker(["rm", "-f", container]);
    if (built) docker(["image", "rm", image]);
  }
};

process.exitCode = main();
