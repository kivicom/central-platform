// Значення в БД і фільтрах лишаються англійськими, перекладається лише показ.
const LABELS: Record<string, [text: string, tone: "ok" | "warn" | "bad" | "off"]> = {
  ACTIVE: ["Активний", "ok"],
  ARCHIVED: ["В архіві", "off"],
  PENDING: ["Очікує оплати", "warn"],
  TRIAL: ["Пробний", "warn"],
  PAST_DUE: ["Прострочений", "bad"],
  SUSPENDED: ["Призупинений", "bad"],
  CANCELED: ["Скасований", "off"],
  OPEN: ["Не оплачений", "warn"],
  PAID: ["Оплачений", "ok"],
  VOID: ["Анульований", "off"],
};

export const statusText = (value: string) => LABELS[value]?.[0] ?? value;

export function Status({ value }: { value: string }) {
  return <span className={`badge ${LABELS[value]?.[1] ?? ""}`}>{statusText(value)}</span>;
}
