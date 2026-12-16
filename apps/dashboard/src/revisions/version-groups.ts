import type { Version } from "./revisions-api.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (value: number): string => String(value).padStart(2, "0");

const timeOf = (version: Version): number => Date.parse(version.createdAt);

export function groupVersions(versions: readonly Version[], gapMs = 30 * 60_000): Version[][] {
  const ordered = versions
    .map((version, index) => ({ version, index, time: timeOf(version) }))
    .sort((a, b) => {
      const left = Number.isFinite(a.time);
      const right = Number.isFinite(b.time);
      if (left && right) return b.time - a.time || a.index - b.index;
      if (left) return -1;
      if (right) return 1;
      return a.index - b.index;
    });
  const groups: Version[][] = [];
  let previous: { version: Version; time: number } | null = null;
  for (const entry of ordered) {
    const valid = Number.isFinite(entry.time);
    const joins =
      valid &&
      previous !== null &&
      Number.isFinite(previous.time) &&
      previous.time - entry.time < gapMs &&
      previous.time >= entry.time;
    if (joins && groups.length > 0) groups[groups.length - 1]?.push(entry.version);
    else groups.push([entry.version]);
    previous = { version: entry.version, time: entry.time };
  }
  return groups;
}

export function versionTimeLabel(iso: string, now: number = Date.now()): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const date = new Date(parsed);
  const current = new Date(now);
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(current, date)) return `Today, ${clock}`;
  const yesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1);
  if (sameDay(yesterday, date)) return `Yesterday, ${clock}`;
  const month = MONTHS[date.getMonth()] ?? "";
  if (date.getFullYear() === current.getFullYear()) return `${month} ${date.getDate()}, ${clock}`;
  return `${month} ${date.getDate()}, ${date.getFullYear()}, ${clock}`;
}

export function versionFullTimeLabel(iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : "";
}
