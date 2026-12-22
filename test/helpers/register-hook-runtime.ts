import { mock } from "bun:test";

import * as runtime from "./canvas-hook-runtime.mjs";

mock.module("react", () => runtime);
