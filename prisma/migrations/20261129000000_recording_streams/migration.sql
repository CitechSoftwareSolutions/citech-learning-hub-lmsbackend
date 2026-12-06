-- CreateEnum
CREATE TYPE "RecordingStreamStatus" AS ENUM ('UPLOADING', 'PROCESSING', 'READY', 'FAILED');

-- AlterTable
ALTER TABLE "lecture_materials" ADD COLUMN     "stream_error" TEXT,
ADD COLUMN     "stream_key" TEXT,
ADD COLUMN     "stream_path" TEXT,
ADD COLUMN     "stream_status" "RecordingStreamStatus",
ADD COLUMN     "video_link_url" TEXT;

-- CreateTable
CREATE TABLE "recording_uploads" (
    "upload_id" TEXT NOT NULL,
    "material_id" INTEGER NOT NULL,
    "created_by" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT,
    "total_bytes" BIGINT NOT NULL,
    "received_bytes" BIGINT NOT NULL DEFAULT 0,
    "chunk_size" INTEGER NOT NULL,
    "next_chunk" INTEGER NOT NULL DEFAULT 0,
    "temp_path" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recording_uploads_pkey" PRIMARY KEY ("upload_id")
);

-- CreateIndex
CREATE INDEX "recording_uploads_material_id_idx" ON "recording_uploads"("material_id");

-- AddForeignKey
ALTER TABLE "recording_uploads" ADD CONSTRAINT "recording_uploads_material_id_fkey" FOREIGN KEY ("material_id") REFERENCES "lecture_materials"("material_id") ON DELETE CASCADE ON UPDATE CASCADE;

