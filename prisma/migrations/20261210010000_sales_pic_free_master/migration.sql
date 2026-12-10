-- Sales/PIC menjadi master nama bebas (bukan akun AppUser): Owner menambahkannya
-- di Data Master, dan nama bisa siapa saja termasuk orang di luar sistem.
-- Penugasan lama Customer/Opportunity dipertahankan: PIC lama (termasuk Michelle)
-- dibuatkan baris master dari nama AppUser-nya, lalu salesPicId di-remap ke baris itu
-- sebelum FK ditukar dari AppUser ke SalesPic. Kolom flag PIC dari migrasi
-- 20261210000000_sales_pic_master dibuang di akhir.
--
-- CATATAN: jangan pakai TEMP TABLE di migrasi ini. Prisma migrate deploy tidak
-- menjamin semua statement berjalan dalam satu sesi koneksi yang sama, sehingga
-- tabel temporer bisa hilang antar-statement ("relation does not exist").
-- Remap dilakukan dengan UPDATE ... FROM langsung. Seluruh migrasi juga dibuat
-- idempotent (IF EXISTS / ON CONFLICT / DO exception) agar aman di-re-run
-- setelah kegagalan deploy di tengah jalan, setelah
-- `prisma migrate resolve --rolled-back 20261210010000_sales_pic_free_master`.

-- CreateTable
CREATE TABLE IF NOT EXISTS "SalesPic" (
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
CREATE UNIQUE INDEX IF NOT EXISTS "SalesPic_name_key" ON "SalesPic"("name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SalesPic_isActive_position_name_idx" ON "SalesPic"("isActive", "position", "name");

-- DropForeignKey: FK lama ke AppUser dilepas lebih dulu, agar nilai salesPicId
-- hasil remap (id SalesPic) tidak ditolak constraint lama.
ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_salesPicId_fkey";
ALTER TABLE "Opportunity" DROP CONSTRAINT IF EXISTS "Opportunity_salesPicId_fkey";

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

-- Remap penugasan lama ke baris master berdasarkan nama PIC (langsung ke
-- Customer/Opportunity, tanpa tabel temporer).
UPDATE "Customer" c
SET "salesPicId" = sp."id"
FROM "AppUser" u
JOIN "SalesPic" sp ON lower(sp."name") = lower(u."name")
WHERE u."id" = c."salesPicId";

UPDATE "Opportunity" o
SET "salesPicId" = sp."id"
FROM "AppUser" u
JOIN "SalesPic" sp ON lower(sp."name") = lower(u."name")
WHERE u."id" = o."salesPicId";

-- AddForeignKey (idempotent: lewati bila constraint sudah terpasang dari run sebelumnya)
DO $$
BEGIN
    ALTER TABLE "Customer" ADD CONSTRAINT "Customer_salesPicId_fkey" FOREIGN KEY ("salesPicId") REFERENCES "SalesPic"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_salesPicId_fkey" FOREIGN KEY ("salesPicId") REFERENCES "SalesPic"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- DropIndex
DROP INDEX IF EXISTS "AppUser_isSalesPic_isActive_idx";

-- AlterTable
ALTER TABLE "AppUser" DROP COLUMN IF EXISTS "isSalesPic",
DROP COLUMN IF EXISTS "salesPicPosition";
