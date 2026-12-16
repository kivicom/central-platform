# Моніторинг (BT-20)

`monitor.sh` кожні 2 хвилини перевіряє health Central, сайтів і ботів, вільне місце та `/opt/backups/backup.log`
(останній рядок `<iso> done fail=0`, не старший 26 год). Telegram отримує повідомлення лише при зміні стану:
`DOWN` після `FAILS_BEFORE_ALERT` невдач поспіль (диск і копії — одразу), `RECOVERED` після відновлення.
Якщо Telegram не прийняв повідомлення, спроба повториться наступним запуском.

## Встановлення на VPS (з каталогу deploy/monitor, від root)
```bash
install -d -m 700 /opt/central-monitor /etc/central-monitor
install -m 700 monitor.sh /opt/central-monitor/
install -m 600 monitor.env.example /etc/central-monitor/monitor.env   # заповни token, chat id, TARGETS
/opt/central-monitor/monitor.sh && cat /var/lib/central-monitor/*.state
install -m 644 central-monitor /etc/cron.d/central-monitor
```
Перевірка алерту: тимчасово додай у `TARGETS` рядок `test https://example.invalid/`, дочекайся двох запусків, прибери.

**Обмеження.** Монітор живе на тому ж VPS: якщо впаде весь сервер або його мережа, повідомлення не буде.
Для цього потрібен зовнішній uptime-монітор (окремий сервіс). Частково сигналить Mac: `../offsite-mac` повідомить,
що не зміг забрати копії.

Локальний тест: `tests/monitor/run.sh`.
