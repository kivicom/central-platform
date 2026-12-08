#!/usr/bin/env bash
# BT-11 / B-T05: резервна копія instance BeautyTech і відновлення в чистий staging, контрольні суми, rollback, міграція окремого
# (не Central) екземпляра майстра в instance і назад. Лише синтетичні дані, Telegram — заглушка.
# Потрібні Docker, npm ci і локальні образи:
#   docker build -t bt11/nail-booking:local ../nail-booking     (гілка з src/scripts/checksums.js і ops/migrate.sh, BT-11)
#   docker build -t bt02/nail-studio:local ../nail-studio
# Запуск з кореня central-platform: tests/backup/run.sh   (NAIL_BOOKING_DIR — інший шлях до nail-booking для ops/migrate.sh)
set -euo pipefail
work=$(mktemp -d)
registry=bt11-test-registry
caddy=bt11-test-caddy
A=i-aaaaaaaa0011
B=i-bbbbbbbb0011
C=i-cccccccc0011
LEGACY=bt11-legacy
NAIL_BOOKING_DIR=$(cd "${NAIL_BOOKING_DIR:-../nail-booking}" && pwd)
BOT_IMAGE=${BOT_IMAGE:-bt11/nail-booking:local}
SITE_IMAGE=${SITE_IMAGE:-bt02/nail-studio:local}
export CADDY_CONTAINER=$caddy SITES_DIR="$work/sites" CURL_OPTS="-k --connect-to ::127.0.0.1:18444"
# Пароль копії лише для тесту; у житті його вводять або передають змінною, і він не лежить поруч із копією.
PASS=bt11-test-passphrase-1

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
must_fail() { if "$@" >/dev/null 2>&1; then fail "мало впасти: $*"; fi; }
expect() { [ "$1" = "$2" ] || fail "$3: очікувано $2, отримано $1"; }

cleanup() {
  for project in $A $B $C; do
    docker network disconnect -f "${project}_edge" $caddy >/dev/null 2>&1 || true
    docker compose -p "$project" down -v --remove-orphans >/dev/null 2>&1 || true
  done
  docker compose -p $LEGACY down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -f -v $caddy $registry >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
cleanup
mkdir -p "$work"

mkdir -p "$SITES_DIR" "$work/tg"
printf '{\n\tlocal_certs\n}\nimport /etc/caddy/sites/*.caddy\n' >"$work/Caddyfile"
docker run -d --name $registry -p 127.0.0.1:5055:5000 registry:2 >/dev/null
docker run -d --name $caddy -p 127.0.0.1:18444:443 -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$SITES_DIR:/etc/caddy/sites:ro" caddy:2 >/dev/null
push() {
  docker tag "$1" "localhost:5055/$2"
  for _ in 1 2 3 4 5; do docker push -q "localhost:5055/$2" >/dev/null 2>&1 && break; perl -e 'select(undef,undef,undef,1)'; done
  docker inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "localhost:5055/$2" | grep '^localhost:5055/'
}
bot_image=$(push "$BOT_IMAGE" nail-booking)
site_image=$(push "$SITE_IMAGE" nail-studio)

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=api.telegram.org -addext subjectAltName=DNS:api.telegram.org \
  -keyout "$work/tg/key.pem" -out "$work/tg/cert.pem" 2>/dev/null
chmod 644 "$work/tg/key.pem"
cp tests/isolation/telegram-mock.mjs "$work/tg/"

token() { case $1 in a) echo 1000000011:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA ;; b) echo 1000000012:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB ;;
  c) echo 1000000013:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC ;; legacy) echo 1000000014:LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL ;; esac; }
instance() {
  local x=$1 id
  id="${x}${x}${x}${x}${x}${x}${x}${x}-0011-0000-0000-000000000000"
  # make-bundle.ts (BT-02): manifest BeautyTech з цими образами, без підключення до Central.
  npx tsx tests/isolation/make-bundle.ts "$id" "$x" "$bot_image" "$site_image" "$work/$x" >/dev/null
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
  echo "### розгортання $x"
  BOT_TOKEN=$(token "$x") ADMIN_PASSWORD=bt11-admin-password "$work/$x/provision.sh" all </dev/null >/dev/null
}
ic() { local x=$1; shift; (cd "$work/$x" && docker compose --env-file secrets.env "$@"); }
prov() { local x=$1; shift; (cd "$work/$x" && BACKUP_PASSPHRASE=$PASS "$@" </dev/null); }
secret() { grep "^$2=" "$work/$1/secrets.env" | cut -d"'" -f2; }
init() { node tests/isolation/sign.mjs "$(token "$1")" 777000; }
# api <x> curl-аргументи... — запит Mini App майстра (initData, підписані токеном бота x; legacy — старий екземпляр).
api() {
  local x=$1 opts=$CURL_OPTS
  shift
  if [ "$x" = legacy ]; then opts=-k; fi # старий екземпляр слухає localhost напряму, без Caddy
  curl -sf $opts -H "x-telegram-init-data: $(init "$x")" -H 'content-type: application/json' "$@"
}
json() { node -pe "const v = JSON.parse(require('fs').readFileSync(0)); $1"; }
sums() { ic "$1" exec -T bot node src/scripts/checksums.js; }
compare() { ic "$1" exec -T bot node src/scripts/checksums.js --compare - <"$2"; }
mongo_app() { ic "$1" exec -T bot-db mongosh --quiet "mongodb://app:$(secret "$1" DB_PASSWORD_BOT)@localhost:27017/app?authSource=admin" --eval "$2"; }
pg_app() { ic "$1" exec -T website-db psql -X -U app -d app -tAc "$2"; }
day=$(date -v+3d +%F 2>/dev/null || date -d '+3 days' +%F)

# Синтетичні клієнти, візити різних статусів, сертифікати й абонемент з рухами коштів — усе через API бота, тож журнал справжній.
fill() {
  local x=$1 base=$2 tag=$3 svc c1 c2 c3 v1 v2 v3 p a1 a2 a3 a4
  svc=$(api "$x" "$base/api/services" | json 'v[0]._id')
  c1=$(api "$x" -X POST -d "{\"name\":\"$tag Client One\",\"phone\":\"+380500000101\"}" "$base/api/clients" | json 'v._id')
  c2=$(api "$x" -X POST -d "{\"name\":\"$tag Client Two\",\"phone\":\"+380500000102\"}" "$base/api/clients" | json 'v._id')
  c3=$(api "$x" -X POST -d "{\"name\":\"$tag Client Three\"}" "$base/api/clients" | json 'v._id')
  v1=$(api "$x" -X POST -H 'idempotency-key: sale-v1-0001' -d "{\"amount\":1000,\"clientId\":\"$c1\"}" "$base/api/vouchers" | json 'v.code')
  v2=$(api "$x" -X POST -d '{"amount":700}' "$base/api/vouchers" | json 'v._id')
  v3=$(api "$x" -X POST -d "{\"amount\":300,\"clientId\":\"$c3\"}" "$base/api/vouchers" | json 'v._id')
  p=$(api "$x" -X POST -d "{\"clientId\":\"$c2\",\"name\":\"Manicure x5\",\"visits\":5,\"price\":2500}" "$base/api/packages" | json 'v._id')
  appt() { api "$x" -X POST -d "{\"clientId\":\"$1\",\"services\":[\"$svc\"],\"ymd\":\"$day\",\"hhmm\":\"$2\",\"force\":true}" "$base/api/appointments" | json 'v._id'; }
  a1=$(appt "$c1" 10:00) a2=$(appt "$c2" 12:00) a3=$(appt "$c3" 14:00) a4=$(appt "$c1" 16:00)
  api "$x" -X POST -H 'idempotency-key: pay-a1-00001' -d "{\"voucherCodes\":[\"$v1\"]}" "$base/api/appointments/$a1/complete" >/dev/null
  api "$x" -X POST -d "{\"packageId\":\"$p\"}" "$base/api/appointments/$a2/complete" >/dev/null
  api "$x" -X POST -d '{"discountPct":10}' "$base/api/appointments/$a3/complete" >/dev/null
  api "$x" -X PATCH -d '{"status":"cancelled"}' "$base/api/appointments/$a4" >/dev/null
  api "$x" -X POST -d '{"refund":700}' "$base/api/vouchers/$v2/void" >/dev/null
  api "$x" -X DELETE "$base/api/vouchers/$v3" >/dev/null
}

instance a
instance b

echo "### дані A"
fill a https://bot.a.bt02.test SynthA
pg_app a "insert into \"ServiceCategory\" (id, name, slug, \"updatedAt\") values ('cat-a', 'Synthetic', 'synthetic', now());
  insert into \"Service\" (id, name, slug, price, duration, \"categoryId\", \"updatedAt\") values
  ('svc-a1', 'Synthetic one', 'synthetic-one', 50000, 60, 'cat-a', now()), ('svc-a2', 'Synthetic two', 'synthetic-two', 70000, 90, 'cat-a', now())" >/dev/null
sums a >"$work/a.json"
expect "$(json 'v.audit.ok + "," + v.clients.total + "," + JSON.stringify(v.appointments.byStatus)' <"$work/a.json")" \
  'true,3,{"cancelled":1,"done":3}' "показники A"
expect "$(json '[v.vouchers.total, v.vouchers.voided, v.vouchers.balanceSum > 0, v.packages.visitsLeft, v.ledger.byState.applied > 0].join()' <"$work/a.json")" \
  '2,1,true,4,true' "сертифікати й абонемент A"
pass "A наповнено через API: 3 клієнти, візити done/cancelled, сертифікати (оплата, анулювання, видалення), абонемент; аудит ok"

echo "### backup A"
must_fail env -u BACKUP_PASSPHRASE "$work/a/provision.sh" backup </dev/null
(cd "$work/a" && BACKUP_PASSPHRASE=short ./provision.sh backup </dev/null) >/dev/null 2>&1 && fail "короткий пароль прийнято"
[ ! -d "$work/a/backups" ] || [ -z "$(ls "$work/a/backups")" ] || fail "без пароля лишилась копія"
pass "без пароля (або з коротким) копія не робиться"
prov a ./provision.sh backup >"$work/a-backup.log"
copy=$(ls -d "$work/a/backups/$A-"* | head -1)
[ -n "$copy" ] || fail "копії немає"
expect "$(LC_ALL=C ls "$copy" | tr '\n' ' ')" "MANIFEST SHA256SUMS bot.mongo.archive.gz.enc config.tar.enc counts.txt website.pg.dump.enc " "файли копії"
expect "$(stat -f %Lp "$copy" 2>/dev/null || stat -c %a "$copy")" 700 "права каталогу копії"
for f in "$copy"/*; do expect "$(stat -f %Lp "$f" 2>/dev/null || stat -c %a "$f")" 600 "права $(basename "$f")"; done
must_fail grep -rqa SynthA "$copy"
must_fail grep -rqaF "$(secret a DB_PASSWORD_BOT)" "$copy"
must_fail grep -rqaF "$(token a)" "$copy"
grep -q '^bot clients 3$' "$copy/counts.txt" || fail "counts.txt без клієнтів A"
grep -q '^website Service 2$' "$copy/counts.txt" || fail "counts.txt без послуг сайту A"
expect "$(curl -ks $CURL_OPTS -o /dev/null -w '%{http_code}' https://bot.a.bt02.test/health)" 200 "бот A після backup"
ic a ps --status running --services | grep -qx website || fail "сайт A не повернувся після backup"
pass "копія: 0700/0600, дані й секрети лише зашифровані, кількості є, застосунки A знову працюють"

echo "### перевірки перед відновленням (негативні)"
instance_b_marker() { api b -X POST -d '{"name":"B-ONLY marker"}' https://bot.b.bt02.test/api/clients >/dev/null; }
instance_b_marker
sums b >"$work/b-before.json"
must_fail prov b ./provision.sh restore "$copy"
must_fail prov b env CONFIRM_RESTORE=$A ./provision.sh restore "$copy"
must_fail env CONFIRM_RESTORE=$B BACKUP_PASSPHRASE=wrong-passphrase-123 "$work/b/provision.sh" restore "$copy" </dev/null
broken="$work/broken"; cp -Rp "$copy" "$broken"
printf 'x' | dd of="$broken/bot.mongo.archive.gz.enc" bs=1 seek=100 conv=notrunc 2>/dev/null
out=$(prov b env CONFIRM_RESTORE=$B ./provision.sh restore "$broken" 2>&1) && fail "пошкоджену копію прийнято"
echo "$out" | grep -q 'SHA256SUMS' || fail "пошкодження не назване: $out"
rm -rf "$broken"; cp -Rp "$copy" "$broken"; rm "$broken/website.pg.dump.enc"
must_fail prov b env CONFIRM_RESTORE=$B ./provision.sh restore "$broken"
compare b "$work/b-before.json" >/dev/null || fail "невдалі спроби змінили B"
[ ! -d "$work/b/backups" ] || [ -z "$(ls "$work/b/backups")" ] || fail "невдалі спроби лишили копії в B"
pass "без підтвердження, з чужим підтвердженням, з неправильним паролем, з пошкодженим або неповним файлом — відмова, B не змінено"

echo "### відновлення A у чистий B (staging)"
prov b env CONFIRM_RESTORE=$B ./provision.sh restore "$copy" >"$work/b-restore.log" 2>&1 || { cat "$work/b-restore.log"; fail "restore"; }
grep -q 'кількості збігаються з копією: OK' "$work/b-restore.log" || fail "немає звірки кількостей"
compare b "$work/a.json" || fail "показники B після відновлення не збігаються з A"
expect "$(api b https://bot.b.bt02.test/api/ledger/audit | json 'v.ok + "," + v.problems.length')" "true,0" "GET /api/ledger/audit на B"
balances() { api "$1" "https://bot.$1.bt02.test/api/vouchers" | json 'v.map((x) => x.code + ":" + x.balance + ":" + (x.voidedAt ? "void" : "")).sort().join(" ")'; }
expect "$(balances b)" "$(balances a)" "сертифікати й залишки B = A"
expect "$(api b https://bot.b.bt02.test/api/clients | json 'v.map((c) => c.name).sort().join()')" "SynthA Client One,SynthA Client Three,SynthA Client Two" "клієнти B"
expect "$(pg_app b 'select count(*) from "Service"')" 2 "послуги сайту B"
expect "$(curl -ks $CURL_OPTS -o /dev/null -w '%{http_code}' https://site.b.bt02.test/api/health)" 200 "сайт B після відновлення"
[ "$(secret b DB_PASSWORD_BOT)" != "$(secret a DB_PASSWORD_BOT)" ] || fail "B отримав секрети A"
expect "$(curl -ks $CURL_OPTS -H "x-telegram-init-data: $(init a)" -o /dev/null -w '%{http_code}' https://bot.b.bt02.test/api/clients)" 403 "підпис бота A на B"
pass "B: записи за статусами, клієнти, сертифікати, абонементи, журнал і баланси = A; аудит без розбіжностей; секрети B свої (B-T05)"

echo "### розбіжність ловиться"
mongo_app b 'db.vouchers.updateOne({ voidedAt: { $exists: false } }, { $inc: { balance: 50 } })' >/dev/null
out=$(compare b "$work/a.json") && fail "підмінений баланс не помічено"
echo "$out" | grep -q 'vouchers.balanceSum: ' || fail "розбіжність не названа: $out"
echo "$out" | grep -q 'audit.ok: true -> false' || fail "аудит не помітив: $out"
pass "підмінений баланс: MISMATCH (сума й аудит журналу)"

echo "### rollback відновлення (страхувальна копія)"
safety=$(ls -d "$work/b/backups/$B-pre-restore-"* | head -1)
[ -n "$safety" ] || fail "немає страхувальної копії"
prov b env CONFIRM_RESTORE=$B ./provision.sh restore "$safety" >"$work/b-rollback.log" 2>&1 || { cat "$work/b-rollback.log"; fail "rollback"; }
compare b "$work/b-before.json" || fail "після rollback B не такий, як до відновлення"
api b https://bot.b.bt02.test/api/clients | grep -q 'B-ONLY marker' || fail "маркер B не повернувся"
pass "rollback: стан B до відновлення повернуто зі страхувальної копії, показники збігаються"

echo "### конфігурація з копії"
prov a ./provision.sh restore-config "$copy" "$work/a-config" >/dev/null
cmp -s "$work/a-config/secrets.env" "$work/a/secrets.env" || fail "secrets.env з копії інший"
cmp -s "$work/a-config/compose.yaml" "$work/a/compose.yaml" || fail "compose.yaml з копії інший"
must_fail prov a ./provision.sh restore-config "$copy" "$work/a-config"
pass "restore-config: secrets.env, compose.yaml з копії ідентичні, наявний каталог не перезаписується"

echo "### міграція окремого екземпляра майстра (як ops/deploy.sh) в instance і назад"
docker compose -p $A down -v >/dev/null 2>&1
mkdir -p "$work/legacy/ops"
cp "$NAIL_BOOKING_DIR/ops/migrate.sh" "$work/legacy/ops/"
cat >"$work/legacy/docker-compose.prod.yml" <<EOF
name: $LEGACY
services:
  mongo:
    image: mongo:7
  tg:
    image: node:24-alpine
    command: ["node", "/tg/telegram-mock.mjs"]
    volumes: ["$work/tg:/tg:ro"]
    networks: { default: { aliases: [api.telegram.org] } }
  app:
    image: $BOT_IMAGE
    environment:
      MONGO_URI: mongodb://mongo:27017/nail-booking
      PORT: "3200"
      BOT_TOKEN: "$(token legacy)"
      MASTER_TELEGRAM_ID: "777000"
      SITE_API_KEY: legacy-site-key-0000000000
      NODE_EXTRA_CA_CERTS: /tg/cert.pem
    volumes: ["$work/tg:/tg:ro"]
    ports: ["127.0.0.1:13211:3200"]
    depends_on: [mongo, tg]
EOF
echo "BOT_TOKEN=$(token legacy)" >"$work/legacy/.env"
L=http://127.0.0.1:13211
legacy() { (cd "$work/legacy" && docker compose -f docker-compose.prod.yml "$@"); }
migrate() { (cd "$work/legacy" && APP_DIR="$work/legacy" BACKUP_PASSPHRASE=$PASS CONFIRM_ROLLBACK=yes ops/migrate.sh "$@"); }
lsums() { legacy run --rm --no-deps -T app node src/scripts/checksums.js "$@"; }
legacy up -d >/dev/null
for _ in $(seq 60); do curl -fs "$L/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fs "$L/health" >/dev/null || fail "старий екземпляр не стартував"
fill legacy $L SynthOld

# Репетиція: копія з KEEP_RUNNING і простий rollback без копії.
(cd "$work/legacy" && APP_DIR="$work/legacy" BACKUP_PASSPHRASE=$PASS KEEP_RUNNING=1 ops/migrate.sh export) >/dev/null
legacy ps --status running --services | grep -qx app || fail "KEEP_RUNNING=1: бот не запущено знову"
migrate export >"$work/export.log"
export_dir="$work/legacy/$(sed -n 's#^copy: [^ ]*/\(backups/migration-[0-9-]*\).*#\1#p' "$work/export.log")"
[ -f "$export_dir/MANIFEST" ] || fail "немає копії експорту: $(cat "$work/export.log")"
legacy ps --status running --services | grep -qx app && fail "після export старий бот працює (два боти на один токен)"
grep -q '^component=bot mongo bot.mongo.archive.gz.enc [0-9a-f]* nail-booking$' "$export_dir/MANIFEST" || fail "MANIFEST експорту"
must_fail grep -rqa SynthOld "$export_dir"/*.enc
pass "export: бот зупинено (заморожено), показники зняті, копія зашифрована у форматі instance"

instance c
prov c env CONFIRM_RESTORE=$C ./provision.sh restore "$export_dir" >"$work/c-restore.log" 2>&1 || { cat "$work/c-restore.log"; fail "restore міграції"; }
compare c "$export_dir/checksums.json" || fail "показники instance після міграції"
expect "$(api c https://bot.c.bt02.test/api/ledger/audit | json 'v.ok')" true "аудит instance після міграції"
pass "міграція: дані старої бази nail-booking відновлені в app нового instance; записи, клієнти, баланси, журнал збігаються"

echo "### після перемикання: нові записи в instance, потім rollback на старий екземпляр без втрат"
cnew=$(api c -X POST -d '{"name":"After switch client"}' https://bot.c.bt02.test/api/clients | json 'v._id')
api c -X POST -d "{\"amount\":400,\"clientId\":\"$cnew\"}" https://bot.c.bt02.test/api/vouchers >/dev/null
# Rollback Б (docs/MIGRATION.md): застосунки instance зупиняються до копії, backup їх не перезапускає.
ic c stop bot website >/dev/null 2>&1
ic c run --rm --no-deps -T bot node src/scripts/checksums.js >"$work/c-after.json"
prov c ./provision.sh backup >/dev/null
ic c ps --status running --services | grep -qx bot && fail "backup перезапустив зупинений бот"
c_copy=$(ls -d "$work/c/backups/$C-2"* | sort | tail -1)
"$work/c/provision.sh" rollback >/dev/null
ic c ps --status running --services | grep -qx bot && fail "новий бот не зупинено"
migrate rollback "$c_copy" >"$work/rollback.log" 2>&1 || { cat "$work/rollback.log"; fail "rollback міграції"; }
grep -q 'counts match the copy: OK' "$work/rollback.log" || fail "rollback без звірки кількостей"
for _ in $(seq 60); do curl -fs "$L/health" >/dev/null 2>&1 && break; sleep 1; done
legacy exec -T app node src/scripts/checksums.js --compare - <"$work/c-after.json" || fail "старий екземпляр після rollback не = instance"
api legacy "$L/api/clients" | grep -q 'After switch client' || fail "клієнта, створеного після перемикання, немає"
ls "$work/legacy/backups/"pre-rollback-*.archive.gz.enc >/dev/null || fail "немає страхувальної копії замороженої бази"
pass "rollback: старий екземпляр працює з даними instance, включно з записами після перемикання; заморожена база збережена"

echo "### простий rollback (без копії): старий екземпляр на замороженій базі"
migrate export >/dev/null
lsums --compare - <"$work/c-after.json" >/dev/null || fail "заморожена база"
migrate rollback >/dev/null
for _ in $(seq 60); do curl -fs "$L/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fs "$L/health" >/dev/null || fail "старий екземпляр не піднявся"
pass "ops/migrate.sh rollback без копії: старий бот знову працює на тих самих даних"

echo "УСІ ПЕРЕВІРКИ BT-11 ПРОЙДЕНІ"
