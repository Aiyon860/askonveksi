-- Sales/PIC menjadi master nama bebas (bukan akun AppUser): Owner menambahkannya
-- di Data Master, dan nama bisa siapa saja termasuk orang di luar sistem.
-- Penugasan lama Customer/Opportunity dipertahankan: PIC lama (termasuk Michelle)
-- dibuatkan baris master dari nama AppUser-nya, lalu salesPicId di-remap ke baris itu
-- sebelum FK ditukar dari AppUser ke SalesPic. Kolom flag PIC dari migrasi
-- 20261210000000_sales_pic_master dibuang di akhir.

-- CreateTable
CREATE TABLE "SalesPic" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "position" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SalesPic_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SalesPic_name_key" ON "SalesPic"("name");

-- CreateIndex
CREATE INDEX "SalesPic_isActive_position_name_idx" ON "SalesPic"("isActive", "position", "name");

-- Backfill: satu baris master per nama PIC yang sudah terpakai, plus Michelle
-- (PIC default lama) meski belum terpakai.
INSERT INTO "SalesPic" ("id", "name", "description", "position", "isActive", "createdAt", "updatedAt")
SELECT
    replace(gen_random_uuid()::text, '-', '') AS "id",
    src."name",
    NULL,
    (row_number() OVER (ORDER BY lower(src."name"))) - 1,
    true,
    now(),
    now()
FROM (
    SELECT DISTINCT ON (lower(u."name")) u."name"
    FROM "AppUser" u
    WHERE u."id" IN (
            SELECT "salesPicId" FROM "Customer" WHERE "salesPicId" IS NOT NULL
            UNION
            SELECT "salesPicId" FROM "Opportunity" WHERE "salesPicId" IS NOT NULL
        )
        OR lower(u."name") LIKE '%michelle%'
        OR lower(u."email") LIKE '%michelle%'
    ORDER BY lower(u."name"), u."createdAt" ASC
) src
ON CONFLICT ("name") DO NOTHING;

-- Remap penugasan lama ke baris master berdasarkan nama PIC.
CREATE TEMP TABLE "_sales_pic_remap" (
    "appUserId" TEXT PRIMARY KEY,
    "salesPicId" TEXT NOT NULL
) ON COMMIT DROP;

INSERT INTO "_sales_pic_remap" ("appUserId", "salesPicId")
SELECT DISTINCT u."id", sp."id"
FROM "AppUser" u
JOIN "SalesPic" sp ON lower(sp."name") = lower(u."name")
WHERE u."id" IN (
        SELECT "salesPicId" FROM "Customer" WHERE "salesPicId" IS NOT NULL
        UNION
        SELECT "salesPicId" FROM "Opportunity" WHERE "salesPicId" IS NOT NULL
    );

UPDATE "Customer" c
SET "salesPicId" = m."salesPicId"
FROM "_sales_pic_remap" m
WHERE c."salesPicId" = m."appUserId";

UPDATE "Opportunity" o
SET "salesPicId" = m."salesPicId"
FROM "_sales_pic_remap" m
WHERE o."salesPicId" = m."appUserId";

-- DropForeignKey
ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_salesPicId_fkey";
ALTER TABLE "Opportunity" DROP CONSTRAINT IF EXISTS "Opportunity_salesPicId_fkey";

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_salesPicId_fkey" FOREIGN KEY ("salesPicId") REFERENCES "SalesPic"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_salesPicId_fkey" FOREIGN KEY ("salesPicId") REFERENCES "SalesPic"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- DropIndex
DROP INDEX IF EXISTS "AppUser_isSalesPic_isActive_idx";

-- AlterTable
ALTER TABLE "AppUser" DROP COLUMN IF EXISTS "isSalesPic",
DROP COLUMN IF EXISTS "salesPicPosition";
