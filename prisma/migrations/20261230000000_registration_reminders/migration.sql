-- Payment reminders sent to people who registered but have not sent a bank slip
ALTER TABLE "course_registrations" ADD COLUMN "last_reminder_at" TIMESTAMP(3);
ALTER TABLE "course_registrations" ADD COLUMN "reminder_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "workshop_bookings" ADD COLUMN "last_reminder_at" TIMESTAMP(3);
ALTER TABLE "workshop_bookings" ADD COLUMN "reminder_count" INTEGER NOT NULL DEFAULT 0;
