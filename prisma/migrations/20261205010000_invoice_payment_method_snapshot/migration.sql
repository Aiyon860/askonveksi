-- Rekening tujuan dipilih per invoice dari Master Metode pembayaran yang berdeskripsi.
-- Teks pilihan di-snapshot di invoice agar dokumen terbit tidak berubah saat master diedit.
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "snapshotPaymentMethodLabel" VARCHAR(500);
