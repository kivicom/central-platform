#!/usr/bin/env bash
# CP-09: deploy/backup/offsite.sh — шифрування, рівні зберігання, розшифрування й алерти. Потрібен лише Docker.
# Замість B2 — локальний каталог; provision.sh instance і curl — заглушки. Лише синтетичні дані.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ "${1-}" != inside ]; then
  db=cp09-test-db
  cleanup() { docker rm -f -v $db >/dev/null 2>&1 || true; }
  trap cleanup EXIT
  cleanup
  docker run -d --name $db -e POSTGRES_USER=central -e POSTGRES_PASSWORD=test-only -e POSTGRES_DB=central postgres:17-alpine >/dev/null
  # Чекаємо саме TCP: тимчасовий сервер під час ініціалізації слухає лише socket.
  for _ in $(seq 60); do docker exec $db pg_isready -q -h 127.0.0.1 -U central && break; sleep 1; done
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:/repo:ro" docker:cli \
    sh -c 'apk add -q --no-cache bash age rclone util-linux coreutils tar && bash /repo/tests/offsite/run.sh inside'
  exit
fi

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
db=cp09-test-db
t=$(mktemp -d)
export TMPDIR="$t/tmp" CURL_LOG="$t/curl.log"
mkdir -p "$TMPDIR" "$t/bin" "$t/etc" "$t/inst/i-test" "$t/remote"
: >"$CURL_LOG"
docker exec $db psql -q -U central -d central -c 'create table t(n int); insert into t select generate_series(1,7)'

cat >"$t/bin/curl" <<'S'
#!/bin/sh
{ echo "ARGS $*"; cat; } >>"$CURL_LOG"
S
# Повторює контракт provision.sh backup: каталог копії в BACKUP_DIR, пароль у BACKUP_PASSPHRASE.
cat >"$t/inst/i-test/provision.sh" <<'S'
#!/bin/sh
[ "$1" = backup ] && [ -n "$BACKUP_PASSPHRASE" ] || exit 2
[ ! -e "$(dirname "$0")/broken" ] || { echo "secret-in-stderr" >&2; exit 1; }
mkdir -p "$BACKUP_DIR/i-test-copy" && echo synthetic >"$BACKUP_DIR/i-test-copy/MANIFEST"
S
chmod +x "$t/bin/curl" "$t/inst/i-test/provision.sh"
export PATH="$t/bin:$PATH"
age-keygen -o "$t/private.agekey" 2>/dev/null
age-keygen -y "$t/private.agekey" >"$t/etc/recipients"
echo passphrase-for-test-only >"$t/etc/passphrase"
echo BETTER_AUTH_SECRET=synthetic-secret >"$t/etc/central.env"
cat >"$t/etc/offsite.env" <<S
AGE_RECIPIENTS_FILE=$t/etc/recipients
PASSPHRASE_FILE=$t/etc/passphrase
DATA_REMOTE=$t/remote/data
KEYS_REMOTE=$t/remote/keys
CENTRAL_DB_CONTAINER=$db
INSTANCE_DIRS=$t/inst/i-test
KEY_PATHS=$t/etc/central.env
STATE_DIR=$t/state
PING_URL=https://ping.invalid/check-id
TELEGRAM_BOT_TOKEN=123:test-token
TELEGRAM_CHAT_ID=42
S
run() { bash /repo/deploy/backup/offsite.sh "$t/etc/offsite.env"; }
count() { find "$t/remote/$1" -type f 2>/dev/null | wc -l | tr -d ' '; }
one() { find "$t/remote/$1" -type f | sort | head -1; }

run >"$t/out" 2>&1 || { cat "$t/out"; fail "перший запуск"; }
for tier in 6h weekly monthly; do
  [ "$(count "keys/$tier")" = 1 ] && [ "$(count "data/$tier/central")" = 1 ] && [ "$(count "data/$tier/i-test")" = 1 ] || fail "набір у $tier"
done
grep -q 'url = "https://ping.invalid/check-id"' "$CURL_LOG" || fail "немає ping успіху"
grep -q FAILED "$CURL_LOG" && fail "зайвий алерт"
pass "три набори в 6h, weekly, monthly; ping успіху"

[ -z "$(grep -rlE 'synthetic|PGDMP' "$t/remote")" ] || fail "у сховищі відкриті дані"
age -d -i "$t/private.agekey" "$(one data/6h/central)" >"$t/restored.dump"
docker exec $db createdb -U central restored
docker exec -i $db pg_restore -U central -d restored <"$t/restored.dump"
[ "$(docker exec $db psql -tA -U central -d restored -c 'select count(*) from t')" = 7 ] || fail "кількість після відновлення"
mkdir "$t/keys" && age -d -i "$t/private.agekey" "$(one keys/6h)" | tar -xz -C "$t/keys"
cmp "$t/keys$t/etc/central.env" "$t/etc/central.env" && cmp "$t/keys$t/etc/passphrase" "$t/etc/passphrase" || fail "набір keys"
age -d -i "$t/private.agekey" "$(one data/6h/i-test)" | tar -t | grep -q 'i-test-copy/MANIFEST' || fail "копія instance"
pass "у сховищі лише шифр; усе розшифровується private key, БД відновлюється"

sleep 1
: >"$CURL_LOG"
run >/dev/null 2>&1 || fail "другий запуск"
[ "$(count data/6h/central)" = 2 ] && [ "$(count data/weekly/central)" = 1 ] && [ "$(count data/monthly/central)" = 1 ] || fail "рівні"
pass "weekly і monthly не дублюються"

sleep 1
touch "$t/inst/i-test/broken"
: >"$CURL_LOG"
run >/dev/null 2>&1 && fail "мав впасти"
[ "$(count data/6h/central)" = 3 ] && [ "$(count data/6h/i-test)" = 2 ] || fail "решта наборів після збою"
grep -q 'check-id/fail' "$CURL_LOG" && grep -q 'text=Backup FAILED: i-test,' "$CURL_LOG" || fail "немає алерту"
grep -qE 'secret-in-stderr|passphrase-for-test|synthetic|/tmp/' "$CURL_LOG" && fail "зайве в алерті"
grep ^ARGS "$CURL_LOG" | grep -qE 'test-token|check-id/fail"' && fail "токен в аргументах"
grep -q 'url = "https://ping.invalid/check-id"' "$CURL_LOG" && fail "ping успіху після збою"
pass "збій одного набору: решта скопійована, алерт без секретів"

rm "$t/inst/i-test/broken"
: >"$CURL_LOG"
cp "$t/private.agekey" "$t/etc/recipients"
run >/dev/null 2>&1 && fail "private key на сервері мав зупинити запуск"
grep -q 'Backup FAILED: config' "$CURL_LOG" || fail "немає алерту конфігурації"
pass "private key замість public: відмова й алерт"
[ -z "$(ls -A "$TMPDIR")" ] || fail "лишились тимчасові файли"
pass "тимчасових файлів не лишилось"
