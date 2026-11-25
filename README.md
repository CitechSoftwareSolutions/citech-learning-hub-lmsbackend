# CITECH LMS — Backend

Express 5 + Prisma 7 (PostgreSQL) API behind the CITECH LMS portal and the
CITECH Academy public website.

## Getting started

```bash
cp .env.example .env         # set DATABASE_URL to the NEW CITECH database
npm install
npm run db:generate
npm run db:migrate           # applies prisma/migrations to an empty database
npm run db:check
npm run seed:admin           # creates the first admin (INITIAL_ADMIN_EMAIL / password)
npm run dev
```

> **Never point `DATABASE_URL` at the MRCGP LMS database.** This codebase has a
> fresh migration history (`prisma/migrations/20261125000000_init`) that only
> suits an empty database.

Optional sample data for development: `node prisma/seed.js` and
`node scripts/seed_courses.js`.

## Tests

The mocked suites need no database:

```bash
npm run test:payments
npm run test:courses
npm run test:materials
# ...see package.json for the full list
```

`npm test` (master regression), `test:payments:db` and `test:recordings:db`
need a local PostgreSQL test database (`TEST_DATABASE_URL`). CI runs them
against a throwaway Postgres container (`.github/workflows/ci.yml`).
