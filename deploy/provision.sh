#!/usr/bin/env bash
# Ручне розгортання одного instance. Запускати з каталогу bundle:
#   ./provision.sh preflight|secrets|database|migrations|runtime|tls|smoke|all|rollback
# Кожен крок можна безпечно повторити. Значення секретів не виводяться.
set -euo pipefail
cd "$(dirname "$0")"
. ./bundle.env

CADDY_CONTAINER="${CADDY_CONTAINER:-nail-booking-caddy-1}"
CADDY_CONFIG="${CADDY_CONFIG:-/etc/caddy/Caddyfile}"
# Каталог на сервері, змонтований у Caddy; головний Caddyfile має його імпортувати.
SITES_DIR="${SITES_DIR:-/opt/caddy-sites}"
SITE_FILE="${SITES_DIR:?}/${PROJECT:?}.caddy"
SECRETS=secrets.env

say() { printf '== %s\n' "$*"; }
die() { printf 'ПОМИЛКА: %s\n' "$*" >&2; exit 1; }

compose() {
  if [ -f "$SECRETS" ]; then docker compose --env-file "$SECRETS" "$@"; else docker compose --env-file /dev/null "$@"; fi
}
has_secret() { [ -f "$SECRETS" ] && grep -q "^$1=" "$SECRETS"; }
caddy_reload() {
  docker exec "$CADDY_CONTAINER" caddy validate --config "$CADDY_CONFIG" >/dev/null 2>&1 &&
    docker exec "$CADDY_CONTAINER" caddy reload --config "$CADDY_CONFIG" >/dev/null 2>&1
}
remove_site() { rm -f -- "${SITES_DIR:?}/${PROJECT:?}.caddy"; }

preflight() {
  say preflight
  docker compose version >/dev/null || die "немає docker compose"
  [ "$(docker inspect -f '{{.State.Running}}' "$CADDY_CONTAINER" 2>/dev/null)" = true ] || die "Caddy ($CADDY_CONTAINER) не запущений"
  [ -d "$SITES_DIR" ] || die "немає каталогу $SITES_DIR"
  if grep -q 'sha256:0\{64\}' compose.yaml; then die "у manifest заглушка замість digest образу"; fi
  free_mb=$(df -Pk . | awk 'NR==2 {print int($4/1024)}')
  [ "$free_mb" -ge "$DISK_MB" ] || die "вільно ${free_mb} MB, потрібно ${DISK_MB} MB"
  compose config -q
  compose pull -q
}

# Наявні значення ніколи не перегенеровуються: інакше пароль розійдеться з БД.
secrets() {
  say secrets
  umask 077
  touch "$SECRETS"
  chmod 600 "$SECRETS"
  for name in $GENERATED; do
    if has_secret "$name"; then continue; fi
    value=$(openssl rand -hex 32)
    printf "%s='%s'\n" "$name" "$value" >>"$SECRETS"
  done
  for name in $MANUAL_REQUIRED $MANUAL_OPTIONAL; do
    if has_secret "$name"; then continue; fi
    case " $MANUAL_OPTIONAL " in *" $name "*) required=0 ;; *) required=1 ;; esac
    value="${!name-}"
    if [ -z "$value" ] && [ -t 0 ]; then
      hint=""
      if [ "$required" = 0 ]; then hint=" (можна пропустити)"; fi
      read -rsp "$name$hint: " value
      echo
    fi
    if [ -z "$value" ]; then
      [ "$required" = 0 ] || die "не задано $name"
      continue
    fi
    case "$value" in *"'"* | *'\'*) die "$name: апостроф і зворотна коса не підтримуються" ;; esac
    printf "%s='%s'\n" "$name" "$value" >>"$SECRETS"
  done
}

check_secrets() {
  for name in $GENERATED $MANUAL_REQUIRED; do has_secret "$name" || die "спершу крок secrets (немає $name)"; done
}

database() {
  say database
  check_secrets
  if [ -n "$DB_SERVICES" ]; then compose up -d --wait --wait-timeout 180 $DB_SERVICES; fi
}

migrations() {
  say migrations
  check_secrets
  for component in $MIGRATE; do compose run --rm -T "$component" npx --no-install prisma migrate deploy; done
}

runtime() {
  say runtime
  check_secrets
  compose up -d --wait --wait-timeout 180 $COMPONENTS
}

tls() {
  say tls
  if ! docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$CADDY_CONTAINER" | grep -qw "${PROJECT}_edge"; then
    docker network connect "${PROJECT}_edge" "$CADDY_CONTAINER"
  fi
  cp site.caddy "$SITE_FILE"
  chmod 644 "$SITE_FILE"
  if ! caddy_reload; then
    # Невалідний фрагмент не повинен лишатись: він зламає наступний reload усім.
    remove_site
    die "Caddy відхилив конфігурацію, фрагмент прибрано"
  fi
}

smoke() {
  say smoke
  for url in $SMOKE_URLS; do
    # CURL_OPTS лише для локального тесту з власним CA.
    curl -fsS -o /dev/null --max-time 10 --retry 12 --retry-delay 5 --retry-all-errors ${CURL_OPTS-} "$url" || die "не відповідає $url"
    echo "ok $url"
  done
}

# Прибирає маршрут і контейнери. Volumes і secrets.env лишаються.
rollback() {
  say rollback
  if [ -f "$SITE_FILE" ]; then
    remove_site
    caddy_reload || die "не вдалося перезавантажити Caddy"
  fi
  docker network disconnect "${PROJECT}_edge" "$CADDY_CONTAINER" >/dev/null 2>&1 || true
  compose down
  echo "Дані збережено у volumes. Видалення: лише вручну (docker volume ls | grep $PROJECT)."
}

case "${1-}" in
  preflight | secrets | database | migrations | runtime | tls | smoke | rollback) "$1" ;;
  all) preflight; secrets; database; migrations; runtime; tls; smoke ;;
  *) die "використання: $0 preflight|secrets|database|migrations|runtime|tls|smoke|all|rollback" ;;
esac
