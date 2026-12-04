-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('OPEN', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('DAYS_7', 'DAYS_3', 'DAYS_1');

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "graceDays" INTEGER NOT NULL,
    "trialEndsAt" TIMESTAMPTZ(3),
    "periodStart" TIMESTAMPTZ(3),
    "paidThrough" TIMESTAMPTZ(3),
    "graceUntil" TIMESTAMPTZ(3),
    "anchorDay" INTEGER,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "endedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubscriptionTerm" (
    "seq" SERIAL NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "planVersionId" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionTerm_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "planVersionId" TEXT NOT NULL,
    "months" INTEGER NOT NULL,
    "monthlyMinor" INTEGER NOT NULL,
    "setupMinor" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "providerRef" TEXT,
    "paidAt" TIMESTAMPTZ(3) NOT NULL,
    "periodStart" TIMESTAMPTZ(3) NOT NULL,
    "periodEnd" TIMESTAMPTZ(3) NOT NULL,
    "prevPeriodStart" TIMESTAMPTZ(3),
    "prevPaidThrough" TIMESTAMPTZ(3),
    "prevAnchorDay" INTEGER,
    "termSeq" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMPTZ(3),
    "reversalReason" TEXT,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "periodEnd" TIMESTAMPTZ(3) NOT NULL,
    "type" "NotificationType" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Subscription_instanceId_idx" ON "Subscription"("instanceId");

-- CreateIndex
CREATE INDEX "Subscription_customerId_idx" ON "Subscription"("customerId");

-- CreateIndex
CREATE INDEX "Subscription_paidThrough_idx" ON "Subscription"("paidThrough");

-- CreateIndex
CREATE INDEX "SubscriptionTerm_subscriptionId_idx" ON "SubscriptionTerm"("subscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_number_key" ON "Invoice"("number");

-- CreateIndex
CREATE INDEX "Invoice_subscriptionId_idx" ON "Invoice"("subscriptionId");

-- CreateIndex
CREATE INDEX "Invoice_customerId_idx" ON "Invoice"("customerId");

-- CreateIndex
CREATE INDEX "Invoice_status_number_idx" ON "Invoice"("status", "number");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Payment_invoiceId_idx" ON "Payment"("invoiceId");

-- CreateIndex
CREATE INDEX "Payment_subscriptionId_idx" ON "Payment"("subscriptionId");

-- CreateIndex
CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_subscriptionId_periodEnd_type_key" ON "Notification"("subscriptionId", "periodEnd", "type");

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionTerm" ADD CONSTRAINT "SubscriptionTerm_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionTerm" ADD CONSTRAINT "SubscriptionTerm_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "PlanVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "PlanVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "Subscription_one_open_per_instance" ON "Subscription"("instanceId") WHERE "endedAt" IS NULL;
CREATE UNIQUE INDEX "Invoice_one_open_per_subscription" ON "Invoice"("subscriptionId") WHERE "status" = 'OPEN';
CREATE UNIQUE INDEX "Payment_reference_active" ON "Payment"("reference") WHERE "reversedAt" IS NULL;
CREATE UNIQUE INDEX "Payment_one_active_per_invoice" ON "Payment"("invoiceId") WHERE "reversedAt" IS NULL;

ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_values_check" CHECK (
  "graceDays" BETWEEN 0 AND 60
  AND ("anchorDay" IS NULL OR "anchorDay" BETWEEN 1 AND 31)
  AND ("paidThrough" IS NULL) = ("graceUntil" IS NULL)
);
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_amount_check" CHECK (
  "months" BETWEEN 1 AND 12 AND "monthlyMinor" >= 0 AND "setupMinor" >= 0
  AND "amountMinor"::bigint = "months"::bigint * "monthlyMinor" + "setupMinor"
);
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_values_check" CHECK (
  "amountMinor" >= 0 AND "periodEnd" > "periodStart" AND ("reversedAt" IS NULL) = ("reversalReason" IS NULL)
);

-- Історія підписок і рахунків не видаляється.
CREATE FUNCTION billing_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is immutable', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER subscription_no_delete BEFORE DELETE ON "Subscription" FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER subscription_no_truncate BEFORE TRUNCATE ON "Subscription" FOR EACH STATEMENT EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER subscription_term_no_change BEFORE UPDATE OR DELETE ON "SubscriptionTerm" FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER subscription_term_no_truncate BEFORE TRUNCATE ON "SubscriptionTerm" FOR EACH STATEMENT EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER invoice_no_delete BEFORE DELETE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER invoice_no_truncate BEFORE TRUNCATE ON "Invoice" FOR EACH STATEMENT EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER payment_no_delete BEFORE DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER payment_no_truncate BEFORE TRUNCATE ON "Payment" FOR EACH STATEMENT EXECUTE FUNCTION billing_immutable();

-- У рахунку змінюється лише статус; анульований не оживає.
CREATE FUNCTION invoice_update_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'VOID'
     OR (to_jsonb(NEW) - 'status' - 'voidedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'voidedAt') THEN
    RAISE EXCEPTION 'Invoice is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_update BEFORE UPDATE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION invoice_update_guard();

-- У платежі можна лише один раз проставити сторно.
CREATE FUNCTION payment_update_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."reversedAt" IS NOT NULL
     OR (to_jsonb(NEW) - 'reversedAt' - 'reversalReason') IS DISTINCT FROM (to_jsonb(OLD) - 'reversedAt' - 'reversalReason') THEN
    RAISE EXCEPTION 'Payment is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payment_update BEFORE UPDATE ON "Payment" FOR EACH ROW EXECUTE FUNCTION payment_update_guard();
