import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { stageHistoryMigrations, removeStagedHistoryMigrations } from "./helpers/docs-v2-history-migrations.ts";

const REPO_DRIZZLE = fileURLToPath(new URL("../drizzle", import.meta.url));
const HISTORY_SQL_MARKER = 'CREATE TABLE "documentV2Versions"';

type Journal = { entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[] };

const journalOf = (folder: string): Journal => JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8"));

const historyEntries = (folder: string, journal: Journal): string[] =>
  journal.entries
    .filter((entry) => {
      try {
        return readFileSync(join(folder, `${entry.tag}.sql`), "utf8").includes(HISTORY_SQL_MARKER);
      } catch {
        return false;
      }
    })
    .map((entry) => entry.tag);

test("staged history migrations follow a re-chained/renamed integration migration without duplicating fixture SQL", () => {
  const source = mkdtempSync(join(tmpdir(), "artiflow-d7-rename-source-"));
  let staged: string | null = null;
  try {
    cpSync(REPO_DRIZZLE, source, { recursive: true });
    const journalPath = join(source, "meta/_journal.json");
    const journal = journalOf(source);
    const entry = journal.entries.find((candidate) => candidate.tag.includes("docs_v2_history"));
    assert.ok(entry, "the repository carries a docs v2 history migration");
    const renamed = entry.tag.replace(/^\d+_/, "0043_");
    renameSync(join(source, `${entry.tag}.sql`), join(source, `${renamed}.sql`));
    entry.tag = renamed;
    // Simulate the integration train inserting earlier migrations before this one.
    journal.entries = journal.entries.map((candidate, index) => ({ ...candidate, idx: index }));
    writeFileSync(journalPath, JSON.stringify(journal));

    staged = stageHistoryMigrations(source);
    const stagedJournal = journalOf(staged);
    assert.deepEqual(
      stagedJournal.entries.map((candidate) => candidate.tag),
      journal.entries.map((candidate) => candidate.tag),
      "no fixture migration is appended when the repository already has the history tables",
    );
    assert.deepEqual(historyEntries(staged, stagedJournal), [renamed]);
    assert.equal(stagedJournal.entries.length, journal.entries.length);
    assert.equal(
      stagedJournal.entries.some((candidate) => candidate.tag.startsWith("docs_v2_history_fixture")),
      false,
    );
  } finally {
    if (staged !== null) removeStagedHistoryMigrations(staged);
    rmSync(source, { recursive: true, force: true });
  }
});

test("staged history migrations add a uniquely tagged fixture only when the repository lacks the history tables", () => {
  const source = mkdtempSync(join(tmpdir(), "artiflow-d7-missing-source-"));
  let first: string | null = null;
  let second: string | null = null;
  try {
    cpSync(REPO_DRIZZLE, source, { recursive: true });
    const journalPath = join(source, "meta/_journal.json");
    const journal = journalOf(source);
    const entry = journal.entries.find((candidate) => candidate.tag.includes("docs_v2_history"));
    assert.ok(entry);
    rmSync(join(source, `${entry.tag}.sql`), { force: true });
    journal.entries = journal.entries.filter((candidate) => candidate.tag !== entry.tag);
    writeFileSync(journalPath, JSON.stringify(journal));

    first = stageHistoryMigrations(source);
    const firstJournal = journalOf(first);
    const fixtureTag = firstJournal.entries.at(-1)?.tag ?? "";
    assert.equal(fixtureTag, "docs_v2_history_fixture");
    assert.equal(firstJournal.entries.length, journal.entries.length + 1);
    assert.deepEqual(historyEntries(first, firstJournal), ["docs_v2_history_fixture"]);
    assert.equal(
      firstJournal.entries.every((candidate, index) => candidate.idx === index),
      true,
      "the fixture entry keeps journal indices contiguous",
    );

    second = stageHistoryMigrations(first);
    const secondJournal = journalOf(second);
    assert.equal(secondJournal.entries.length, firstJournal.entries.length);
    assert.deepEqual(historyEntries(second, secondJournal), ["docs_v2_history_fixture"]);
  } finally {
    if (first !== null) removeStagedHistoryMigrations(first);
    if (second !== null) removeStagedHistoryMigrations(second);
    rmSync(source, { recursive: true, force: true });
  }
});
