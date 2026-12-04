-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "FeatureType" AS ENUM ('BOOLEAN', 'LIMIT');

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ProductStatus" NOT NULL DEFAULT 'ACTIVE',
    "manifestVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVersion" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "sha256" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedBy" TEXT NOT NULL,

    CONSTRAINT "ProductVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Feature" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "type" "FeatureType" NOT NULL,

    CONSTRAINT "Feature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVersionFeature" (
    "productVersionId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "defaultEnabled" BOOLEAN,
    "defaultLimit" INTEGER,
    "dependencies" TEXT[],

    CONSTRAINT "ProductVersionFeature_pkey" PRIMARY KEY ("productVersionId","featureId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE INDEX "Product_status_slug_idx" ON "Product"("status", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVersion_productId_version_key" ON "ProductVersion"("productId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Feature_productId_key_key" ON "Feature"("productId", "key");

-- CreateIndex
CREATE INDEX "ProductVersionFeature_featureId_idx" ON "ProductVersionFeature"("featureId");

-- AddForeignKey
ALTER TABLE "ProductVersion" ADD CONSTRAINT "ProductVersion_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Feature" ADD CONSTRAINT "Feature_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVersionFeature" ADD CONSTRAINT "ProductVersionFeature_productVersionId_fkey" FOREIGN KEY ("productVersionId") REFERENCES "ProductVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVersionFeature" ADD CONSTRAINT "ProductVersionFeature_featureId_fkey" FOREIGN KEY ("featureId") REFERENCES "Feature"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Опубліковані версії та feature keys незмінні. Захищає від помилок коду, не від власника БД.
CREATE FUNCTION catalog_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is immutable', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER product_version_no_change BEFORE UPDATE OR DELETE ON "ProductVersion"
  FOR EACH ROW EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER product_version_no_truncate BEFORE TRUNCATE ON "ProductVersion"
  FOR EACH STATEMENT EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER feature_no_change BEFORE UPDATE OR DELETE ON "Feature"
  FOR EACH ROW EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER feature_no_truncate BEFORE TRUNCATE ON "Feature"
  FOR EACH STATEMENT EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER product_version_feature_no_change BEFORE UPDATE OR DELETE ON "ProductVersionFeature"
  FOR EACH ROW EXECUTE FUNCTION catalog_immutable();
CREATE TRIGGER product_version_feature_no_truncate BEFORE TRUNCATE ON "ProductVersionFeature"
  FOR EACH STATEMENT EXECUTE FUNCTION catalog_immutable();
