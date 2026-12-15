const prisma = require("../config/db");
const { BadRequestError } = require("../utils/errors");

/**
 * Schedules students can choose when they register.
 *
 * A batch may carry a schedule label ("Weekends", "Weekday evenings") and its times
 * ("Saturday 9:00-12:00"). A course offers the labels of its open group batches that still
 * have a free place. Batches of different courses with the same label run on the same
 * schedule, so a bundle offers the labels every one of its courses has.
 *
 * A course (or bundle) with no labelled open batch offers no choice: the student joins the
 * newest open batch, as before.
 */

const keyOf = (label) => String(label || "").trim().toLowerCase();

/** Where a newly paid student may be placed: the same rule the enrolment uses */
function openGroupBatchWhere(now = new Date()) {
  return {
    status: "ACTIVE",
    accessStatus: "OPEN",
    OR: [{ endDate: null }, { endDate: { gte: now } }],
    NOT: { batchName: { startsWith: "Individual - " } },
  };
}

/**
 * The schedules each course offers now.
 * @param {number[]} courseIds
 * @returns {Promise<Map<number, Array<{ label: string, details: string|null, startDate: Date|null }>>>}
 */
async function schedulesFor(courseIds, { db = prisma, now = new Date() } = {}) {
  const ids = [...new Set(courseIds)].filter(Boolean);
  const result = new Map(ids.map((id) => [id, []]));
  if (ids.length === 0) return result;

  const batches = await db.batch.findMany({
    where: { ...openGroupBatchWhere(now), courseId: { in: ids }, scheduleLabel: { not: null } },
    orderBy: [{ createdAt: "desc" }, { batchId: "desc" }],
    select: {
      courseId: true,
      scheduleLabel: true,
      scheduleDetails: true,
      startDate: true,
      capacity: true,
      _count: { select: { enrollments: { where: { status: { in: ["ACTIVE", "SUSPENDED"] } } } } },
    },
  });

  for (const b of batches) {
    if (!b.scheduleLabel || b._count.enrollments >= b.capacity) continue;
    const list = result.get(b.courseId);
    // The newest batch with a label speaks for it
    if (list.some((s) => keyOf(s.label) === keyOf(b.scheduleLabel))) continue;
    list.push({ label: b.scheduleLabel, details: b.scheduleDetails || null, startDate: b.startDate || null });
  }
  return result;
}

/**
 * The schedules every one of these courses offers, with each course's times.
 * @returns {Promise<Array<{ label: string, courses: Array<{ courseId: number, details: string|null, startDate: Date|null }> }>>}
 */
async function commonSchedules(courseIds, options = {}) {
  const byCourse = await schedulesFor(courseIds, options);
  const lists = courseIds.map((id) => byCourse.get(id) || []);
  if (lists.length === 0 || lists.some((l) => l.length === 0)) return [];
  return lists[0]
    .filter((s) => lists.every((l) => l.some((o) => keyOf(o.label) === keyOf(s.label))))
    .map((s) => ({
      label: s.label,
      courses: courseIds.map((courseId, i) => {
        const own = lists[i].find((o) => keyOf(o.label) === keyOf(s.label));
        return { courseId, details: own.details, startDate: own.startDate };
      }),
    }));
}

/**
 * The schedule a registration asks for, checked against what is offered.
 * When nothing is offered there is no choice and null is returned.
 * @param {unknown} value - the label the student picked
 * @param {Array<{ label: string }>} offered
 */
function pickSchedule(value, offered) {
  if (!offered || offered.length === 0) return null;
  const wanted = keyOf(typeof value === "string" ? value : "");
  if (!wanted) {
    if (offered.length === 1) return offered[0].label;
    throw new BadRequestError(`Please choose a schedule: ${offered.map((s) => s.label).join(" or ")}`);
  }
  const match = offered.find((s) => keyOf(s.label) === wanted);
  if (!match) {
    throw new BadRequestError(
      `The ${String(value).trim()} schedule is not available (it may be full). Please choose: ${offered.map((s) => s.label).join(" or ")}`
    );
  }
  return match.label;
}

module.exports = { keyOf, openGroupBatchWhere, schedulesFor, commonSchedules, pickSchedule };
