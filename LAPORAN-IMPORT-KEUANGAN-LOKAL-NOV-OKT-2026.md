# Laporan Import Keuangan November & Oktober 2026 (Database Lokal)

Sumber: `data-keuangan/PROJECT AS BULAN NOVEMBER 2026.xlsx`
Target: database lokal Docker `askonveksi_local` (port 54322) — **Supabase production tidak disentuh**.
Importer: `data/tmp-finance/import-local.mjs` (mode `--apply` / `--verify`, idempoten, semua id baris `imp-*`).
Pemisahan order Oktober Veronica/Haifa: `data/tmp-finance/split-vh.mjs`.
Backup sebelum import: `data/backups/askonveksi_local_sebelum_import_20261203025238..dump`.

## Hasil rekonsiliasi (`node data/tmp-finance/import-local.mjs --verify`)

| Pemeriksaan | Hasil |
| --- | --- |
| Invoice buatan import (bertag) | 64 (32 Oktober + 32 November) |
| SalesOrder buatan import | 67 (32 Oktober + 35 November) |
| Total invoice Oktober | 292.495.100 (target 292.495.100, sama dengan sheet PROJECT OKT) ✔ |
| Total invoice November | 327.818.700 = 325.493.700 (sheet PROJECT) + 2.325.000 (Erwin, tidak ada di Excel) ✔ |
| HPP November (Expense kategori PROJECT) | 242.440.076 (target 242.440.076) ✔ |
| Biaya operasional (88 baris sheet OPERASIONAL) | 16.451.447 (target 16.451.447) ✔ |
| Pembayaran per order: Excel vs DB | 478.454.300 vs 478.454.300, 0 order beda ✔ |
| invoiceNo ganda | 0 |
| SO tanpa invoice / expense tanpa SO | 0 |
| Invoice: total = jumlah item + addon | 64/64 cocok |
| Header `SalesOrderCost` = jumlah `SalesOrderProductCost` = jumlah `Expense` | 34/34 cocok, total 242.440.076 |
| Work Order + 9 ProductionStep per order | 99 WO untuk 67 order, semua COMPLETED |

Data baru: 12 customer, 51 PurchaseOrder (18 order memakai PO yang sudah ada di lokal, 2 PO baru + 2 revisi R2 dari pemisahan Veronica/Haifa), 99 work order (67 order + work order jas yang pindah ke order Oktober).
Nomor dokumen lanjut dari DB: invoice `INV-AS-2026-00265…00318`, `INV-SG-2026-00264…00273`, counter sudah dipersist ke `SequenceCounter`.
Tiga invoice November memakai dokumen lama yang sudah ada (00261 Bima, 00262 Syaza, 00264 Erwin) sehingga tidak bertag import; nilai ketiganya 16.092.000 dan tetap termasuk dalam total 327.818.700.

## Pemasukan vs Project

Halaman Pemasukan menyaring order yang **sudah punya transaksi aktif**. 10 order belum punya pembayaran sehingga tidak muncul di Pemasukan, tetapi tetap tampil di Project/Workbook dengan status BELUM BAYAR:

| Invoice | Customer | Nilai |
| --- | --- | --- |
| INV-AS-2026-00288 | KOV Headlead SULA (Heru) | 12.020.000 |
| INV-AS-2026-00304 | KOV Pastry | 12.400.000 |
| INV-AS-2026-00305 | KOV Headlead Factory | 10.054.000 |
| INV-AS-2026-00306 | KOV Headlead Factory | 7.365.000 |
| INV-AS-2026-00307 | KOV Headlead Factory | 8.187.000 |
| INV-AS-2026-00308 | KOV Headlead LAB | 8.170.000 |
| INV-AS-2026-00309 | KOV Headlead LAB | 12.964.000 |
| INV-AS-2026-00310 | KOV Headlead LAB | 12.690.000 |
| INV-AS-2026-00311 | KOV Headlead LAB | 9.773.000 |
| INV-AS-2026-00312 | KOV Headlead LAB | 3.227.000 |

Total nilai order belum dibayar: **96.850.000**.

## Selisih yang berasal dari Excel (tidak diubah, hanya dicatat)

Lebih bayar (uang masuk > nilai invoice, persis seperti laporan):
KOV Heritage +2.625.000 · Kak Leo +450.000 · Kak Bima +1.495.000 · Bu Desi +2.350.000 · Tommy +362.500 · Syaza +3.000 · Monica Allste +5.550.000.

Kurang bayar / sisa: KOV Factory 3.682.500 · Kak Momo (SAGA) 50.000 · Kevin (SAGA) 580.000 · Farrel 100.000 · Bima 5.570.000 · Frakha 490.000 · Mama Nada 815.000 · KOMO 13.476.000 · Zaskia 2.270.000 · Eza 1.250.000 · Inara 2.725.000 · Adnan 6.064.000 · Kak Agil 65.000 · Wily Magenta 10.200.000 · Erwin 1.150.000 dan order KOV di atas.

## Keputusan & keterbatasan yang perlu diketahui

1. **Oktober ringkas**: 1 baris ukuran `REQ` per produk dengan qty total; bahan/warna/pola placeholder, deadline +14 hari, dicatat di `notes` "matriks ukuran menyusul". Pengecualian: Jas Haifa (`PO-AS-HAI111126-2`) dan Jas Veronica (`PO-AS-VER221126-2`) memakai matriks ukuran asli dari PO yang sudah ada. Invoice order Oktober dibuat 1:1 dengan item PO sehingga PO ↔ invoice sinkron; selisih qty PO vs Excel didokumentasikan, tidak direvisi.
2. **Oktober tanpa HPP**: rincian HPP Oktober tidak ada di Excel; HPP hanya diisi untuk November (34 order). Order Erwin (INV-AS-2026-00264) tidak ada di sheet HPP November sehingga HPP-nya kosong (status Belum Lengkap).
3. **Veronica & Haifa dipisah per bulan (sama persis dengan Excel)**: Jas Oktober kini punya invoice sendiri — Haifa `INV-AS-2026-00317` 3.875.000 dan Veronica `INV-AS-2026-00318` 3.885.000 — sementara `INV-AS-2026-00294` = 390.000 (Name Tag 26) dan `INV-AS-2026-00296` = 572.700 (Lanyard 23). Konsekuensi di PO: `PO-AS-VER221126-1` dan `PO-AS-HAI111126-1` berstatus SUPERSEDED, diganti revisi 2 yang hanya berisi aksesori, dan PO baru `PO-AS-VER221126-2` / `PO-AS-HAI111126-2` memuat Jas 22 pcs lengkap dengan matriks ukuran aslinya. Skrip: `data/tmp-finance/split-vh.mjs` (idempoten).
4. **Revisi Hega**: invoice 00263 (4.575.000) di-`SUPERSEDED`, diganti 00290 revisi 2 total 4.775.000 (termasuk addon penyesuaian 200.000). PendingDealPayment lama dihapus.
5. **Syaza**: invoice 00262 (DRAFT) diterbitkan `ISSUED` 15 Nov 2026.
6. **KOV**: memakai headlead yang ada (Factory, LAB) + 1 customer baru "KOV Pastry"; 15 baris placeholder KOV tidak dipakai. Pembayaran KOV Headlead 6.080.000 dari Headlead belum terpetakan ke order (tidak ada di laporan per-PO), jadi order KOV Headlead SULA belum punya pembayaran.
7. **Kemungkinan duplikat customer**: "Bima" (CUS-AS-000033, order November) dan "Kak Bima" (CRM-0521, order Oktober) tercatat terpisah karena tidak ada bukti keduanya orang yang sama.
8. **Urutan nomor invoice** mengikuti tanggal dibuat, sehingga invoice Oktober bernomor 265–289 dan 317–318 (dua invoice pemisahan), November 290–316.
9. **Pembayaran Haifa 1.937.000** (20 Nov 2026) sebelumnya hilang karena tergabung ke invoice November; setelah pemisahan order Oktober tercatat lunas 3.875.000 dan total pembayaran seluruh import naik dari 476.517.300 menjadi 478.454.300 sesuai SALDO AKHIR Excel.

## Cara mengulang / memeriksa

```bash
node data/tmp-finance/import-local.mjs --verify   # rekonsiliasi total & pembayaran
node data/tmp-finance/verify-all.mjs              # rincian per order, duplikat, biaya per kategori
node data/tmp-finance/verify-hpp.mjs              # HPP per order vs Excel
node data/tmp-finance/import-local.mjs --apply    # ulang import (idempoten)
node data/tmp-finance/split-vh.mjs               # cek pemisahan Oktober Veronica/Haifa
node data/tmp-finance/verify-split.mjs           # cek struktur: item, HPP, PO, work order
```
