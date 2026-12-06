import type { CommandDef } from "../core/command.ts";
import { configCommands } from "./config.ts";
import { doctorCommands } from "./doctor.ts";
import { versionCommands } from "./version.ts";

export const COMMANDS: CommandDef[] = [...versionCommands, ...configCommands, ...doctorCommands];
