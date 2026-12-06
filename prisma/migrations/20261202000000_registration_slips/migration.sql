-- CreateEnum
CREATE TYPE "RegistrationSlipStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "registration_slips" (
    "slip_id" SERIAL NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "course_registration_id" INTEGER,
    "workshop_booking_id" INTEGER,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL,
    "file_key" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "note" TEXT,
    "status" "RegistrationSlipStatus" NOT NULL DEFAULT 'PENDING',
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,

    CONSTRAINT "registration_slips_pkey" PRIMARY KEY ("slip_id")
);

-- CreateIndex
CREATE INDEX "registration_slips_status_uploaded_at_idx" ON "registration_slips"("status", "uploaded_at");

-- CreateIndex
CREATE INDEX "registration_slips_course_registration_id_idx" ON "registration_slips"("course_registration_id");

-- CreateIndex
CREATE INDEX "registration_slips_workshop_booking_id_idx" ON "registration_slips"("workshop_booking_id");

-- AddForeignKey
ALTER TABLE "registration_slips" ADD CONSTRAINT "registration_slips_course_registration_id_fkey" FOREIGN KEY ("course_registration_id") REFERENCES "course_registrations"("registration_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registration_slips" ADD CONSTRAINT "registration_slips_workshop_booking_id_fkey" FOREIGN KEY ("workshop_booking_id") REFERENCES "workshop_bookings"("booking_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registration_slips" ADD CONSTRAINT "registration_slips_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;
