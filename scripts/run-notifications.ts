import { db } from "../src/lib/db";
import { createNotifications } from "../src/modules/subscriptions/notifications";

const count = await createNotifications(db);
console.log(`Створено сповіщень: ${count}`);
await db.$disconnect();
