#!/usr/bin/env bash
# CP-09, етап 1: зашифровані копії поза сервером. Запускається на VPS від root за розкладом: offsite.sh [offsite.env]
# Набори: keys (ключі, секрети, конфігурація; окремий bucket), central (БД Central), по одному на кожен instance.
# Усе, що виходить із сервера, зашифроване age; private key на сервері не зберігається. Нічого не видаляє в сховищі.
set -euo pipefail
umask 077

WORK="" ALERTED=0 STEP=config
alert_curl() { # URL іде через stdin: токени не повинні бути видні в списку процесів.
  local url=$1
  shift
  printf 'url = "%s"\n' "$url" | curl -K - -fsS -m 15 --retry 3 -o /dev/null "$@" || echo "алерт не відправлено" >&2
}
# Текст алерту складається лише з назв наборів і часу: без stderr, шляхів, доменів і значень.
alert() {
  ALERTED=1
  local text
  text="Backup FAILED: $1, $(date -u +%Y-%m-%dT%H:%MZ)"
  if [ -n "${PING_URL-}" ]; then alert_curl "${PING_URL%/}/fail" --data-raw "$text"; fi
  if [ -n "${TELEGRAM_BOT_TOKEN-}" ] && [ -n "${TELEGRAM_CHAT_ID-}" ]; then
    alert_curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/sendMessage" \
      --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "text=$text"
  fi
}
on_exit() {
  local code=$?
  if [ -n "$WORK" ]; then rm -rf -- "$WORK"; fi
  if [ "$code" != 0 ] && [ "$ALERTED" = 0 ]; then alert "$STEP"; fi
}
trap on_exit EXIT
trap 'exit 143' TERM INT
die() { echo "ПОМИЛКА: $*" >&2; exit 1; }

CONFIG=${1:-/etc/central-backup/offsite.env}
[ -r "$CONFIG" ] || die "немає конфігурації $CONFIG"
# shellcheck source=/dev/null
. "$CONFIG"
: "${AGE_RECIPIENTS_FILE:?}" "${DATA_REMOTE:?}" "${KEYS_REMOTE:?}" "${PASSPHRASE_FILE:?}" "${CENTRAL_DB_CONTAINER:?}" "${KEY_PATHS:?}" "${STATE_DIR:?}"
INSTANCE_DIRS=${INSTANCE_DIRS-}
if [ -n "${RCLONE_CONFIG-}" ]; then export RCLONE_CONFIG; fi
for tool in age rclone flock docker curl tar; do command -v "$tool" >/dev/null || die "немає $tool"; done
[ -s "$AGE_RECIPIENTS_FILE" ] || die "немає public key age"
if grep -q 'AGE-SECRET-KEY' "$AGE_RECIPIENTS_FILE"; then die "у AGE_RECIPIENTS_FILE лежить private key: на сервері має бути лише public"; fi
[ -s "$PASSPHRASE_FILE" ] || die "немає PASSPHRASE_FILE"

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
# Паралельний запуск пропускається мовчки; якщо попередній завис, спрацює dead man's switch (немає ping успіху).
flock -n 9 || { echo "попередній запуск ще триває"; exit 0; }
WORK=$(mktemp -d)
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

encrypt() { age -R "$AGE_RECIPIENTS_FILE" -o "$1"; }
# send <remote> <набір> <файл>: щоразу в 6h/, плюс перша вдала копія тижня та місяця окремо (строки зберігання задає bucket).
send() {
  local remote=$1 set=$2 file=$3 tier period marker
  for tier in 6h weekly monthly; do
    case $tier in weekly) period=$(date -u +%G-W%V) ;; monthly) period=$(date -u +%Y-%m) ;; *) period="" ;; esac
    marker="$STATE_DIR/$set.$tier"
    if [ -n "$period" ] && [ "$(cat "$marker" 2>/dev/null)" = "$period" ]; then continue; fi
    # --no-check-dest: ключу досить права запису; ім'я з часом, тож перезапису немає.
    rclone copyto "$file" "$remote/$tier/$set/$set-$STAMP.${file#*.}" --no-check-dest --no-traverse --retries 3
    if [ -n "$period" ]; then echo "$period" >"$marker"; fi
  done
}

backup_keys() {
  local path paths=()
  for path in $KEY_PATHS "$PASSPHRASE_FILE"; do
    [ -e "$path" ] || die "немає $path"
    paths+=("${path#/}")
  done
  tar -cz -C / "${paths[@]}" | encrypt "$WORK/keys.tar.gz.age"
  send "$KEYS_REMOTE" keys "$WORK/keys.tar.gz.age"
}

backup_central() {
  local plain="$WORK/central.pg.dump"
  docker exec "$CENTRAL_DB_CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' </dev/null >"$plain"
  docker exec -i "$CENTRAL_DB_CONTAINER" pg_restore -l <"$plain" >/dev/null || die "дамп не відкривається pg_restore"
  encrypt "$WORK/central.pg.dump.age" <"$plain"
  rm -f "$plain"
  send "$DATA_REMOTE" central "$WORK/central.pg.dump.age"
}

# Дамп, перевірку й зупинку застосунків робить provision.sh instance (BT-11).
backup_instance() {
  local dir=$1 name out
  name=$(basename "$dir")
  out="$WORK/$name"
  [ -x "$dir/provision.sh" ] || die "немає $dir/provision.sh"
  BACKUP_PASSPHRASE=$(cat "$PASSPHRASE_FILE") BACKUP_DIR="$out" "$dir/provision.sh" backup </dev/null >/dev/null
  [ -n "$(ls -A "$out" 2>/dev/null)" ] || die "provision.sh не створив копію"
  tar -c -C "$out" . | encrypt "$WORK/$name.tar.age"
  rm -rf -- "$out"
  send "$DATA_REMOTE" "$name" "$WORK/$name.tar.age"
}

FAILED=""
# Збій одного набору не зупиняє решту. Окремий subshell без `if`, інакше bash вимкнув би в ньому set -e.
run_set() {
  local name=$1 code
  shift
  set +e
  (set -e; trap - EXIT; "$@")
  code=$?
  set -e
  if [ "$code" = 0 ]; then echo "ok $name"; else FAILED="$FAILED $name"; echo "FAIL $name" >&2; fi
}

STEP=run
run_set keys backup_keys
run_set central backup_central
for dir in $INSTANCE_DIRS; do run_set "$(basename "$dir")" backup_instance "${dir%/}"; done

if [ -n "$FAILED" ]; then
  alert "${FAILED# }"
  exit 1
fi
if [ -n "${PING_URL-}" ]; then alert_curl "$PING_URL"; fi
echo "готово $STAMP"
