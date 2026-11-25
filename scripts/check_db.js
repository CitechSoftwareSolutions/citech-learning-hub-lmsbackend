/**
 * Check the database DATABASE_URL points at, read-only.
 *
 *   npm run db:check
 *
 * Prints which server and database you are connected to, its version and
 * timezone, whether every migration in prisma/migrations has been applied, and
 * the row counts of the main tables. Exits 1 when something needs fixing, so it
 * can gate a deploy or a test run.
 *
 * Nothing is written.
 */

const fs = require("fs");
const path = require("path");
const prisma = require("../src/config/db");
const { DATABASE_URL } = require("../src/config/env");

const MIN_MAJOR_VERSION = 18;
// Every DateTime column is TIMESTAMP(3) without a zone, and many fill
// themselves with CURRENT_TIMESTAMP, so the server must run in UTC to store the
// same values the application does.
const UTC_ZONES = ["UTC", "Etc/UTC", "GMT", "Etc/GMT", "Universal", "Zulu"];
const KEY_TABLES = ["users", "students", "courses", "batches", "enrollments", "lecture_materials", "payments"];

function describeTarget(url) {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || 5432}/${u.pathname.replace(/^\//, "")} as ${decodeURIComponent(u.username)}`;
  } catch {
    return "(DATABASE_URL could not be parsed)";
  }
}

async function main() {
  const problems = [];
  console.log(`Target:     ${describeTarget(DATABASE_URL)}`);

  const [info] = await prisma.$queryRaw`
    SELECT current_setting('server_version') AS version,
           current_setting('server_version_num')::int AS version_num,
           current_setting('TimeZone') AS timezone,
           current_setting('server_encoding') AS encoding,
           pg_size_pretty(pg_database_size(current_database())) AS size`;

  console.log(`Version:    PostgreSQL ${info.version}`);
  console.log(`Encoding:   ${info.encoding}`);
  console.log(`Timezone:   ${info.timezone}`);
  console.log(`Size:       ${info.size}`);

  if (Math.floor(info.version_num / 10000) < MIN_MAJOR_VERSION) {
    problems.push(`PostgreSQL ${MIN_MAJOR_VERSION} or newer is expected (found ${info.version}).`);
  }
  if (!UTC_ZONES.includes(info.timezone)) {
    problems.push(
      `Timezone is ${info.timezone}; set it to UTC: ALTER DATABASE <name> SET timezone TO 'UTC'; then reconnect.`
    );
  }
  if (info.encoding !== "UTF8") {
    problems.push(`Encoding is ${info.encoding}; UTF8 is expected.`);
  }

  // Migrations on disk vs applied in the database
  const onDisk = fs
    .readdirSync(path.join(__dirname, "..", "prisma", "migrations"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const [{ exists }] = await prisma.$queryRaw`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS exists`;
  if (!exists) {
    problems.push("No migrations table: run `npm run db:migrate` (empty database) or restore a dump.");
  } else {
    const applied = await prisma.$queryRaw`
      SELECT migration_name, finished_at IS NOT NULL AS done FROM _prisma_migrations`;
    const done = new Set(applied.filter((m) => m.done).map((m) => m.migration_name));
    const failed = applied.filter((m) => !m.done).map((m) => m.migration_name);
    const missing = onDisk.filter((name) => !done.has(name));

    console.log(`Migrations: ${done.size} applied, ${onDisk.length} in prisma/migrations`);
    if (missing.length) problems.push(`Not applied yet: ${missing.join(", ")}. Run \`npm run db:migrate\`.`);
    if (failed.length) problems.push(`Failed migrations recorded: ${failed.join(", ")}.`);

    const counts = [];
    for (const table of KEY_TABLES) {
      const [{ present }] = await prisma.$queryRaw`SELECT to_regclass(${`public.${table}`}) IS NOT NULL AS present`;
      if (!present) continue;
      // Table names come from the fixed list above, never from input
      const [{ n }] = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${table}"`);
      counts.push(`${table}=${n}`);
    }
    console.log(`Rows:       ${counts.join("  ")}`);
  }

  if (problems.length) {
    console.log("\nNeeds attention:");
    problems.forEach((p) => console.log(`  - ${p}`));
    process.exitCode = 1;
  } else {
    console.log("\nOK: the database is ready for the application.");
  }
}

main()
  .catch((error) => {
    console.error(`\nCould not check the database: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
