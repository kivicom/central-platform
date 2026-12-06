"use client";

import Link from "next/link";
import { authClient } from "@/modules/auth/client";

export function Nav() {
  async function signOut() {
    await authClient.signOut();
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- повне перезавантаження після зміни сесії
    window.location.assign("/login");
  }
  return (
    <nav>
      <Link href="/dashboard">Огляд</Link>
      <Link href="/products">Продукти</Link>
      <Link href="/plans">Тарифи</Link>
      <Link href="/customers">Заказчики</Link>
      <Link href="/instances">Instances</Link>
      <Link href="/servers">Сервери</Link>
      <Link href="/subscriptions">Підписки</Link>
      <Link href="/invoices">Рахунки</Link>
      <Link href="/payments">Платежі</Link>
      <Link href="/expenses">Витрати</Link>
      <Link href="/notifications">Сповіщення</Link>
      <Link href="/audit">Audit</Link>
      <Link href="/account">Акаунт</Link>
      <button type="button" onClick={signOut}>Вийти</button>
    </nav>
  );
}
