import { db } from "../src/lib/db";
import { createOwner } from "../src/modules/auth/owner-cli";
import { ask } from "./prompt";

try {
  const email = await ask("Email: ");
  const name = await ask("Ім'я: ");
  const password = await ask("Пароль (мінімум 14 символів, не відображається): ", { hidden: true });
  if (password !== (await ask("Повтори пароль: ", { hidden: true }))) throw new Error("Паролі не збігаються");
  await createOwner({ email, name, password });
  console.log("OWNER створений. Увійди й одразу увімкни MFA.");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
