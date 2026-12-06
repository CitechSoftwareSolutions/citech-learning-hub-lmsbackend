-- CreateEnum
CREATE TYPE "OfferType" AS ENUM ('EARLY_BIRD', 'SEAT_LIMITED');

-- AlterTable
ALTER TABLE "course_offers" ADD COLUMN     "full_payment_only" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "offer_type" "OfferType" NOT NULL DEFAULT 'EARLY_BIRD',
ADD COLUMN     "seat_limit" INTEGER;
