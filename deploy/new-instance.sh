#!/usr/bin/env bash
# BT-23: новий instance однією командою на сервері (обгортка над provision.sh із bundle) і його зняття.
#   new-instance.sh create <bundle.tar> [--skip-dns] [--dry-run]
#   new-instance.sh resume <проєкт>                      # повторити кроки після збою
#   new-instance.sh remove <проєкт> [--delete-data] [--dry-run]
# Без --delete-data дані (volumes, secrets.env, каталог) лишаються.
set -euo pipefail
umask 077

INSTANCES_DIR=${INSTANCES_DIR:-/opt/instances}
ARCHIVE_DIR=${ARCHIVE_DIR:-/opt/instances-removed}
STEPS="preflight secrets database migrations runtime tls smoke"

say() { printf '== %s\n' "$*"; }
die() { printf 'ПОМИЛКА: %s\n' "$*" >&2; exit 1; }
usage() { die "використання: $0 create <bundle.tar> [--skip-dns] [--dry-run] | resume <проєкт> | remove <проєкт> [--delete-data] [--dry-run]"; }

# bundle.env читається без виконання.
meta() { sed -n "s/^$2=//p" "$1/bundle.env" | head -n 1 | tr -d '"'; }
valid_name() { [[ "$1" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "неприпустима назва проєкту: $1"; }
hosts_of() { local url; for url in $(meta "$1" SMOKE_URLS); do url=${url#https://}; echo "${url%%/*}"; done; }

# DNS A-записи мають вказувати на цей сервер, інакше Caddy не отримає сертифікат.
dns_check() {
  local dir=$1 host found ip bad=0
  ip=${SERVER_IP:-$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')}
  say "DNS: потрібні A-записи"
  for host in $(hosts_of "$dir"); do
    found=$(getent ahostsv4 "$host" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ') || found=""
    echo "A  $host -> ${ip:-<IP сервера>}   (зараз: ${found:-немає})"
    case " $found " in *" ${ip:-?} "*) ;; *) bad=1 ;; esac
  done
  return $bad
}

run_steps() {
  local dir=$1 step
  cd "$dir"
  for step in $STEPS; do
    ./provision.sh "$step" || die "крок $step не пройшов. Виправ і повтори: $0 resume $(basename "$dir")"
  done
}

# Без секретів: лише те, що записати в документацію.
layout_entry() {
  local dir=$1 project=$2 url
  say "запис для VPS_LAYOUT.md"
  echo "## Instance $project ($(date -u +%Y-%m-%d))"
  echo "Каталог \`$dir\`, маршрут \`${SITES_DIR:-/opt/caddy-sites}/$project.caddy\`, компоненти: $(meta "$dir" COMPONENTS)."
  for url in $(meta "$dir" SMOKE_URLS); do echo "- health: $url"; done
  grep -o '"image": *"[^"]*"' "$dir/compose.yaml" | sed 's/.*"image": *"\(.*\)"/- образ: `\1`/'
  echo "Резервні копії: ще не налаштовано (додати в /opt/backups/backup.sh). Моніторинг: додати в /etc/central-monitor/monitor.env."
}

create() {
  local tarfile=$1 skip_dns=$2 dry=$3 entry project dir
  [ -f "$tarfile" ] || die "немає файла $tarfile"
  # Bundle плаский: жодних шляхів і посилань.
  while IFS= read -r entry; do
    case "$entry" in */* | *..*) die "неочікуваний шлях у bundle: $entry" ;; esac
  done < <(tar -tf "$tarfile")
  ! tar -tvf "$tarfile" | grep -q '^[^-]' || die "у bundle не лише звичайні файли"
  TMP=$(mktemp -d)
  trap 'rm -rf -- "$TMP"' EXIT
  tar -xf "$tarfile" -C "$TMP"
  for entry in bundle.env compose.yaml site.caddy provision.sh; do [ -f "$TMP/$entry" ] || die "у bundle немає $entry"; done
  project=$(meta "$TMP" PROJECT)
  valid_name "$project"
  dir="$INSTANCES_DIR/$project"
  [ ! -e "$dir/compose.yaml" ] || die "$dir уже існує: compose міг бути змінений вручну, не перезаписую (повтор кроків: $0 resume $project)"
  if ! dns_check "$TMP"; then
    if [ "$skip_dns" = 0 ] && [ "$dry" = 0 ]; then die "DNS ще не вказує на сервер (або пропусти: --skip-dns)"; fi
    echo "увага: DNS не підтверджено"
  fi
  if ! grep -q 'SETTINGS_ENCRYPTION_KEY' "$TMP/bundle.env"; then
    echo "увага: manifest без SETTINGS_ENCRYPTION_KEY (потрібен BeautyTech від 1.5.4)"
  fi
  if [ "$dry" = 1 ]; then
    say "dry-run: нічого не змінено"
    echo "буде створено $dir, секрети: $(meta "$TMP" GENERATED) (згенеровані), вручну: $(meta "$TMP" MANUAL_REQUIRED)"
    echo "кроки provision.sh: $STEPS"
    return
  fi
  mkdir -p "$dir"
  cp "$TMP"/* "$dir/"
  chmod 700 "$dir/provision.sh"
  # Caddy читає site.caddy з SITES_DIR (provision.sh tls ставить 644), Postgres/Mongo читають db-init.
  chmod 644 "$dir"/compose.yaml "$dir"/site.caddy
  find "$dir" -name 'db-init-*' -exec chmod 644 {} +
  run_steps "$dir"
  layout_entry "$dir" "$project"
}

resolve() {
  valid_name "$1"
  DIR="$INSTANCES_DIR/$1"
  [ -f "$DIR/bundle.env" ] || die "немає instance $DIR"
  [ "$(meta "$DIR" PROJECT)" = "$1" ] || die "PROJECT у $DIR/bundle.env не збігається з $1"
}

remove() {
  local project=$1 delete=$2 dry=$3 answer left
  resolve "$project"
  say "зняття $project"
  echo "маршрут Caddy і контейнери будуть прибрані"
  if [ "$delete" = 1 ]; then
    echo "--delete-data: volumes (усі дані БД), secrets.env і $DIR буде ВИДАЛЕНО"
  else
    echo "volumes, secrets.env і $DIR лишаються"
  fi
  if [ "$dry" = 1 ]; then say "dry-run: нічого не змінено"; return; fi
  if [ "${CONFIRM_REMOVE-}" != "$project" ]; then
    [ -t 0 ] || die "підтвердіть CONFIRM_REMOVE=$project"
    read -rp "Введіть $project для підтвердження: " answer
    [ "$answer" = "$project" ] || die "скасовано"
  fi
  cd "$DIR"
  ./provision.sh rollback
  if [ "$delete" = 1 ]; then
    # Зроблені раніше зашифровані копії не видаляються разом із каталогом.
    if [ -d backups ]; then
      mkdir -p "$ARCHIVE_DIR"
      left="$ARCHIVE_DIR/$project-$(date -u +%Y%m%d-%H%M%S)"
      mv backups "$left"
      echo "копії перенесено в $left"
    fi
    local env_file=secrets.env
    [ -f "$env_file" ] || env_file=/dev/null
    docker compose --env-file "$env_file" down -v --remove-orphans
    left=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
    [ -z "$left" ] || die "лишились volumes, каталог не видалено: $left"
    cd /
    rm -rf -- "${INSTANCES_DIR:?}/${project:?}"
    echo "видалено повністю"
  fi
  echo "Не забудь: прибрати з моніторингу, копій і VPS_LAYOUT.md, DNS-записи та instance у Central."
}

command=${1-}
target=${2-}
[ -n "$target" ] || usage
shift 2
skip_dns=0 dry=0 delete=0
for option in "$@"; do
  case "$command:$option" in
    create:--skip-dns) skip_dns=1 ;;
    create:--dry-run | remove:--dry-run) dry=1 ;;
    remove:--delete-data) delete=1 ;;
    *) usage ;;
  esac
done
case "$command" in
  create) create "$target" "$skip_dns" "$dry" ;;
  resume) resolve "$target"; run_steps "$DIR"; layout_entry "$DIR" "$target" ;;
  remove) remove "$target" "$delete" "$dry" ;;
  *) usage ;;
esac
