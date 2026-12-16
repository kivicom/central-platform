# Розгортання instance

## Один раз на сервері
- Docker з Compose, `openssl`, `curl`.
- Спільний Caddy. Його головний Caddyfile імпортує `/etc/caddy/sites/*.caddy`, а каталог `/opt/caddy-sites` змонтований туди read-only.
- Вхід у registry: `docker login ghcr.io` з токеном лише на читання пакетів.
- DNS A-запис кожного домену вказує на сервер.

## Новий instance однією командою (BT-23)
```bash
install -d -m 700 /opt/central-ops && install -m 700 new-instance.sh /opt/central-ops/   # один раз
/opt/central-ops/new-instance.sh create bundle.tar --dry-run   # DNS-підказка і план, нічого не змінює
/opt/central-ops/new-instance.sh create bundle.tar             # усі кроки, health, запис для VPS_LAYOUT.md
```
Ручні секрети (`BOT_TOKEN`, `ADMIN_PASSWORD`, `CENTRAL_CREDENTIAL` ...) скрипт запитає; згенеровані, зокрема `SETTINGS_ENCRYPTION_KEY`,
створює `provision.sh secrets`. Після збою: `new-instance.sh resume <проєкт>`. Наявний каталог з compose не перезаписується.

**Зняття.** `new-instance.sh remove <проєкт>` прибирає маршрут і контейнери, дані лишаються. Повне видалення (volumes,
`secrets.env`, каталог) лише з `--delete-data`; спершу зроби `provision.sh backup` — наявні копії з `backups/`
переносяться в `/opt/instances-removed/`. Обидва варіанти вимагають ввести назву проєкту (`CONFIRM_REMOVE=<проєкт>`).
Далі вручну: монітор, копії, `VPS_LAYOUT.md`, DNS, instance у Central.

Моніторинг: [monitor](monitor/README.md). Копії на Mac: [offsite-mac](offsite-mac/README.md). Сповіщення про trial і оплату:
`install -m 644 cron/central-notifications /etc/cron.d/central-notifications`.

## Для кожного instance вручну
```bash
umask 077 && mkdir -p /opt/instances/<назва> && tar -xf bundle.tar -C /opt/instances/<назва>
cd /opt/instances/<назва>
./provision.sh preflight    # далі по одному: secrets database migrations runtime tls smoke
```
Після кожного кроку відміть результат у Central. Інші назви Caddy чи каталогу: змінні `CADDY_CONTAINER`, `SITES_DIR`.

## Збій і відкат
- Крок можна повторити: паролі не перегенеровуються, ресурси не дублюються.
- `./provision.sh rollback` прибирає маршрут і контейнери, volumes лишаються.
- `secrets.env` не копіюй з сервера в git чи чати. Без нього новий пароль не підійде до наявної БД; зашифрована копія є в `backup` (нижче).
- Після перестворення контейнера Caddy повтори крок `tls` для кожного instance: підключення до мереж зникає.

## Резервна копія і відновлення
```bash
BACKUP_PASSPHRASE=... ./provision.sh backup        # копія в backups/<проєкт>-<час>/ (BACKUP_DIR — інший каталог)
./provision.sh counts                              # кількість записів у кожній колекції/таблиці зараз
CONFIRM_RESTORE=<проєкт> BACKUP_PASSPHRASE=... ./provision.sh restore <копія>
BACKUP_PASSPHRASE=... ./provision.sh restore-config <копія> <новий каталог>   # secrets.env і файли bundle з копії
```
- Пароль копії не зберігай поруч із нею (не в каталозі instance і не в тому ж сховищі). Без пароля (мін. 12 символів) копія
  не робиться, а без нього її не відновити.
- `backup` на час дампу зупиняє застосунки (секунди): Mongo без реплікації не дає узгодженого знімка кількох колекцій.
  Робить дамп кожної бази з `BACKUPS` у bundle.env (backupHook manifest) від імені адміністратора БД, перевіряє його
  (gzip і підпис архіву mongodump / `pg_restore -l`), рахує записи в `counts.txt`, шифрує дампи й конфігурацію
  (AES-256, PBKDF2), пише `SHA256SUMS` і перевіряє, що кожен файл розшифровується в ті самі дані. Каталог 0700, файли 0600.
- `restore` перевіряє суми й пароль, питає підтвердження (або `CONFIRM_RESTORE=<проєкт>`), робить страхувальну копію
  поточного стану (`<проєкт>-pre-restore-<час>`), зупиняє застосунки, замінює бази, звіряє кількості з `counts.txt`
  (розбіжність — застосунки не стартують), запускає міграції й застосунки. Відкат відновлення: `restore` страхувальної копії.
  Секрети instance при цьому не змінюються: у staging копія іншого instance працює зі своїми паролями.
- `backup` перезапускає лише ті застосунки, що працювали: якщо їх зупинено заздалегідь (`docker compose --env-file secrets.env stop bot website`, напр. перед rollback міграції), вони лишаються зупиненими.
- Відновлення в staging: окремий instance з **іншим** токеном бота (два процеси з одним токеном заважають один одному).
- Показники бізнес-рівня (баланси, журнал грошей) перевіряє продукт: для BeautyTech
  `docker compose --env-file secrets.env exec -T bot node src/scripts/checksums.js --compare - < before.json`.
- Перевірка всього циклу локально в Docker: `tests/backup/run.sh` (BT-11). Сам `provision.sh` копії за розкладом не запускає й поза сервер не відправляє (CP-09).
