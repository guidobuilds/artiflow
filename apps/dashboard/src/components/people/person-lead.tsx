import { UserAvatar } from "@/components/ui/avatar.tsx";

import type { Person } from "./people-menu-model.ts";

export function PersonLead({ person }: { person: Person }) {
  return (
    <UserAvatar
      aria-hidden="true"
      image={person.image}
      name={person.name || person.id}
      className="grid size-5 text-[8.5px] ring-0"
    />
  );
}
