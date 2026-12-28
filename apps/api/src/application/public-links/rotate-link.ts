import type { AppDb } from "../../adapters/postgres/db/client.ts";
import { insertLink, linkState, revokeLink } from "../../adapters/postgres/public-links.ts";
import { Rollback } from "../rollback.ts";
import { generateLinkToken } from "./link.ts";

type LinkRefusal = "not_found" | "already_revoked";
class RollbackLink extends Rollback<LinkRefusal> {}

export async function rotateLink(db: AppDb, linkId: string, artifactId: string) {
  try {
    return await db.transaction(async (tx) => {
      const current = await linkState(tx, linkId, artifactId);
      if (!current) throw new RollbackLink("not_found");
      if (current.revokedAt !== null) throw new RollbackLink("already_revoked");
      const { token, tokenHash } = generateLinkToken();
      const inserted = await insertLink(tx, artifactId, tokenHash, current.id, {
        name: current.name,
        showComments: current.showComments,
        pinnedRevisionId: current.pinnedRevisionId,
        pinnedRevisions: current.pinnedRevisions as Record<string, string> | null,
        pinnedTitle: current.pinnedTitle,
        tabs: current.tabs as string[] | null,
        downloads: current.downloads ?? false,
        showGeneration: current.showGeneration ?? true,
      });
      await revokeLink(tx, current.id, artifactId);
      return {
        ok: true as const,
        id: inserted?.id,
        token,
        name: inserted?.name ?? null,
        showComments: inserted?.showComments ?? false,
        pinnedRevisionId: inserted?.pinnedRevisionId ?? null,
        pinnedRevisions: inserted?.pinnedRevisions ?? null,
        tabs: inserted?.tabs ?? null,
        downloads: inserted?.downloads ?? false,
        showGeneration: inserted?.showGeneration !== false,
      };
    });
  } catch (error) {
    if (error instanceof RollbackLink) return { ok: false as const, error: error.carried };
    throw error;
  }
}
