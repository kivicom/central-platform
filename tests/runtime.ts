import type { createEntitlementClient } from "../packages/sdk/src/index";

/** Тестовий runtime продукту: записи клієнтів зберігаються лише в нього. */
export function createTestRuntime(central: ReturnType<typeof createEntitlementClient>) {
  const bookings: { id: number; done: boolean }[] = [];
  return {
    // Нова платна операція залежить від режиму.
    book() {
      if (!central.canStartNew("booking")) throw new Error("SAFE");
      bookings.push({ id: bookings.length + 1, done: false });
      return bookings.length;
    },
    // Наявні зобов'язання від Central не залежать.
    list: () => bookings.map((b) => ({ ...b })),
    complete(id: number) {
      bookings.find((b) => b.id === id)!.done = true;
    },
  };
}
