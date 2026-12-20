ALTER TABLE "User" ADD COLUMN "teacherRegisteredAt" TIMESTAMP(3);
-- Признак регистрации в справочнике, не глобальная роль и не разрешение.
UPDATE "User" AS u SET "teacherRegisteredAt" = u."createdAt"
WHERE EXISTS (SELECT 1 FROM "SubjectMember" AS m WHERE m."userId" = u.id AND m.role IN ('TEACHER', 'RESPONSIBLE'))
   OR (NOT u."isAdmin" AND EXISTS (SELECT 1 FROM "Invitation" AS i WHERE i.email = u.email AND i.role = 'TEACHER' AND i."subjectId" IS NULL));
