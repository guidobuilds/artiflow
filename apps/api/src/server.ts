import { serve } from "@hono/node-server";

import { startAssetGcLoop, startRevisionGcLoop, startStagingGcLoop } from "./domain/gc.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { emailPasswordEnabled } from "./auth.ts";
import { createAuthHolder } from "./auth-holder.ts";
import { attachRoomsToDocumentWrites, createRooms } from "./collab/rooms.ts";
import {
  COLLAB_PATH,
  attachCollabServer,
  attachCollabToShareChanges,
  createSessionAuthorizer,
} from "./collab/socket.ts";
import { createDatabase } from "./adapters/postgres/db/client.ts";
import { assertMigrationsReady } from "./adapters/postgres/db/migrations.ts";
import { createApiApp } from "./app.ts";
import { createStorageBackend } from "./adapters/storage/select.ts";
import { drizzleDocumentStore } from "./adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "./adapters/postgres/doc-v2-store.ts";
import { wrapDocV2PersistenceMetadata } from "./domain/documents/doc-v2-tool-transport.ts";
import { seedAccessMethods } from "./settings/seed.ts";
import { seedPasswordPolicy } from "./password-policy/seed.ts";

function readConfig() {
  try {
    return loadConfig(process.env);
  } catch (error) {
    const reason = error instanceof ConfigError ? error.message : "unexpected configuration failure";
    console.error(`[api] configuration error: ${reason}`);
    process.exit(1);
  }
}

const config = readConfig();
const database = createDatabase(config.databaseUrl);
const backend = createStorageBackend(config.storage);
const store = backend.store;

for (const warning of backend.warnings) console.warn(`[api] ${warning}`);

await database.check();
try {
  await assertMigrationsReady(database.pool);
} catch (error) {
  const reason = error instanceof Error ? error.message : "unexpected migration check failure";
  console.error(`[api] migration check failed: ${reason}`);
  await database.close().catch(() => undefined);
  backend.close();
  process.exit(1);
}
try {
  await seedAccessMethods({ db: database.db, config });
} catch (error) {
  const reason = error instanceof Error ? error.message : "unexpected seed failure";
  console.error(`[api] access configuration seed failed: ${reason}`);
  await database.close().catch(() => undefined);
  process.exit(1);
}

try {
  await seedPasswordPolicy(database.db);
} catch (error) {
  const reason = error instanceof Error ? error.message : "unexpected seed failure";
  console.error(`[api] password policy seed failed: ${reason}`);
  await database.close().catch(() => undefined);
  process.exit(1);
}

const holder = createAuthHolder({ config, database });
const access = await holder.snapshot();

const rooms = createRooms({
  store: drizzleDocumentStore(database),
  artifactStore: store,
  docV2Persistence: wrapDocV2PersistenceMetadata(
    postgresDocV2Store(database, {
      automaticVersionLimit: config.docV2HistoryAutomaticLimit,
    }),
  ),
});
const app = createApiApp({ config, database, store, auth: holder, docV2Rooms: rooms });

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.apiHost,
    port: config.apiPort,
  },
  (info) => {
    console.log(`[api] listening on http://${config.apiHost}:${info.port}`);
    console.log(`[api] public origin ${config.publicOrigin}`);
    console.log(
      emailPasswordEnabled(config) && access.passwordEnabled
        ? `[api] email/password auth enabled (login at /api/auth/*, public sign-up closed${config.nodeEnv === "production" ? "; production profile" : "; development loopback demo profile"})`
        : "[api] email/password auth disabled (requires production, or development with ARTIFLOW_DEMO_AUTH=1 on a loopback origin, and password access enabled in the stored configuration)",
    );
    const socialProviders = Object.keys(access.providers);
    console.log(
      `[api] access methods from the stored configuration: password ${access.passwordEnabled ? "enabled" : "disabled"}, social providers ${socialProviders.length === 0 ? "none" : socialProviders.join(", ")}`,
    );
    console.log(`[api] live document sessions on ws://${config.apiHost}:${info.port}${COLLAB_PATH}/:artifactId`);
  },
);

const collab = attachCollabServer({
  server,
  rooms,
  authorize: createSessionAuthorizer({ database, auth: holder.auth }),
  allowedOrigin: config.publicOrigin,
});
const detachRoomInvalidation = attachRoomsToDocumentWrites(rooms);
const detachShareAccess = attachCollabToShareChanges(collab);

const stagingGc = startStagingGcLoop({ database, artifactStore: store });
const revisionGc = startRevisionGcLoop({ database, artifactStore: store });
const assetGc = startAssetGcLoop({ database, artifactStore: store });

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received, shutting down`);

  detachRoomInvalidation();
  detachShareAccess();
  await collab.close();
  await rooms.closeAll();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  stagingGc.stop();
  revisionGc.stop();
  assetGc.stop();
  await database.close().catch((error: unknown) => {
    console.error(`[api] database pool shutdown failed: ${error instanceof Error ? error.name : "unknown error"}`);
  });
  backend.close();
  process.exitCode = 0;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal);
  });
}
