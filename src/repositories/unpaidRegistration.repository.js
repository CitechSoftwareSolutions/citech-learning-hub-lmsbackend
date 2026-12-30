const { Prisma } = require("@prisma/client");
const prisma = require("../config/db");

/** Which table keeps each kind of registration */
const MODELS = {
  COURSE: ["courseRegistration", "registrationId"],
  WORKSHOP: ["workshopBooking", "bookingId"],
};

/**
 * Everyone who registered for a course, a bundle or a paid workshop and has no bank slip
 * waiting for approval: they never sent one, or the one they sent was not accepted.
 *
 *  - A bundle purchase is one row, identified by its lead (lowest) registration. FAILED marks a
 *    bundle purchase the candidate replaced, so those are left out.
 *  - Someone who already has the course another way (paid, enrolled by an admin, or a slip
 *    waiting on another registration) is not chased for it.
 */
const UNPAID = Prisma.sql`
  WITH course_rows AS (
    SELECT r.*, COALESCE(r.bundle_group, r.registration_id::text) AS purchase,
           ( EXISTS (SELECT 1 FROM course_registrations p
                      WHERE p.course_id = r.course_id AND p.status::text = 'PAID' AND lower(p.email) = lower(r.email))
             OR EXISTS (SELECT 1 FROM enrollments n
                          JOIN batches t ON t.batch_id = n.batch_id
                          JOIN students s ON s.student_id = n.student_id
                          JOIN users u ON u.user_id = s.user_id
                         WHERE t.course_id = r.course_id AND n.status::text <> 'COMPLETED' AND lower(u.email) = lower(r.email))
             OR EXISTS (SELECT 1 FROM registration_slips s
                          JOIN course_registrations l ON l.registration_id = s.course_registration_id
                          JOIN course_registrations g ON g.registration_id = l.registration_id OR g.bundle_group = l.bundle_group
                         WHERE s.status::text = 'PENDING' AND g.course_id = r.course_id AND lower(g.email) = lower(r.email))
           ) AS has_course
      FROM course_registrations r
     WHERE r.status::text = 'PENDING' OR (r.status::text = 'FAILED' AND r.bundle_group IS NULL)
  ),
  purchases AS (
    SELECT min(r.registration_id) AS id, min(r.bundle_id) AS bundle_id, count(r.bundle_group) > 0 AS is_bundle,
           string_agg(c.course_name, ' + ' ORDER BY r.registration_id) AS course_names,
           sum(COALESCE(r.first_payment_amount, r.amount)) AS amount,
           bool_and(r.has_course) AS has_all, bool_or(r.has_course) AS has_some,
           bool_or(c.status::text <> 'ACTIVE') AS closed
      FROM course_rows r JOIN courses c ON c.course_id = r.course_id
     GROUP BY r.purchase
  ),
  unpaid AS (
    SELECT 'COURSE' AS type, l.registration_id AS id, l.first_name, l.last_name, l.email, l.phone,
           CASE WHEN p.is_bundle THEN COALESCE(b.title, 'Course bundle') ELSE p.course_names END AS title,
           CASE WHEN p.is_bundle THEN p.course_names END AS bundle_courses,
           p.is_bundle, p.bundle_id, l.course_id, l.format::text AS format, l.mode::text AS mode,
           l.schedule_label, l.payment_type::text AS payment_type, p.amount, l.currency_code,
           l.created_at, l.last_reminder_at, l.reminder_count, NULL::timestamp AS event_date,
           EXISTS (SELECT 1 FROM registration_slips s WHERE s.course_registration_id = l.registration_id AND s.status::text = 'REJECTED') AS slip_rejected,
           CASE WHEN p.closed THEN 'Registration is closed'
                WHEN p.has_some THEN 'Already has a course in this bundle' END AS blocked_reason
      FROM purchases p
      JOIN course_registrations l ON l.registration_id = p.id
      LEFT JOIN course_bundles b ON b.bundle_id = p.bundle_id
     WHERE NOT p.has_all
    UNION ALL
    SELECT 'WORKSHOP', k.booking_id, k.first_name, k.last_name, k.email, k.phone,
           w.title, NULL, false, NULL, NULL, NULL, NULL, NULL, NULL, k.amount, k.currency_code,
           k.created_at, k.last_reminder_at, k.reminder_count, w.starts_at,
           EXISTS (SELECT 1 FROM registration_slips s WHERE s.workshop_booking_id = k.booking_id AND s.status::text = 'REJECTED'),
           CASE WHEN w.status::text <> 'PUBLISHED' THEN 'Registration is closed'
                WHEN NOT w.keep_public_after_date AND w.starts_at <= (now() AT TIME ZONE 'UTC') THEN 'Already taken place'
                WHEN (SELECT count(*) FROM workshop_bookings p WHERE p.workshop_id = k.workshop_id AND p.status::text = 'PAID') >= w.total_slots
                  THEN 'Fully booked' END
      FROM workshop_bookings k JOIN workshops w ON w.workshop_id = k.workshop_id
     WHERE k.status::text <> 'PAID' AND k.amount > 0
       AND NOT EXISTS (SELECT 1 FROM registration_slips s WHERE s.workshop_booking_id = k.booking_id AND s.status::text = 'PENDING')
       AND NOT EXISTS (SELECT 1 FROM workshop_bookings p
                        WHERE p.workshop_id = k.workshop_id AND p.status::text = 'PAID' AND lower(p.email) = lower(k.email))
  )`;

async function list({ type, search, skip, take }) {
  const like = search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : null;
  const matches = like
    ? Prisma.sql`WHERE (concat_ws(' ', first_name, last_name) ILIKE ${like} OR email ILIKE ${like} OR phone ILIKE ${like}
                        OR title ILIKE ${like} OR bundle_courses ILIKE ${like})`
    : Prisma.empty;
  const ofType = type ? Prisma.sql`WHERE type = ${type}` : Prisma.empty;
  const [items, counts] = await Promise.all([
    prisma.$queryRaw`${UNPAID}, found AS (SELECT * FROM unpaid ${matches})
      SELECT * FROM found ${ofType} ORDER BY created_at DESC, type, id DESC OFFSET ${skip} LIMIT ${take}`,
    prisma.$queryRaw`${UNPAID} SELECT type, count(*)::int AS count FROM unpaid ${matches} GROUP BY type`,
  ]);
  return { items, counts: Object.fromEntries(counts.map((c) => [c.type, c.count])) };
}

/** One unpaid registration; null once it is paid, has a slip waiting, or never existed */
async function find(type, id) {
  const rows = await prisma.$queryRaw`${UNPAID} SELECT * FROM unpaid WHERE type = ${type} AND id = ${id}`;
  return rows[0] || null;
}

async function count() {
  const [row] = await prisma.$queryRaw`${UNPAID} SELECT count(*)::int AS count FROM unpaid`;
  return row.count;
}

async function findBundles(bundleIds) {
  return bundleIds.length ? prisma.courseBundle.findMany({ where: { bundleId: { in: bundleIds } } }) : [];
}

/**
 * Record a reminder before it is sent, unless one went out since `since`. One statement, so two
 * admins pressing the button together send one email.
 */
async function claimReminder(type, id, { now, since }) {
  const [model, key] = MODELS[type];
  const { count: claimed } = await prisma[model].updateMany({
    where: { [key]: id, OR: [{ lastReminderAt: null }, { lastReminderAt: { lt: since } }] },
    data: { lastReminderAt: now, reminderCount: { increment: 1 } },
  });
  return claimed === 1;
}

/** The reminder was not sent after all */
async function releaseReminder(type, id, { now, previous }) {
  const [model, key] = MODELS[type];
  await prisma[model].updateMany({
    where: { [key]: id, lastReminderAt: now },
    data: { lastReminderAt: previous, reminderCount: { decrement: 1 } },
  });
}

module.exports = { list, find, count, findBundles, claimReminder, releaseReminder };
