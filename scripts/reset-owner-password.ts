// Запуск лише в інтерактивному терміналі. Пароль ніколи не береться з argv, env чи stdin-пайпа.
// Використання: reset-owner-password.ts [email] [--reset-mfa]
import { db } from "../src/lib/db";
import { resetOwnerPassword } from "../src/modules/auth/owner-cli";
import { ask } from "./prompt";

const args = process.argv.slice(2);
const mfaFlag = args.includes("--reset-mfa");
const emailArg = args.find((a) => !a.startsWith("--"));

try {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "Потрібен інтерактивний термінал (TTY), пароль вводиться приховано. " +
        "У Docker запускай з -it і без -T: docker compose --profile tools run --rm tools ...",
    );
  }
  const email = emailArg ?? (await ask("Email OWNER: "));
  const password = await ask("Новий пароль (мінімум 14 символів, не відображається): ", { hidden: true });
  if (password !== (await ask("Повтори пароль: ", { hidden: true }))) throw new Error("Паролі не збігаються");
  const withMfa =
    mfaFlag || (await ask("Скинути також MFA? Введи RESET-MFA або натисни Enter, щоб залишити: ")) === "RESET-MFA";
  if ((await ask("Усі сесії OWNER будуть відкликані. Введи RESET: ")) !== "RESET") throw new Error("Скасовано");
  await resetOwnerPassword(email, password, { resetMfa: withMfa });
  console.log(withMfa ? "Пароль і MFA скинуто. Увійди й налаштуй MFA знову." : "Пароль змінено, сесії відкликано.");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
