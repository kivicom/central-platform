#!/usr/bin/env bash
# BT-02: два instance BeautyTech (бот + сайт) з реальних образів, негативні перевірки доступу між ними й backup.
# Потрібні Docker, npm ci, локальні образи (зібрати з main репозиторіїв nail-booking і nail-studio):
#   docker build -t bt02/nail-booking:local ../nail-booking
#   docker build -t bt02/nail-studio:local ../nail-studio
# Запуск з кореня central-platform: tests/isolation/run.sh
# Telegram не потрібен: у тестовому bundle є заглушка api.telegram.org (compose.override.yaml), образи не змінюються.
set -euo pipefail
work=$(mktemp -d)
registry=bt02-test-registry
caddy=bt02-test-caddy
A=i-aaaaaaaa0002
B=i-bbbbbbbb0002
export CADDY_CONTAINER=$caddy SITES_DIR="$work/sites" CURL_OPTS="-k --connect-to ::127.0.0.1:18443"

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
must_fail() { if "$@" >/dev/null 2>&1; then fail "мало впасти: $*"; fi; }
expect() { [ "$1" = "$2" ] || fail "$3: очікувано $2, отримано $1"; }

cleanup() {
  for project in $A $B; do
    docker network disconnect -f "${project}_edge" $caddy >/dev/null 2>&1 || true
    docker compose -p "$project" down -v --remove-orphans >/dev/null 2>&1 || true
  done
  docker rm -f -v $caddy $registry bt02-restore-mongo bt02-restore-pg >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

mkdir -p "$SITES_DIR" "$work/tg"
printf '{\n\tlocal_certs\n}\nimport /etc/caddy/sites/*.caddy\n' >"$work/Caddyfile"
docker run -d --name $registry -p 127.0.0.1:5055:5000 registry:2 >/dev/null
docker run -d --name $caddy -p 127.0.0.1:18443:443 -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$SITES_DIR:/etc/caddy/sites:ro" caddy:2 >/dev/null
push() {
  docker tag "$1" "localhost:5055/$2"
  for _ in 1 2 3 4 5; do docker push -q "localhost:5055/$2" >/dev/null 2>&1 && break; perl -e 'select(undef,undef,undef,1)'; done
  docker inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "localhost:5055/$2" | grep '^localhost:5055/'
}
bot_image=$(push bt02/nail-booking:local nail-booking)
site_image=$(push bt02/nail-studio:local nail-studio)

# Заглушка Telegram: самопідписаний сертифікат, якому довіряє лише тестовий бот.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=api.telegram.org -addext subjectAltName=DNS:api.telegram.org \
  -keyout "$work/tg/key.pem" -out "$work/tg/cert.pem" 2>/dev/null
chmod 644 "$work/tg/key.pem"
cp tests/isolation/telegram-mock.mjs "$work/tg/"

token() { if [ "$1" = a ]; then echo 1000000001:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA; else echo 1000000002:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB; fi; }
for x in a b; do
  id=$([ $x = a ] && echo aaaaaaaa-0002-0000-0000-000000000000 || echo bbbbbbbb-0002-0000-0000-000000000000)
  npx tsx tests/isolation/make-bundle.ts $id $x "$bot_image" "$site_image" "$work/$x"
  cat >"$work/$x/compose.override.yaml" <<EOF
services:
  tg:
    image: node:24-alpine
    command: ["node", "/tg/telegram-mock.mjs"]
    volumes: ["$work/tg:/tg:ro"]
    networks: { app: { aliases: [api.telegram.org] } }
  bot:
    environment: { NODE_EXTRA_CA_CERTS: /tg/cert.pem }
    volumes: ["$work/tg:/tg:ro"]
    depends_on: { tg: { condition: service_started } }
EOF
  # Однаковий пароль адміна сайту в обох: сесія A все одно не повинна діяти на B.
  echo "### розгортання $x"
  BOT_TOKEN=$(token $x) ADMIN_PASSWORD=same-admin-password "$work/$x/provision.sh" all
done

secret() { grep "^$2=" "$work/$1/secrets.env" | cut -d"'" -f2; }
http() { curl -ks $CURL_OPTS -o /dev/null -w '%{http_code}' "$@"; }
body() { curl -ksf $CURL_OPTS "$@"; }
init() { node tests/isolation/sign.mjs "$(token $1)" "${2:-777000}"; }

echo "### секрети"
for name in DB_PASSWORD_BOT DB_PASSWORD_WEBSITE NEXTAUTH_SECRET BOOKING_API_KEY; do
  [ -n "$(secret a $name)" ] && [ "$(secret a $name)" != "$(secret b $name)" ] || fail "$name однаковий або порожній"
done
pass "паролі БД, NEXTAUTH_SECRET і BOOKING_API_KEY різні в A і B"

echo "### мережа"
reach() { docker exec "$1" node -e "const s=require('net').connect($3,'$2');s.setTimeout(3000,()=>process.exit(1));s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1))"; }
ip() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$1" | awk '{print $1}'; }
reach "$A-bot-1" bot-db 27017 || fail "бот A не бачить власну БД"
reach "$A-website-1" website-db 5432 || fail "сайт A не бачить власну БД"
for from in "$A-bot-1" "$A-website-1"; do
  must_fail reach "$from" "$(ip "$B-bot-db-1")" 27017
  must_fail reach "$from" "$(ip "$B-website-db-1")" 5432
  must_fail reach "$from" "$(ip "$B-bot-1")" 3200
  must_fail reach "$from" "$(ip "$B-website-1")" 3000
  must_fail reach "$from" "$B-bot" 3200
done
pass "бот і сайт A не дістаються БД і застосунків B"

echo "### пароль БД A на БД B"
PING="db.runCommand({ping: 1}).ok"
mongo() { docker exec "$1-bot-db-1" mongosh --quiet "mongodb://app:$2@localhost:27017/app?authSource=admin" --eval "${3:-$PING}"; }
mongo $B "$(secret b DB_PASSWORD_BOT)" >/dev/null || fail "власний пароль B не діє"
must_fail mongo $B "$(secret a DB_PASSWORD_BOT)"
pg() { docker exec -e PGPASSWORD="$2" "$1-website-db-1" sh -c 'psql -h "$(hostname -i | cut -d" " -f1)" -U app -d app -tAc "${3:-select 1}"' _ "$1" "$2" "${3:-select 1}"; }
pg $B "$(secret b DB_PASSWORD_WEBSITE)" >/dev/null || fail "власний пароль Postgres B не діє"
must_fail pg $B "$(secret a DB_PASSWORD_WEBSITE)"
pass "пароль БД A не відкриває Mongo і Postgres B"
must_fail mongo $A "$(secret a DB_PASSWORD_BOT)" "db.adminCommand({getCmdLineOpts: 1}).ok"
expect "$(pg $A "$(secret a DB_PASSWORD_WEBSITE)" "select rolsuper::text from pg_roles where rolname = current_user")" false "superuser Postgres"
pass "користувач app не адміністратор ні в Mongo, ні в Postgres"

echo "### ключ сайт↔бот"
key_a=$(secret a BOOKING_API_KEY)
expect "$(http -H "x-site-key: $key_a" "https://site.a.bt02.test/api/internal/catalog")" 200 "ключ A на сайті A"
expect "$(http -H "x-site-key: $key_a" "https://site.b.bt02.test/api/internal/catalog")" 403 "ключ A на сайті B"
day=$(date -v+3d +%F 2>/dev/null || date -d '+3 days' +%F)
expect "$(http -H "x-site-key: $key_a" "https://bot.a.bt02.test/public/slots?date=$day&minutes=60")" 200 "ключ A на боті A"
expect "$(http -H "x-site-key: $key_a" "https://bot.b.bt02.test/public/slots?date=$day&minutes=60")" 403 "ключ A на боті B"
pass "BOOKING_API_KEY A не діє на сайті й боті B"

echo "### токен бота (підпис Mini App)"
api() { local x=$1 signer=$2; shift 2; curl -ks $CURL_OPTS -H "x-telegram-init-data: $(init "$signer")" -H 'content-type: application/json' "$@"; }
code() { local x=$1 signer=$2; shift 2; api "$x" "$signer" -o /dev/null -w '%{http_code}' "$@"; }
expect "$(code a a "https://bot.a.bt02.test/api/clients")" 200 "підпис A на боті A"
expect "$(code b a "https://bot.b.bt02.test/api/clients")" 403 "підпис A на боті B (той самий Telegram ID майстра)"
expect "$(code b a "https://bot.b.bt02.test/me/profile")" 401 "підпис A у кабінеті клієнта B"
pass "initData, підписані токеном A, не дають доступу до B"

echo "### ідентифікатори записів"
client_a=$(api a a -X POST -d '{"name":"A-CLIENT","phone":"+380501111111"}' https://bot.a.bt02.test/api/clients | node -pe 'JSON.parse(require("fs").readFileSync(0))._id')
api b b -X POST -d '{"name":"B-MARKER","phone":"+380502222222"}' https://bot.b.bt02.test/api/clients >/dev/null
service=$(api a a https://bot.a.bt02.test/api/services | node -pe 'JSON.parse(require("fs").readFileSync(0))[0]._id')
appt_a=$(api a a -X POST -d "{\"clientId\":\"$client_a\",\"services\":[\"$service\"],\"ymd\":\"$day\",\"hhmm\":\"12:00\"}" \
  https://bot.a.bt02.test/api/appointments | node -pe 'JSON.parse(require("fs").readFileSync(0))._id')
[ -n "$appt_a" ] && [ "$appt_a" != undefined ] || fail "запис A не створено"
expect "$(code b b -X PATCH -d '{"status":"cancelled"}' "https://bot.b.bt02.test/api/appointments/$appt_a")" 404 "ID запису A на боті B"
expect "$(code b b "https://bot.b.bt02.test/api/clients/$client_a")" 404 "ID клієнта A на боті B"
expect "$(code b b -X PATCH -d '{"notes":"x"}' "https://bot.b.bt02.test/api/clients/$client_a")" 404 "зміна клієнта A через B"
expect "$(code b b -X POST "https://bot.b.bt02.test/me/visits/$appt_a/cancel")" 404 "скасування запису A з кабінету B"
mongo $A "$(secret a DB_PASSWORD_BOT)" "db.appointments.findOne({status:'confirmed'})._id.toString()" | grep -qx "$appt_a" || fail "запис A змінено"
pass "ID запису й клієнта A на B дають 404, запис A цілий"

echo "### сесія адміна сайту"
jar="$work/jar-a"
csrf=$(curl -ksf $CURL_OPTS -c "$jar" https://site.a.bt02.test/api/auth/csrf | node -pe 'JSON.parse(require("fs").readFileSync(0)).csrfToken')
curl -ks $CURL_OPTS -b "$jar" -c "$jar" -o /dev/null -X POST https://site.a.bt02.test/api/auth/callback/credentials \
  --data-urlencode "csrfToken=$csrf" --data-urlencode email=owner@bt02.test --data-urlencode password=same-admin-password --data-urlencode json=true
session=$(awk '$6 ~ /next-auth.session-token$/ {print $6 "=" $7}' "$jar")
[ -n "$session" ] || fail "вхід адміна на сайті A не вдався"
body -H "Cookie: $session" https://site.a.bt02.test/api/auth/session | grep -q '"user"' || fail "сесія A не діє на A"
body -H "Cookie: $session" https://site.b.bt02.test/api/auth/session | grep -q '"user"' && fail "сесія A діє на B"
pass "cookie сесії адміна A не діє на сайті B (однакові email і пароль)"

echo "### backup"
pg $A "$(secret a DB_PASSWORD_WEBSITE)" "create table bt02_marker(v text); insert into bt02_marker values ('A-MARKER')" >/dev/null
pg $B "$(secret b DB_PASSWORD_WEBSITE)" "create table bt02_marker(v text); insert into bt02_marker values ('B-MARKER')" >/dev/null
docker exec "$A-bot-db-1" mongodump --quiet --uri "mongodb://app:$(secret a DB_PASSWORD_BOT)@localhost:27017/app?authSource=admin" --archive >"$work/a-mongo.archive"
docker exec "$A-website-db-1" pg_dump -U app -d app -Fc >"$work/a-pg.dump"
grep -aq A-CLIENT "$work/a-mongo.archive" || fail "у dump Mongo A немає даних A"
must_fail grep -aq B-MARKER "$work/a-mongo.archive"
pg_image=$(docker inspect -f '{{.Config.Image}}' "$A-website-db-1")
mongo_image=$(docker inspect -f '{{.Config.Image}}' "$A-bot-db-1")
docker run -d --name bt02-restore-mongo "$mongo_image" >/dev/null
docker run -d --name bt02-restore-pg -e POSTGRES_PASSWORD=x "$pg_image" >/dev/null
for _ in $(seq 30); do docker exec bt02-restore-mongo mongosh --quiet --eval 1 >/dev/null 2>&1 && docker exec bt02-restore-pg pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
docker exec -i bt02-restore-mongo mongorestore --quiet --archive <"$work/a-mongo.archive"
expect "$(docker exec bt02-restore-mongo mongosh --quiet app --eval 'db.clients.countDocuments({name:"A-CLIENT"})+","+db.clients.countDocuments({name:"B-MARKER"})+","+db.appointments.countDocuments()')" "1,0,1" "відновлений Mongo A"
docker exec bt02-restore-pg createdb -U postgres app
docker exec -i bt02-restore-pg pg_restore -U postgres -d app --no-owner <"$work/a-pg.dump"
expect "$(docker exec bt02-restore-pg psql -U postgres -d app -tAc 'select v from bt02_marker')" A-MARKER "відновлений Postgres A"
pass "backup A містить лише дані A і відновлюється в чисту БД"

echo "УСІ ПЕРЕВІРКИ BT-02 ПРОЙДЕНІ"
