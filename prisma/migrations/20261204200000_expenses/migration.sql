-- CreateEnum
CREATE TYPE "ExpenseCategory" AS ENUM ('HOSTING', 'DOMAIN', 'SOFTWARE', 'MARKETING', 'SERVICES', 'FEES', 'TAX', 'OTHER');

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "spentOn" DATE NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "category" "ExpenseCategory" NOT NULL,
    "description" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMPTZ(3),
    "voidReason" TEXT,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Expense_idempotencyKey_key" ON "Expense"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Expense_spentOn_idx" ON "Expense"("spentOn");

-- CreateIndex
CREATE INDEX "Payment_paidAt_idx" ON "Payment"("paidAt");

ALTER TABLE "Expense" ADD CONSTRAINT "Expense_values_check" CHECK (
  "amountMinor" > 0 AND "currency" ~ '^[A-Z]{3}$' AND length("description") BETWEEN 1 AND 200
  AND ("voidedAt" IS NULL) = ("voidReason" IS NULL)
);

-- Витрати не видаляються; billing_immutable створена в міграції підписок.
CREATE TRIGGER expense_no_delete BEFORE DELETE ON "Expense" FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER expense_no_truncate BEFORE TRUNCATE ON "Expense" FOR EACH STATEMENT EXECUTE FUNCTION billing_immutable();

-- Можна лише один раз проставити анулювання.
CREATE FUNCTION expense_update_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."voidedAt" IS NOT NULL
     OR (to_jsonb(NEW) - 'voidedAt' - 'voidReason') IS DISTINCT FROM (to_jsonb(OLD) - 'voidedAt' - 'voidReason') THEN
    RAISE EXCEPTION 'Expense is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER expense_update BEFORE UPDATE ON "Expense" FOR EACH ROW EXECUTE FUNCTION expense_update_guard();
