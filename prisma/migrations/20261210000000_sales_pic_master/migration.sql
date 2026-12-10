-- Master Sales/PIC: daftar user yang boleh dipilih sebagai PIC customer,
-- dikelola Owner di Data Master. Kolom baru bersifat aditif; kolom dan data
-- lama (termasuk penugasan salesPicId existing) tidak diubah strukturnya.
ALTER TABLE "AppUser" ADD COLUMN IF NOT EXISTS "isSalesPic" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AppUser" ADD COLUMN IF NOT EXISTS "salesPicPosition" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "AppUser_isSalesPic_isActive_idx" ON "AppUser"("isSalesPic", "isActive");

-- Backfill: tandai PIC yang sudah dipakai (Customer/Opportunity) dan Michelle
-- (PIC default lama yang di-hardcode) agar pilihan PIC tidak tiba-tiba hilang.
UPDATE "AppUser" AS u
SET "isSalesPic" = true
WHERE u."isActive" = true
  AND (
    u."id" IN (SELECT "salesPicId" FROM "Customer" WHERE "salesPicId" IS NOT NULL)
    OR u."id" IN (SELECT "salesPicId" FROM "Opportunity" WHERE "salesPicId" IS NOT NULL)
    OR lower(u."name") LIKE '%michelle%'
    OR lower(u."email") LIKE '%michelle%'
  );
