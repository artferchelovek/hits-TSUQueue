# Модель данных

Статус: согласовано с автором (обсуждение от 2026-12-10). Концептуальная модель с полями и ограничениями; DDL — при реализации. Правила поведения — BUSINESS_RULES, ROLES, SCENARIOS.

## Ключевые решения
- **Порядок в очереди** — плотные целые `position`: вставка в конец `max+1`; вставка в середину (возврат на позицию вызова) — сдвиг последующих в той же транзакции; обмен — взаимная замена двух значений; выход из очереди (вызов, переход, отмена) — сдвиг последующих вниз. Учебные объёмы (сотни записей) переносят сдвиги без заметной нагрузки.
- **ORM** — Prisma. Блокировки строк: `SELECT ... FOR UPDATE` через `$queryRaw` внутри интерактивных транзакций `$transaction`; повторная проверка статусов в транзакции.
- **Очередь не отдельная сущность**: очередь = множество записей с общим ключом `(assessmentId, queueKey)`. Жизненный цикл совпадает с коллоквиумом.
- **Идентификация очереди** — поле `queueKey` ('common' | 'teacher:<userId>' | NULL для подвешенной записи), т.к. уникальность с NULL teacherId в SQL не работает. teacherId хранится отдельно для логики и отображения.

## Сущности

### User
id PK, email (уникальный), fullName, passwordHash (Argon2), isAdmin, createdAt, activatedAt (NULL до активации).

При реализации справочника добавлено nullable `teacherRegisteredAt`: дата регистрации преподавателя администратором. Это метаданные справочника, не глобальная роль и не разрешение. Причина: не смешивать импортированного студента с преподавателем при выборе кандидатов и позволить существующему активированному аккаунту преподавать в другом предмете без повторной активации. Права остаются в SubjectMember. Новым аккаунтам отправляется приглашение; существующему активированному аккаунту пароль и ФИО не меняются.

### Invitation
id PK, email, subjectId FK NULL (NULL — приглашение преподавателя от администратора), role ('student' | 'teacher'), tokenHash (уникальный SHA-256-хеш случайного 256-битного токена), expiresAt (72 ч), usedAt NULL, createdAt. Новая ссылка аннулирует неиспользованные ссылки того же email; выдача/переотправка и активация сериализуются advisory-lock по email. Создание сессии и активация аккаунта — атомарны.

### Session (авторизации)
id PK, userId FK, tokenHash (уникальный), expiresAt, userAgent, ip, createdAt.

Реализация: в cookie случайный 256-битный токен, в БД — только SHA-256. Срок по умолчанию 7 дней, настраивается `SESSION_TTL_DAYS`; истёкшие сессии не авторизуют запросы. Logout удаляет строку. userAgent/ip пока не собираются — для авторизации они не нужны.

### Subject
id PK, title, description, createdAt.

### SubjectMember
id PK, subjectId FK, userId FK, role ('responsible' | 'teacher' | 'student'), group NULL (только студенты), createdAt.
UNIQUE (subjectId, userId) — одна роль на предмет, запрет совмещения.

### Assessment (коллоквиум)
id PK, subjectId FK, title, description, mode ('common' | 'individual'), windowStart, windowEnd, examStart, status ('draft' | 'awaiting' | 'open' | 'closed' | 'running' | 'finished' | 'cancelled'), createdAt, createdBy FK.
Переходы статусов — автоматически по временам (планировщик) с ручным опережением ответственным.

Реализованы `startedAt`, `windowClosedAt` и `registrationCounter`. Первые два поля фиксируют ручное/автоматическое начало сдачи и закрытие окна независимо друг от друга. registrationCounter монотонно увеличивается под блокировкой при новой записи; это исходный приоритет, не текущая позиция. Повторная запись получает новый приоритет, обмен и переход исходный приоритет не изменяют.

Для события открытия добавлен `windowOpenedAt`: позволяет заметить открытие окна, даже если ручное начало сдачи уже перевело status в running. Поле обновляется тем же планировщиком и под той же блокировкой коллоквиума.

### SessionTeacher (принимающий)
id PK, assessmentId FK, userId FK. UNIQUE (assessmentId, userId).

### QueueEntry (запись студента)
id PK, assessmentId FK, userId FK, teacherId FK NULL, queueKey NULL ('common' | 'teacher:<id>' | NULL подвешенная), status ('waiting' | 'called' | 'in_progress' | 'completed' | 'cancelled' | 'no_show'), position INT NULL (актуален только для 'waiting'), originalPosition INT (приоритет регистрации, история), savedPosition INT NULL (позиция в момент вызова — для возврата при удалении преподавателя в общей очереди), result ('passed' | 'failed') NULL, calledByUserId FK NULL, calledAt NULL, createdAt, resolvedAt NULL.

Ограничения:
- Один студент — одна активная запись на коллоквиум: частичный уникальный индекс (assessmentId, userId) WHERE status IN ('waiting', 'called', 'in_progress').
- Позиция уникальна в очереди: частичный индекс (assessmentId, queueKey, position) WHERE status = 'waiting'.
- (assessmentId, teacherId) при teacherId NOT NULL — ссылка на SessionTeacher.

Реализация: принадлежность активного teacherId принимающим проверяется внутри транзакции. Исторические завершённые записи сохраняют преподавателя даже после его удаления из SessionTeacher, поэтому физический FK teacherId ведёт на User. Частичный уникальный индекс calledById WHERE status = 'IN_PROGRESS' запрещает два одновременных приёма одного преподавателя, в том числе в разных коллоквиумах. savedPosition — числовая позиция в момент вызова; при возврате в общую очередь вставка ограничивается текущей длиной списка.

### SwapRequest
id PK, assessmentId FK, requesterEntryId FK, targetEntryId FK, status ('pending' | 'accepted' | 'declined' | 'cancelled'), createdAt, resolvedAt NULL.
Один активный исходящий: частичный уникальный индекс (requesterEntryId) WHERE status = 'pending'. Обе записи — 'waiting' в одной очереди (одинаковый queueKey).

### Notification
id PK, userId FK, type, payload (jsonb), readAt NULL, createdAt.

Реализован nullable уникальный dedupeKey для производных событий открытия/приближения/обмена. Центр хранит все уведомления независимо от push-настроек.

### NotificationSettings
userId PK/FK, opening, approaching, swap, statuses — boolean, по умолчанию true. Обязательные типы не представлены отключаемыми настройками.

### PushSubscription
id PK, userId FK, endpoint (уникальный), p256dh, auth, createdAt.

Реализован sessionId FK с ON DELETE CASCADE. Подписки без действующей сессии не используются. Это предотвращает доставку на прежний аккаунт после logout/смены сессии.

### PushDelivery
Составной PK (notificationId, subscriptionId), status (attempted/sent/failed), createdAt. Строка создаётся до сетевого вызова, обеспечивая не более одной попытки на подписку. Повторных отправок после сбоя процесса или сетевой ошибки нет; источник актуального состояния — приложение.

### AuditLog
id PK, actorUserId FK, action, entityType, entityId, before (jsonb), after (jsonb), createdAt.

## Паттерн конкурентных операций
1. Открыть интерактивную транзакцию `$transaction`.
2. Заблокировать затрагиваемые строки: `SELECT ... FOR UPDATE` по QueueEntry либо advisory lock по assessmentId (сериализация операций одной очереди).
3. Повторно проверить статусы и инварианты (BUSINESS_RULES: «вызов vs переход», два преподавателя, активные запросы обмена).
4. Выполнить изменение позиций (swap / max+1 / сдвиги).
5. Зафиксировать транзакцию; события Socket.IO и push — после фиксации.

Реализованный общий helper `withAssessmentTx`: Subject FOR KEY SHARE, затем advisory-lock по assessmentId, повторное чтение коллоквиума и проверка прав/состояния. Такой порядок совместим с Subject FOR UPDATE при изменении состава и удалении предмета. Для начала приёма дополнительно берётся advisory-lock по принимающему. Перестановка/уплотнение сначала освобождает позиции затронутых записей (NULL), затем заполняет их внутри той же транзакции, не нарушая немедленный частичный unique-индекс.
