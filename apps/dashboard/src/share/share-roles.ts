import type { ShareRole } from "@artiflow/contracts/shares";
import { rendersDoc } from "@artiflow/domain/kinds";

import type { SelectOption } from "../components/ui/select.tsx";

const ROLE_LABEL: Record<ShareRole, string> = {
  reader: "Can view",
  commenter: "Can comment",
  editor: "Can edit",
};

const describe = (role: ShareRole, kind: string): string => {
  if (role === "reader") return "Open and read";
  if (role === "editor") return "Also edit the content";
  return rendersDoc(kind) ? "Also comment and suggest changes" : "Also comment";
};

export const roleOptionsOf = (kind: string): SelectOption<ShareRole>[] =>
  (Object.entries(ROLE_LABEL) as [ShareRole, string][]).map(([value, label]) => ({
    value,
    label,
    description: describe(value, kind),
  }));
