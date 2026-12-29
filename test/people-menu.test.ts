import assert from "node:assert/strict";
import { test } from "node:test";

import {
  calendarDay,
  dateEntriesFor,
  dayAfter,
  defaultMenuKey,
  type PeopleStatus,
  type Person,
  peopleMenuModel,
  readDatePeriod,
  spaceClosesMenu,
} from "../apps/dashboard/src/components/people/people-menu-model.ts";

const person = (id: string, name: string): Person => ({ id, name, image: null });
const nora = person("u-nora", "Nora Ellis");
const noah = person("u-noah", "Noah Vidal");
const jose = person("u-jose", "José Guidón");
const olivia = person("u-olivia", "Olivia Park");
const everyone = [jose, noah, nora, olivia];
const now = new Date(2026, 11, 29, 9, 30);

const menu = (
  query: string,
  patch: { people?: Person[]; status?: PeopleStatus; isOwner?: boolean; dates?: { now: Date } | null } = {},
) =>
  peopleMenuModel({
    people: patch.people ?? everyone,
    status: patch.status ?? "ready",
    query,
    viewerId: olivia.id,
    isOwner: patch.isOwner ?? true,
    dates: patch.dates === undefined ? { now } : patch.dates,
  });

const labels = (entries: readonly { label: string }[]) => entries.map((entry) => entry.label);

test("the menu lists people first and then the dates, and marks the current person", () => {
  const model = menu("");
  assert.deepEqual(labels(model.entries), [
    "José Guidón",
    "Noah Vidal",
    "Nora Ellis",
    "Olivia Park (you)",
    "Today",
    "Tomorrow",
    "Choose a date…",
  ]);
  assert.deepEqual(
    model.dates.map((entry) => entry.meta),
    ["Dec 29", "Dec 30", undefined],
  );
  assert.equal(defaultMenuKey(model.entries), "person:u-jose");
  assert.equal(model.announcement, "7 results");
});

test("search matches any part of a name without case or accents, and never the id or the (you) mark", () => {
  assert.deepEqual(labels(menu("gui").people), ["José Guidón"]);
  assert.deepEqual(labels(menu("JOSE").people), ["José Guidón"]);
  assert.deepEqual(labels(menu("nora el").people), ["Nora Ellis"]);
  assert.deepEqual(menu("u-nora").people, []);
  assert.deepEqual(menu("you").people, []);
});

test("people with the same name are told apart without an email", () => {
  const model = menu("ana", { people: [person("aaaa-1111", "Ana Ruiz"), person("bbbb-2222", "ana ruiz")] });
  assert.deepEqual(
    model.people.map((entry) => entry.meta),
    ["ID 1111", "ID 2222"],
  );
  assert.equal(menu("nora").people[0]?.meta, undefined);
});

test("dates follow what was typed after the @", () => {
  const keys = (query: string) => dateEntriesFor(query, now).map((entry) => entry.key);
  assert.deepEqual(keys(""), ["date:today", "date:tomorrow", "date:choose"]);
  assert.deepEqual(keys("tod"), ["date:today"]);
  assert.deepEqual(keys("tom"), ["date:tomorrow"]);
  assert.deepEqual(keys("date"), ["date:today", "date:tomorrow", "date:choose"]);
  assert.deepEqual(keys("nora"), []);
  assert.deepEqual(keys("2027-02-30"), []);
  assert.deepEqual(
    dateEntriesFor("2027-01-15", now).map((entry) => [entry.label, entry.date]),
    [["Jan 15, 2027", "2027-01-15"]],
  );
  assert.deepEqual(menu("today", { dates: null }).entries, []);
});

test("today and tomorrow use the clock of the person, also around midnight and at the end of a year", () => {
  const zone = process.env.TZ;
  try {
    for (const [name, today, tomorrow] of [
      ["Pacific/Auckland", "2027-01-01", "2027-01-02"],
      ["America/Los_Angeles", "2026-12-31", "2027-01-01"],
    ] as const) {
      process.env.TZ = name;
      const moment = new Date("2026-12-31T12:30:00.000Z");
      assert.equal(calendarDay(moment), today, name);
      assert.equal(dayAfter(moment), tomorrow, name);
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  assert.equal(calendarDay(new Date(2026, 11, 31, 23, 59, 59)), "2026-12-31");
  assert.equal(calendarDay(new Date(2027, 0, 1, 0, 0, 0)), "2027-01-01");
});

test("dates work while people load or fail, and retry is never the option Enter takes", () => {
  const loading = menu("", { status: "loading", people: [] });
  assert.equal(loading.loading, true);
  assert.equal(loading.announcement, "Loading people");
  assert.equal(defaultMenuKey(loading.entries), "date:today");
  const failed = menu("", { status: "error", people: [] });
  assert.deepEqual(labels(failed.entries), ["Try again", "Today", "Tomorrow", "Choose a date…"]);
  assert.equal(defaultMenuKey(failed.entries), "date:today");
  assert.equal(defaultMenuKey(menu("nora", { status: "error", people: [] }).entries), null);
  assert.equal(menu("nora", { status: "error", people: [] }).emptyText, null);
});

test("an unshared doc explains why nobody else is listed", () => {
  const alone = { people: [olivia] };
  assert.equal(menu("", alone).note, "Only you have access. Share this doc to mention others.");
  assert.equal(menu("", { ...alone, isOwner: false }).note, "No one else has access.");
  assert.equal(menu("").note, null);
  assert.equal(menu("", { people: [], status: "loading" }).note, null);
});

test("a search without results says so, and a space then closes the menu", () => {
  const none = menu("xyz ");
  assert.equal(none.emptyText, "No matches for “xyz”");
  assert.equal(spaceClosesMenu("xyz ", none), true);
  assert.equal(spaceClosesMenu("xyz", menu("xyz")), false);
  assert.equal(spaceClosesMenu("Nora ", menu("Nora ")), false);
  assert.equal(spaceClosesMenu("Nora El", menu("Nora El")), false);
  assert.equal(spaceClosesMenu(" ", menu(" ")), true);
  assert.equal(spaceClosesMenu("xyz ", menu("xyz ", { status: "loading", people: [] })), false);
});

test("a period needs valid dates and an end on or after the start", () => {
  assert.deepEqual(readDatePeriod("2027-01-15", ""), { ok: true, start: "2027-01-15", end: null });
  assert.deepEqual(readDatePeriod("2027-01-15", "2027-01-15"), { ok: true, start: "2027-01-15", end: "2027-01-15" });
  assert.deepEqual(readDatePeriod("2027-01-15", "2027-01-14"), {
    ok: false,
    error: "The end date cannot be before the start date.",
  });
  assert.equal(readDatePeriod("", "").ok, false);
  assert.equal(readDatePeriod("2027-01-15", "2027-13-01").ok, false);
});

test("two hundred people are filtered and labelled in one pass", () => {
  const people = Array.from({ length: 200 }, (_, index) => person(`id-${index}`, `Person ${index}`));
  assert.equal(menu("", { people }).people.length, 200);
  assert.deepEqual(labels(menu("person 199", { people }).people), ["Person 199"]);
});
