import { db } from "../src/lib/db";
import { resetMfa } from "../src/modules/auth/owner-cli";
import { ask } from "./prompt";

try {
  const email = await ask("Email користувача, якому скинути MFA: ");
  if ((await ask("Усі його сесії будуть відкликані. Введи RESET: ")) !== "RESET") throw new Error("Скасовано");
  await resetMfa(email);
  console.log("MFA скинуто. Увійди й налаштуй знову.");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
