# Копії VPS на Mac (BT-19, без платних сервісів)

`pull-backups.sh` забирає `/opt/backups` через `ssh nail-booking` у `~/Backups/vps/files` (права 700/600).
Локально нічого не видаляється, якщо забрати не вдалося або нічна копія на сервері застаріла чи з помилками
(з'явиться сповіщення macOS). Вдалий свіжий запуск прибирає лише файли, яких на сервері вже немає і які старші за 60 днів.

## Вимоги
- `ssh -o BatchMode=yes nail-booking true` проходить без запитів (ключ без passphrase або в Keychain:
  `UseKeychain yes` + `AddKeysToAgent yes` у `~/.ssh/config`), а користувач читає `/opt/backups` (root).
- Увімкнений FileVault: дампи містять дані клієнтів і лежать на Mac відкритими.

## Встановлення (з каталогу deploy/offsite-mac)
```bash
mkdir -p ~/.local/bin ~/Library/LaunchAgents ~/Library/Logs
install -m 700 pull-backups.sh ~/.local/bin/
~/.local/bin/pull-backups.sh        # перший запуск вручну
sed "s#__HOME__#$HOME#g" com.central.pull-backups.plist > ~/Library/LaunchAgents/com.central.pull-backups.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.central.pull-backups.plist
```
Прибрати: `launchctl bootout gui/$(id -u)/com.central.pull-backups`.
Інші значення (`REMOTE`, `DEST`, `KEEP_DAYS`, `MAX_AGE_H`) — у `~/.config/vps-backups.env`.

**Не покрито:** `secrets.env` instances і `.env` Central у `/opt/backups` не входять (зокрема
`SETTINGS_ENCRYPTION_KEY`); навчання з відновлення на чистій машині не проводилось. Копія є лише тоді, коли Mac увімкнений.

Локальний тест: `tests/offsite-mac/run.sh`.
