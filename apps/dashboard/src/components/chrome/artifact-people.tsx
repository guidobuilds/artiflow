import { initialsOf } from "@artiflow/domain/avatars";

import { cn } from "@/lib/utils.ts";

export type ArtifactPerson = { readonly id: string; readonly name: string };

const joinNames = (names: readonly string[]): string => {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
};

export function peopleLabel(people: readonly ArtifactPerson[]): string {
  const names = joinNames(people.map((person) => person.name));
  return people.length === 1 ? `${names} is here` : `${names} are here`;
}

export function ArtifactPeople({ people }: { people?: readonly ArtifactPerson[] }) {
  if (people === undefined || people.length === 0) return null;
  const visible = people.slice(0, 3);
  const extra = people.length - visible.length;
  return (
    <span role="img" aria-label={peopleLabel(people)} className="flex items-center pr-2 pl-3 @max-[681px]:hidden">
      {visible.map((person, index) => (
        <span
          key={person.id}
          className={cn(
            "-ml-[7px] grid size-7 shrink-0 place-items-center rounded-full border-2 border-bg text-[11px] font-semibold",
            index % 2 === 0 ? "bg-avatar-a text-avatar-a-fg" : "bg-avatar-b text-avatar-b-fg",
          )}
        >
          {initialsOf(person.name)}
        </span>
      ))}
      {extra > 0 ? (
        <span
          className={cn(
            "-ml-[7px] grid size-7 shrink-0 place-items-center rounded-full border-2 border-bg text-[11px] font-semibold",
            visible.length % 2 === 0 ? "bg-avatar-a text-avatar-a-fg" : "bg-avatar-b text-avatar-b-fg",
          )}
        >
          {`+${extra}`}
        </span>
      ) : null}
    </span>
  );
}
