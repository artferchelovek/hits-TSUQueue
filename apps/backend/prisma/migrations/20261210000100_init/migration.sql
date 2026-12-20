CREATE SCHEMA IF NOT EXISTS "public";
CREATE TYPE "SubjectRole" AS ENUM ('RESPONSIBLE', 'TEACHER', 'STUDENT');
CREATE TYPE "AssessmentMode" AS ENUM ('COMMON', 'INDIVIDUAL');
CREATE TYPE "AssessmentStatus" AS ENUM ('DRAFT', 'AWAITING', 'OPEN', 'CLOSED', 'RUNNING', 'FINISHED', 'CANCELLED');
CREATE TYPE "QueueEntryStatus" AS ENUM ('WAITING', 'CALLED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW');
CREATE TYPE "EntryResult" AS ENUM ('PASSED', 'FAILED');
CREATE TYPE "SwapRequestStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED');

CREATE TABLE "User" (
  "id" TEXT PRIMARY KEY, "email" TEXT NOT NULL, "fullName" TEXT NOT NULL,
  "passwordHash" TEXT, "isAdmin" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "activatedAt" TIMESTAMP(3)
);
CREATE TABLE "Subject" (
  "id" TEXT PRIMARY KEY, "title" TEXT NOT NULL, "description" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "Invitation" (
  "id" TEXT PRIMARY KEY, "email" TEXT NOT NULL, "subjectId" TEXT,
  "role" "SubjectRole" NOT NULL, "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL, "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "Session" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL, "userAgent" TEXT, "ip" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "SubjectMember" (
  "id" TEXT PRIMARY KEY, "subjectId" TEXT NOT NULL, "userId" TEXT NOT NULL,
  "role" "SubjectRole" NOT NULL, "group" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "Assessment" (
  "id" TEXT PRIMARY KEY, "subjectId" TEXT NOT NULL, "title" TEXT NOT NULL,
  "description" TEXT, "mode" "AssessmentMode" NOT NULL,
  "windowStart" TIMESTAMP(3) NOT NULL, "windowEnd" TIMESTAMP(3) NOT NULL,
  "examStart" TIMESTAMP(3) NOT NULL, "status" "AssessmentStatus" NOT NULL DEFAULT 'DRAFT',
  "createdById" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "SessionTeacher" (
  "id" TEXT PRIMARY KEY, "assessmentId" TEXT NOT NULL, "userId" TEXT NOT NULL,
  FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "QueueEntry" (
  "id" TEXT PRIMARY KEY, "assessmentId" TEXT NOT NULL, "userId" TEXT NOT NULL,
  "teacherId" TEXT, "queueKey" TEXT, "status" "QueueEntryStatus" NOT NULL DEFAULT 'WAITING',
  "position" INTEGER, "originalPosition" INTEGER NOT NULL, "savedPosition" INTEGER,
  "result" "EntryResult", "calledById" TEXT, "calledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "resolvedAt" TIMESTAMP(3),
  FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("teacherId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  FOREIGN KEY ("calledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE TABLE "SwapRequest" (
  "id" TEXT PRIMARY KEY, "assessmentId" TEXT NOT NULL,
  "requesterEntryId" TEXT NOT NULL, "targetEntryId" TEXT NOT NULL,
  "status" "SwapRequestStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "resolvedAt" TIMESTAMP(3),
  FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("requesterEntryId") REFERENCES "QueueEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("targetEntryId") REFERENCES "QueueEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "Notification" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "type" TEXT NOT NULL, "payload" JSONB NOT NULL,
  "readAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "PushSubscription" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL, "auth" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "AuditLog" (
  "id" TEXT PRIMARY KEY, "actorUserId" TEXT, "action" TEXT NOT NULL,
  "entityType" TEXT NOT NULL, "entityId" TEXT NOT NULL, "before" JSONB, "after" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_email_idx" ON "User"("email");
CREATE INDEX "Subject_title_idx" ON "Subject"("title");
CREATE INDEX "Invitation_email_subjectId_idx" ON "Invitation"("email", "subjectId");
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");
CREATE INDEX "Session_userId_idx" ON "Session"("userId");
CREATE UNIQUE INDEX "SubjectMember_subjectId_userId_key" ON "SubjectMember"("subjectId", "userId");
CREATE INDEX "SubjectMember_subjectId_role_idx" ON "SubjectMember"("subjectId", "role");
CREATE INDEX "Assessment_subjectId_status_idx" ON "Assessment"("subjectId", "status");
CREATE INDEX "Assessment_status_windowStart_idx" ON "Assessment"("status", "windowStart");
CREATE INDEX "Assessment_status_windowEnd_idx" ON "Assessment"("status", "windowEnd");
CREATE INDEX "Assessment_status_examStart_idx" ON "Assessment"("status", "examStart");
CREATE UNIQUE INDEX "SessionTeacher_assessmentId_userId_key" ON "SessionTeacher"("assessmentId", "userId");
CREATE INDEX "QueueEntry_assessmentId_queueKey_status_idx" ON "QueueEntry"("assessmentId", "queueKey", "status");
CREATE INDEX "QueueEntry_assessmentId_userId_status_idx" ON "QueueEntry"("assessmentId", "userId", "status");
CREATE INDEX "QueueEntry_teacherId_status_idx" ON "QueueEntry"("teacherId", "status");
CREATE INDEX "SwapRequest_targetEntryId_status_idx" ON "SwapRequest"("targetEntryId", "status");
CREATE INDEX "SwapRequest_requesterEntryId_status_idx" ON "SwapRequest"("requesterEntryId", "status");
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- Ограничения очереди, которые не выражаются в Prisma Schema Language.
CREATE UNIQUE INDEX "queue_entry_active_unique"
  ON "QueueEntry"("assessmentId", "userId")
  WHERE "status" IN ('WAITING', 'CALLED', 'IN_PROGRESS');
CREATE UNIQUE INDEX "queue_entry_position_unique"
  ON "QueueEntry"("assessmentId", "queueKey", "position") WHERE "status" = 'WAITING';
CREATE UNIQUE INDEX "swap_request_pending_unique"
  ON "SwapRequest"("requesterEntryId") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "queue_entry_in_progress_teacher_unique"
  ON "QueueEntry"("assessmentId", "calledById") WHERE "status" = 'IN_PROGRESS';
