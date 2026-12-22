import type { Database } from "../../adapters/postgres/db/client.ts";
import { ConfigError, loadConfig } from "../../config.ts";
import type { EmailTransportFactory } from "../../email/transport.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, type Outcome } from "../core/outcome.ts";
import type { AccountsDeps } from "./types.ts";

export async function withAccounts(
  env: Record<string, string | undefined>,
  prefix: string,
  work: (deps: AccountsDeps) => Promise<Outcome>,
  createTransport?: EmailTransportFactory,
): Promise<Outcome> {
  let database: Database | null = null;
  try {
    const config = loadConfig(env);
    const { createDatabase } = await import("../../adapters/postgres/db/client.ts");
    const { createAccountsStore } = await import("./store.ts");
    const { createEmailTransport } = await import("../../email/select.ts");
    database = createDatabase(config.databaseUrl);
    const store = createAccountsStore(database.db, {
      key: config.secretEncryptionKey ?? null,
      createTransport: createTransport ?? createEmailTransport,
    });
    return await work({ store, publicOrigin: config.publicOrigin });
  } catch (error) {
    if (error instanceof ConfigError) {
      return fail(EXIT.config, "config_invalid", `${prefix}: configuration is invalid: ${error.message}`);
    }
    return fail(
      EXIT.unavailable,
      "database_unavailable",
      `${prefix}: the database is unavailable; check DATABASE_URL and that migrations are applied.`,
    );
  } finally {
    await database?.close().catch(() => undefined);
  }
}
