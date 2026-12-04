/** Дати зберігаються в UTC, показуються в timezone заказчика. */
export function formatDate(date: Date, timeZone: string): string {
  const text = new Intl.DateTimeFormat("uk-UA", { timeZone, dateStyle: "short", timeStyle: "medium" }).format(date);
  return `${text} (${timeZone})`;
}

/** Лише дата, у timezone заказчика. */
export function formatDay(date: Date, timeZone: string): string {
  return `${new Intl.DateTimeFormat("uk-UA", { timeZone, dateStyle: "short" }).format(date)} (${timeZone})`;
}
