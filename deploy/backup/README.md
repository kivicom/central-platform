# Копії поза сервером (CP-09, етап 1)

`offsite.sh` кожні 6 годин шифрує й відправляє в Backblaze B2: ключі й конфігурацію (окремий bucket), дамп БД Central і копію кожного вказаного instance. Відновлення всього середовища та heartbeat продуктів — наступні етапи.

## Backblaze B2
1. Два **приватні** bucket: для даних і для ключів. Увімкни **Object Lock** і default retention **7 днів, compliance**. Compliance не можна зняти навіть власнику: файли займатимуть місце до кінця строку.
2. Lifecycle rules у кожному bucket:

   | fileNamePrefix | daysFromUploadingToHiding | daysFromHidingToDeleting |
   |---|---|---|
   | `6h/` | 7 | 1 |
   | `weekly/` | 28 | 30 |
   | `monthly/` | 92 | 30 |

3. Для кожного bucket свій application key лише з `listBuckets,listFiles,writeFiles`. Тип «Write Only» у web UI не показує, які саме права дає, тому створюй ключ через CLI на своєму комп'ютері:
   ```bash
   b2 key create --bucket <bucket> offsite-data listBuckets,listFiles,writeFiles
   ```
   `writeFiles` дозволяє також **ховати** файли, тому захист дають саме Object Lock і строки `daysFromHidingToDeleting`.

## Ключ age
На своєму комп'ютері, **не на сервері**: `age-keygen -o central-backup.agekey`. Збережи дві копії private key (менеджер паролів і носій або папір). Без нього копії не відновити. На сервер іде лише рядок `age1...` у `age-recipients.txt`.

## Встановлення на VPS
```bash
apt-get install age rclone
install -d -m 700 /etc/central-backup /opt/central-backup
install -m 700 offsite.sh /opt/central-backup/
# offsite.env (з offsite.env.example), age-recipients.txt, instance-passphrase, rclone.conf — у /etc/central-backup, права 600
```
`rclone.conf`:
```ini
[b2data]
type = b2
account = <keyID>
key = <applicationKey>

[b2keys]
type = b2
account = <keyID>
key = <applicationKey>
```
`/etc/cron.d/central-offsite`:
```
17 2,8,14,20 * * * root timeout -k 60 3600 /opt/central-backup/offsite.sh >>/var/log/central-offsite.log 2>&1
```

**Перед увімкненням cron:**
- Кожен вказаний instance має `provision.sh` з командою `backup` і `BACKUPS` у `bundle.env`.
- `provision.sh backup` на час дампу зупиняє **і бота, і сайт**, потім піднімає їх через `docker compose up -d`. Якщо `compose.yaml` правили вручну й не застосували, правки застосуються в цей момент.
- Перший запуск зроби вручну й дивись вивід.

## Перевірка після першого запуску
- У bucket є файли в `6h/`, `weekly/`, `monthly/`.
- Ключем із сервера видалення версії не проходить: `rclone deletefile b2data:<bucket>/<файл> --b2-hard-delete` має дати помилку. Перевіряй на щойно створеній копії.
- Навмисний збій (наприклад, неіснуючий каталог в `INSTANCE_DIRS`) дає алерт.
- Скачай одну копію на свій комп'ютер і розшифруй.

## Розшифрування
Ключем із web UI або окремим read-only ключем скачай файл і:
```bash
age -d -i central-backup.agekey -o central.pg.dump central-<час>.pg.dump.age       # далі pg_restore
age -d -i central-backup.agekey keys-<час>.tar.gz.age | tar -xz -C <новий каталог>
age -d -i central-backup.agekey i-<id>-<час>.tar.age | tar -x -C <новий каталог>    # далі provision.sh restore
```
Пароль для `provision.sh restore` лежить у наборі keys (`PASSPHRASE_FILE`). Розшифровані файли після перевірки видали.

## Локальний тест
`tests/offsite/run.sh` (Docker): справжні `age`, `rclone`, PostgreSQL; замість B2 — локальний каталог, замість `provision.sh` і `curl` — заглушки. B2, Object Lock і права ключів цим тестом **не перевіряються**.
