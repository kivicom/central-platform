# Central Platform

Control plane для BeautyTech, LegalTech та наступних продуктів. Реалізовано CP-01 (каркас і авторизація); CP-02 (каталог продуктів) на перевірці.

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

## Правило для нового коду
Кожна page, Server Action і route handler викликає `requireOwner()` або `ownerMutation()`. `tests/integration/coverage.test.ts` падає, якщо guard забули. Бізнес-зміни роби через `ownerMutation`: запис audit потрапляє в ту саму транзакцію.

## Backup і restore
Ще не реалізовано (CP-09). До production потрібні зашифровані копії БД та окреме збереження `BETTER_AUTH_SECRET`: без нього TOTP-секрети не розшифрувати.

Рішення та обмеження: [docs/decisions.md](docs/decisions.md).
