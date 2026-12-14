-- «Популярні товари»: упорядкований список товарів для сайту магазину
CREATE TABLE "ShowcaseItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShowcaseItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ShowcaseItem_productId_key" ON "ShowcaseItem"("productId");
CREATE INDEX "ShowcaseItem_tenantId_position_idx" ON "ShowcaseItem"("tenantId", "position");
ALTER TABLE "ShowcaseItem" ADD CONSTRAINT "ShowcaseItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ShowcaseItem" ADD CONSTRAINT "ShowcaseItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
