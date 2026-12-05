# Розгортання instance

## Один раз на сервері
- Docker з Compose, `openssl`, `curl`.
- Спільний Caddy. Його головний Caddyfile імпортує `/etc/caddy/sites/*.caddy`, а каталог `/opt/caddy-sites` змонтований туди read-only.
- Вхід у registry: `docker login ghcr.io` з токеном лише на читання пакетів.
- DNS A-запис кожного домену вказує на сервер.

## Для кожного instance
```bash
umask 077 && mkdir -p /opt/instances/<назва> && tar -xf bundle.tar -C /opt/instances/<назва>
cd /opt/instances/<назва>
./provision.sh preflight    # далі по одному: secrets database migrations runtime tls smoke
```
Після кожного кроку відміть результат у Central. Інші назви Caddy чи каталогу: змінні `CADDY_CONTAINER`, `SITES_DIR`.

## Збій і відкат
- Крок можна повторити: паролі не перегенеровуються, ресурси не дублюються.
- `./provision.sh rollback` прибирає маршрут і контейнери, volumes лишаються.
- `secrets.env` не копіюй з сервера в git чи чати. Без нього новий пароль не підійде до наявної БД; його резервування — CP-09.
- Після перестворення контейнера Caddy повтори крок `tls` для кожного instance: підключення до мереж зникає.
