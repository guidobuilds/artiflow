import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_DRIZZLE = fileURLToPath(new URL("../../drizzle", import.meta.url));
const HISTORY_SQL = readFileSync(new URL("../fixtures/docs-v2/history-migration.sql", import.meta.url), "utf8");
export const HISTORY_MIGRATION_TAG = "0042_docs_v2_history";

export function stageHistoryMigrations(): string {
  const folder = mkdtempSync(join(tmpdir(), "artiflow-d7-migrations-"));
  cpSync(REPO_DRIZZLE, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  if (!journal.entries.some((entry) => entry.tag === HISTORY_MIGRATION_TAG)) {
    writeFileSync(join(folder, `${HISTORY_MIGRATION_TAG}.sql`), HISTORY_SQL);
    journal.entries.push({
      idx: journal.entries.length,
      version: "7",
      when: 1797810000000,
      tag: HISTORY_MIGRATION_TAG,
      breakpoints: true,
    });
    writeFileSync(journalPath, JSON.stringify(journal));
  }
  return folder;
}

export function removeStagedHistoryMigrations(folder: string): void {
  rmSync(folder, { recursive: true, force: true });
}
