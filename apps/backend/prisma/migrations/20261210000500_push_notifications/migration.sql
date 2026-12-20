ALTER TABLE "Assessment" ADD COLUMN "windowOpenedAt" TIMESTAMP(3);
UPDATE "Assessment" SET "windowOpenedAt" = "windowStart" WHERE status != 'DRAFT' AND "windowStart" <= CURRENT_TIMESTAMP;
ALTER TABLE "Notification" ADD COLUMN "dedupeKey" TEXT;
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");
ALTER TABLE "PushSubscription" ADD COLUMN "sessionId" TEXT REFERENCES "Session"(id) ON DELETE CASCADE ON UPDATE CASCADE;
-- Старые подписки без привязки к сессии не используются для рассылки.
CREATE TABLE "NotificationSettings" (
  "userId" TEXT PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "opening" BOOLEAN NOT NULL DEFAULT true, "approaching" BOOLEAN NOT NULL DEFAULT true,
  "swap" BOOLEAN NOT NULL DEFAULT true, "statuses" BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE "PushDelivery" (
  "notificationId" TEXT NOT NULL REFERENCES "Notification"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "subscriptionId" TEXT NOT NULL REFERENCES "PushSubscription"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "status" TEXT NOT NULL DEFAULT 'attempted', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("notificationId", "subscriptionId")
);
