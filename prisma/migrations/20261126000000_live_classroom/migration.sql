-- AlterTable
ALTER TABLE "workshops" ADD COLUMN     "host_instructor_id" INTEGER,
ADD COLUMN     "live_room_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "live_room_joins" (
    "join_id" SERIAL NOT NULL,
    "room_name" TEXT NOT NULL,
    "event_kind" VARCHAR(20) NOT NULL,
    "course_session_id" INTEGER,
    "workshop_id" INTEGER,
    "user_id" INTEGER,
    "booking_id" INTEGER,
    "display_name" TEXT NOT NULL,
    "is_host" BOOLEAN NOT NULL DEFAULT false,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_room_joins_pkey" PRIMARY KEY ("join_id")
);

-- CreateIndex
CREATE INDEX "live_room_joins_course_session_id_idx" ON "live_room_joins"("course_session_id");

-- CreateIndex
CREATE INDEX "live_room_joins_workshop_id_idx" ON "live_room_joins"("workshop_id");

-- AddForeignKey
ALTER TABLE "workshops" ADD CONSTRAINT "workshops_host_instructor_id_fkey" FOREIGN KEY ("host_instructor_id") REFERENCES "instructors"("instructor_id") ON DELETE SET NULL ON UPDATE CASCADE;

