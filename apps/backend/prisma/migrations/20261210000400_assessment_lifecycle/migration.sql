ALTER TABLE "Assessment" ADD COLUMN "windowClosedAt" TIMESTAMP(3),
  ADD COLUMN "startedAt" TIMESTAMP(3), ADD COLUMN "registrationCounter" INTEGER NOT NULL DEFAULT 0;
UPDATE "Assessment" SET "startedAt" = "examStart" WHERE status = 'RUNNING';
UPDATE "Assessment" SET "windowClosedAt" = "windowEnd" WHERE status = 'CLOSED';
UPDATE "Assessment" AS a SET "registrationCounter" = COALESCE((SELECT MAX(e."originalPosition") FROM "QueueEntry" AS e WHERE e."assessmentId" = a.id), 0);
-- Один принимающий не ведёт два приёма одновременно даже в разных коллоквиумах.
DROP INDEX "queue_entry_in_progress_teacher_unique";
CREATE UNIQUE INDEX "queue_entry_in_progress_teacher_unique"
  ON "QueueEntry"("calledById") WHERE status = 'IN_PROGRESS';
