#!/usr/bin/env bash
# BT-20: deploy/monitor/monitor.sh. HTTP-цілі — справжній curl по локальному серверу; Telegram і docker — заглушки.
set -euo pipefail
cd "$(dirname "$0")/../.."
t=$(mktemp -d)
server=""
trap 'if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; fi; rm -rf "$t"' EXIT
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

export REAL_CURL T="$t"
REAL_CURL=$(command -v curl)
mkdir -p "$t/bin"
cat >"$t/bin/curl" <<'S'
#!/bin/sh
if [ "$1" = -K ]; then
  echo "$*" >>"$T/argv"
  cat >>"$T/stdin"
  [ ! -e "$T/telegram-broken" ] || exit 22
  for a in "$@"; do case "$a" in text=*) echo "${a#text=}" >>"$T/sent" ;; esac; done
  exit 0
fi
exec "$REAL_CURL" "$@"
S
cat >"$t/bin/docker" <<'S'
#!/bin/sh
cat "$T/container" 2>/dev/null || exit 1
S
chmod +x "$t/bin/curl" "$t/bin/docker"
export PATH="$t/bin:$PATH"

node -e 'const fs=require("fs");const s=require("http").createServer((q,r)=>{r.writeHead(fs.existsSync(process.argv[1]+"/down")?503:200).end()});s.listen(0,"127.0.0.1",()=>fs.writeFileSync(process.argv[1]+"/port",String(s.address().port)))' "$t" &
server=$!
for _ in $(seq 50); do [ -s "$t/port" ] && break; sleep 0.1; done
url="http://127.0.0.1:$(cat "$t/port")/api/health"

stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
echo healthy >"$t/container"
echo "$(stamp) done fail=0" >"$t/backup.log"
cat >"$t/env" <<S
TELEGRAM_BOT_TOKEN=123:secret-token
TELEGRAM_CHAT_ID=42
TARGETS="
# коментар
central $url
bot docker:bot-1
"
DISK_MIN_FREE_MB=1
BACKUP_LOG=$t/backup.log
STATE_DIR=$t/state
S
chmod 600 "$t/env"
run() { bash deploy/monitor/monitor.sh "$t/env" >>"$t/log" 2>&1; }
sent() { if [ -f "$t/sent" ]; then wc -l <"$t/sent" | tr -d ' '; else echo 0; fi; }
last() { tail -n 1 "$t/sent"; }

run; run
[ "$(sent)" = 0 ] || fail "алерт при здоровому стані"
pass "здоровий стан — без повідомлень"

touch "$t/down"; run
[ "$(sent)" = 0 ] || fail "алерт з першої невдачі"
run; run; run
[ "$(sent)" = 1 ] && last | grep -q 'DOWN .* central: HTTP 503' || fail "очікувався один DOWN"
rm "$t/down"; run; run
[ "$(sent)" = 2 ] && last | grep -q 'RECOVERED .* central' || fail "очікувався один RECOVERED"
pass "HTTP: один DOWN після двох невдач, один RECOVERED"

echo unhealthy >"$t/container"; run; run
last | grep -q 'DOWN .* bot: контейнер unhealthy' || fail "docker unhealthy"
echo healthy >"$t/container"; run
last | grep -q 'RECOVERED .* bot' || fail "docker recovered"
pass "docker-ціль"

n=$(sent)
echo "$(stamp) done fail=2" >>"$t/backup.log"; run; run
[ "$(sent)" = $((n + 1)) ] && last | grep -q 'fail=2' || fail "копія з помилкою"
echo "$(stamp) done fail=0" >>"$t/backup.log"; run
echo "2026-01-01T03:30:00+00:00 done fail=0" >"$t/backup.log"; run
last | grep -q 'DOWN .* backup: остання копія .* год тому' || fail "стара копія"
rm "$t/backup.log"; run
echo "$(stamp) done fail=0" >"$t/backup.log"; run
last | grep -q 'RECOVERED .* backup' || fail "копія відновилась"
pass "копії: помилка, давність, відновлення"

# Регресія: порожній чи пошкоджений файл стану (повний диск) не глушить перевірку.
for junk in "" "garbage" "up abc" "down" "up 08"; do
  n=$(sent)
  printf '%s' "$junk" >"$t/state/central.state"
  touch "$t/down"; run; run
  if [ "$junk" != down ]; then [ "$(sent)" = $((n + 1)) ] && last | grep -q 'DOWN .* central' || fail "стан '$junk' заглушив перевірку"; fi
  rm "$t/down"; run
  last | grep -q 'RECOVERED .* central' || fail "стан '$junk': немає RECOVERED"
done
pass "пошкоджений стан не глушить перевірку"
# Невдалий запис не псує попередній стан.
mkdir "$t/state/central.state.tmp"
before=$(cat "$t/state/central.state"); touch "$t/down"; run || true
[ "$(cat "$t/state/central.state")" = "$before" ] || fail "стан перезаписаний при збої запису"
rmdir "$t/state/central.state.tmp"; rm "$t/down"; run
pass "збій запису зберігає попередній стан"

echo 'DISK_MIN_FREE_MB=999999999' >>"$t/env"
touch "$t/telegram-broken"; n=$(sent); run
[ "$(sent)" = "$n" ] && grep -q '^up' "$t/state/disk__.state" || fail "стан змінився без відправки"
rm "$t/telegram-broken"; run; run
[ "$(sent)" = $((n + 1)) ] && last | grep -q 'disk:/: вільно' || fail "повтор після збою Telegram / диск"
pass "диск і повтор після збою Telegram"

! grep -q secret-token "$t/argv" "$t/log" || fail "token в argv або лозі"
grep -q 'bot123:secret-token/sendMessage' "$t/stdin" || fail "token не переданий через stdin"
chmod 644 "$t/env"
! run || fail "прийнято конфіг, читабельний іншими"
pass "token лише через stdin; конфіг 0644 відхиляється"
echo "УСІ ПЕРЕВІРКИ ПРОЙДЕНІ"
