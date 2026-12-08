# CITECH LMS — Backend

Express 5 + Prisma 7 (PostgreSQL) API behind the CITECH LMS portal and the
CITECH Learning Hub public website.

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

## Live classroom (Daily)

Live classes run inside the LMS on [Daily](https://www.daily.co): camera,
microphone, chat, screen share, hand raising and cloud recording.

- **Every course session** is held in the live classroom; there are no meeting
  links. Workshops use it when "Hold it in the CITECH live classroom" is ticked
  (the default for new workshops). Free-course sessions can be joined by anyone
  from the public free-courses page with just a name.
- **Lecturers:** create accounts in Admin → Live Classroom → Lecturers, then pick
  them on the course form (they teach every batch of the course) or assign
  single batches. Lecturers sign in to the **Lecturer Portal** (`/instructor`):
  dashboard, their batches with schedule, students and live-class attendance,
  extra sessions, starting classes, uploading materials and class recordings
  (video file up to 250 MB, or a Vimeo link) for their own batches, and changing
  their password. File uploads need Cloudflare R2 (`R2_*` settings). Admins can
  host any class.
- **Extra sessions:** "+ Add extra session" on a course's Batches & Sessions tab
  (admin) or on a batch page in the Lecturer Portal. Sessions that have not
  started can be removed.
- **Who joins:** enrolled students of the batch (blocked while an installment is
  overdue), students with a workshop seat, and website guests through their
  personal `/join/<token>` link. Everyone enters muted with the camera off.
- **When:** hosts from 60 minutes before the start, everyone else from 30
  minutes before; the room closes 30 minutes after the end.
- **Settings:** `DAILY_API_KEY` (required), `DAILY_ROOM_PREFIX`,
  `DAILY_MAX_PARTICIPANTS` — see `.env.example`. The Daily account needs a
  payment method on file before rooms can be joined.

Try it locally with `node scripts/seed_live_demo.js` (a live batch with a class
open now, two students, a lecturer and two workshops; local database only).

## Tests

The mocked suites need no database:

```bash
npm run test:payments
npm run test:courses
npm run test:materials
npm run test:live
# ...see package.json for the full list
```

`npm test` (master regression), `test:payments:db` and `test:recordings:db`
need a local PostgreSQL test database (`TEST_DATABASE_URL`). CI runs them
against a throwaway Postgres container (`.github/workflows/ci.yml`).
