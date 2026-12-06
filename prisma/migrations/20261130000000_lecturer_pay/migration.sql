-- CreateEnum
CREATE TYPE "LecturerPayType" AS ENUM ('HOURLY', 'REVENUE_SHARE');

-- AlterTable
ALTER TABLE "course_sessions" ADD COLUMN     "instructor_id" INTEGER;

-- CreateTable
CREATE TABLE "lecturer_pay_rates" (
    "rate_id" SERIAL NOT NULL,
    "instructor_id" INTEGER NOT NULL,
    "pay_type" "LecturerPayType" NOT NULL,
    "hourly_rate" DECIMAL(10,2),
    "revenue_percent" DECIMAL(5,2),
    "currency_code" VARCHAR(3) NOT NULL DEFAULT 'LKR',
    "effective_from" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lecturer_pay_rates_pkey" PRIMARY KEY ("rate_id")
);

-- CreateTable
CREATE TABLE "lecturer_payouts" (
    "payout_id" SERIAL NOT NULL,
    "instructor_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL DEFAULT 'LKR',
    "paid_on" TIMESTAMP(3) NOT NULL,
    "method" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lecturer_payouts_pkey" PRIMARY KEY ("payout_id")
);

-- CreateIndex
CREATE INDEX "lecturer_pay_rates_instructor_id_effective_from_idx" ON "lecturer_pay_rates"("instructor_id", "effective_from");

-- CreateIndex
CREATE INDEX "lecturer_payouts_instructor_id_paid_on_idx" ON "lecturer_payouts"("instructor_id", "paid_on");

-- AddForeignKey
ALTER TABLE "course_sessions" ADD CONSTRAINT "course_sessions_instructor_id_fkey" FOREIGN KEY ("instructor_id") REFERENCES "instructors"("instructor_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecturer_pay_rates" ADD CONSTRAINT "lecturer_pay_rates_instructor_id_fkey" FOREIGN KEY ("instructor_id") REFERENCES "instructors"("instructor_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecturer_payouts" ADD CONSTRAINT "lecturer_payouts_instructor_id_fkey" FOREIGN KEY ("instructor_id") REFERENCES "instructors"("instructor_id") ON DELETE CASCADE ON UPDATE CASCADE;
