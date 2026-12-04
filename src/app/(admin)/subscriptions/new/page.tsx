import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { instanceForSubscription, offeredVersions } from "@/modules/subscriptions/query";
import { DEFAULT_GRACE_DAYS, DEFAULT_TRIAL_DAYS } from "@/modules/subscriptions/service";
import { ActionForm, Confirmation } from "../../action-form";
import { Nav } from "../../nav";
import { createSubscription } from "../actions";

const params = z.object({ instance: z.string() });

export default async function NewSubscriptionPage({ searchParams }: PageProps<"/subscriptions/new">) {
  await requireOwner();
  const query = params.safeParse(await searchParams);
  const instance = query.success ? await instanceForSubscription(query.data.instance) : null;
  if (!instance) notFound();
  const versions = await offeredVersions(instance.productId, instance.customer.billingCurrency);

  return (
    <>
      <Nav />
      <main>
        <h1>Нова підписка</h1>
        <p>
          {instance.customer.businessName}, <Link href={`/instances/${instance.id}`}>{instance.name}</Link>,{" "}
          {instance.product.name}, валюта {instance.customer.billingCurrency}.
        </p>
        <p>Наявність features у тарифі не означає, що вони реалізовані в продукті.</p>
        {!versions.length ? (
          <p>Немає опублікованих тарифів цього продукту у валюті заказчика.</p>
        ) : (
          <ActionForm action={createSubscription} submit="Створити підписку">
            <input type="hidden" name="instanceId" value={instance.id} />
            <label>
              Тариф
              <select name="planVersionId">
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.plan.name} v{v.version}: {formatMoney(v.monthlyMinor, v.currency)} {v.currency}/міс
                  </option>
                ))}
              </select>
            </label>
            <label>
              Trial, днів (0: без trial)
              <input name="trialDays" inputMode="numeric" defaultValue={DEFAULT_TRIAL_DAYS} required />
            </label>
            <label>
              Grace після прострочки, днів
              <input name="graceDays" inputMode="numeric" defaultValue={DEFAULT_GRACE_DAYS} required />
            </label>
            <Confirmation />
          </ActionForm>
        )}
      </main>
    </>
  );
}
