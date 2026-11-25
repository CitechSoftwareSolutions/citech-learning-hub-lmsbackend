-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'INSTRUCTOR', 'STUDENT');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'PENDING');

-- CreateEnum
CREATE TYPE "CourseStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'DRAFT');

-- CreateEnum
CREATE TYPE "AccessStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'COMPLETED');

-- CreateEnum
CREATE TYPE "BatchType" AS ENUM ('CORE_THEORY', 'RAPID_REVISION');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ModuleStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "MaterialType" AS ENUM ('VIDEO', 'PDF', 'LINK', 'DOCUMENT', 'IMAGE', 'TEXT');

-- CreateEnum
CREATE TYPE "MaterialCategory" AS ENUM ('SHORT_NOTE', 'SUMMARY', 'LECTURE_MATERIAL', 'GUIDELINE', 'OTHER');

-- CreateEnum
CREATE TYPE "MaterialVisibility" AS ENUM ('VISIBLE', 'HIDDEN');

-- CreateEnum
CREATE TYPE "MaterialStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "QuestionType" AS ENUM ('MCQ', 'SINGLE_CHOICE', 'MATCHING', 'TRUE_FALSE', 'SHORT_ANSWER', 'ESSAY');

-- CreateEnum
CREATE TYPE "QuestionStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "ExamType" AS ENUM ('MIDTERM', 'FINAL', 'QUIZ', 'MOCK');

-- CreateEnum
CREATE TYPE "DeliveryMode" AS ENUM ('INDIVIDUAL', 'GROUP');

-- CreateEnum
CREATE TYPE "CourseFormat" AS ENUM ('ONLINE', 'PHYSICAL');

-- CreateEnum
CREATE TYPE "StudentTeam" AS ENUM ('ONLINE_INDIVIDUAL', 'ONLINE_GROUP', 'PHYSICAL_INDIVIDUAL', 'PHYSICAL_GROUP');

-- CreateEnum
CREATE TYPE "CoursePaymentType" AS ENUM ('FULL_PAYMENT', 'TWO_INSTALLMENTS', 'MONTHLY');

-- CreateEnum
CREATE TYPE "CourseSessionStatus" AS ENUM ('SCHEDULED', 'RESCHEDULED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ExamStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ExamAttemptStatus" AS ENUM ('IN_PROGRESS', 'SUBMITTED', 'GRADED');

-- CreateEnum
CREATE TYPE "EligibilityMethod" AS ENUM ('MANUAL', 'AUTOMATIC');

-- CreateEnum
CREATE TYPE "AssignmentStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "SubmissionStatus" AS ENUM ('SUBMITTED', 'GRADED', 'LATE');

-- CreateEnum
CREATE TYPE "RecorrectionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AttendanceSessionType" AS ENUM ('LECTURE', 'LAB', 'TUTORIAL');

-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'LATE', 'EXCUSED');

-- CreateEnum
CREATE TYPE "ProgressStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('SYSTEM', 'ANNOUNCEMENT', 'ACADEMIC', 'TRANSACTIONAL');

-- CreateEnum
CREATE TYPE "AudienceType" AS ENUM ('ALL', 'COURSE', 'BATCH', 'STUDENT', 'PAYMENT_STATUS');

-- CreateEnum
CREATE TYPE "AnnouncementAttachmentKind" AS ENUM ('LINK', 'IMAGE', 'PDF', 'DOCUMENT');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- CreateEnum
CREATE TYPE "PaymentPlanStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "InstallmentStatus" AS ENUM ('PAID', 'UNPAID', 'OVERDUE');

-- CreateEnum
CREATE TYPE "DiscountValueType" AS ENUM ('FIXED', 'PERCENTAGE');

-- CreateEnum
CREATE TYPE "DiscountTriggerType" AS ENUM ('FULL_PAYMENT', 'SEASONAL');

-- CreateEnum
CREATE TYPE "DiscountStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "FeedbackType" AS ENUM ('COURSE', 'LECTURE', 'QUIZ', 'GENERAL');

-- CreateEnum
CREATE TYPE "MockExamStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CLOSED');

-- CreateEnum
CREATE TYPE "MockExamBookingStatus" AS ENUM ('PENDING', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "MockExamBookingSource" AS ENUM ('WEBSITE', 'LMS');

-- CreateEnum
CREATE TYPE "CourseRegistrationStatus" AS ENUM ('PENDING', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "FeedbackStatus" AS ENUM ('PENDING', 'REVIEWED', 'RESOLVED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "WorkshopStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CLOSED');

-- CreateEnum
CREATE TYPE "WorkshopBookingStatus" AS ENUM ('PENDING', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "WorkshopBookingSource" AS ENUM ('WEBSITE', 'LMS');

-- CreateTable
CREATE TABLE "users" (
    "user_id" SERIAL NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "password_hash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "profile_image" TEXT,
    "status" "UserStatus" NOT NULL,
    "current_session_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "students" (
    "student_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "student_code" TEXT NOT NULL,
    "dob" TIMESTAMP(3),
    "address" TEXT,
    "guardian_name" TEXT,
    "guardian_phone" TEXT,
    "registration_source" TEXT DEFAULT 'SELF_REGISTERED',

    CONSTRAINT "students_pkey" PRIMARY KEY ("student_id")
);

-- CreateTable
CREATE TABLE "instructors" (
    "instructor_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "bio" TEXT,
    "specialization" TEXT,

    CONSTRAINT "instructors_pkey" PRIMARY KEY ("instructor_id")
);

-- CreateTable
CREATE TABLE "courses" (
    "course_id" SERIAL NOT NULL,
    "course_name" TEXT NOT NULL,
    "description" TEXT,
    "price" DECIMAL(10,2) NOT NULL,
    "duration_weeks" INTEGER NOT NULL,
    "status" "CourseStatus" NOT NULL,
    "currency_code" VARCHAR(3),
    "is_free" BOOLEAN NOT NULL DEFAULT false,
    "cover_image_key" TEXT,
    "physical_venue" TEXT,
    "is_featured" BOOLEAN NOT NULL DEFAULT false,
    "featured_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courses_pkey" PRIMARY KEY ("course_id")
);

-- CreateTable
CREATE TABLE "batches" (
    "batch_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "batch_name" TEXT NOT NULL,
    "batch_type" "BatchType",
    "start_date" TIMESTAMP(3),
    "end_date" TIMESTAMP(3),
    "capacity" INTEGER NOT NULL,
    "access_status" "AccessStatus" NOT NULL,
    "status" "BatchStatus" NOT NULL,
    "whatsapp_group_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "batches_pkey" PRIMARY KEY ("batch_id")
);

-- CreateTable
CREATE TABLE "lecturer_assignments" (
    "assignment_id" SERIAL NOT NULL,
    "instructor_id" INTEGER NOT NULL,
    "course_id" INTEGER NOT NULL,
    "batch_id" INTEGER,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lecturer_assignments_pkey" PRIMARY KEY ("assignment_id")
);

-- CreateTable
CREATE TABLE "enrollments" (
    "enrollment_id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "enrolled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "access_status" "AccessStatus" NOT NULL,
    "status" "EnrollmentStatus" NOT NULL,
    "team" "StudentTeam" NOT NULL DEFAULT 'ONLINE_GROUP',
    "list_price" DECIMAL(10,2),
    "offer_price" DECIMAL(10,2),
    "course_offer_id" INTEGER,
    "price_locked_at" TIMESTAMP(3),

    CONSTRAINT "enrollments_pkey" PRIMARY KEY ("enrollment_id")
);

-- CreateTable
CREATE TABLE "modules" (
    "module_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "module_name" TEXT NOT NULL,
    "module_order" INTEGER NOT NULL,
    "description" TEXT,
    "status" "ModuleStatus" NOT NULL,
    "banner_image_url" TEXT,
    "curriculum_text" TEXT,
    "curriculum_pdf_url" TEXT,

    CONSTRAINT "modules_pkey" PRIMARY KEY ("module_id")
);

-- CreateTable
CREATE TABLE "lecture_materials" (
    "material_id" SERIAL NOT NULL,
    "module_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "category" "MaterialCategory" NOT NULL DEFAULT 'OTHER',
    "material_type" "MaterialType" NOT NULL,
    "week_number" INTEGER,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "file_url" TEXT,
    "file_name" TEXT,
    "file_size_bytes" INTEGER,
    "mime_type" TEXT,
    "text_content" TEXT,
    "allow_download" BOOLEAN NOT NULL DEFAULT true,
    "vimeo_video_id" TEXT,
    "thumbnail_url" TEXT,
    "duration_secs" INTEGER,
    "page_count" INTEGER,
    "version" INTEGER DEFAULT 1,
    "visibility" "MaterialVisibility" NOT NULL DEFAULT 'VISIBLE',
    "deadline_at" TIMESTAMP(3),
    "uploaded_by" INTEGER NOT NULL,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "MaterialStatus" NOT NULL DEFAULT 'ACTIVE',
    "audience_teams" "StudentTeam"[] DEFAULT ARRAY[]::"StudentTeam"[],

    CONSTRAINT "lecture_materials_pkey" PRIMARY KEY ("material_id")
);

-- CreateTable
CREATE TABLE "question_bank" (
    "question_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "module_id" INTEGER,
    "category" TEXT NOT NULL DEFAULT 'modular',
    "question_text" TEXT NOT NULL,
    "question_type" "QuestionType" NOT NULL,
    "marks" DOUBLE PRECISION NOT NULL,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "QuestionStatus" NOT NULL,
    "explanation" TEXT,

    CONSTRAINT "question_bank_pkey" PRIMARY KEY ("question_id")
);

-- CreateTable
CREATE TABLE "question_bulk_upload_batches" (
    "batch_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "uploaded_by" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "total_rows" INTEGER NOT NULL,
    "valid_rows" INTEGER NOT NULL,
    "invalid_rows" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),

    CONSTRAINT "question_bulk_upload_batches_pkey" PRIMARY KEY ("batch_id")
);

-- CreateTable
CREATE TABLE "question_bulk_upload_items" (
    "item_id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "row_number" INTEGER NOT NULL,
    "question_type" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "module_id" INTEGER,
    "module_name" TEXT,
    "question_text" TEXT NOT NULL DEFAULT '',
    "marks" DOUBLE PRECISION,
    "difficulty" TEXT,
    "options_json" JSONB NOT NULL,
    "model_answer" TEXT,
    "explanation" TEXT,
    "validation_errors" JSONB NOT NULL DEFAULT '[]',
    "validation_warnings" JSONB NOT NULL DEFAULT '[]',
    "is_included" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "question_bulk_upload_items_pkey" PRIMARY KEY ("item_id")
);

-- CreateTable
CREATE TABLE "student_practice_progress" (
    "id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "question_id" INTEGER NOT NULL,
    "selected_option_id" INTEGER,
    "answer_text" TEXT,
    "is_correct" BOOLEAN,
    "is_reviewed" BOOLEAN NOT NULL DEFAULT false,
    "reviewed_at" TIMESTAMP(3),

    CONSTRAINT "student_practice_progress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "question_options" (
    "option_id" SERIAL NOT NULL,
    "question_id" INTEGER NOT NULL,
    "option_text" TEXT NOT NULL,
    "is_correct" BOOLEAN NOT NULL,
    "explanation" TEXT,

    CONSTRAINT "question_options_pkey" PRIMARY KEY ("option_id")
);

-- CreateTable
CREATE TABLE "exams" (
    "exam_id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "module_id" INTEGER,
    "title" TEXT NOT NULL,
    "exam_type" "ExamType" NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'modular',
    "total_marks" DOUBLE PRECISION NOT NULL,
    "pass_marks" DOUBLE PRECISION NOT NULL,
    "price" DECIMAL(10,2),
    "currency_code" TEXT DEFAULT 'LKR',
    "duration_mins" INTEGER NOT NULL,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3) NOT NULL,
    "live_stream_url" TEXT,
    "created_by" INTEGER NOT NULL,
    "status" "ExamStatus" NOT NULL,
    "selection_mode" TEXT NOT NULL DEFAULT 'manual',
    "question_pool" TEXT,
    "random_per_student" BOOLEAN NOT NULL DEFAULT false,
    "easy_count" INTEGER,
    "medium_count" INTEGER,
    "hard_count" INTEGER,
    "reschedule_reason" TEXT,
    "notify_students" BOOLEAN NOT NULL DEFAULT false,
    "delivery_mode" TEXT NOT NULL DEFAULT 'free_navigation',

    CONSTRAINT "exams_pkey" PRIMARY KEY ("exam_id")
);

-- CreateTable
CREATE TABLE "exam_questions" (
    "id" SERIAL NOT NULL,
    "exam_id" INTEGER NOT NULL,
    "question_id" INTEGER NOT NULL,
    "question_order" INTEGER NOT NULL,

    CONSTRAINT "exam_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_attempts" (
    "attempt_id" SERIAL NOT NULL,
    "exam_id" INTEGER NOT NULL,
    "student_id" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMP(3),
    "score" DOUBLE PRECISION,
    "status" "ExamAttemptStatus" NOT NULL,

    CONSTRAINT "exam_attempts_pkey" PRIMARY KEY ("attempt_id")
);

-- CreateTable
CREATE TABLE "student_answers" (
    "answer_id" SERIAL NOT NULL,
    "attempt_id" INTEGER NOT NULL,
    "question_id" INTEGER NOT NULL,
    "selected_option_id" INTEGER,
    "answer_text" TEXT,
    "is_correct" BOOLEAN,
    "marks_awarded" DOUBLE PRECISION,

    CONSTRAINT "student_answers_pkey" PRIMARY KEY ("answer_id")
);

-- CreateTable
CREATE TABLE "exam_eligibility" (
    "eligibility_id" SERIAL NOT NULL,
    "exam_id" INTEGER NOT NULL,
    "student_id" INTEGER NOT NULL,
    "is_eligible" BOOLEAN NOT NULL,
    "method" "EligibilityMethod" NOT NULL,
    "updated_by" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exam_eligibility_pkey" PRIMARY KEY ("eligibility_id")
);

-- CreateTable
CREATE TABLE "assignments" (
    "assignment_id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "module_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "file_url" TEXT,
    "deadline_at" TIMESTAMP(3) NOT NULL,
    "total_marks" DOUBLE PRECISION NOT NULL,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "AssignmentStatus" NOT NULL,

    CONSTRAINT "assignments_pkey" PRIMARY KEY ("assignment_id")
);

-- CreateTable
CREATE TABLE "assignment_submissions" (
    "submission_id" SERIAL NOT NULL,
    "assignment_id" INTEGER NOT NULL,
    "student_id" INTEGER NOT NULL,
    "file_url" TEXT NOT NULL,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "grade" DOUBLE PRECISION,
    "feedback" TEXT,
    "graded_by" INTEGER,
    "graded_at" TIMESTAMP(3),
    "status" "SubmissionStatus" NOT NULL,

    CONSTRAINT "assignment_submissions_pkey" PRIMARY KEY ("submission_id")
);

-- CreateTable
CREATE TABLE "recorrection_requests" (
    "request_id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "related_type" TEXT NOT NULL,
    "related_id" INTEGER,
    "reason" TEXT NOT NULL,
    "status" "RecorrectionStatus" NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_by" INTEGER,
    "resolved_at" TIMESTAMP(3),
    "response_note" TEXT,

    CONSTRAINT "recorrection_requests_pkey" PRIMARY KEY ("request_id")
);

-- CreateTable
CREATE TABLE "attendance_sessions" (
    "session_id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "module_id" INTEGER NOT NULL,
    "session_date" TIMESTAMP(3) NOT NULL,
    "session_type" "AttendanceSessionType" NOT NULL,
    "created_by" INTEGER NOT NULL,

    CONSTRAINT "attendance_sessions_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "attendance_records" (
    "record_id" SERIAL NOT NULL,
    "session_id" INTEGER NOT NULL,
    "student_id" INTEGER NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "marked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_records_pkey" PRIMARY KEY ("record_id")
);

-- CreateTable
CREATE TABLE "student_progress" (
    "progress_id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "module_id" INTEGER NOT NULL,
    "status" "ProgressStatus" NOT NULL,
    "completion_pct" DOUBLE PRECISION NOT NULL,
    "last_accessed" TIMESTAMP(3),

    CONSTRAINT "student_progress_pkey" PRIMARY KEY ("progress_id")
);

-- CreateTable
CREATE TABLE "material_progress" (
    "id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "material_id" INTEGER NOT NULL,
    "watched_secs" INTEGER,
    "last_page" INTEGER,
    "is_completed" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "material_progress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "notification_id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "notif_type" "NotificationType" NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" INTEGER,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email_requested" BOOLEAN NOT NULL DEFAULT false,
    "email_sent_count" INTEGER NOT NULL DEFAULT 0,
    "email_failed_count" INTEGER NOT NULL DEFAULT 0,
    "email_finished_at" TIMESTAMP(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("notification_id")
);

-- CreateTable
CREATE TABLE "announcement_audiences" (
    "id" SERIAL NOT NULL,
    "notification_id" INTEGER NOT NULL,
    "audience_type" "AudienceType" NOT NULL,
    "target_id" INTEGER,
    "payment_filter" TEXT,

    CONSTRAINT "announcement_audiences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_attachments" (
    "id" SERIAL NOT NULL,
    "notification_id" INTEGER NOT NULL,
    "kind" "AnnouncementAttachmentKind" NOT NULL,
    "file_url" TEXT NOT NULL,
    "file_name" TEXT,
    "file_size_bytes" INTEGER,
    "mime_type" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_recipients" (
    "id" SERIAL NOT NULL,
    "notification_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "notification_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "payment_id" SERIAL NOT NULL,
    "enrollment_id" INTEGER NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "payment_method" TEXT NOT NULL,
    "transaction_ref" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL,
    "paid_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "discount_offer_id" TEXT,
    "discount_amount" DECIMAL(10,2),

    CONSTRAINT "payments_pkey" PRIMARY KEY ("payment_id")
);

-- CreateTable
CREATE TABLE "payment_slips" (
    "slip_id" SERIAL NOT NULL,
    "payment_id" INTEGER NOT NULL,
    "installment_id" INTEGER,
    "file_key" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "student_note" TEXT,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,

    CONSTRAINT "payment_slips_pkey" PRIMARY KEY ("slip_id")
);

-- CreateTable
CREATE TABLE "payment_plans" (
    "plan_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "plan_name" TEXT NOT NULL,
    "total_amount" DECIMAL(10,2) NOT NULL,
    "num_installments" INTEGER NOT NULL,
    "status" "PaymentPlanStatus" NOT NULL,

    CONSTRAINT "payment_plans_pkey" PRIMARY KEY ("plan_id")
);

-- CreateTable
CREATE TABLE "payment_installments" (
    "installment_id" SERIAL NOT NULL,
    "enrollment_id" INTEGER NOT NULL,
    "plan_id" INTEGER NOT NULL,
    "installment_no" INTEGER NOT NULL,
    "due_date" TIMESTAMP(3) NOT NULL,
    "amount_due" DECIMAL(10,2) NOT NULL,
    "status" "InstallmentStatus" NOT NULL,
    "payment_id" INTEGER,
    "original_due_date" TIMESTAMP(3),
    "extended_at" TIMESTAMP(3),
    "extended_by" INTEGER,
    "extension_note" TEXT,

    CONSTRAINT "payment_installments_pkey" PRIMARY KEY ("installment_id")
);

-- CreateTable
CREATE TABLE "final_exam_cutoffs" (
    "id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "cutoff_marks" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "final_exam_cutoffs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "final_mock_access" (
    "id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "course_id" INTEGER NOT NULL,
    "attempts_used" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "is_eligible" BOOLEAN NOT NULL DEFAULT false,
    "last_reset_at" TIMESTAMP(3),
    "last_reset_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "final_mock_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_mock_exams" (
    "id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "course_id" INTEGER NOT NULL,
    "module_id" INTEGER,
    "exam_source" TEXT NOT NULL,
    "total_questions" INTEGER NOT NULL,
    "duration_mins" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_mock_exams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_mock_exam_attempts" (
    "id" SERIAL NOT NULL,
    "mock_exam_id" INTEGER NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in_progress',
    "score" DOUBLE PRECISION,
    "total_marks" DOUBLE PRECISION,
    "percentage" DOUBLE PRECISION,
    "is_above_cutoff" BOOLEAN,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMP(3),

    CONSTRAINT "student_mock_exam_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_mock_exam_answers" (
    "id" SERIAL NOT NULL,
    "attempt_id" INTEGER NOT NULL,
    "question_id" INTEGER NOT NULL,
    "selected_option_id" INTEGER,
    "answer_text" TEXT,
    "is_correct" BOOLEAN,

    CONSTRAINT "student_mock_exam_answers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discount_offers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "course_id" INTEGER,
    "trigger_type" "DiscountTriggerType" NOT NULL,
    "value_type" "DiscountValueType" NOT NULL,
    "value" DECIMAL(10,2) NOT NULL,
    "max_discount" DECIMAL(10,2),
    "valid_from" TIMESTAMP(3),
    "valid_to" TIMESTAMP(3),
    "status" "DiscountStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discount_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "setting_key" TEXT NOT NULL,
    "setting_value" JSONB NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" INTEGER,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("setting_key")
);

-- CreateTable
CREATE TABLE "user_preferences" (
    "user_id" INTEGER NOT NULL,
    "preferences" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "course_delivery_options" (
    "delivery_option_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "format" "CourseFormat" NOT NULL DEFAULT 'ONLINE',
    "mode" "DeliveryMode" NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_delivery_options_pkey" PRIMARY KEY ("delivery_option_id")
);

-- CreateTable
CREATE TABLE "course_offers" (
    "offer_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "label" VARCHAR(60),
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "cancelled_at" TIMESTAMP(3),
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_offers_pkey" PRIMARY KEY ("offer_id")
);

-- CreateTable
CREATE TABLE "course_offer_prices" (
    "offer_price_id" SERIAL NOT NULL,
    "offer_id" INTEGER NOT NULL,
    "format" "CourseFormat" NOT NULL,
    "mode" "DeliveryMode" NOT NULL,
    "offer_price" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "course_offer_prices_pkey" PRIMARY KEY ("offer_price_id")
);

-- CreateTable
CREATE TABLE "course_payment_options" (
    "payment_option_id" SERIAL NOT NULL,
    "course_id" INTEGER NOT NULL,
    "payment_type" "CoursePaymentType" NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_payment_options_pkey" PRIMARY KEY ("payment_option_id")
);

-- CreateTable
CREATE TABLE "course_sessions" (
    "session_id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "session_number" INTEGER NOT NULL,
    "title" TEXT,
    "scheduled_start_at" TIMESTAMP(3) NOT NULL,
    "scheduled_end_at" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "live_url" TEXT,
    "status" "CourseSessionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "original_start_at" TIMESTAMP(3),
    "original_end_at" TIMESTAMP(3),
    "reschedule_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_sessions_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "student_feedback" (
    "feedback_id" SERIAL NOT NULL,
    "student_id" INTEGER NOT NULL,
    "feedback_type" "FeedbackType" NOT NULL,
    "course_id" INTEGER,
    "batch_id" INTEGER,
    "recording_id" INTEGER,
    "exam_id" INTEGER,
    "rating" INTEGER NOT NULL,
    "category" TEXT,
    "subject" TEXT,
    "comment" TEXT NOT NULL,
    "is_anonymous" BOOLEAN NOT NULL DEFAULT false,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'PENDING',
    "admin_response" TEXT,
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_feedback_pkey" PRIMARY KEY ("feedback_id")
);

-- CreateTable
CREATE TABLE "mock_exams" (
    "mock_exam_id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "exam_date" TIMESTAMP(3) NOT NULL,
    "venue" TEXT NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL DEFAULT 'LKR',
    "total_slots" INTEGER NOT NULL,
    "status" "MockExamStatus" NOT NULL DEFAULT 'DRAFT',
    "keep_public_after_date" BOOLEAN NOT NULL DEFAULT false,
    "whatsapp_group_url" TEXT,
    "is_featured" BOOLEAN NOT NULL DEFAULT false,
    "join_url" TEXT,
    "ends_at" TIMESTAMP(3),
    "online_exam" BOOLEAN NOT NULL DEFAULT false,
    "exam_duration_mins" INTEGER,
    "pass_mark_percent" INTEGER,
    "show_answers_after" BOOLEAN NOT NULL DEFAULT true,
    "poster_image_key" TEXT,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mock_exams_pkey" PRIMARY KEY ("mock_exam_id")
);

-- CreateTable
CREATE TABLE "mock_exam_bookings" (
    "booking_id" SERIAL NOT NULL,
    "reference" TEXT NOT NULL,
    "mock_exam_id" INTEGER NOT NULL,
    "student_id" INTEGER,
    "source" "MockExamBookingSource" NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL,
    "status" "MockExamBookingStatus" NOT NULL DEFAULT 'PENDING',
    "order_id" TEXT,
    "slot_number" INTEGER,
    "paid_at" TIMESTAMP(3),
    "email_sent_at" TIMESTAMP(3),
    "pass_token_hash" TEXT,
    "pass_issued_at" TIMESTAMP(3),
    "pass_revoked_at" TIMESTAMP(3),
    "pass_last_opened_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mock_exam_bookings_pkey" PRIMARY KEY ("booking_id")
);

-- CreateTable
CREATE TABLE "course_registrations" (
    "registration_id" SERIAL NOT NULL,
    "reference" TEXT NOT NULL,
    "course_id" INTEGER NOT NULL,
    "format" "CourseFormat" NOT NULL,
    "mode" "DeliveryMode" NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "dob" TIMESTAMP(3),
    "country" TEXT,
    "address" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL,
    "list_price" DECIMAL(10,2),
    "offer_price" DECIMAL(10,2),
    "course_offer_id" INTEGER,
    "status" "CourseRegistrationStatus" NOT NULL DEFAULT 'PENDING',
    "order_id" TEXT,
    "checkout_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "website_user_id" TEXT,
    "student_id" INTEGER,
    "enrollment_id" INTEGER,
    "payment_id" INTEGER,
    "new_account" BOOLEAN NOT NULL DEFAULT false,
    "needs_attention" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_registrations_pkey" PRIMARY KEY ("registration_id")
);

-- CreateTable
CREATE TABLE "website_users" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT NOT NULL,
    "email_verified" TIMESTAMP(3),
    "image" TEXT,
    "password_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "website_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "website_accounts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_account_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "website_video_views" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "course_id" TEXT NOT NULL,
    "video_id" TEXT NOT NULL,
    "viewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_video_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "website_legacy_registrations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "course" TEXT NOT NULL,
    "course_id" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL,
    "order_id" TEXT,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_legacy_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workshops" (
    "workshop_id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "venue" TEXT NOT NULL,
    "join_url" TEXT,
    "whatsapp_group_url" TEXT,
    "price" DECIMAL(10,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL DEFAULT 'LKR',
    "total_slots" INTEGER NOT NULL,
    "status" "WorkshopStatus" NOT NULL DEFAULT 'DRAFT',
    "keep_public_after_date" BOOLEAN NOT NULL DEFAULT false,
    "is_featured" BOOLEAN NOT NULL DEFAULT false,
    "ends_at" TIMESTAMP(3),
    "poster_image_key" TEXT,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workshops_pkey" PRIMARY KEY ("workshop_id")
);

-- CreateTable
CREATE TABLE "workshop_bookings" (
    "booking_id" SERIAL NOT NULL,
    "reference" TEXT NOT NULL,
    "workshop_id" INTEGER NOT NULL,
    "student_id" INTEGER,
    "source" "WorkshopBookingSource" NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL,
    "status" "WorkshopBookingStatus" NOT NULL DEFAULT 'PENDING',
    "order_id" TEXT,
    "slot_number" INTEGER,
    "paid_at" TIMESTAMP(3),
    "email_sent_at" TIMESTAMP(3),
    "pass_token_hash" TEXT,
    "pass_issued_at" TIMESTAMP(3),
    "pass_revoked_at" TIMESTAMP(3),
    "pass_last_opened_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workshop_bookings_pkey" PRIMARY KEY ("booking_id")
);

-- CreateTable
CREATE TABLE "student_mock_exam_questions" (
    "id" SERIAL NOT NULL,
    "mock_exam_id" INTEGER NOT NULL,
    "question_id" INTEGER NOT NULL,
    "question_order" INTEGER NOT NULL,

    CONSTRAINT "student_mock_exam_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mock_exam_questions" (
    "id" SERIAL NOT NULL,
    "mock_exam_id" INTEGER NOT NULL,
    "question_id" INTEGER NOT NULL,
    "question_order" INTEGER NOT NULL,

    CONSTRAINT "mock_exam_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mock_exam_sittings" (
    "id" SERIAL NOT NULL,
    "booking_id" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deadline_at" TIMESTAMP(3) NOT NULL,
    "submitted_at" TIMESTAMP(3),
    "score" DOUBLE PRECISION,
    "total_marks" DOUBLE PRECISION,
    "percentage" DOUBLE PRECISION,

    CONSTRAINT "mock_exam_sittings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mock_exam_sitting_answers" (
    "id" SERIAL NOT NULL,
    "sitting_id" INTEGER NOT NULL,
    "question_id" INTEGER NOT NULL,
    "selected_option_id" INTEGER,
    "is_correct" BOOLEAN,
    "answered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mock_exam_sitting_answers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "students_user_id_key" ON "students"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "students_student_code_key" ON "students"("student_code");

-- CreateIndex
CREATE UNIQUE INDEX "instructors_user_id_key" ON "instructors"("user_id");

-- CreateIndex
CREATE INDEX "courses_is_featured_featured_at_idx" ON "courses"("is_featured", "featured_at");

-- CreateIndex
CREATE UNIQUE INDEX "enrollments_student_id_batch_id_key" ON "enrollments"("student_id", "batch_id");

-- CreateIndex
CREATE INDEX "lecture_materials_batch_id_material_type_idx" ON "lecture_materials"("batch_id", "material_type");

-- CreateIndex
CREATE INDEX "lecture_materials_category_idx" ON "lecture_materials"("category");

-- CreateIndex
CREATE INDEX "lecture_materials_batch_id_week_number_idx" ON "lecture_materials"("batch_id", "week_number");

-- CreateIndex
CREATE INDEX "question_bulk_upload_items_batch_id_row_number_idx" ON "question_bulk_upload_items"("batch_id", "row_number");

-- CreateIndex
CREATE UNIQUE INDEX "question_bulk_upload_items_batch_id_row_number_key" ON "question_bulk_upload_items"("batch_id", "row_number");

-- CreateIndex
CREATE UNIQUE INDEX "student_practice_progress_student_id_question_id_key" ON "student_practice_progress"("student_id", "question_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_questions_exam_id_question_id_key" ON "exam_questions"("exam_id", "question_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_attempts_exam_id_student_id_key" ON "exam_attempts"("exam_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_eligibility_exam_id_student_id_key" ON "exam_eligibility"("exam_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_records_session_id_student_id_key" ON "attendance_records"("session_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_progress_student_id_module_id_key" ON "student_progress"("student_id", "module_id");

-- CreateIndex
CREATE UNIQUE INDEX "material_progress_student_id_material_id_key" ON "material_progress"("student_id", "material_id");

-- CreateIndex
CREATE INDEX "announcement_audiences_notification_id_idx" ON "announcement_audiences"("notification_id");

-- CreateIndex
CREATE INDEX "notification_attachments_notification_id_idx" ON "notification_attachments"("notification_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_transaction_ref_key" ON "payments"("transaction_ref");

-- CreateIndex
CREATE UNIQUE INDEX "payment_slips_payment_id_key" ON "payment_slips"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "final_exam_cutoffs_course_id_key" ON "final_exam_cutoffs"("course_id");

-- CreateIndex
CREATE UNIQUE INDEX "final_mock_access_student_id_course_id_key" ON "final_mock_access"("student_id", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_delivery_options_course_id_format_mode_key" ON "course_delivery_options"("course_id", "format", "mode");

-- CreateIndex
CREATE INDEX "course_offers_course_id_starts_at_ends_at_idx" ON "course_offers"("course_id", "starts_at", "ends_at");

-- CreateIndex
CREATE UNIQUE INDEX "course_offer_prices_offer_id_format_mode_key" ON "course_offer_prices"("offer_id", "format", "mode");

-- CreateIndex
CREATE UNIQUE INDEX "course_payment_options_course_id_payment_type_key" ON "course_payment_options"("course_id", "payment_type");

-- CreateIndex
CREATE UNIQUE INDEX "course_sessions_batch_id_session_number_key" ON "course_sessions"("batch_id", "session_number");

-- CreateIndex
CREATE INDEX "student_feedback_student_id_idx" ON "student_feedback"("student_id");

-- CreateIndex
CREATE INDEX "student_feedback_feedback_type_idx" ON "student_feedback"("feedback_type");

-- CreateIndex
CREATE INDEX "student_feedback_status_idx" ON "student_feedback"("status");

-- CreateIndex
CREATE INDEX "mock_exams_status_exam_date_idx" ON "mock_exams"("status", "exam_date");

-- CreateIndex
CREATE UNIQUE INDEX "mock_exam_bookings_reference_key" ON "mock_exam_bookings"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "mock_exam_bookings_order_id_key" ON "mock_exam_bookings"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "mock_exam_bookings_pass_token_hash_key" ON "mock_exam_bookings"("pass_token_hash");

-- CreateIndex
CREATE INDEX "mock_exam_bookings_mock_exam_id_status_idx" ON "mock_exam_bookings"("mock_exam_id", "status");

-- CreateIndex
CREATE INDEX "mock_exam_bookings_student_id_idx" ON "mock_exam_bookings"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "mock_exam_bookings_mock_exam_id_slot_number_key" ON "mock_exam_bookings"("mock_exam_id", "slot_number");

-- CreateIndex
CREATE UNIQUE INDEX "course_registrations_reference_key" ON "course_registrations"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "course_registrations_order_id_key" ON "course_registrations"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_registrations_payment_id_key" ON "course_registrations"("payment_id");

-- CreateIndex
CREATE INDEX "course_registrations_course_id_status_idx" ON "course_registrations"("course_id", "status");

-- CreateIndex
CREATE INDEX "course_registrations_email_idx" ON "course_registrations"("email");

-- CreateIndex
CREATE INDEX "course_registrations_website_user_id_status_idx" ON "course_registrations"("website_user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "website_users_email_key" ON "website_users"("email");

-- CreateIndex
CREATE INDEX "website_accounts_user_id_idx" ON "website_accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_accounts_provider_provider_account_id_key" ON "website_accounts"("provider", "provider_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_video_views_user_id_course_id_video_id_key" ON "website_video_views"("user_id", "course_id", "video_id");

-- CreateIndex
CREATE INDEX "website_legacy_registrations_user_id_status_idx" ON "website_legacy_registrations"("user_id", "status");

-- CreateIndex
CREATE INDEX "workshops_status_starts_at_idx" ON "workshops"("status", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "workshop_bookings_reference_key" ON "workshop_bookings"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "workshop_bookings_order_id_key" ON "workshop_bookings"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "workshop_bookings_pass_token_hash_key" ON "workshop_bookings"("pass_token_hash");

-- CreateIndex
CREATE INDEX "workshop_bookings_workshop_id_status_idx" ON "workshop_bookings"("workshop_id", "status");

-- CreateIndex
CREATE INDEX "workshop_bookings_student_id_idx" ON "workshop_bookings"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "workshop_bookings_workshop_id_slot_number_key" ON "workshop_bookings"("workshop_id", "slot_number");

-- CreateIndex
CREATE INDEX "student_mock_exam_questions_mock_exam_id_question_order_idx" ON "student_mock_exam_questions"("mock_exam_id", "question_order");

-- CreateIndex
CREATE UNIQUE INDEX "student_mock_exam_questions_mock_exam_id_question_id_key" ON "student_mock_exam_questions"("mock_exam_id", "question_id");

-- CreateIndex
CREATE INDEX "mock_exam_questions_mock_exam_id_question_order_idx" ON "mock_exam_questions"("mock_exam_id", "question_order");

-- CreateIndex
CREATE UNIQUE INDEX "mock_exam_questions_mock_exam_id_question_id_key" ON "mock_exam_questions"("mock_exam_id", "question_id");

-- CreateIndex
CREATE UNIQUE INDEX "mock_exam_sittings_booking_id_key" ON "mock_exam_sittings"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "mock_exam_sitting_answers_sitting_id_question_id_key" ON "mock_exam_sitting_answers"("sitting_id", "question_id");

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instructors" ADD CONSTRAINT "instructors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecturer_assignments" ADD CONSTRAINT "lecturer_assignments_instructor_id_fkey" FOREIGN KEY ("instructor_id") REFERENCES "instructors"("instructor_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecturer_assignments" ADD CONSTRAINT "lecturer_assignments_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecturer_assignments" ADD CONSTRAINT "lecturer_assignments_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_course_offer_id_fkey" FOREIGN KEY ("course_offer_id") REFERENCES "course_offers"("offer_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "modules" ADD CONSTRAINT "modules_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecture_materials" ADD CONSTRAINT "lecture_materials_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecture_materials" ADD CONSTRAINT "lecture_materials_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lecture_materials" ADD CONSTRAINT "lecture_materials_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bulk_upload_batches" ADD CONSTRAINT "question_bulk_upload_batches_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bulk_upload_batches" ADD CONSTRAINT "question_bulk_upload_batches_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bulk_upload_items" ADD CONSTRAINT "question_bulk_upload_items_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "question_bulk_upload_batches"("batch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_bulk_upload_items" ADD CONSTRAINT "question_bulk_upload_items_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_practice_progress" ADD CONSTRAINT "student_practice_progress_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_practice_progress" ADD CONSTRAINT "student_practice_progress_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_options" ADD CONSTRAINT "question_options_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exams" ADD CONSTRAINT "exams_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exams" ADD CONSTRAINT "exams_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exams" ADD CONSTRAINT "exams_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_questions" ADD CONSTRAINT "exam_questions_exam_id_fkey" FOREIGN KEY ("exam_id") REFERENCES "exams"("exam_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_questions" ADD CONSTRAINT "exam_questions_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_attempts" ADD CONSTRAINT "exam_attempts_exam_id_fkey" FOREIGN KEY ("exam_id") REFERENCES "exams"("exam_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_attempts" ADD CONSTRAINT "exam_attempts_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_answers" ADD CONSTRAINT "student_answers_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "exam_attempts"("attempt_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_answers" ADD CONSTRAINT "student_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_answers" ADD CONSTRAINT "student_answers_selected_option_id_fkey" FOREIGN KEY ("selected_option_id") REFERENCES "question_options"("option_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_eligibility" ADD CONSTRAINT "exam_eligibility_exam_id_fkey" FOREIGN KEY ("exam_id") REFERENCES "exams"("exam_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_eligibility" ADD CONSTRAINT "exam_eligibility_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_eligibility" ADD CONSTRAINT "exam_eligibility_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "assignments"("assignment_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_graded_by_fkey" FOREIGN KEY ("graded_by") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recorrection_requests" ADD CONSTRAINT "recorrection_requests_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recorrection_requests" ADD CONSTRAINT "recorrection_requests_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "attendance_sessions"("session_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_progress" ADD CONSTRAINT "student_progress_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_progress" ADD CONSTRAINT "student_progress_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_progress" ADD CONSTRAINT "material_progress_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_progress" ADD CONSTRAINT "material_progress_material_id_fkey" FOREIGN KEY ("material_id") REFERENCES "lecture_materials"("material_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_audiences" ADD CONSTRAINT "announcement_audiences_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("notification_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_attachments" ADD CONSTRAINT "notification_attachments_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("notification_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_recipients" ADD CONSTRAINT "notification_recipients_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("notification_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_recipients" ADD CONSTRAINT "notification_recipients_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("enrollment_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_discount_offer_id_fkey" FOREIGN KEY ("discount_offer_id") REFERENCES "discount_offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_slips" ADD CONSTRAINT "payment_slips_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("payment_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_slips" ADD CONSTRAINT "payment_slips_installment_id_fkey" FOREIGN KEY ("installment_id") REFERENCES "payment_installments"("installment_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_slips" ADD CONSTRAINT "payment_slips_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_installments" ADD CONSTRAINT "payment_installments_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("enrollment_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_installments" ADD CONSTRAINT "payment_installments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "payment_plans"("plan_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_installments" ADD CONSTRAINT "payment_installments_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("payment_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "final_exam_cutoffs" ADD CONSTRAINT "final_exam_cutoffs_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "final_mock_access" ADD CONSTRAINT "final_mock_access_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "final_mock_access" ADD CONSTRAINT "final_mock_access_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "final_mock_access" ADD CONSTRAINT "final_mock_access_last_reset_by_fkey" FOREIGN KEY ("last_reset_by") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exams" ADD CONSTRAINT "student_mock_exams_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exams" ADD CONSTRAINT "student_mock_exams_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exams" ADD CONSTRAINT "student_mock_exams_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "modules"("module_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exam_attempts" ADD CONSTRAINT "student_mock_exam_attempts_mock_exam_id_fkey" FOREIGN KEY ("mock_exam_id") REFERENCES "student_mock_exams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exam_answers" ADD CONSTRAINT "student_mock_exam_answers_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "student_mock_exam_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exam_answers" ADD CONSTRAINT "student_mock_exam_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exam_answers" ADD CONSTRAINT "student_mock_exam_answers_selected_option_id_fkey" FOREIGN KEY ("selected_option_id") REFERENCES "question_options"("option_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discount_offers" ADD CONSTRAINT "discount_offers_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_delivery_options" ADD CONSTRAINT "course_delivery_options_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_offers" ADD CONSTRAINT "course_offers_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_offers" ADD CONSTRAINT "course_offers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_offer_prices" ADD CONSTRAINT "course_offer_prices_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "course_offers"("offer_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_payment_options" ADD CONSTRAINT "course_payment_options_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_sessions" ADD CONSTRAINT "course_sessions_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_feedback" ADD CONSTRAINT "student_feedback_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_feedback" ADD CONSTRAINT "student_feedback_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_feedback" ADD CONSTRAINT "student_feedback_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("batch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_feedback" ADD CONSTRAINT "student_feedback_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exams" ADD CONSTRAINT "mock_exams_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_bookings" ADD CONSTRAINT "mock_exam_bookings_mock_exam_id_fkey" FOREIGN KEY ("mock_exam_id") REFERENCES "mock_exams"("mock_exam_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_bookings" ADD CONSTRAINT "mock_exam_bookings_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("course_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("enrollment_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("payment_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "website_accounts" ADD CONSTRAINT "website_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "website_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "website_video_views" ADD CONSTRAINT "website_video_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "website_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "website_legacy_registrations" ADD CONSTRAINT "website_legacy_registrations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "website_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workshops" ADD CONSTRAINT "workshops_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workshop_bookings" ADD CONSTRAINT "workshop_bookings_workshop_id_fkey" FOREIGN KEY ("workshop_id") REFERENCES "workshops"("workshop_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workshop_bookings" ADD CONSTRAINT "workshop_bookings_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("student_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exam_questions" ADD CONSTRAINT "student_mock_exam_questions_mock_exam_id_fkey" FOREIGN KEY ("mock_exam_id") REFERENCES "student_mock_exams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_mock_exam_questions" ADD CONSTRAINT "student_mock_exam_questions_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_questions" ADD CONSTRAINT "mock_exam_questions_mock_exam_id_fkey" FOREIGN KEY ("mock_exam_id") REFERENCES "mock_exams"("mock_exam_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_questions" ADD CONSTRAINT "mock_exam_questions_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_sittings" ADD CONSTRAINT "mock_exam_sittings_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "mock_exam_bookings"("booking_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_sitting_answers" ADD CONSTRAINT "mock_exam_sitting_answers_sitting_id_fkey" FOREIGN KEY ("sitting_id") REFERENCES "mock_exam_sittings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_sitting_answers" ADD CONSTRAINT "mock_exam_sitting_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "question_bank"("question_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mock_exam_sitting_answers" ADD CONSTRAINT "mock_exam_sitting_answers_selected_option_id_fkey" FOREIGN KEY ("selected_option_id") REFERENCES "question_options"("option_id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Hand-written constraints that Prisma's schema language cannot express
ALTER TABLE "course_offers" ADD CONSTRAINT "course_offers_window_check" CHECK ("ends_at" > "starts_at");
ALTER TABLE "course_offer_prices" ADD CONSTRAINT "course_offer_prices_positive_check" CHECK ("offer_price" > 0);
