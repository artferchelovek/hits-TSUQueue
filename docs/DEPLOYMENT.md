# Деплой за Nginx Proxy Manager с существующим Postfix

## Схема

Production использует `docker-compose.prod.yml`, отдельный проект `tsuqueue-demo` и отдельный том PostgreSQL. Dev Compose не меняется.

- `tsuqueue-web` — собранный frontend и внутренний Nginx. На хосте публикуется только его HTTP-порт (по умолчанию 8082).
- `tsuqueue-api` — backend. Подключён к собственной сети приложения и существующей внешней сети `bugtracker_default`, где доступен Postfix `smtp-server`.
- `tsuqueue-db` — PostgreSQL, только в собственной сети, без публикации порта.
- `tsuqueue-migrate` — одноразовое применение миграций перед запуском backend.

Внешняя сеть не создаётся и не переименовывается этим проектом. У сервисов уникальные имена с префиксом tsuqueue, чтобы не добавить конфликтующие DNS-алиасы `backend`/`postgres` в сеть существующего bugtracker.

NPM не найден в предоставленном списке контейнеров этого сервера. Поэтому конфигурация не предполагает неизвестную сеть NPM: он обращается к опубликованному порту frontend. Если NPM работает на другой машине или в отдельном контейнере, задайте `HTTP_BIND` как LAN-IP сервера, доступный NPM (в предоставленном выводе использован 192.168.0.16). Если NPM работает непосредственно на хосте, можно оставить 127.0.0.1. `127.0.0.1` внутри контейнера NPM означает сам контейнер, не Docker-хост.

## 1. Получить актуальный код

Сначала отправьте подготовленные Dockerfiles, Compose, конфигурацию Nginx и изменения backend в GitHub. Реальный `.env.production` игнорируется Git и не должен публиковаться.

На сервере:

```bash
git clone <URL_репозитория>
cd TSUQueue
cp .env.production.example .env.production
chmod 600 .env.production
```

Если репозиторий уже клонирован, достаточно получить актуальные изменения и создать `.env.production`, если его ещё нет. Не копируйте example поверх заполненного окружения при обновлениях.

## 2. Заполнить окружение

Откройте `.env.production` и задайте:

- `APP_URL=https://ваш-домен` — точный origin без дополнительного пути. DNS домена должен вести на NPM, который выдаёт HTTPS.
- `HTTP_BIND` и `HTTP_PORT` — адрес/порт, доступные NPM; порт 8082 выбран отдельно от уже используемых 8081, 6001 и 6060.
- `POSTGRES_PASSWORD` и `SESSION_SECRET` — разные случайные значения. Для пароля БД используйте HEX, чтобы не понадобилось URL-encoding в DATABASE_URL.
- `SMTP_NETWORK=bugtracker_default`, `SMTP_HOST=smtp-server`, `SMTP_PORT=25`, `SMTP_SECURE=false` — для указанного Postfix. Укажите разрешённый `SMTP_FROM`. Если требуется SMTP AUTH, задайте `SMTP_USER`/`SMTP_PASS`.
- При STARTTLS с сертификатом публичного имени задайте `SMTP_TLS_SERVERNAME` равным имени из сертификата, сохранив Docker DNS в SMTP_HOST. Проверка TLS не отключается. Для SMTPS на 465 используется SMTP_SECURE=true.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:адрес-администратора`.

Сгенерировать случайные значения:

```bash
openssl rand -hex 32
openssl rand -hex 32
```

Для VAPID можно использовать уже созданную локальную пару либо создать новую перед первым деплоем. Если Node/npm на сервере не установлены:

```bash
docker run --rm node:24-bookworm-slim sh -lc 'npx --yes web-push generate-vapid-keys'
```

Перенесите оба ключа в `.env.production`; приватный ключ не публикуйте. Эту пару нужно сохранять между обновлениями, иначе пользователям придётся заново подписаться на push.

## 3. Сборка и запуск

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml config --quiet
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
docker compose --env-file .env.production -f docker-compose.prod.yml ps -a
```

Ожидается: БД healthy, миграции завершились с кодом 0, API и frontend healthy. Миграционный контейнер Exited (0) — нормальное состояние. Mailpit в production не запускается. Рабочие данные находятся в отдельном постоянном томе `pgdata_prod` этого Compose-проекта.

Посмотреть журнал:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=100 tsuqueue-api tsuqueue-migrate tsuqueue-web
```

## 4. Nginx Proxy Manager

Создайте Proxy Host:

- Domain Names: тот же домен, что в APP_URL.
- Scheme: `http`.
- Forward Hostname/IP: Docker-хост, доступный NPM; для предоставленного LAN-адреса — `192.168.0.16`.
- Forward Port: `8082` (или значение HTTP_PORT).
- Websockets Support: включить.
- SSL: выпустить/выбрать сертификат и включить Force SSL.

Внутренний Nginx уже маршрутизирует `/api` и `/socket.io` в backend, остальные адреса — в SPA. Отдельные Custom Locations в NPM не нужны. При настроенном в NPM ограничении размера загрузки разрешите как минимум 2 МБ для multipart CSV.

Цепочка из двух proxy учитывается через `TRUST_PROXY_HOPS=2`, чтобы лимиты входа работали по IP клиента, а не общему IP NPM. Backend не публикуется наружу. При изменении числа доверенных proxy нужно согласованно изменить настройку; произвольные X-Forwarded-* от публичного прямого подключения доверенными не считаются.

Проверять вход нужно через HTTPS-домен, а не прямой HTTP-порт: production cookie имеют Secure, а APP_URL используется также для ссылок активации и проверки Origin.

## 5. Первый администратор и проверка SMTP

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec -e ADMIN_EMAIL=ваша-почта tsuqueue-api npm run admin:create
```

Команда отправляет приглашение через Postfix. Откройте ссылку из письма и установите пароль. Активированного администратора повторный запуск не меняет. Команда работает в production-образе без tsx и devDependencies.

Если письмо не отправлено:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml exec tsuqueue-api node -e 'require("node:dns").lookup(process.env.SMTP_HOST,(error,address)=>{if(error){console.error(error.message);process.exitCode=1}else console.log(address)})'
docker logs --tail=100 smtp-server
```

Docker-сеть обеспечивает доступность Postfix, но не разрешение relay. При `Relay access denied` проверьте SMTP AUTH или разрешение именно нужной Docker-подсети в текущей конфигурации Postfix. Доступ для всего интернета не требуется. После исправления повторите admin:create с тем же email, если первый аккаунт ещё не активирован.

## 6. Проверка демонстрации

1. `/api/health` на HTTPS-домене отвечает `200`, db=up.
2. Активация по письму и вход работают, cookie Secure/HttpOnly.
3. Предмет, зарегистрированный преподаватель, ответственный и CSV-импорт доступны согласно ролям.
4. В двух браузерах очередь обновляется без перезагрузки (WebSocket).
5. Во вкладке уведомлений пользователь разрешает push. Отдельно проверяются доставка при закрытом приложении и установка PWA; на iPhone/iPad требуется добавление на домашний экран.

## Обновление и резервная копия

```bash
git pull
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
```

Том БД, VAPID и SESSION_SECRET сохраняются. Пароль уже инициализированной БД нельзя менять только редактированием .env: сначала потребуется соответствующее изменение пользователя PostgreSQL.

Пример локальной резервной копии на сервере:

```bash
mkdir -p backups
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T tsuqueue-db pg_dump -U tsu -d tsuqueue > backups/tsuqueue-$(date +%F).sql
```

Каталог backups игнорируется Git; копия содержит данные пользователей и должна храниться с ограниченным доступом.
