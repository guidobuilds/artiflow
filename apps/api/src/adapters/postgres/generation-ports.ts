import type { GenerationDocSupport, GenerationPorts } from "../../application/generation/service.ts";
import { createDocGenerationNotifier } from "../../application/notifications/notifications.ts";
import type { ArtifactStore } from "../../application/storage/artifact-store.ts";
import { drizzleEditAnnouncementStore } from "./announcement-store.ts";
import type { Database } from "./db/client.ts";
import { drizzleDocumentStore } from "./documents-store.ts";
import { drizzleGenerationArtifacts } from "./generation-service.ts";
import { drizzleGenerationStore } from "./generation-store.ts";

export function generationPortsOf(
  database: Database,
  artifactStore: ArtifactStore,
  doc: GenerationDocSupport | undefined,
): GenerationPorts {
  return {
    store: drizzleGenerationStore(database),
    documents: drizzleDocumentStore(database),
    artifactStore,
    artifacts: drizzleGenerationArtifacts(database, artifactStore),
    announcements: drizzleEditAnnouncementStore(database),
    notifyInterruption: createDocGenerationNotifier(database.db),
    ...(doc === undefined ? {} : { doc }),
  };
}
