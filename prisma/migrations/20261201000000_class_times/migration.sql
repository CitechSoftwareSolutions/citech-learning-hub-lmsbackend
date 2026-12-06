-- AlterTable
ALTER TABLE "course_sessions" ADD COLUMN     "actual_end_at" TIMESTAMP(3),
ADD COLUMN     "actual_start_at" TIMESTAMP(3),
ADD COLUMN     "ended_by_user_id" INTEGER,
ADD COLUMN     "started_by_user_id" INTEGER;
