#!/usr/bin/env bash
# BT-23: deploy/new-instance.sh на справжньому Docker з демо-образом. Потрібні Docker і npm ci.
# Запуск з кореня central-platform: tests/provisioning/new-instance.sh
set -euo pipefail
work=$(mktemp -d)
registry=bt23-test-registry
caddy=bt23-test-caddy
P=i-cccccccc0000
export CADDY_CONTAINER=$caddy SITES_DIR="$work/sites" CURL_OPTS="-k --connect-to ::127.0.0.1:18444"
export INSTANCES_DIR="$work/instances" ARCHIVE_DIR="$work/removed"

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
must_fail() { if "$@" >/dev/null 2>&1; then fail "мало впасти: $*"; fi; }
volumes() { docker volume ls -q --filter "label=com.docker.compose.project=$P" | wc -l | tr -d ' '; }
containers() { docker ps -aq --filter "label=com.docker.compose.project=$P" | wc -l | tr -d ' '; }
cleanup() {
  docker network disconnect -f "${P}_edge" $caddy >/dev/null 2>&1 || true
  docker compose -p $P down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -f -v $caddy $registry >/dev/null 2>&1 || true
}
trap 'cleanup; rm -rf "$work"' EXIT
cleanup

mkdir -p "$SITES_DIR"
printf '{\n\tlocal_certs\n}\nimport /etc/caddy/sites/*.caddy\n' >"$work/Caddyfile"
docker run -d --name $registry -p 127.0.0.1:5056:5000 registry:2 >/dev/null
docker run -d --name $caddy -p 127.0.0.1:18444:443 -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$SITES_DIR:/etc/caddy/sites:ro" caddy:2 >/dev/null
docker build -q -t localhost:5056/demo tests/provisioning >/dev/null
for _ in 1 2 3 4 5; do docker push -q localhost:5056/demo >/dev/null 2>&1 && break; sleep 1; done
image=$(docker inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' localhost:5056/demo | grep '^localhost:5056/')
ALLOWED=localhost:5056/ npx tsx tests/provisioning/make-bundle.ts cccccccc-0000-0000-0000-000000000000 c.bt23.test "$image" "$work/bundle"
tar -cf "$work/bundle.tar" -C "$work/bundle" $(ls "$work/bundle")

n() { bash deploy/new-instance.sh "$@"; }
n create "$work/bundle.tar" --dry-run >/dev/null
[ ! -e "$INSTANCES_DIR" ] && [ "$(containers)" = 0 ] || fail "dry-run щось змінив"
must_fail env SERVER_IP=192.0.2.1 bash deploy/new-instance.sh create "$work/bundle.tar"
[ ! -e "$INSTANCES_DIR" ] || fail "без DNS створено каталог"
pass "dry-run і перевірка DNS нічого не створюють"

TELEGRAM_BOT_TOKEN=test-c n create "$work/bundle.tar" --skip-dns >"$work/create.log" 2>&1 || { cat "$work/create.log"; fail create; }
grep -q "## Instance $P" "$work/create.log" || fail "немає шаблону для VPS_LAYOUT"
! grep -q "$(sed -n "s/^DB_PASSWORD[A-Z_]*='\(.*\)'/\1/p" "$INSTANCES_DIR/$P/secrets.env" | head -n 1)" "$work/create.log" || fail "секрет у виводі"
curl -ksf $CURL_OPTS -o /dev/null https://c.bt23.test/api/health || fail health
must_fail n create "$work/bundle.tar" --skip-dns
pass "create: health ok, повторний create не перезаписує"

must_fail n remove $P
CONFIRM_REMOVE=$P n remove $P >/dev/null
[ "$(containers)" = 0 ] && [ "$(volumes)" != 0 ] && [ -f "$INSTANCES_DIR/$P/secrets.env" ] && [ ! -e "$SITES_DIR/$P.caddy" ] || fail "звичайне зняття"
pass "remove без прапорця: дані лишаються, потрібне підтвердження"
n resume $P >/dev/null 2>&1 || fail resume
pass "resume піднімає на тих самих даних"

mkdir "$INSTANCES_DIR/$P/backups" && echo x >"$INSTANCES_DIR/$P/backups/copy"
CONFIRM_REMOVE=$P n remove $P --delete-data >/dev/null 2>&1 || fail "delete-data"
[ "$(containers)" = 0 ] && [ "$(volumes)" = 0 ] && [ ! -e "$INSTANCES_DIR/$P" ] && [ ! -e "$SITES_DIR/$P.caddy" ] || fail "лишки"
[ -z "$(docker network ls -q --filter "label=com.docker.compose.project=$P")" ] || fail "лишилась мережа"
[ -f "$ARCHIVE_DIR"/$P-*/copy ] || fail "копії не збережені"
pass "remove --delete-data без лишків, копії перенесено"
echo "УСІ ПЕРЕВІРКИ ПРОЙДЕНІ"
