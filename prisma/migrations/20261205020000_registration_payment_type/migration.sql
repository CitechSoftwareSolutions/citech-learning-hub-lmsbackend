-- AlterTable
ALTER TABLE "course_registrations" ADD COLUMN     "first_payment_amount" DECIMAL(10,2),
ADD COLUMN     "payment_type" "CoursePaymentType" NOT NULL DEFAULT 'FULL_PAYMENT';
