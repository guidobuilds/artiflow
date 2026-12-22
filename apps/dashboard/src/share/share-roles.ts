import type { ShareRole } from "@artiflow/contracts/shares";

import type { SelectOption } from "../components/ui/select.tsx";

const ROLE_LABEL: Record<ShareRole, string> = {
  reader: "Can view",
  commenter: "Can comment",
  editor: "Can edit",
};
const ROLE_ENTRIES = Object.entries(ROLE_LABEL) as [ShareRole, string][];
export const ROLE_OPTIONS: SelectOption<ShareRole>[] = ROLE_ENTRIES.map(([value, label]) => ({ value, label }));
