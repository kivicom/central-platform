import type { InvoiceStatus } from "../../generated/prisma/client";
import { db } from "../../lib/db";
import { PAGE_SIZE, pageCount } from "../../lib/forms";
import { stateWhere, type State } from "./state";
import { termAt } from "./terms";

const paging = (page: number) => ({ skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE });
const contains = (q: string) => ({ contains: q, mode: "insensitive" as const });
const planInclude = { include: { plan: true } } as const;

export async function listSubscriptions({ page, q, state, instance }: { page: number; q?: string; state?: State; instance?: string }) {
  const now = new Date();
  const where = {
    instanceId: instance,
    AND: [
      state ? stateWhere(state, now) : {},
      q ? { OR: [{ customer: { businessName: contains(q) } }, { instance: { name: contains(q) } }] } : {},
    ],
  };
  const [rows, total] = await Promise.all([
    db.subscription.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      ...paging(page),
      include: { customer: true, instance: true, terms: { orderBy: { seq: "desc" }, include: { planVersion: planInclude } } },
    }),
    db.subscription.count({ where }),
  ]);
  return {
    rows: rows.map((s) => ({ ...s, current: termAt(s.terms, now).planVersion })),
    now,
    total,
    pages: pageCount(total),
  };
}

export async function findSubscription(id: string) {
  const subscription = await db.subscription.findUnique({
    where: { id },
    include: {
      customer: true,
      instance: { include: { productVersion: true } },
      terms: { orderBy: { seq: "desc" }, include: { planVersion: planInclude } },
      invoices: { orderBy: { number: "desc" }, take: 50 },
      payments: { orderBy: { createdAt: "desc" }, take: 50, include: { invoice: true } },
    },
  });
  if (!subscription) return null;
  const history = await db.auditLog.findMany({
    where: { targetType: "subscription", targetId: id },
    orderBy: { occurredAt: "desc" },
    take: 50,
  });
  return { ...subscription, history };
}

/** Останні версії активних тарифів продукту в потрібній валюті. */
export async function offeredVersions(productId: string, currency: string) {
  const plans = await db.plan.findMany({
    where: { productId, status: "ACTIVE", latestVersion: { gt: 0 } },
    orderBy: { name: "asc" },
    take: 200,
  });
  if (!plans.length) return [];
  const versions = await db.planVersion.findMany({
    where: { currency, OR: plans.map((p) => ({ planId: p.id, version: p.latestVersion })) },
    include: { plan: true },
  });
  return versions.sort((a, b) => a.plan.name.localeCompare(b.plan.name));
}

export const instanceForSubscription = (id: string) =>
  db.instance.findUnique({ where: { id }, include: { customer: true, product: true } });

export async function listInvoices({ page, q, status }: { page: number; q?: string; status?: InvoiceStatus }) {
  const number = q && /^\d{1,9}$/.test(q) ? Number(q) : undefined;
  const where = {
    status,
    ...(q && (number ? { number } : { customer: { businessName: contains(q) } })),
  };
  const [rows, total] = await Promise.all([
    db.invoice.findMany({ where, orderBy: { number: "desc" }, ...paging(page), include: { customer: true } }),
    db.invoice.count({ where }),
  ]);
  return { rows, total, pages: pageCount(total) };
}

export const findInvoice = (id: string) =>
  db.invoice.findUnique({
    where: { id },
    include: {
      customer: true,
      planVersion: planInclude,
      payments: { orderBy: { createdAt: "desc" } },
      subscription: { include: { instance: true } },
    },
  });

export async function listPayments({ page, q }: { page: number; q?: string }) {
  const where = q
    ? { OR: [{ reference: contains(q) }, { invoice: { customer: { businessName: contains(q) } } }] }
    : {};
  const [rows, total] = await Promise.all([
    db.payment.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      ...paging(page),
      include: { invoice: { include: { customer: true } } },
    }),
    db.payment.count({ where }),
  ]);
  return { rows, total, pages: pageCount(total) };
}

export async function listNotifications(page: number) {
  const [rows, total] = await Promise.all([
    db.notification.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      ...paging(page),
      include: { subscription: { include: { customer: true, instance: true } } },
    }),
    db.notification.count(),
  ]);
  return { rows, total, pages: pageCount(total) };
}
