-- CreateEnum
CREATE TYPE "BundleDiscountType" AS ENUM ('AMOUNT', 'PERCENT');

-- AlterTable
ALTER TABLE "course_registrations" ADD COLUMN     "bundle_group" VARCHAR(36),
ADD COLUMN     "bundle_id" INTEGER;

-- CreateTable
CREATE TABLE "course_bundles" (
    "bundle_id" SERIAL NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "full_discount_type" "BundleDiscountType",
    "full_discount_value" DECIMAL(10,2),
    "full_starts_at" TIMESTAMP(3),
    "full_ends_at" TIMESTAMP(3),
    "installment_discount_type" "BundleDiscountType",
    "installment_discount_value" DECIMAL(10,2),
    "installment_starts_at" TIMESTAMP(3),
    "installment_ends_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_bundles_pkey" PRIMARY KEY ("bundle_id")
);

-- CreateTable
CREATE TABLE "course_bundle_courses" (
    "bundle_id" INTEGER NOT NULL,
    "course_id" INTEGER NOT NULL,

    CONSTRAINT "course_bundle_courses_pkey" PRIMARY KEY ("bundle_id","course_id")
);

-- CreateIndex
CREATE INDEX "course_bundle_courses_course_id_idx" ON "course_bundle_courses"("course_id");

-- CreateIndex
CREATE INDEX "course_registrations_bundle_group_idx" ON "course_registrations"("bundle_group");

-- AddForeignKey
ALTER TABLE "course_bundle_courses" ADD CONSTRAINT "course_bundle_courses_bundle_id_fkey" FOREIGN KEY ("bundle_id") REFERENCES "course_bundles"("bundle_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_bundle_courses" ADD CONSTRAINT "course_bundle_courses_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_bundle_id_fkey" FOREIGN KEY ("bundle_id") REFERENCES "course_bundles"("bundle_id") ON DELETE SET NULL ON UPDATE CASCADE;
