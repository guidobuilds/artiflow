import type { CommandDef } from "../core/command.ts";
import { adminCommands } from "./admin.ts";
import { backupCommands } from "./backup.ts";
import { configCommands } from "./config.ts";
import { dbCommands } from "./db.ts";
import { deployCommands } from "./deploy.ts";
import { doctorCommands } from "./doctor.ts";
import { restoreCommands } from "./restore.ts";
import { userCommands } from "./user.ts";
import { versionCommands } from "./version.ts";

export const COMMANDS: CommandDef[] = [
  ...versionCommands,
  ...configCommands,
  ...doctorCommands,
  ...adminCommands,
  ...userCommands,
  ...dbCommands,
  ...deployCommands,
  ...backupCommands,
  ...restoreCommands,
];
