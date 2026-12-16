#!/usr/bin/env bash
# Копія /opt/backups з VPS на Mac власника (launchd). Сумісний з bash 3.2. Запуск: pull-backups.sh [config]
# Локальні файли не видаляються, якщо копіювання не вдалося або нічна копія на сервері застаріла.
# Вихід: 0 — усе свіже, 1 — не вдалося забрати, 2 — забрано, але копія на сервері застаріла чи з помилками.
set -euo pipefail
umask 077

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
# Тексти сповіщень складаються тут: лише сталі фрази й числа (без лапок із віддалених даних).
ALERTED=0
alert() {
  ALERTED=1
  log "УВАГА: $1" >&2
  if command -v osascript >/dev/null; then
    osascript -e "display notification \"$1\" with title \"VPS backup\"" >/dev/null 2>&1 || true
  fi
}

# Будь-який неочікуваний вихід (mkdir, mktemp, cp ...) теж дає сповіщення, але лише одне.
# Прапорець FINISHED, а не $?: bash 3.2 може віддати в trap код 0 після помилки set -u.
FINISHED=0 LOCKED="" stage=""
on_exit() {
  local code=$?
  set +e
  if [ -n "$stage" ]; then rm -rf -- "$stage"; fi
  if [ -n "$LOCKED" ]; then rm -rf -- "$LOCKED"; fi
  if [ "$FINISHED" = 0 ]; then
    if [ "$ALERTED" = 0 ]; then alert "Копіювання з VPS перервалось помилкою, див. лог pull-backups"; fi
    if [ "$code" = 0 ]; then code=1; fi
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 143' TERM INT

CONFIG=${1:-$HOME/.config/vps-backups.env}
# shellcheck source=/dev/null
if [ -f "$CONFIG" ]; then . "$CONFIG"; fi
REMOTE=${REMOTE:-nail-booking}
REMOTE_DIR=${REMOTE_DIR:-/opt/backups}
DEST=${DEST:-$HOME/Backups/vps}
KEEP_DAYS=${KEEP_DAYS:-60}
MAX_AGE_H=${MAX_AGE_H:-30}

mkdir -p "$DEST/files"
chmod 700 "$DEST" "$DEST/files"
if ! mkdir "$DEST/.lock" 2>/dev/null; then
  if kill -0 "$(cat "$DEST/.lock/pid" 2>/dev/null)" 2>/dev/null; then log "попередній запуск ще триває"; FINISHED=1; exit 0; fi
  rm -rf -- "$DEST/.lock"
  mkdir "$DEST/.lock"
fi
LOCKED="$DEST/.lock"
echo $$ >"$DEST/.lock/pid"
rm -rf -- "$DEST"/.stage.*
stage=$(mktemp -d "$DEST/.stage.XXXXXX")
mkdir "$stage/data"

pull_failed() {
  local last
  last=$(cat "$DEST/last-success" 2>/dev/null || echo "ніколи")
  alert "Не вдалося забрати копії з VPS. Остання вдала: $last"
  exit 1
}
ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "$REMOTE" "tar -C '$REMOTE_DIR' -cf - ." >"$stage/all.tar" </dev/null || pull_failed
tar -xf "$stage/all.tar" -C "$stage/data" || pull_failed
rm -f "$stage/all.tar"
[ -n "$(find "$stage/data" -type f | head -n 1)" ] || pull_failed

# Лише звичайні файли. Порожній файл із сервера не замінює непорожній локальний.
(cd "$stage/data" && find . -type f -print0) >"$stage/list"
while IFS= read -r -d '' file; do
  src="$stage/data/$file" dst="$DEST/files/$file"
  if [ ! -s "$src" ] && [ -s "$dst" ]; then log "пропущено порожній файл: ${file#./}"; continue; fi
  mkdir -p "$(dirname "$dst")"
  cp -p "$src" "$dst.part"
  chmod 600 "$dst.part"
  mv -f "$dst.part" "$dst"
done <"$stage/list"
date -u +%Y-%m-%dT%H:%MZ >"$DEST/last-success"

# Свіжість нічної копії за backup.log ("<iso> done fail=N"; час сервера — UTC).
epoch() { date -u -j -f '%Y-%m-%dT%H:%M:%S' "${1:0:19}" +%s 2>/dev/null || date -u -d "$1" +%s 2>/dev/null; }
line=$(grep ' done fail=' "$stage/data/backup.log" 2>/dev/null | tail -n 1 || true)
problem=""
if [ -z "$line" ] || ! when=$(epoch "${line%% *}"); then
  problem="На VPS немає запису про завершену копію"
else
  failed=${line##* done fail=}
  age=$((($(date -u +%s) - when) / 3600))
  if [ "${failed%% *}" != 0 ]; then
    problem="Остання копія на VPS завершилась з помилками"
  elif [ "$age" -ge "$MAX_AGE_H" ]; then
    problem="Копія на VPS застаріла: ${age} год"
  fi
fi
if [ -n "$problem" ]; then
  alert "$problem"
  FINISHED=1
  exit 2
fi

# Ретенція: лише файли, яких на сервері вже немає, старші за KEEP_DAYS.
(cd "$DEST/files" && find . -type f -mtime +"$KEEP_DAYS" -print0) >"$stage/old"
removed=0
while IFS= read -r -d '' file; do
  if [ ! -e "$stage/data/$file" ]; then
    rm -f -- "$DEST/files/$file"
    removed=$((removed + 1))
  fi
done <"$stage/old"
log "готово: файлів локально $(find "$DEST/files" -type f | wc -l | tr -d ' '), видалено старих $removed"
FINISHED=1
