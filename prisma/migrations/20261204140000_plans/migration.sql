-- CreateTable
CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "latestVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanDraft" (
    "planId" TEXT NOT NULL,
    "productVersionId" TEXT NOT NULL,
    "monthlyMinor" INTEGER NOT NULL,
    "setupMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "features" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PlanDraft_pkey" PRIMARY KEY ("planId")
);

-- CreateTable
CREATE TABLE "PlanVersion" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productVersionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "monthlyMinor" INTEGER NOT NULL,
    "setupMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedBy" TEXT NOT NULL,

    CONSTRAINT "PlanVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanFeature" (
    "planVersionId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "limit" INTEGER,

    CONSTRAINT "PlanFeature_pkey" PRIMARY KEY ("planVersionId","featureId")
);

-- CreateIndex
CREATE INDEX "Plan_status_name_idx" ON "Plan"("status", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Plan_productId_name_key" ON "Plan"("productId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Plan_id_productId_key" ON "Plan"("id", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanVersion_planId_version_key" ON "PlanVersion"("planId", "version");

-- CreateIndex
CREATE INDEX "PlanFeature_featureId_idx" ON "PlanFeature"("featureId");

-- AddForeignKey
ALTER TABLE "Plan" ADD CONSTRAINT "Plan_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanDraft" ADD CONSTRAINT "PlanDraft_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanDraft" ADD CONSTRAINT "PlanDraft_productVersionId_fkey" FOREIGN KEY ("productVersionId") REFERENCES "ProductVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanVersion" ADD CONSTRAINT "PlanVersion_planId_productId_fkey" FOREIGN KEY ("planId", "productId") REFERENCES "Plan"("id", "productId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanVersion" ADD CONSTRAINT "PlanVersion_productVersionId_productId_fkey" FOREIGN KEY ("productVersionId", "productId") REFERENCES "ProductVersion"("id", "productId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanFeature" ADD CONSTRAINT "PlanFeature_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "PlanVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanFeature" ADD CONSTRAINT "PlanFeature_featureId_fkey" FOREIGN KEY ("featureId") REFERENCES "Feature"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "PlanDraft" ADD CONSTRAINT "PlanDraft_price_check" CHECK ("monthlyMinor" >= 0 AND "setupMinor" >= 0);
ALTER TABLE "PlanVersion" ADD CONSTRAINT "PlanVersion_price_check" CHECK ("monthlyMinor" >= 0 AND "setupMinor" >= 0);
ALTER TABLE "PlanFeature" ADD CONSTRAINT "PlanFeature_limit_check" CHECK ("limit" IS NULL OR ("enabled" AND "limit" >= 0));

-- Опубліковані версії тарифів незмінні (catalog_immutable з міграції каталогу).
CREATE TRIGGER plan_version_no_change BEFORE UPDATE OR DELETE ON "PlanVersion"
  FOR EACH ROW EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER plan_version_no_truncate BEFORE TRUNCATE ON "PlanVersion"
  FOR EACH STATEMENT EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER plan_feature_no_change BEFORE UPDATE OR DELETE ON "PlanFeature"
  FOR EACH ROW EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER plan_feature_no_truncate BEFORE TRUNCATE ON "PlanFeature"
  FOR EACH STATEMENT EXECUTE FUNCTION catalog_immutable();

-- publishedAt завжди виставляє БД, навіть якщо застосунок прислав своє значення
-- (Prisma надсилає його для @default(now()), зокрема попередня версія застосунку).
CREATE FUNCTION set_published_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."publishedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER plan_version_published_at BEFORE INSERT ON "PlanVersion"
  FOR EACH ROW EXECUTE FUNCTION set_published_at();
CREATE TRIGGER product_version_published_at BEFORE INSERT ON "ProductVersion"
  FOR EACH ROW EXECUTE FUNCTION set_published_at();

-- Дочірні рядки додаються лише в транзакції публікації: лише там publishedAt
-- дорівнює CURRENT_TIMESTAMP.
CREATE FUNCTION plan_feature_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "PlanVersion" v
    JOIN "ProductVersionFeature" f ON f."productVersionId" = v."productVersionId" AND f."featureId" = NEW."featureId"
    WHERE v."id" = NEW."planVersionId" AND v."publishedAt" = CURRENT_TIMESTAMP::timestamptz(3)
  ) THEN
    RAISE EXCEPTION 'PlanFeature is immutable: version already published or feature not in its manifest';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER plan_feature_insert BEFORE INSERT ON "PlanFeature"
  FOR EACH ROW EXECUTE FUNCTION plan_feature_insert_guard();

-- Те саме для каталогу: раніше в опубліковану версію manifest можна було дописати feature.
CREATE FUNCTION product_version_feature_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ProductVersion" v
    WHERE v."id" = NEW."productVersionId" AND v."publishedAt" = CURRENT_TIMESTAMP::timestamptz(3)
  ) THEN
    RAISE EXCEPTION 'ProductVersionFeature is immutable: version already published';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER product_version_feature_insert BEFORE INSERT ON "ProductVersionFeature"
  FOR EACH ROW EXECUTE FUNCTION product_version_feature_insert_guard();
