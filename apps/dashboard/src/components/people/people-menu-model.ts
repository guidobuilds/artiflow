import { isDocCalendarDate } from "@artiflow/domain/doc-rich";

import { filterSelectOptions, normalizeSelectText } from "../ui/select-model.ts";

export type Person = { id: string; name: string; image: string | null };

export type PeopleStatus = "loading" | "ready" | "error";

export type PersonEntry = {
  kind: "person";
  key: string;
  label: string;
  meta?: string;
  person: Person;
};

export type DateEntry = {
  kind: "date";
  key: "date:today" | "date:tomorrow" | "date:typed" | "date:choose";
  label: string;
  meta?: string;
  date: string | null;
};

export type RetryEntry = { kind: "retry"; key: "retry"; label: string };

export type PeopleMenuEntry = PersonEntry | DateEntry | RetryEntry;

export type PeopleMenuModel = {
  people: PersonEntry[];
  dates: DateEntry[];
  retry: RetryEntry | null;
  entries: PeopleMenuEntry[];
  loading: boolean;
  note: string | null;
  emptyText: string | null;
  announcement: string;
};

export const LOADING_PEOPLE = "Loading people";
export const PEOPLE_ERROR = "Could not load people.";
export const TRY_AGAIN = "Try again";

const RETRY: RetryEntry = { kind: "retry", key: "retry", label: TRY_AGAIN };

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

export const calendarDay = (moment: Date): string =>
  `${pad(moment.getFullYear(), 4)}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;

export const dayAfter = (moment: Date): string =>
  calendarDay(new Date(moment.getFullYear(), moment.getMonth(), moment.getDate() + 1));

const dayParts = (day: string): Date => {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
};

export const shortDayLabel = (day: string): string =>
  dayParts(day).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export const longDayLabel = (day: string): string =>
  dayParts(day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export const dateEntriesFor = (query: string, now: Date): DateEntry[] => {
  const needle = normalizeSelectText(query.trim());
  const today: DateEntry = {
    kind: "date",
    key: "date:today",
    label: "Today",
    meta: shortDayLabel(calendarDay(now)),
    date: calendarDay(now),
  };
  const tomorrow: DateEntry = {
    kind: "date",
    key: "date:tomorrow",
    label: "Tomorrow",
    meta: shortDayLabel(dayAfter(now)),
    date: dayAfter(now),
  };
  const choose: DateEntry = { kind: "date", key: "date:choose", label: "Choose a date…", date: null };
  if (needle === "" || "date".startsWith(needle)) return [today, tomorrow, choose];
  if (isDocCalendarDate(needle))
    return [{ kind: "date", key: "date:typed", label: longDayLabel(needle), meta: needle, date: needle }];
  return [today, tomorrow].filter((entry) => normalizeSelectText(entry.label).startsWith(needle));
};

const nameKey = (person: Person): string => normalizeSelectText(person.name.trim());

export const personMetas = (people: readonly Person[]): ReadonlyMap<string, string> => {
  const counts = new Map<string, number>();
  for (const person of people) counts.set(nameKey(person), (counts.get(nameKey(person)) ?? 0) + 1);
  return new Map(
    people
      .filter((person) => (counts.get(nameKey(person)) ?? 0) > 1)
      .map((person) => [person.id, `ID ${person.id.slice(-4)}`]),
  );
};

export const personLabel = (person: Person, viewerId: string | null): string =>
  person.id === viewerId ? `${person.name || person.id} (you)` : person.name || person.id;

export const personEntriesFor = (people: readonly Person[], query: string, viewerId: string | null): PersonEntry[] => {
  const metas = personMetas(people);
  return filterSelectOptions(
    people.map((person) => ({ value: person.id, label: person.name || person.id, person })),
    query,
  ).map(({ person }) => {
    const meta = metas.get(person.id);
    return {
      kind: "person",
      key: `person:${person.id}`,
      label: personLabel(person, viewerId),
      person,
      ...(meta === undefined ? {} : { meta }),
    };
  });
};

export const nobodyElseNote = (input: {
  people: readonly Person[];
  status: PeopleStatus;
  viewerId: string | null;
  isOwner: boolean;
}): string | null => {
  if (input.status !== "ready" || input.people.some((person) => person.id !== input.viewerId)) return null;
  return input.isOwner ? "Only you have access. Share this doc to mention others." : "No one else has access.";
};

export const peopleMenuModel = (input: {
  people: readonly Person[];
  status: PeopleStatus;
  query: string;
  viewerId: string | null;
  isOwner: boolean;
  dates: { now: Date } | null;
}): PeopleMenuModel => {
  const people = input.status === "ready" ? personEntriesFor(input.people, input.query, input.viewerId) : [];
  const dates = input.dates === null ? [] : dateEntriesFor(input.query, input.dates.now);
  const retry = input.status === "error" ? RETRY : null;
  const found = people.length + dates.length;
  const emptyText =
    input.status === "ready" && found === 0 && input.query.trim() !== ""
      ? `No matches for “${input.query.trim()}”`
      : null;
  return {
    people,
    dates,
    retry,
    entries: [...people, ...(retry === null ? [] : [retry]), ...dates],
    loading: input.status === "loading",
    note: nobodyElseNote(input),
    emptyText,
    announcement:
      input.status === "loading"
        ? LOADING_PEOPLE
        : (emptyText ?? (input.status === "error" ? PEOPLE_ERROR : `${found} ${found === 1 ? "result" : "results"}`)),
  };
};

export const defaultMenuKey = (entries: readonly PeopleMenuEntry[]): string | null =>
  entries.find((entry) => entry.kind !== "retry")?.key ?? null;

export const spaceClosesMenu = (query: string, model: PeopleMenuModel): boolean => {
  if (!/\s/.test(query)) return false;
  if (/^\s/.test(query)) return true;
  return !model.loading && model.people.length + model.dates.length === 0;
};

export type DatePeriodResult = { ok: true; start: string; end: string | null } | { ok: false; error: string };

export const readDatePeriod = (start: string, end: string): DatePeriodResult => {
  if (!isDocCalendarDate(start)) return { ok: false, error: "Choose a valid date." };
  if (end === "") return { ok: true, start, end: null };
  if (!isDocCalendarDate(end)) return { ok: false, error: "Choose a valid end date or leave it empty." };
  if (end < start) return { ok: false, error: "The end date cannot be before the start date." };
  return { ok: true, start, end };
};
