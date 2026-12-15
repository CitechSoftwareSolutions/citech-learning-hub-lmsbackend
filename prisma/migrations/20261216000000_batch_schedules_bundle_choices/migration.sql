-- AlterTable
ALTER TABLE "batches" ADD COLUMN     "schedule_details" VARCHAR(300),
ADD COLUMN     "schedule_label" VARCHAR(60);

-- AlterTable
ALTER TABLE "course_bundle_courses" ADD COLUMN     "choice_group" VARCHAR(60);

-- AlterTable
ALTER TABLE "course_registrations" ADD COLUMN     "schedule_label" VARCHAR(60);
