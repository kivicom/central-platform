#!/usr/bin/env bash
# deploy/offsite-mac/pull-backups.sh: замість ssh — заглушка, яка пакує локальний "сервер".
set -euo pipefail
cd "$(dirname "$0")/../.."
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
export T="$t"
mkdir -p "$t/bin" "$t/vps/daily"
cat >"$t/bin/ssh" <<'S'
#!/bin/sh
if [ -e "$T/offline" ]; then exit 255; fi
if [ -e "$T/truncated" ]; then tar -C "$T/vps" -cf - . | head -c 700; exit 255; fi
tar -C "$T/vps" -cf - .
S
printf '#!/bin/sh\necho "$2" >>"$T/notified"\n' >"$t/bin/osascript"
chmod +x "$t/bin/ssh" "$t/bin/osascript"
export PATH="$t/bin:$PATH"
printf 'DEST="%s"\nKEEP_DAYS=60\n' "$t/local" >"$t/env"
run() { bash deploy/offsite-mac/pull-backups.sh "$t/env" >>"$t/log" 2>&1; }
code() { local c=0; run || c=$?; echo "$c"; }
mode() { ls -ld "$1" | cut -c1-10; }
log_fresh() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) done fail=0" >"$t/vps/backup.log"; }

log_fresh
echo dump1 >"$t/vps/daily/db 1.dump"
[ "$(code)" = 0 ] || { cat "$t/log"; fail "перший запуск"; }
f="$t/local/files/daily"
[ "$(cat "$f/db 1.dump")" = dump1 ] || fail "файл не скопійований"
[ "$(mode "$t/local")" = drwx------ ] && [ "$(mode "$f/db 1.dump")" = -rw------- ] || fail "права"
pass "копія з правами 700/600"

echo old >"$f/gone.dump"; touch -t 202601010000 "$f/gone.dump"
echo recent >"$f/recent-gone.dump"
for flag in offline truncated; do
  touch "$t/$flag"; rm "$t/vps/daily/db 1.dump"
  [ "$(code)" = 1 ] || fail "$flag: очікувався код 1"
  [ -f "$f/db 1.dump" ] && [ -f "$f/gone.dump" ] || fail "$flag: видалені локальні копії"
  rm "$t/$flag"; echo dump1 >"$t/vps/daily/db 1.dump"
done
grep -q 'Не вдалося забрати' "$t/notified" || fail "немає сповіщення"
[ -z "$(find "$t/local" -name '.stage.*' -o -name .lock)" ] || fail "лишились тимчасові файли"
pass "обрив або недоступність: локальні копії цілі, є сповіщення"

: >"$t/vps/daily/db 1.dump"
echo "2026-01-01T03:30:00Z done fail=0" >"$t/vps/backup.log"
[ "$(code)" = 2 ] || fail "стара копія: очікувався код 2"
[ -f "$f/gone.dump" ] || fail "ретенція при застарілій копії"
[ "$(cat "$f/db 1.dump")" = dump1 ] || fail "порожній файл замінив копію"
grep -q 'застаріла' "$t/notified" || fail "немає сповіщення про давність"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) done fail=1" >>"$t/vps/backup.log"
[ "$(code)" = 2 ] || fail "fail=1"
pass "застаріла чи невдала копія: сповіщення без ретенції"

log_fresh
[ "$(code)" = 0 ] || fail "свіжий запуск"
[ ! -e "$f/gone.dump" ] && [ -f "$f/recent-gone.dump" ] && [ -f "$f/db 1.dump" ] || fail "ретенція"
pass "ретенція прибирає лише старе, чого немає на сервері"
# Регресія: будь-який неочікуваний збій дає рівно одне сповіщення.
notes() { if [ -f "$t/notified" ]; then wc -l <"$t/notified" | tr -d ' '; else echo 0; fi; }
once() { # <опис> <очікуваний код: 0 = будь-який ненульовий>
  local before c
  before=$(notes); c=$(code)
  [ "$c" != 0 ] && { [ "$2" = 0 ] || [ "$c" = "$2" ]; } || fail "$1: код $c"
  [ "$(notes)" = $((before + 1)) ] || fail "$1: сповіщень $(($(notes) - before))"
}
for tool in mktemp mkdir cp chmod mv; do
  printf '#!/bin/sh\nexit 1\n' >"$t/bin/$tool"; chmod +x "$t/bin/$tool" 2>/dev/null || /bin/chmod +x "$t/bin/$tool"
  once "збій $tool" 0
  /bin/rm "$t/bin/$tool"
  [ ! -e "$t/local/.lock" ] || fail "$tool: лишився lock"
done
touch "$t/offline"; once "ssh" 1; rm "$t/offline"
echo "2026-01-01T03:30:00Z done fail=0" >"$t/vps/backup.log"; once "стара копія" 2
log_fresh; before=$(notes); [ "$(code)" = 0 ] && [ "$(notes)" = "$before" ] || fail "сповіщення після успіху"
pass "неочікуваний збій: рівно одне сповіщення"
echo "УСІ ПЕРЕВІРКИ ПРОЙДЕНІ"
