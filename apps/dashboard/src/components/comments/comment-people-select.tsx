import { useMemo } from "react";

import { Select, type SelectOption, type SelectStatus } from "@/components/ui/select.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { FloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import {
  LOADING_PEOPLE,
  nobodyElseNote,
  PEOPLE_ERROR,
  personLabel,
  personMetas,
  TRY_AGAIN,
  type Person,
} from "@/components/people/people-menu-model.ts";
import { PersonLead } from "@/components/people/person-lead.tsx";
import type { CommentPeople } from "./comment-types.ts";
import { cn } from "@/lib/utils.ts";

const FIND_PERSON = "Find a person";
const UNASSIGNED = "Unassigned";

export const peopleSelectStatus = (people: CommentPeople): SelectStatus | undefined => {
  if (people.status === "loading") return { tone: "loading", text: LOADING_PEOPLE };
  if (people.status === "error")
    return { tone: "error", text: PEOPLE_ERROR, action: { label: TRY_AGAIN, onSelect: people.reload } };
  const note = nobodyElseNote(people);
  return note === null ? undefined : { tone: "note", text: note };
};

export const peopleSelectOptions = (people: readonly Person[], viewerId: string | null): SelectOption[] => {
  const metas = personMetas(people);
  return people.map((person) => {
    const meta = metas.get(person.id);
    return {
      value: person.id,
      label: personLabel(person, viewerId),
      lead: <PersonLead person={person} />,
      ...(meta === undefined ? {} : { meta }),
    };
  });
};

export function MentionSelect({
  people,
  compact = false,
  disabled = false,
  onPerson,
  focusText,
}: {
  people: CommentPeople;
  compact?: boolean;
  disabled?: boolean;
  onPerson: (person: Person) => void;
  focusText: () => void;
}) {
  const options = useMemo(() => peopleSelectOptions(people.people, people.viewerId), [people.people, people.viewerId]);
  return (
    <FloatingDismissLevel.Provider value={DISMISS_LEVEL.commentMenu}>
      <Select
        label="Mention someone"
        value=""
        placeholder={compact ? "" : "Mention"}
        icon="at"
        options={options}
        search={FIND_PERSON}
        status={peopleSelectStatus(people)}
        disabled={disabled}
        closeWhenHidden
        focusSearchOnOpen
        onOpen={people.reload}
        focusAfterChoose={focusText}
        onChange={(id) => {
          const person = people.people.find((entry) => entry.id === id);
          if (person !== undefined) onPerson(person);
        }}
        className={cn(
          "w-auto shrink-0",
          compact &&
            "h-9 gap-0.5 border-transparent bg-transparent px-1.5 @max-[681px]:min-w-11 @max-[681px]:justify-center",
        )}
      />
    </FloatingDismissLevel.Provider>
  );
}

export function AssignSelect({
  people,
  label,
  value,
  current = null,
  busy = false,
  disabled = false,
  onChange,
}: {
  people: CommentPeople;
  label: string;
  value: string | null;
  current?: Person | null;
  busy?: boolean;
  disabled?: boolean;
  onChange: (person: Person | null) => void;
}) {
  const listed = useMemo(
    () =>
      current === null || people.people.some((person) => person.id === current.id)
        ? people.people
        : [...people.people, current],
    [current, people.people],
  );
  const options = useMemo<SelectOption[]>(
    () => [{ value: "", label: UNASSIGNED, muted: true }, ...peopleSelectOptions(listed, people.viewerId)],
    [listed, people.viewerId],
  );
  const chosen = options.find((option) => option.value === (value ?? ""));
  return (
    <FloatingDismissLevel.Provider value={DISMISS_LEVEL.commentMenu}>
      <Select
        label={label}
        triggerLabel={`${label}: ${chosen?.label ?? UNASSIGNED}`}
        value={value ?? ""}
        options={options}
        search={FIND_PERSON}
        status={peopleSelectStatus(people)}
        busy={busy}
        disabled={disabled}
        closeWhenHidden
        focusSearchOnOpen
        onOpen={people.reload}
        onChange={(id) => {
          if (id === (value ?? "")) return;
          onChange(listed.find((person) => person.id === id) ?? null);
        }}
        className="flex-1"
      />
    </FloatingDismissLevel.Provider>
  );
}
