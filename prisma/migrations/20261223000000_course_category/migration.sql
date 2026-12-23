-- CreateEnum
CREATE TYPE "CourseCategory" AS ENUM ('AFTER_OL', 'AFTER_AL', 'PROFESSIONAL', 'UNDERGRADUATE', 'POSTGRADUATE');

-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "category" "CourseCategory";
