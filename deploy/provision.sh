#!/usr/bin/env bash
# Ручне розгортання одного instance. Запускати з каталогу bundle:
#   ./provision.sh preflight|secrets|database|migrations|runtime|tls|smoke|all|rollback
#   ./provision.sh backup | counts | restore <каталог копії> | restore-config <каталог копії> <новий каталог>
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

# ---- Резервні копії (BT-11). Формат копії — каталог (опис у README.md поруч):
#   MANIFEST     format=1, project, created; на кожну БД: component=<компонент> <mongo|postgres> <файл.enc> <sha256 відкритих даних> <база-джерело>;
#                config=config.tar.enc <sha256>
#   counts.txt   контрольні кількості "<компонент> <колекція|таблиця> <кількість>" (без персональних даних)
#   *.enc        дампи БД і конфігурація (secrets.env, bundle.env, compose ...), AES-256 з паролем BACKUP_PASSPHRASE
#   SHA256SUMS   суми зашифрованих файлів: пошкоджену при копіюванні копію видно ще до розшифрування
# Пароль не зберігається поруч: лише змінна оточення або введення з клавіатури.
BACKUP_ROOT="${BACKUP_DIR:-backups}"
CIPHER=(-aes-256-cbc -pbkdf2 -iter 200000)
# Відкриті (розшифровані) дані живуть лише в тимчасових каталогах і прибираються за будь-якого виходу, як і недороблена копія.
TMP_DIRS="" PARTIAL="" RESTART="" ARCHIVE_IN=""
on_exit() {
  local d
  for d in $TMP_DIRS; do rm -rf -- "$d"; done
  # Копія архіву всередині контейнера БД (restore): не лишати її після збою.
  if [ -n "$ARCHIVE_IN" ]; then compose exec -T "$ARCHIVE_IN" rm -f /tmp/restore.archive.gz </dev/null >/dev/null 2>&1 || true; fi
  if [ -n "$PARTIAL" ]; then rm -rf -- "$PARTIAL"; fi
  if [ -n "$RESTART" ]; then compose start $RESTART >/dev/null || true; fi
}
trap on_exit EXIT
new_tmp() { TMP=$(mktemp -d); TMP_DIRS="$TMP_DIRS $TMP"; }

passphrase() {
  if [ -z "${BACKUP_PASSPHRASE-}" ] && [ -t 0 ]; then
    read -rsp "Пароль резервної копії (не зберігайте його поруч із копією): " BACKUP_PASSPHRASE
    echo
  fi
  [ -n "${BACKUP_PASSPHRASE-}" ] || die "задайте BACKUP_PASSPHRASE: без шифрування копія не робиться"
  [ "${#BACKUP_PASSPHRASE}" -ge 12 ] || die "BACKUP_PASSPHRASE коротший за 12 символів"
  export BACKUP_PASSPHRASE
}
sha() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }
encrypt() { openssl enc "${CIPHER[@]}" -salt -pass env:BACKUP_PASSPHRASE -in "$1" -out "$2"; }
decrypt() { openssl enc -d "${CIPHER[@]}" -pass env:BACKUP_PASSPHRASE -in "$1" -out "$2" 2>/dev/null; }
# BACKUPS="компонент:вид ..." з bundle.env (backupHook у manifest).
backups() { [ -n "${BACKUPS+x}" ] || die "у bundle.env немає BACKUPS: завантажте bundle заново з Central"; echo "$BACKUPS"; }
# Адміністратор БД бере пароль з оточення свого контейнера: пароль не з'являється в аргументах процесів.
MONGO_ROOT='"mongodb://root:" + encodeURIComponent(process.env.MONGO_INITDB_ROOT_PASSWORD) + "@127.0.0.1:27017/admin"'
mongo_eval() { compose exec -T "$1-db" mongosh --quiet --nodb --eval "const admin = connect($MONGO_ROOT); $2" </dev/null; }
# mongo_tool <компонент> mongodump|mongorestore <аргументи...>: пароль іде в --config через stdin.
mongo_tool() {
  local component=$1
  shift
  compose exec -T "$component-db" sh -c 'printf "password: \"%s\"\n" "$MONGO_INITDB_ROOT_PASSWORD" | "$@" --quiet --config /dev/stdin -u root --authenticationDatabase admin' _ "$@"
}
psql_root() { compose exec -T "$1-db" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d app "${@:2}"; }

# Рядок "<компонент> <колекція|таблиця> <кількість>" на кожну колекцію/таблицю бази app.
counts_of() {
  local component=$1 kind=$2
  if [ "$kind" = mongo ]; then
    mongo_eval "$component" 'const d = admin.getSiblingDB("app"); d.getCollectionNames().sort().forEach((n) => print("'"$component"' " + n + " " + d.getCollection(n).countDocuments({})));'
  else
    psql_root "$component" -tA -F ' ' <<'SQL' | sed "s/^/$component /"
select format('select %L, count(*) from %I.%I', tablename, schemaname, tablename) from pg_tables where schemaname = 'public' order by tablename \gexec
SQL
  fi
}
counts() {
  local item
  for item in $(backups); do counts_of "${item%%:*}" "${item#*:}"; done
}

# Знімок у новий каталог. Застосунки вже зупинені (див. backup), тож колекції й журнал грошей узгоджені між собою.
snapshot() {
  local dir=$1 work item component kind file plain f
  umask 077
  mkdir -p "$BACKUP_ROOT"
  mkdir "$dir"
  PARTIAL=$dir
  new_tmp
  work=$TMP
  printf 'format=1\nproject=%s\ncreated=%s\n' "$PROJECT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$dir/MANIFEST"
  : >"$dir/counts.txt"
  for item in $(backups); do
    component=${item%%:*} kind=${item#*:}
    if [ "$kind" = mongo ]; then
      file="$component.mongo.archive.gz" plain="$work/$component.mongo.archive.gz"
      mongo_tool "$component" mongodump --db app --archive --gzip </dev/null >"$plain"
      # Порожній або битий дамп не повинен вважатися копією: gzip перевіряє CRC, далі — підпис архіву mongodump.
      gzip -t "$plain" 2>/dev/null || die "дамп $component пошкоджений"
      [ "$(gzip -dc "$plain" | head -c 4 | od -An -tx1 | tr -d ' \n')" = 6de29981 ] || die "дамп $component не є архівом mongodump"
    else
      file="$component.pg.dump" plain="$work/$component.pg.dump"
      compose exec -T "$component-db" pg_dump -U postgres -d app -Fc </dev/null >"$plain"
      compose exec -T "$component-db" pg_restore -l <"$plain" >/dev/null 2>&1 || die "дамп $component не відкривається pg_restore"
    fi
    [ -s "$plain" ] || die "порожній дамп $component"
    echo "component=$component $kind $file.enc $(sha "$plain") app" >>"$dir/MANIFEST"
    encrypt "$plain" "$dir/$file.enc"
    rm -f "$plain"
    counts_of "$component" "$kind" >>"$dir/counts.txt"
  done
  # Конфігурація і секрети instance: лише в зашифрованому вигляді.
  local config=()
  for f in secrets.env bundle.env compose.yaml compose.override.yaml site.caddy db-init-* provision.sh README.md; do
    if [ -f "$f" ]; then config+=("$f"); fi
  done
  tar -cf "$work/config.tar" "${config[@]}"
  echo "config=config.tar.enc $(sha "$work/config.tar")" >>"$dir/MANIFEST"
  encrypt "$work/config.tar" "$dir/config.tar.enc"
  rm -f "$work/config.tar"
  (cd "$dir" && for f in *.enc; do echo "$(sha "$f")  $f"; done) >"$dir/SHA256SUMS"
  chmod 600 "$dir"/*
  # Перевірка: кожен файл розшифровується цим паролем у ті самі дані.
  verify_backup "$dir" >/dev/null
  PARTIAL=""
  echo "копія: $dir ($(du -sh "$dir" | cut -f1))"
}

running_components() {
  local s
  for s in $(compose ps --status running --services 2>/dev/null); do
    case " $COMPONENTS " in *" $s "*) printf '%s ' "$s" ;; esac
  done
}

backup() {
  say backup
  passphrase
  check_secrets
  # Mongo без реплікації не дає знімка в одній точці часу: без зупинки сертифікат і його журнал могли б потрапити в копію
  # з різних моментів. Тому застосунки стоять, доки йде дамп (секунди для невеликої бази); стартують ті, що працювали.
  RESTART=$(running_components)
  if [ -n "$RESTART" ]; then compose stop $RESTART; fi
  snapshot "$BACKUP_ROOT/$PROJECT-$(date +%Y%m%d-%H%M%S)"
  # Повертаємо, що працювало, і чекаємо healthcheck: після команди instance знову відповідає.
  if [ -n "$RESTART" ]; then compose up -d --wait --wait-timeout 180 $RESTART; fi
  RESTART=""
}

# Перевіряє копію й розшифровує її файли в каталог $2 (без $2 — у тимчасовий, який одразу стирається). Instance не змінює.
verify_backup() {
  local dir=$1 out=${2-} line file sum tmp
  [ -f "$dir/MANIFEST" ] && grep -qx 'format=1' "$dir/MANIFEST" || die "$dir: не копія формату 1 (немає MANIFEST)"
  [ -f "$dir/SHA256SUMS" ] || die "$dir: немає SHA256SUMS"
  (cd "$dir" && while read -r sum file; do [ -f "$file" ] && [ "$(sha "$file")" = "$sum" ] || exit 1; done <SHA256SUMS) ||
    die "$dir: файл пошкоджено (SHA256SUMS не збігається)"
  if [ -n "$out" ]; then tmp=$out; else new_tmp; tmp=$TMP; fi
  while read -r line <&3; do
    case "$line" in component=* | config=*) ;; *) continue ;; esac
    set -- ${line#*=}
    if [ "${line%%=*}" = config ]; then file=$1 sum=$2; else file=$3 sum=$4; fi
    { [ -f "$dir/$file" ] && grep -q "  $file\$" "$dir/SHA256SUMS"; } || die "$dir: $file відсутній або не в SHA256SUMS"
    decrypt "$dir/$file" "$tmp/${file%.enc}" || die "не вдалося розшифрувати $file: неправильний пароль або файл пошкоджено"
    [ "$(sha "$tmp/${file%.enc}")" = "$sum" ] || die "$file: розшифровані дані не збігаються з MANIFEST (неправильний пароль?)"
  done 3<"$dir/MANIFEST"
  [ -n "$out" ] || rm -rf -- "$tmp"
  echo "копія цілісна: $dir"
}

# Відновлення в цей instance (чистий staging або заміна після втрати даних). Порядок: перевірка копії → підтвердження →
# страхувальна копія поточного стану → застосунки стоп → БД замінюються → кількості звіряються → міграції → застосунки старт.
# Повернути стан до відновлення: restore страхувальної копії (шлях друкується).
restore() {
  local dir=${1-} work line component kind file from source_project safety answer
  [ -n "$dir" ] && [ -d "$dir" ] || die "використання: $0 restore <каталог копії>"
  say restore
  passphrase
  check_secrets
  new_tmp
  work=$TMP
  verify_backup "$dir" "$work"
  grep -q '^component=' "$dir/MANIFEST" || die "$dir: у копії немає жодної бази"
  # Компоненти копії мають бути в цьому instance з тим самим видом БД.
  while read -r line <&3; do
    case "$line" in component=*) ;; *) continue ;; esac
    set -- ${line#component=}
    case " $(backups) " in *" $1:$2 "*) ;; *) die "у цьому instance немає компонента $1 з БД $2" ;; esac
  done 3<"$dir/MANIFEST"
  source_project=$(sed -n 's/^project=//p' "$dir/MANIFEST")
  if [ "${CONFIRM_RESTORE-}" != "$PROJECT" ]; then
    [ -t 0 ] || die "дані instance $PROJECT буде замінено копією $source_project: підтвердіть CONFIRM_RESTORE=$PROJECT"
    read -rp "Дані $PROJECT буде замінено копією $source_project. Введіть $PROJECT для підтвердження: " answer
    [ "$answer" = "$PROJECT" ] || die "скасовано"
  fi
  database
  local running
  running=$(running_components)
  if [ -n "$running" ]; then compose stop $running; fi
  safety="$BACKUP_ROOT/$PROJECT-pre-restore-$(date +%Y%m%d-%H%M%S)"
  snapshot "$safety"
  echo "страхувальна копія стану до відновлення: $safety (повернення: $0 restore $safety)"
  : >"$work/expected.txt"
  : >"$work/actual.txt"
  while read -r line <&3; do
    case "$line" in component=*) ;; *) continue ;; esac
    set -- ${line#component=}
    component=$1 kind=$2 file=${3%.enc} from=${5:-app}
    echo "-- $component ($kind)"
    if [ "$kind" = mongo ]; then
      mongo_eval "$component" 'admin.getSiblingDB("app").dropDatabase();' >/dev/null
      ARCHIVE_IN="$component-db"
      compose cp "$work/$file" "$component-db:/tmp/restore.archive.gz" >/dev/null 2>&1
      # Копія старого екземпляра має іншу назву бази ("from"): колекції переносяться в app.
      mongo_tool "$component" mongorestore --archive=/tmp/restore.archive.gz --gzip --nsInclude="$from.*" --nsFrom="$from.*" --nsTo='app.*' </dev/null ||
        die "mongorestore $component не вдався; стан до відновлення: $safety"
      compose exec -T "$component-db" rm -f /tmp/restore.archive.gz </dev/null
      ARCHIVE_IN=""
    else
      psql_root "$component" -c 'drop schema public cascade' -c 'create schema public authorization app' </dev/null >/dev/null
      # Об'єкти належать користувачу app (як після міграцій), а не адміністратору.
      compose exec -T "$component-db" pg_restore -U postgres -d app --role=app --no-owner --no-privileges --exit-on-error <"$work/$file" ||
        die "pg_restore $component не вдався; стан до відновлення: $safety"
    fi
    rm -f "$work/$file"
    grep "^$component " "$dir/counts.txt" >>"$work/expected.txt" || true
    counts_of "$component" "$kind" >>"$work/actual.txt"
  done 3<"$dir/MANIFEST"
  if ! diff -u "$work/expected.txt" "$work/actual.txt" >&2; then
    die "РОЗБІЖНІСТЬ кількостей після відновлення; застосунки не запущено; стан до відновлення: $safety"
  fi
  echo "кількості збігаються з копією: OK ($(wc -l <"$work/expected.txt" | tr -d ' ') колекцій/таблиць)"
  migrations
  runtime
  echo "відновлено з $dir. Далі бізнес-показники, для бота: node src/scripts/checksums.js --compare (docs/MIGRATION.md)"
}

# Розшифровує конфігурацію й секрети копії в НОВИЙ каталог (відновлення на іншому сервері). Поточні файли не змінюються.
restore_config() {
  local dir=${1-} target=${2-}
  [ -n "$dir" ] && [ -n "$target" ] || die "використання: $0 restore-config <каталог копії> <новий каталог>"
  [ ! -e "$target" ] || die "$target уже існує: розпаковую лише в новий каталог"
  passphrase
  new_tmp
  verify_backup "$dir" "$TMP" >/dev/null
  umask 077
  mkdir -p "$target"
  tar -xf "$TMP/config.tar" -C "$target"
  # tar від root відновлює права з архіву: секрети лише власнику.
  chmod -R go-rwx "$target"
  echo "конфігурацію розпаковано в $target (secrets.env там відкритим текстом, права 600)"
}

case "${1-}" in
  preflight | secrets | database | migrations | runtime | tls | smoke | rollback | backup | counts) "$1" ;;
  restore) restore "${2-}" ;;
  restore-config) restore_config "${2-}" "${3-}" ;;
  all) preflight; secrets; database; migrations; runtime; tls; smoke ;;
  *) die "використання: $0 preflight|secrets|database|migrations|runtime|tls|smoke|all|rollback|backup|counts|restore <копія>|restore-config <копія> <каталог>" ;;
esac
