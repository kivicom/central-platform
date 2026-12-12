import Link from "next/link";
import { statusText } from "./status";

type Props = { path: string; page: number; pages: number; query: Record<string, string | undefined> };

export function Pager({ path, page, pages, query }: Props) {
  const filters = Object.fromEntries(Object.entries(query).filter(([, v]) => v));
  const href = (to: number) => ({ pathname: path, query: { ...filters, page: to } });
  return (
    <p>
      {page > 1 && <Link href={href(page - 1)}>← Назад</Link>} {page} / {pages}{" "}
      {page < pages && <Link href={href(page + 1)}>Далі →</Link>}
    </p>
  );
}

export function StatusSelect({ value }: { value?: string }) {
  return (
    <label>
      Статус
      <select name="status" defaultValue={value ?? ""}>
        <option value="">Усі</option>
        <option value="ACTIVE">{statusText("ACTIVE")}</option>
        <option value="ARCHIVED">{statusText("ARCHIVED")}</option>
      </select>
    </label>
  );
}
