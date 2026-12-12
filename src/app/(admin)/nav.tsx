"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { authClient } from "@/modules/auth/client";

const GROUPS = [
  { title: null, links: [["/dashboard", "Огляд"]] },
  { title: "Клієнти", links: [["/customers", "Клієнти"], ["/instances", "Instances"], ["/subscriptions", "Підписки"]] },
  { title: "Гроші", links: [["/invoices", "Рахунки"], ["/payments", "Платежі"], ["/expenses", "Витрати"]] },
  { title: "Каталог", links: [["/products", "Продукти"], ["/plans", "Тарифи"]] },
  { title: "Інфраструктура", links: [["/servers", "Сервери"]] },
  { title: "Система", links: [["/notifications", "Сповіщення"], ["/audit", "Audit"], ["/account", "Акаунт"]] },
] as const;

export function Nav() {
  const pathname = usePathname();
  async function signOut() {
    await authClient.signOut();
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- повне перезавантаження після зміни сесії
    window.location.assign("/login");
  }
  return (
    <nav className="side" aria-label="Головне меню">
      <p className="brand">Central</p>
      {GROUPS.map((group) => (
        <div key={group.title ?? "home"}>
          {group.title && <p className="group">{group.title}</p>}
          {group.links.map(([href, label]) => (
            <Link key={href} href={href} aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </div>
      ))}
      <button type="button" onClick={signOut}>Вийти</button>
    </nav>
  );
}
