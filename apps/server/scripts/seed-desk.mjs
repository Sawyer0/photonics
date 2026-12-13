// Seeds the dispatcher desk demo data. Run `pnpm --filter @swarm-voice/server build`
// first, then `pnpm --filter @swarm-voice/server db:seed`. Idempotent.
import { loadConfig } from "../dist/config.js";
import { SystemClock } from "../dist/infra/clock.js";
import { PostgresClient } from "../dist/infra/db/postgres-client.js";
import { SqliteClient } from "../dist/infra/db/sqlite-client.js";
import { runMigrations } from "../dist/infra/db/migrator.js";
import { seedDesk } from "../dist/infra/db/seed-desk.js";

const config = loadConfig();
const db =
  config.DB_DIALECT === "postgres"
    ? new PostgresClient(config.DATABASE_URL)
    : new SqliteClient(config.SQLITE_PATH);

try {
  await runMigrations(db);
  const result = await seedDesk(db, new SystemClock());
  console.log(
    `desk seed complete: ${result.dispatchers} dispatchers, ` +
      `${result.drivers} drivers added, ${result.closedHistory} history items added`,
  );
} finally {
  await db.close();
}
