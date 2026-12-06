#!/usr/bin/env bash
# Локальна перевірка deploy/provision.sh (C-T05, ізоляція, rollback). Потрібні Docker і npm ci.
# Запуск з кореня central-platform: tests/provisioning/run.sh
set -euo pipefail
work=$(mktemp -d)
registry=cp08-test-registry
caddy=cp08-test-caddy
A=i-aaaaaaaa0000
B=i-bbbbbbbb0000
export CADDY_CONTAINER=$caddy SITES_DIR="$work/sites" CURL_OPTS="-k --connect-to ::127.0.0.1:18443"

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
must_fail() { if "$@" >/dev/null 2>&1; then fail "мало впасти: $*"; fi; }

cleanup() {
  for project in $A $B; do
    docker network disconnect -f "${project}_edge" $caddy >/dev/null 2>&1 || true
    docker compose -p "$project" down -v --remove-orphans >/dev/null 2>&1 || true
  done
  docker rm -f -v $caddy $registry >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

mkdir -p "$SITES_DIR"
printf '{\n\tlocal_certs\n}\nimport /etc/caddy/sites/*.caddy\n' >"$work/Caddyfile"
docker run -d --name $registry -p 127.0.0.1:5055:5000 registry:2 >/dev/null
docker run -d --name $caddy -p 127.0.0.1:18443:443 -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$SITES_DIR:/etc/caddy/sites:ro" caddy:2 >/dev/null
docker build -q -t localhost:5055/demo tests/provisioning >/dev/null
for _ in 1 2 3 4 5; do docker push -q localhost:5055/demo >/dev/null 2>&1 && break; perl -e 'select(undef,undef,undef,1)'; done
image=$(docker inspect -f '{{index .RepoDigests 0}}' localhost:5055/demo)

npx tsx tests/provisioning/make-bundle.ts aaaaaaaa-0000-0000-0000-000000000000 a.cp8.test "$image" "$work/a"
npx tsx tests/provisioning/make-bundle.ts bbbbbbbb-0000-0000-0000-000000000000 b.cp8.test "$image" "$work/b"

echo "### A: повний прогін"
TELEGRAM_BOT_TOKEN=test-a "$work/a/provision.sh" all
[ "$(curl -ksf $CURL_OPTS https://a.cp8.test/api/health)" = 'demo a.cp8.test $HOME' ] || fail "відповідь A"
pass "A доступний по HTTPS, конфігурація без підстановки"

echo "### B: збої посередині"
"$work/b/provision.sh" preflight
must_fail "$work/b/provision.sh" secrets
must_fail "$work/b/provision.sh" database
pass "без обов'язкового secret крок падає, наступний не стартує"
before=$(grep '^DB_PASSWORD' "$work/b/secrets.env")
TELEGRAM_BOT_TOKEN=test-b "$work/b/provision.sh" secrets
[ "$(grep '^DB_PASSWORD' "$work/b/secrets.env")" = "$before" ] || fail "пароль БД перегенерований"
"$work/b/provision.sh" database
"$work/b/provision.sh" runtime
cp "$work/b/site.caddy" "$work/site.good"
echo 'broken {' >"$work/b/site.caddy"
must_fail "$work/b/provision.sh" tls
[ ! -e "$SITES_DIR/$B.caddy" ] || fail "зламаний фрагмент лишився"
curl -ksf $CURL_OPTS -o /dev/null https://a.cp8.test/api/health || fail "збій B зачепив A"
pass "зламаний маршрут відхилено, A працює"
cp "$work/site.good" "$work/b/site.caddy"
for step in tls smoke; do "$work/b/provision.sh" $step; done

echo "### повтор"
containers=$(docker ps -aq | wc -l); volumes=$(docker volume ls -q | wc -l); sum=$(cksum <"$work/b/secrets.env")
"$work/b/provision.sh" all
[ "$(docker ps -aq | wc -l)" = "$containers" ] && [ "$(docker volume ls -q | wc -l)" = "$volumes" ] || fail "дублікати ресурсів"
[ "$(cksum <"$work/b/secrets.env")" = "$sum" ] || fail "secrets змінилися"
pass "повторний прогін без дублів і з тими самими secrets"

echo "### ізоляція та захист"
reach() { docker exec "$A-app-1" node -e "const s=require('net').connect($2,'$1');s.setTimeout(3000,()=>process.exit(1));s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1))"; }
reach app-db 5432 || fail "A не бачить власну БД"
ip() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$1" | awk '{print $1}'; }
must_fail reach "$(ip "$B-app-db-1")" 5432
must_fail reach "$(ip "$B-app-1")" 3000
must_fail reach "$B-app" 3000
pass "A не дістається БД і застосунку B"
[ -z "$(docker port "$A-app-1")$(docker port "$A-app-db-1")" ] || fail "є відкриті порти"
[ "$(docker inspect -f '{{.HostConfig.Memory}}' "$A-app-1")" = $((512 * 1024 * 1024)) ] || fail "ліміт RAM"
[ "$(ls -l "$work/a/secrets.env" | cut -c1-10)" = "-rw-------" ] || fail "права secrets.env"
pass "портів назовні немає, ліміт RAM діє, secrets.env 0600"

echo "### rollback"
"$work/b/provision.sh" rollback
must_fail curl -ksf $CURL_OPTS --max-time 5 https://b.cp8.test/api/health
curl -ksf $CURL_OPTS -o /dev/null https://a.cp8.test/api/health || fail "rollback B зачепив A"
docker volume inspect "${B}_app-data" >/dev/null || fail "volume видалений"
"$work/b/provision.sh" all >/dev/null
pass "rollback прибирає B, зберігає дані; повторне розгортання працює на тій самій БД"
echo "УСІ ПЕРЕВІРКИ ПРОЙДЕНІ"
