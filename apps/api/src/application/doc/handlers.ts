import type { DocApplyHandler, DocReadHandler } from "@artiflow/domain/doc-handlers";

import type { EditAnnouncementStore, GenerationStore } from "../generation/store.ts";
import { applyDocWithGeneration } from "../generation/doc-delivery.ts";
import type { DocPersistenceStore } from "../documents/doc-persistence.ts";
import type { DocumentStore } from "../documents/service.ts";
import { docApplyOf } from "./apply.ts";
import type { DocWriteTransport } from "./port.ts";
import { docReadOf } from "./read.ts";
import { createDocReadPort, type DocToolSurface } from "./transport.ts";

export function createDocReadHandler(input: {
  store: DocPersistenceStore;
  documents: Pick<DocumentStore, "readTabs">;
  surface: DocToolSurface;
}): DocReadHandler {
  const readDraft = createDocReadPort(input);
  return (call) => docReadOf({ readDraft }, call);
}

export function createDocApplyHandler(input: {
  generation: GenerationStore;
  documents: Pick<DocumentStore, "readDraft" | "readTabs" | "readArtifact">;
  announcements: EditAnnouncementStore;
  transport: DocWriteTransport | undefined;
}): DocApplyHandler {
  const { transport, generation, documents, announcements } = input;
  if (transport === undefined) return (call) => docApplyOf({}, call);
  return (call) => applyDocWithGeneration({ store: generation, documents, transport, announcements }, call);
}
