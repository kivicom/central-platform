# Central Platform

Control plane для BeautyTech, LegalTech та наступних продуктів.

## Як зараз підключається клієнт
1. Власник вручну створює заказчика та instance.
2. Власник вручну створює підписку (trial або тариф), виставляє рахунок і реєструє отриману оплату.
3. Власник вручну призначає сервер, завантажує bundle з Central і виконує кроки `provision.sh` на сервері, відмічаючи їх у Central.

**Автооплати немає** (платіжний провайдер не підключений, CP-11). **Автоматичної видачі доступу немає:** реєстрація оплати нічого не розгортає й не створює облікових записів (CP-10). Вона лише змінює стан підписки; продукт з інтеграцією Central (BeautyTech) отримує новий стан через API. LegalTech ще не інтегрований (LT-06).

## Стан CP-01–CP-14
Станом на 16.12.2026. Статус — з ТЗ (`TZ_CENTRAL_PLATFORM.md`, окремий репозиторій документації).

- **CI:** [workflow](.github/workflows/ci.yml) на commit `e67e3ab` пройшов: typecheck, lint, build SDK і застосунку, 237 integration та 35 HTTP тестів, збірка образів. «CI» в таблиці означає саме це.
- **Локально:** скрипти `tests/{provisioning,isolation,backup}/run.sh` у CI **не запускаються**. Їхні результати взяті із записів на час задачі, на `e67e3ab` їх не перезапускали.
- **VPS:** на одному сервері стоять тестові instances, робочий Central і робочий сайт. Дати — із записів перевірок.
- **Staging:** окремого середовища немає, на staging не перевірено **нічого**.

| ID | Статус | Код / документація | Де й чим перевірено | Ще відкрито |
|---|---|---|---|---|
| CP-01 каркас, авторизація | DONE | [auth](src/modules/auth), [рішення](docs/decisions.md#cp-01-04122026) | CI: `auth`, `coverage`, `reset-owner-password`, HTTP; VPS: вхідна сторінка й health (12.12) | email-відновлення, строк зберігання audit |
| CP-02 каталог продуктів | DONE | [catalog](src/modules/catalog) | CI: `catalog`, `manifest`; VPS: публікація manifest 1.5.5 (12.12) | наявність і підпис образу не перевіряються |
| CP-03 заказчики, instances | DONE | [instances](src/modules/instances), [customers](src/modules/customers) | CI: `customers`, `api` (C-T02) | володіння доменом не перевіряється |
| CP-04 тарифи | DONE | [plans](src/modules/plans) | CI: `plans` (C-T03) | позначка нереалізованих features |
| CP-05 підписки, ручні оплати | DONE | [subscriptions](src/modules/subscriptions) | CI: `subscriptions` (C-T01, C-T03) | cron сповіщень у репозиторії не заданий, email, повернення |
| CP-06 API і SDK | DONE | [API](src/app/api/v1), [SDK](packages/sdk/README.md) | CI: `api` (C-T04, C-T07), HTTP | продукти не надсилають heartbeat; наскрізний FULL→SAFE на VPS не зафіксований; LegalTech не інтегрований |
| CP-07 dashboard, витрати | DONE | [dashboard](src/modules/dashboard), [expenses](src/modules/expenses) | CI: `dashboard`, `launch` | історія MRR, регулярні витрати |
| CP-08 ручний provisioning | DONE | [deploy](deploy/README.md), [bundle](src/modules/deployments) | CI: `provisioning`, `bundle`, `upgrade`; локально: `tests/provisioning`, `tests/isolation`; VPS: тестові LegalTech і BeautyTech (06–07.12), rollback LegalTech | агент відсутній, кроки відмічаються вручну |
| CP-09 backup, моніторинг | IN_PROGRESS | [backup instance](deploy/README.md), [копії поза VPS](deploy/backup/README.md), [план](docs/cp-09-plan.md) | локально: `tests/backup` (instance), `tests/offsite` (16.12, без B2); CI гілки `cp-09`: `tests/offsite` пройшов; VPS: щоденний дамп і пробне відновлення PostgreSQL (10.12) | встановлення на VPS і B2, пробне відновлення (RPO/RTO), heartbeat |
| CP-10 deployment agent | TODO | — | — | не починалось |
| CP-11 платіжний адаптер | TODO | — | — | не починалось |
| CP-12 релізи | TODO | частково вручну: [upgrade](src/modules/deployments/service.ts) | CI: `upgrade` | staging, canary, автоматичний rollback |
| CP-13 ролі, підтримка | TODO | лише enum ролей у [schema](prisma/schema.prisma) | — | матриця прав, тикети |
| CP-14 мультисерверність | TODO | лише облік [серверів і ємності](src/modules/servers) | CI: `provisioning` (ємність) | scheduling, перенесення instance |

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

Це інструкція, а не опис наявного середовища: **staging не розгорнутий**. Робочий Central з 09.12.2026 працює на VPS з образів GHCR (`ghcr.io/kivicom/central`, `central-tools`, за digest); його compose-файл у репозиторії не зберігається.

## Доступ
- Лише email + пароль + TOTP. Реєстрації немає.
- Втрачений телефон: увійти резервним кодом. Втрачені й коди: `npm run owner:reset-mfa` на сервері.
- Забутий або скомпрометований пароль OWNER: `npm run owner:reset-password` (локально) або на VPS, у каталозі tools-образу `/opt/central`:
  ```bash
  cd /opt/central
  docker compose --profile tools run --rm tools node_modules/.bin/tsx scripts/reset-owner-password.ts [email] [--reset-mfa]
  ```
  Потрібен інтерактивний TTY: запускай саме так (compose `run` виділяє TTY сам), **без `-T`**; у `docker run` додай `-it`. Без TTY скрипт відмовить. Пароль питається двічі й не відображається (з argv, env чи stdin він не береться). Політика пароля та хеш такі самі, як у звичайній зміні (мінімум 14 символів). Скрипт відкликає всі сесії OWNER, чистить лічильники блокування входу й пише в audit `cli.password_reset` (actor `operator-cli`, без секретів). MFA лишається, доки не вказано `--reset-mfa` або не введено `RESET-MFA` на запит; після скидання MFA увійди й налаштуй її знову.

## Каталог продуктів
Продукт реєструється в UI: `/products/new` → JSON manifest → «Перевірити» → причина й підтвердження. Нова версія: сторінка продукту → «Опублікувати нову версію», `version` має зростати.

- Приклади: `examples/manifests/`. Digest образів звірені з GHCR 16.12.2026 (перед підключенням звір ще раз із registry, а не з підсумком CI):

  | Manifest | Образ | Digest відповідає commit |
  |---|---|---|
  | `beautytech.json` 1.5.8 | `nail-booking` | `ec4a4e4` (останній `main`) |
  | `beautytech.json` 1.5.8 | `nail-studio` | `1adb826` (останній `main`) |
  | `legaltech.json` 1.1.0 | `legaltech` (репозиторій `advokat`) | `dcc172d` — **відстає** від `main` `e395f48` (LT-15); manifest також не описує `STAFF_ENCRYPTION_KEY`, потрібний для акаунтів співробітників |
  | `demo-product.json` 1.0.0 | `demo` | заглушка з нулів, не розгортається |
- `ALLOWED_IMAGE_PREFIXES` (env): дозволені префікси образів, кожен із `/` на кінці. Порожній список відхиляє всі образи.
- Опубліковану версію змінити не можна, продукт не видаляється, лише архівується.
- **`manifestFormat: 2`** потрібен для розгортання: у компонента є `port`, `domain`, `database` (`none`/`postgres`/`mongo`) та `env`; у secret — `source` (`generated`/`manual`). Джерела `env`: `secret`, `config`, `database`, `internalUrl`, `publicUrl`, `publicHost`, `central` (`value`: `instanceId`, `baseUrl` = origin `BETTER_AUTH_URL`, `publicKeys` = `kid=<base64 SPKI DER>` з ключа підпису `ENTITLEMENT_SIGNING_*`; без ключа підпису bundle такого manifest не видається). Central віддає в bundle лише поточний ключ: після ротації ключа підпису (новий файл і `ENTITLEMENT_SIGNING_KID`) перевидайте bundle кожного instance і перезапустіть його бот, інакше instances не приймуть нові snapshot і після закінчення кешу перейдуть у SAFE. Format 1 приймається, але не розгортатиметься.

## Заказчики та instances
`/customers/new` → сторінка заказчика → «Додати instance». Instance фіксує поточну версію manifest продукту.

- **Конфігурація:** JSON за `publicConfigSchema` версії; кожна зміна конфігурації чи версії збільшує `configRevision`. Секрети туди не вписувати.
- **Ключ:** випускається вручну, показується один раз. Під час ротації попередній діє 24 год (або 0, 1, 72). При витоку обирай 0.
- **Архів:** instance відкликає всі ключі; заказчик архівується лише без активних instances. Домени архівного instance лишаються зайнятими, доки їх не видалити.
- Після міграції повторно виконай `scripts/runtime-role.sql`.
- **Відкат:** попередній образ застосунку працює з новою схемою (міграція лише додає таблиці та індекс).

## Сервери та облік розгортань
`/servers` → назва та ємність, віддана instances. Сторінка instance: домен для кожного компонента з доменом → «Призначити сервер» → «Почати розгортання» → відмічати кроки `preflight → secrets → database → migrations → runtime → tls → smoke`.

- Central **нічого не виконує на сервері**. Після старту розгортання на сторінці instance з'являється «Завантажити файли запуску»: `compose.yaml`, `site.caddy`, `bundle.env`, `provision.sh`, інструкція ([deploy/README.md](deploy/README.md)). Значень секретів у bundle немає.
- Локальна перевірка скрипта на двох тестових instances: `tests/provisioning/run.sh` (потрібен Docker, порти 5055 і 18443; у CI не запускається).
- Збій: відмітити з приміткою (без паролів), виправити, відмітити той самий крок успішним.
- Поки розгортання не відкочене, не можна архівувати instance, змінити сервер чи видалити домен компонента.
- Версію manifest розгорнутого instance змінює сторінка «Оновити» (BT-17; старіша версія потребує підтвердження). Після цього знову завантаж bundle й виконай кроки на сервері.
- Підписка не створюється й не активується автоматично.
- Після міграції повторно виконай `scripts/runtime-role.sql`.
- **Відкат:** міграція лише додає таблиці та nullable-колонки, попередній образ запускається. Але він не знає про розгортання й дозволить архів такого instance; manifest format 2 він не публікуватиме.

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
- **Сповіщення** за 7/3/1 день: `npm run notifications:run` (у tools-образі: `node_modules/.bin/tsx scripts/run-notifications.ts`). Cron для VPS: `deploy/cron/central-notifications`; поки він не встановлений, запускай вручну. Email не надсилається.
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

## Dashboard і витрати
`/dashboard` — показники по валютах без конвертації. MRR, кількості підписок і прострочка — стан на зараз; платежі, разові підключення, витрати й податки — за календарний місяць UTC.

`/expenses` — разові витрати з категоріями; регулярні вносяться щоразу. Помилковий запис анулюється з причиною і вноситься заново.

- Після міграції повторно виконай `scripts/runtime-role.sql`.
- **Відкат:** міграція лише додає таблицю `Expense` та індекс, попередній образ запускається.

## Правило для нового коду
Кожна page, Server Action і route handler викликає `requireOwner()` або `ownerMutation()`. Винятки — `src/app/api/v1/`: там кожен метод загортається в `instanceRoute()`. `tests/integration/coverage.test.ts` падає, якщо guard забули. Бізнес-зміни роби через `ownerMutation`: запис audit потрапляє в ту саму транзакцію.

## Backup і restore
Це дві різні речі.

**Instance клієнта (ручна копія, BT-11).** `./provision.sh backup` і `restore` у каталозі instance: зашифровані дампи БД і `secrets.env`, перевірка кількостей записів ([інструкція](deploy/README.md)). Запускається вручну, нікуди не відправляє; перевірено локально `tests/backup/run.sh`.

**Сама Central Platform.** Команди backup/restore у репозиторії немає. На VPS налаштований щоденний дамп БД Central (скрипт поза репозиторієм), копії лежать на тому ж сервері. Окремо треба зберігати:
- `BETTER_AUTH_SECRET` — без нього TOTP-секрети не розшифрувати;
- private key підпису entitlements — без нього доведеться міняти public key в усіх продуктах;
- паролі БД і конфігурацію запуску Central.

Копії поза VPS з окремим набором ключів реалізовані скриптом [deploy/backup](deploy/backup/README.md), але **на VPS ще не встановлені**; пробного відновлення Central цілком ще не було (CP-09, [план](docs/cp-09-plan.md)). До першого платного клієнта його треба закрити.

Рішення та обмеження: [docs/decisions.md](docs/decisions.md).
