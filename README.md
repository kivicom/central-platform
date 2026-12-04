# Central Platform

Control plane для BeautyTech, LegalTech та наступних продуктів. Реалізовано CP-01 (каркас і авторизація), CP-02 (каталог продуктів) CP-03 (заказчики й instances) CP-04 (редактор тарифів) та CP-05 (підписки та ручні оплати); CP-06 (API і SDK) на перевірці.

## Локальний запуск
Потрібні Node 24 (`nvm use`) і Docker.

```bash
npm ci
npx prisma generate
cp .env.example .env        # впиши BETTER_AUTH_SECRET: openssl rand -base64 48
docker compose up -d --wait # PostgreSQL на localhost:5433
npx prisma migrate deploy
npm run owner:create
npm run dev                 # http://localhost:3000
```
Після першого входу одразу увімкни MFA: доки її немає, знання пароля достатньо, щоб прив'язати свій застосунок.

## Перевірки
```bash
npm run typecheck && npm run lint
npm test                              # integration, потрібна база з compose
npm run build && npm run test:e2e     # HTTP проти зібраного застосунку
```
Кожен прогін тестів створює нову базу `central_<час>_test` і приймає лише localhost. Старі бази накопичуються; `docker compose down -v` видаляє **весь** локальний том, разом з dev-даними.

## Staging
0. Задати `ALLOWED_IMAGE_PREFIXES` для застосунку.
1. `docker build --target tools -t central-tools .` та `docker build -t central .`
2. Міграції з правами власника БД: `docker run --rm -e DATABASE_URL=... central-tools`
3. Роль застосунку: `scripts/runtime-role.sql` (команда в коментарі файла), задати їй пароль. Застосунок запускати з цією роллю.
4. Запустити `central` без відкритих назовні портів, перед ним Caddy з `Caddyfile`.
5. OWNER: `docker run -it ... central-tools node_modules/.bin/tsx scripts/create-owner.ts` з усіма трьома змінними.

Staging ще не розгортався: хостинг не обраний.

## Доступ
- Лише email + пароль + TOTP. Реєстрації немає.
- Втрачений телефон: увійти резервним кодом. Втрачені й коди: `npm run owner:reset-mfa` на сервері.
- Скидання забутого пароля ще не реалізоване.

## Каталог продуктів
Продукт реєструється в UI: `/products/new` → JSON manifest → «Перевірити» → причина й підтвердження. Нова версія: сторінка продукту → «Опублікувати нову версію», `version` має зростати.

- Приклади: `examples/manifests/`. **Image digest у них — заглушки з нулів**, ресурси, health path і схеми конфігурації орієнтовні. Перед реальним підключенням заміни.
- `ALLOWED_IMAGE_PREFIXES` (env): дозволені префікси образів, кожен із `/` на кінці. Порожній список відхиляє всі образи.
- Опубліковану версію змінити не можна, продукт не видаляється, лише архівується.

## Заказчики та instances
`/customers/new` → сторінка заказчика → «Додати instance». Instance фіксує поточну версію manifest продукту.

- **Конфігурація:** JSON за `publicConfigSchema` версії; кожна зміна конфігурації чи версії збільшує `configRevision`. Секрети туди не вписувати.
- **Ключ:** випускається вручну, показується один раз. Під час ротації попередній діє 24 год (або 0, 1, 72). При витоку обирай 0.
- **Архів:** instance відкликає всі ключі; заказчик архівується лише без активних instances. Домени архівного instance лишаються зайнятими, доки їх не видалити.
- Після міграції повторно виконай `scripts/runtime-role.sql`.
- **Відкат:** попередній образ застосунку працює з новою схемою (міграція лише додає таблиці та індекс).

## Тарифи
`/plans/new` (продукт і назва) → чернетка: валюта, ціна на місяць, підключення, features і ліміти → «Зберегти чернетку» → перегляд змін → причина й підтвердження → «Опублікувати незмінну версію».

- Опубліковану версію не можна змінити чи видалити. Нова ціна = нова версія.
- Одна версія — одна валюта. Ціна в іншій валюті = окремий тариф.
- Після виходу нової версії manifest чернетку треба перевірити й зберегти заново.
- **Наявність features у тарифі не означає, що вони реалізовані в продукті.** Не продавай те, що не прийняте (BUSINESS, PRO, PREMIUM).
- Після міграції повторно виконай `scripts/runtime-role.sql`.
- **Відкат:** попередній образ працює з новою схемою (нові таблиці й тригери; `publishedAt` виставляє БД). Відновлення дампу лише з даними (`--data-only`) потребує вимкнути тригери вставки.

## Підписки та оплати
Сторінка instance → «Нова підписка» (тариф, trial, grace) → картка підписки → «Виставити» рахунок → на сторінці рахунку зареєструвати оплату (сума, reference, дата).

- **Стани** обчислюються з дат: `PENDING`, `TRIAL`, `ACTIVE`, `PAST_DUE`, `SUSPENDED`, `CANCELED`. Планувальник для них не потрібен.
- **Оплата** лише на повну суму рахунку. Номери карт не вписувати.
- **Помилковий запис:** «Сторнувати» на сторінці рахунку, лише для останньої оплати. Кошти це не повертає.
- **Зміна тарифу** діє з кінця оплаченого періоду або trial.
- **Сповіщення** за 7/3/1 день: `npm run notifications:run` (у tools-образі: `node_modules/.bin/tsx scripts/run-notifications.ts`). Поки cron не налаштований, запускай вручну. Email не надсилається.
- Після міграції повторно виконай `scripts/runtime-role.sql` (нові права, зокрема на sequences).
- **Відкат:** міграція лише додає таблиці, тож попередній образ запускається. Але він не знає про підписки і дозволить архів instance чи зміну валюти заказчика з чинним договором.

## API v1 і SDK
Endpoints instance: `GET config|entitlements|subscription`, `POST heartbeat|events` під `/api/v1/instance/`. `Authorization: Bearer <credential>`, помилки `{code,message,requestId}`. SDK і правила для продуктів: [packages/sdk/README.md](packages/sdk/README.md).

- **Ключ підпису** (поза репозиторієм і БД): `npm run signing-key:generate -- /шлях/signing.pem`, потім `ENTITLEMENT_SIGNING_KEY_FILE` і `ENTITLEMENT_SIGNING_KID`. У контейнер файл монтується read-only і має читатися користувачем `node`. Без нього `entitlements` відповідає 503.
- **Резервна копія** private key окремо від БД: без нього доведеться оновлювати public key в усіх продуктах.
- **Ротація:** 1) згенерувати новий ключ; 2) додати його public key з новим `kid` у `publicKeys` продуктів; 3) змінити файл і `kid` у Central та перезапустити; 4) прибрати старий public key, коли в обігу не лишилось його snapshot і offline-ліцензій.
- **Компрометація:** одразу змінити ключ і прибрати старий public key з продуктів; perpetual-ліцензії видати заново.
- **Offline-ліцензія:** сторінка instance з `PERPETUAL` → «Завантажити offline-ліцензію» → `importLicense()` у runtime.
- Після міграції повторно виконай `scripts/runtime-role.sql`.
- **Відкат:** міграція лише додає таблиці. Попередній образ не має API v1: продукти працюють з кешу до `expiresAt`, далі SAFE.

## Правило для нового коду
Кожна page, Server Action і route handler викликає `requireOwner()` або `ownerMutation()`. Винятки — `src/app/api/v1/`: там кожен метод загортається в `instanceRoute()`. `tests/integration/coverage.test.ts` падає, якщо guard забули. Бізнес-зміни роби через `ownerMutation`: запис audit потрапляє в ту саму транзакцію.

## Backup і restore
Ще не реалізовано (CP-09). До production потрібні зашифровані копії БД та окреме збереження `BETTER_AUTH_SECRET`: без нього TOTP-секрети не розшифрувати.

Рішення та обмеження: [docs/decisions.md](docs/decisions.md).
