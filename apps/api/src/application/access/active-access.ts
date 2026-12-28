import { accountStatusOf, artifactAccessRow } from "../../adapters/postgres/artifact-access.ts";
import type { AppDb } from "../../adapters/postgres/db/client.ts";
import { isActiveAccount } from "../../identity/account-status.ts";
import { canEdit } from "./document-access.ts";

export async function activeArtifactAccess(
  db: AppDb,
  artifactId: string,
  userId: string,
): Promise<{ ownerId: string; canEdit: boolean } | null> {
  const viewerStatus = await accountStatusOf(db, userId);
  if (viewerStatus === undefined || !isActiveAccount(viewerStatus)) return null;
  const row = await artifactAccessRow(db, artifactId, userId);
  if (row === undefined || !isActiveAccount(row.ownerStatus)) return null;
  return { ownerId: row.ownerId, canEdit: canEdit({ access: row.ownerId === userId ? "owner" : (row.role ?? "") }) };
}
