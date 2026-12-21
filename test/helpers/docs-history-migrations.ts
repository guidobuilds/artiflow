import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_DRIZZLE = fileURLToPath(new URL("../../drizzle", import.meta.url));
const HISTORY_SQL = readFileSync(new URL("../fixtures/docs/history-migration.sql", import.meta.url), "utf8");
const HISTORY_TAG_BASE = "docs_v2_history_fixture";

type JournalEntry = { idx: number; version: string; when: number; tag: string; breakpoints: boolean };

const hasHistoryTablesMigration = (folder: string, entries: readonly JournalEntry[]): boolean =>
  entries.some((entry) => {
    const sqlPath = join(folder, `${entry.tag}.sql`);
    if (!existsSync(sqlPath)) return false;
    const sql = readFileSync(sqlPath, "utf8");
    return (
      (sql.includes('CREATE TABLE "documentVersions"') && sql.includes('CREATE TABLE "documentProtectionEvents"')) ||
      (sql.includes('CREATE TABLE "documentV2Versions"') &&
        sql.includes('CREATE TABLE "documentV2ProtectionEvents"'))
    );
  });

const freeFixtureTag = (entries: readonly JournalEntry[]): string => {
  const tags = new Set(entries.map((entry) => entry.tag));
  if (!tags.has(HISTORY_TAG_BASE)) return HISTORY_TAG_BASE;
  let suffix = 2;
  while (tags.has(`${HISTORY_TAG_BASE}_${suffix}`)) suffix += 1;
  return `${HISTORY_TAG_BASE}_${suffix}`;
};

export function stageHistoryMigrations(sourceDrizzle: string = REPO_DRIZZLE): string {
  const folder = mkdtempSync(join(tmpdir(), "artiflow-d7-migrations-"));
  cpSync(sourceDrizzle, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: JournalEntry[] };
  if (!hasHistoryTablesMigration(folder, journal.entries)) {
    const tag = freeFixtureTag(journal.entries);
    writeFileSync(join(folder, `${tag}.sql`), HISTORY_SQL);
    journal.entries = journal.entries.map((entry, index) => ({ ...entry, idx: index }));
    const maxWhen = journal.entries.reduce((max, entry) => Math.max(max, entry.when), 0);
    journal.entries.push({
      idx: journal.entries.length,
      version: "7",
      when: Math.max(1797810000000, maxWhen + 1),
      tag,
      breakpoints: true,
    });
    writeFileSync(journalPath, JSON.stringify(journal));
  }
  return folder;
}

export function removeStagedHistoryMigrations(folder: string): void {
  rmSync(folder, { recursive: true, force: true });
}
