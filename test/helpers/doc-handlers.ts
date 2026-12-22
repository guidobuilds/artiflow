import type { DocApplyHandler, DocReadHandler } from "@artiflow/domain/doc-handlers";

import type { Database } from "../../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocStore } from "../../apps/api/src/adapters/postgres/doc-store.ts";
import { drizzleDocumentStore } from "../../apps/api/src/adapters/postgres/documents-store.ts";
import { docApplyOf } from "../../apps/api/src/application/doc/apply.ts";
import { createDocReadHandler } from "../../apps/api/src/application/doc/handlers.ts";
import type { DocWriteTransport } from "../../apps/api/src/application/doc/port.ts";

export const docReadHandler = (database: Database, surface: "mcp" | "api"): DocReadHandler =>
  createDocReadHandler({ store: postgresDocStore(database), documents: drizzleDocumentStore(database), surface });

export const plainDocApply =
  (transport?: DocWriteTransport): DocApplyHandler =>
  (call) =>
    docApplyOf(transport === undefined ? {} : { writeTransport: transport }, call);
