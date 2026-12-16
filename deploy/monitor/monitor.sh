#!/usr/bin/env bash
# BT-20: перевірка health, диска й нічних копій. Запускається на VPS з cron від root: monitor.sh [monitor.env]
# Повідомлення в Telegram лише при зміні стану (впало / відновилось). Token не потрапляє в argv і логи.
set -uo pipefail
umask 077

die() { echo "monitor: $*" >&2; exit 1; }
CONFIG=${1:-/etc/central-monitor/monitor.env}
[ -r "$CONFIG" ] || die "немає конфігурації $CONFIG"
[ "$(ls -ldL "$CONFIG" | cut -c5-10)" = "------" ] || die "$CONFIG доступний не лише власнику: chmod 600"
# shellcheck source=/dev/null
. "$CONFIG"
[[ "${TELEGRAM_BOT_TOKEN-}" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || die "TELEGRAM_BOT_TOKEN не заданий або має неочікуваний формат"
[ -n "${TELEGRAM_CHAT_ID-}" ] || die "не заданий TELEGRAM_CHAT_ID"
[ -n "${TARGETS-}" ] || die "не заданий TARGETS"
STATE_DIR=${STATE_DIR:-/var/lib/central-monitor}
FAILS_BEFORE_ALERT=${FAILS_BEFORE_ALERT:-2}
DISK_PATHS=${DISK_PATHS:-/}
DISK_MIN_FREE_MB=${DISK_MIN_FREE_MB:-3000}
BACKUP_LOG=${BACKUP_LOG-/opt/backups/backup.log}
BACKUP_MAX_AGE_H=${BACKUP_MAX_AGE_H:-26}
HOST_LABEL=${HOST_LABEL:-$(hostname)}
mkdir -p "$STATE_DIR" || die "немає STATE_DIR"
if command -v flock >/dev/null; then
  exec 9>"$STATE_DIR/lock"
  flock -n 9 || exit 0
fi

# URL з token іде в curl через stdin (-K -), щоб його не було в списку процесів; вивід curl відкидається.
send() {
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" |
    curl -K - -fsS --max-time 15 --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "text=$1" >/dev/null 2>&1
}

# report <назва> <0 = добре> <подробиці> <скільки невдач поспіль до алерту>
# Стан "down" записується лише після вдалої відправки: інакше алерт повториться наступним запуском.
report() {
  local name=$1 code=$2 detail=$3 threshold=$4 file state=up fails=0 now
  file="$STATE_DIR/$(printf '%s' "$name" | tr -c 'A-Za-z0-9_.-' '_').state"
  if [ -f "$file" ]; then read -r state fails <"$file" || true; fi
  # Порожній чи пошкоджений файл стану не повинен заглушити перевірку: усе, крім "down", означає "up".
  [ "$state" = down ] || state=up
  [[ "$fails" =~ ^[0-9]{1,9}$ ]] || fails=0
  now=$(date -u +%Y-%m-%dT%H:%MZ)
  if [ "$code" = 0 ]; then
    if [ "$state" = down ]; then
      if send "RECOVERED [$HOST_LABEL] $name, $now"; then state=up; echo "$now RECOVERED $name"; else echo "$now алерт не відправлено: $name" >&2; fi
    fi
    fails=0
  else
    fails=$((10#$fails + 1))
    if [ "$state" = up ] && [ "$fails" -ge "$threshold" ]; then
      if send "DOWN [$HOST_LABEL] $name: $detail, $now"; then state=down; echo "$now DOWN $name: $detail"; else echo "$now алерт не відправлено: $name" >&2; fi
    fi
  fi
  # Через тимчасовий файл: на повному диску запис не обрізає попередній стан.
  if ! { echo "$state $fails" >"$file.tmp" && mv -f "$file.tmp" "$file"; }; then echo "$now не вдалося зберегти стан: $name" >&2; fi
}

check_target() {
  local name=$1 target=$2 result
  case "$target" in
    docker:*)
      # Для компонентів без публічного URL: healthcheck контейнера (сам ходить на /health, а той — у БД).
      result=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${target#docker:}" 2>/dev/null) || result=missing
      case "$result" in healthy | running) report "$name" 0 "" "$FAILS_BEFORE_ALERT" ;; *) report "$name" 1 "контейнер $result" "$FAILS_BEFORE_ALERT" ;; esac
      ;;
    http://* | https://*)
      result=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "$target" 2>/dev/null) || result=${result:-000}
      case "$result" in 2??) report "$name" 0 "" "$FAILS_BEFORE_ALERT" ;; *) report "$name" 1 "HTTP $result" "$FAILS_BEFORE_ALERT" ;; esac
      ;;
    *) echo "monitor: невідома ціль $name" >&2 ;;
  esac
}

check_disk() {
  local path free
  for path in $DISK_PATHS; do
    free=$(df -Pk "$path" 2>/dev/null | awk 'NR==2 {print int($4/1024)}')
    if [ -n "$free" ] && [ "$free" -ge "$DISK_MIN_FREE_MB" ]; then
      report "disk:$path" 0 "" 1
    else
      report "disk:$path" 1 "вільно ${free:-?} MB (поріг $DISK_MIN_FREE_MB)" 1
    fi
  done
}

# GNU date на VPS; BSD-гілка (час вважається UTC) потрібна лише для тесту на macOS.
epoch() { date -u -d "$1" +%s 2>/dev/null || date -u -j -f '%Y-%m-%dT%H:%M:%S' "${1:0:19}" +%s 2>/dev/null; }

check_backup() {
  [ -n "$BACKUP_LOG" ] || return 0
  local line when failed age
  line=$(grep ' done fail=' "$BACKUP_LOG" 2>/dev/null | tail -n 1)
  [ -n "$line" ] || { report backup 1 "у журналі немає жодного завершеного запуску" 1; return; }
  when=$(epoch "${line%% *}") || { report backup 1 "не вдалося прочитати час у журналі" 1; return; }
  failed=${line##* done fail=}
  failed=${failed%% *}
  age=$((($(date -u +%s) - when) / 3600))
  if [ "$failed" != 0 ]; then
    report backup 1 "остання копія з помилками (fail=$failed)" 1
  elif [ "$age" -ge "$BACKUP_MAX_AGE_H" ]; then
    report backup 1 "остання копія ${age} год тому" 1
  else
    report backup 0 "" 1
  fi
}

while read -r name target _; do
  case "$name" in '' | '#'*) continue ;; esac
  check_target "$name" "$target" </dev/null
done <<<"$TARGETS"
check_disk
check_backup
