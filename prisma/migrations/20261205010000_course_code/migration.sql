-- AlterTable
ALTER TABLE "courses" ADD COLUMN "course_code" VARCHAR(10);

-- CreateIndex
CREATE UNIQUE INDEX "courses_course_code_key" ON "courses"("course_code");
