const dns = require("dns");
const net = require("net");
try {
  dns.setDefaultResultOrder("ipv4first");
  // Preferring IPv4 is not enough on its own. Node still races every resolved
  // address (Happy Eyeballs) and only the last attempt is allowed to run to
  // completion, so with IPv4 sorted first the unreachable IPv6 records end up
  // last and hold the connection open until it fails with ETIMEDOUT. Turning
  // the race off makes the IPv4 preference above actually decide the socket.
  net.setDefaultAutoSelectFamily(false);
} catch (_) {
  // Ignore in environments where not supported
}

const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const { DATABASE_URL } = require("./env");
const { isDatabaseUnavailable, toServiceUnavailableError } = require("./dbErrors");

if (!DATABASE_URL) {
	throw new Error("DATABASE_URL environment variable is required but was not provided.");
}

// Hosted databases (Neon etc.) need TLS. A database on this machine (local development,
// tests) usually has none, so TLS is only forced for non-local hosts.
const isLocalDatabase = (() => {
	try {
		return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(DATABASE_URL).hostname);
	} catch {
		return false;
	}
})();

// DB_SSL overrides the guess above: "false" for a self-hosted server on the
// network that has no TLS, "true" for a local server that requires it. Unset
// (the default) keeps the host-based behaviour.
const useSsl = (() => {
	const flag = String(process.env.DB_SSL || "").trim().toLowerCase();
	if (["true", "1", "yes", "on"].includes(flag)) return true;
	if (["false", "0", "no", "off"].includes(flag)) return false;
	return !isLocalDatabase;
})();

// How long to wait for a connection before giving up on one attempt. The
// default is no limit, which is why an unreachable host used to hang for ~21s
// and then surface as a bare 500. Neon wakes a suspended compute in a few
// seconds, so this is generous enough for a cold start and still fails fast
// when the host is genuinely unreachable.
const CONNECT_TIMEOUT_MS = Number(process.env.DB_CONNECT_TIMEOUT_MS || 8000);

const pool = new Pool({
	connectionString: DATABASE_URL,
	ssl: useSsl ? { rejectUnauthorized: false } : false,
	connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
	idleTimeoutMillis: 30000,
	max: Number(process.env.DB_POOL_MAX || 10),
	// Serverless Postgres drops idle TCP sessions; keepalives stop a pooled
	// connection going stale and failing the next query that borrows it.
	keepAlive: true,
});

// A pool error on an idle client is emitted on the pool itself. Without a
// listener Node treats it as an unhandled 'error' event and kills the process,
// so a transient network blip would take the whole API down.
pool.on("error", (error) => {
	console.error("[db] idle client error:", error.code || error.message);
});

const adapter = new PrismaPg(pool);
const basePrisma = new PrismaClient({ adapter });

/**
 * Operations that are safe to run twice.
 *
 * A retry is only ever attempted for these. Re-running a create or an update
 * after an ambiguous timeout could apply it a second time, which is worse than
 * the error it would paper over.
 */
const RETRYABLE_OPERATIONS = new Set([
	"findUnique",
	"findUniqueOrThrow",
	"findFirst",
	"findFirstOrThrow",
	"findMany",
	"count",
	"aggregate",
	"groupBy",
	"$queryRaw",
	"$queryRawUnsafe",
]);

const MAX_ATTEMPTS = Number(process.env.DB_MAX_ATTEMPTS || 2);
const RETRY_BASE_DELAY_MS = 250;

// How long to stop dialling after the database is confirmed unreachable.
const CIRCUIT_OPEN_MS = Number(process.env.DB_CIRCUIT_OPEN_MS || 15000);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A circuit breaker over the connection.
 *
 * Without one, every request during an outage waits the full connect timeout
 * before failing, so a single unreachable database makes the whole API hang
 * for everybody. Once a failure is confirmed the circuit opens and subsequent
 * requests are refused immediately with the same 503. After a cooldown one
 * request is allowed through to test the water: if the database is back the
 * circuit closes on its own, with nothing to restart.
 */
const circuit = {
	openedAt: 0,
	lastError: null,
	isOpen() {
		return this.openedAt !== 0 && Date.now() - this.openedAt < CIRCUIT_OPEN_MS;
	},
	trip(error) {
		if (this.openedAt === 0) {
			console.error(
				`[db] database unreachable — refusing queries for ${CIRCUIT_OPEN_MS}ms`
			);
		}
		this.openedAt = Date.now();
		this.lastError = error;
	},
	reset() {
		if (this.openedAt !== 0) {
			console.info("[db] database reachable again — resuming normal operation");
		}
		this.openedAt = 0;
		this.lastError = null;
	},
};

/**
 * The Prisma client the application uses.
 *
 * Two behaviours are layered on every query:
 *
 *   1. A read that fails because the database was briefly unreachable is
 *      retried with backoff. This covers a Neon cold start and a dropped idle
 *      connection, both of which used to surface as a hard 500 on the first
 *      request after a quiet period.
 *   2. A failure that is still a connectivity failure after those attempts is
 *      rethrown as a 503 carrying a clear message. Because every controller
 *      already forwards an error that has a statusCode, an outage now reports
 *      itself correctly across the whole API instead of becoming "Internal
 *      server error" in each route separately.
 *
 * Anything that is not a connectivity problem, a validation error or a unique
 * constraint violation, passes through untouched.
 */
const prisma = basePrisma.$extends({
	query: {
		async $allOperations({ operation, model, args, query }) {
			// Known to be down: answer at once rather than making this caller
			// wait out a connect timeout that is already known to fail.
			if (circuit.isOpen()) {
				throw toServiceUnavailableError(circuit.lastError);
			}

			const canRetry = RETRYABLE_OPERATIONS.has(operation);
			let lastError;

			for (let attempt = 1; attempt <= (canRetry ? MAX_ATTEMPTS : 1); attempt += 1) {
				const attemptStartedAt = Date.now();
				try {
					const result = await query(args);
					circuit.reset();
					return result;
				} catch (error) {
					lastError = error;
					if (!isDatabaseUnavailable(error)) throw error;

					// An attempt that burned the whole connect timeout means the host
					// is not answering; dialling it again just costs another timeout.
					// A fast failure is a dropped or stale connection, which is
					// exactly what a retry fixes.
					const exhaustedConnectTimeout =
						Date.now() - attemptStartedAt >= CONNECT_TIMEOUT_MS * 0.9;

					if (canRetry && attempt < MAX_ATTEMPTS && !exhaustedConnectTimeout) {
						const delay = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
						console.warn(
							`[db] ${model || ""}.${operation} unreachable — retry ${attempt}/${
								MAX_ATTEMPTS - 1
							} in ${delay}ms`
						);
						await wait(delay);
						continue;
					}
					break;
				}
			}

			circuit.trip(lastError);
			throw toServiceUnavailableError(lastError);
		},
	},
});

module.exports = prisma;
