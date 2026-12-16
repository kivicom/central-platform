import type { Metadata } from "next";

// Публічна сторінка тарифів BeautyTech. Розрахунок цін: documentation/BEAUTYTECH_PRICING.md.
// Обіцяй тут лише те, що вже є в продукті.
export const metadata: Metadata = { title: "Тарифи: онлайн-запис для майстрів" };

const PLANS = [
  {
    name: "START",
    for: "Для майстра, який тільки починає",
    uah: 299,
    eur: 9,
    setupUah: "безкоштовно",
    features: [
      "Запис клієнтів у Telegram-боті",
      "Графік, послуги, календар",
      "Нагадування клієнтам за добу і за 4 години",
      "Непідтверджений запис скасовується автоматично",
      "Картки клієнтів",
    ],
  },
  {
    name: "BUSINESS",
    for: "Коли клієнтів уже багато",
    uah: 599,
    eur: 17,
    setupUah: "1 500 грн",
    features: [
      "Усе з START",
      "Звільнений час пропонується іншим клієнтам",
      "Кабінет клієнта",
      "Каса, статистика, неявки",
      "Сертифікати, абонементи, лояльність",
      "Анкети, фото, розсилки",
    ],
  },
  {
    name: "PREMIUM",
    for: "Зі своїм сайтом",
    uah: 1199,
    eur: 35,
    setupUah: "6 000 грн",
    features: [
      "Усе з BUSINESS",
      "Власний сайт із онлайн-записом",
      "Магазин, блог, галерея",
      "Базові налаштування для пошукових систем",
      "Сайт на вашій адресі (домен оплачується окремо)",
    ],
  },
];

const money = (value: number) => value.toLocaleString("uk-UA");

export default function PricingPage() {
  // Контакт для заявок задається на сервері; без нього кнопки немає.
  const contact = process.env.SALES_CONTACT_URL?.startsWith("https://") ? process.env.SALES_CONTACT_URL : null;

  return (
    <main>
      <h1>Онлайн-запис для майстрів манікюру та барберів</h1>
      <p>Клієнти записуються самі, бот нагадує про візит, а ви бачите весь день в одному календарі. ФОП не обовʼязковий.</p>

      <ul className="plans">
        {PLANS.map((plan) => (
          <li key={plan.name}>
            <h2>{plan.name}</h2>
            <p>{plan.for}</p>
            <p className="price">
              <strong>{money(plan.uah)} грн</strong> на місяць
            </p>
            <p>
              Для клієнтів у ЄС: {plan.eur} €. За рік: {money(plan.uah * 10)} грн (два місяці в подарунок).
            </p>
            <p>Підключення: {plan.setupUah}.</p>
            <ul>
              {plan.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      <section>
        <h2>Пропозиції</h2>
        <ul>
          <li>14 днів безкоштовно на будь-якому тарифі.</li>
          <li>Тільки починаєте: START за 149 грн на місяць перші три місяці.</li>
          <li>Першим пʼятьом майстрам: підключення безкоштовно, ціна не змінюється 12 місяців.</li>
        </ul>
        <h2>Умови</h2>
        <ul>
          <li>Оплата вручну, за місяць або за рік. Автоматичних списань немає.</li>
          <li>Якщо оплата закінчилась, нові записи зупиняються. Ваші клієнти, історія та вже зроблені записи зберігаються.</li>
        </ul>
        {contact && (
          <p>
            <a className="button primary" href={contact} rel="noreferrer">
              Залишити заявку
            </a>
          </p>
        )}
      </section>
    </main>
  );
}
