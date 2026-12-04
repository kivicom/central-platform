import type { Customer } from "@/generated/prisma/client";

export function CustomerFields({ customer }: { customer?: Customer }) {
  const input = (name: keyof Customer & string, label: string, maxLength: number, required = false) => (
    <label>
      {label}
      <input name={name} defaultValue={String(customer?.[name] ?? "")} maxLength={maxLength} required={required} />
    </label>
  );
  return (
    <>
      {input("businessName", "Назва бізнесу", 200, true)}
      {input("contactName", "Контактна особа", 100)}
      {input("email", "Email", 200)}
      {input("phone", "Телефон", 30)}
      {input("telegram", "Telegram", 33)}
      {input("billingCurrency", "Валюта (ISO 4217, напр. USD)", 3, true)}
      {input("timezone", "Timezone (IANA, напр. Europe/Kyiv)", 64, true)}
    </>
  );
}
