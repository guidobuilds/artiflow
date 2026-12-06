import { realIo } from "./core/io.ts";
import { realRunner } from "./core/runner.ts";
import { runArti } from "./run.ts";

process.exitCode = await runArti(process.argv.slice(2), { io: realIo(), runner: realRunner() });
