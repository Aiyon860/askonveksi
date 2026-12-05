# Laporan Audit Database Supabase (Production) vs Excel November & Oktober 2026

Tanggal audit: 3 Desember 2026
Sumber data: `data-keuangan/PROJECT AS BULAN NOVEMBER 2026.xlsx`
Target audit: **Supabase production** (`aws-0-ap-southeast-2.pooler.supabase.com:5432`, project `jiefrvsgusenjnfzuzfc`)
Sifat pekerjaan: **read-only**. Tidak ada satu baris pun yang ditulis/diubah di Supabase.

---

## 1. Ringkasan eksekutif

| Pertanyaan | Jawaban hasil audit |
|---|---|
| Apakah PO November yang dibuat client benar-benar masuk Supabase? | **Ya.** Ada **18 PO final `AGREED`** (dibuat 8–26 Nov) + 8 revisi `SUPERSEDED`, semuanya brand ASKONVEKSI. |
| Berapa PO yang cocok dengan sheet PROJECT November? | **17 PO** cocok dengan 17 order November. **1 PO tidak ada di Excel** (`PO-AS-KES1261126-1-R2`, Kak Erwin Semesta, Vest 15 pcs). |
| Invoice November yang sudah ada di sistem? | **Hanya 4**: `INV-2026-00261` (Bima, ISSUED), `00262` (Syaza, masih **DRAFT**), `00263` (Hega, ISSUED), `00264` (Erwin Semesta, ISSUED – tidak ada di Excel). |
| Order November yang belum punya invoice? | **31 dari 34**. Terdiri dari 14 order yang PO-nya sudah ada + 17 order yang belum punya PO sama sekali. |
| Order November yang belum punya PO? | **17 order, Rp 243.513.000 (74,8% omzet November)**: 9 order KOV, Kak Adnan, Kak Willy Magenta, PT Nesta, dan 5 order SAGA. |
| Sheet PROJECT OKTOBER sudah masuk sistem? | **Belum sama sekali.** 32 order, Rp 292.495.100 → **0 PO, 0 invoice, 0 Sales Order**. |
| Uang masuk November sudah tercatat? | **Tidak.** `PaymentTransaction` terakhir di prod: **2 Oktober 2026** (dan itu pun pelunasan invoice September). Sepanjang November: **0 transaksi**. |
| HPP November tercatat? | **Tidak.** `Expense` terakhir di prod: **28 September 2026**. |
| Work Order? | 0 untuk PO November. Semua 407 WO lama berstatus `COMPLETED`. |

**Artinya:** kondisi sistem persis seperti yang client bilang — PO sudah masuk, tetapi seluruh rantai setelahnya (invoice → Sales Order/Pemasukan → pembayaran → HPP → work order) kosong untuk Oktober dan hampir seluruh November.

---

## 2. Kondisi Supabase saat audit

| Data | Jumlah |
|---|---|
| Customer | 616 |
| Opportunity | 482 |
| PurchaseOrder (semua brand) | 433 (26 PO dibuat sejak 1 Nov: 18 `AGREED` + 8 `SUPERSEDED`) |
| Invoice | 411 (invoice November: 3 `ISSUED` + 1 `DRAFT`) |
| SalesOrder | 407 — **terakhir dibuat 29 September 2026** |
| PaymentTransaction | 627 — **terakhir 2 Oktober 2026** |
| Expense aktif | 1.795 — **terakhir 28 September 2026** |
| Sequence invoice 2026 | 264 → invoice berikutnya **265** |

Invoice per bulan (2026): Jan 18 · Feb 17 · Mar 12 · Apr 21 · May 25 · Jun 27 · Jul 29 · Aug 36 · Sep 40 · **Okt 0** · **Nov 4**.
Sales Order per bulan: Jun 27 · Jul 29 · Aug 36 · Sep 40 · **Okt 0** · **Nov 0**.

**Lompatan yang harus disadari:** Oktober benar-benar kosong (bukan cuma November). Nomor invoice melompat dari `INV-2026-00260` (25 Sep) ke `INV-2026-00261` (16 Nov).

---

## 3. November — status tiap order (34 order, Rp 325.493.700, HPP Rp 242.440.076)

Legenda: ✅ PO+invoice · 🟡 PO ada, invoice belum · 🔴 PO belum ada.
"Kas Nov" = uang yang benar-benar masuk menurut sheet SALDO AKHIR (bukan status lunas di sheet BELUM TERBAYAR).

| # | Order | Invoice (Excel) | HPP | Qty Excel | PO di Supabase | Qty PO | Invoice di Supabase | Kas Nov | Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Kak Hega | 4.775.000 | 3.061.060 | 22 | PO-AS-HEG091126-1-R2 | 22 | 00263 ISSUED **4.575.000** | 2.275.000 | ✅ selisih −200.000 |
| 2 | Yasmin | 9.145.000 | 7.464.500 | 58 | PO-AS-YAS111126-1-R2 | **57** | — | 9.145.000 | 🟡 qty beda −1 |
| 3 | Bu Eza | 2.340.000 | 1.423.300 | 19 | PO-AS-EZA101126-1 | **21** | — | 1.090.000 | 🟡 qty beda +2 |
| 4 | Kak Bima | 9.570.000 | 7.470.164 | 46 | PO-AS-BIM111126-1 | **45** | 00261 ISSUED 9.570.000 | 4.000.000 | ✅ nominal cocok |
| 5 | Kak Shinta | 1.865.000 | 1.580.630 | 18 | PO-AS-SHI091126-1-R2 | 18 | — | 1.865.000 | 🟡 |
| 6 | Kak Veronica | 390.000 | 134.169 | 26 | PO-AS-VER221126-1 (Jas 22 + Name Tag 26) | 48 | — | 390.000 | 🟡 PO gabungan Okt+Nov |
| 7 | Kak Indah Lyfe | 4.032.000 | 2.106.725 | 48 | PO-AS-IND101126-1 | 48 | — | 4.032.000 | 🟡 |
| 8 | Kak Haifa | 572.700 | 278.480 | 23 | PO-AS-HAI111126-1 (Jas 22 + Lanyard 23) | 45 | — | 572.700 | 🟡 PO gabungan Okt+Nov |
| 9 | Kak Frakha | 990.000 | 744.000 | 6 | PO-AS-FRA101126-1 | 6 | — | 500.000 | 🟡 |
| 10 | Kak Farel | 5.060.000 | 3.311.300 | 42 | PO-AS-FAR111126-1 | 42 | — | 4.960.000 | 🟡 |
| 11 | Kak Rani | 2.575.000 | 1.538.300 | 25 | PO-AS-RAN261126-1 | 25 | — | 2.575.000 | 🟡 |
| 12 | Mamah Nada | 1.430.000 | 832.800 | 14 | PO-AS-MAN221126-1 | **15** | — | 615.000 | 🟡 qty beda +1 |
| 13 | Arco Iris (Zaskia) | 5.270.000 | 3.721.125 | 42 | PO-AS-ZAS221126-1 | 42 | — | 3.000.000 | 🟡 |
| 14 | Komo Coffe | 23.064.000 | 12.223.509 | 192 | PO-AS-KOC261126-1-R2 | **195** | — | 9.588.000 | 🟡 qty & komposisi beda |
| 15 | Kak Inara | 5.450.000 | 4.214.000 | 31 | PO-AS-INA261126-1 | 31 | — | 2.725.000 | 🟡 |
| 16 | KOV Pastry | 12.400.000 | 7.803.500 | 88 | — | — | — | 0 | 🔴 |
| 17 | Kak Syaza | 4.197.000 | 2.047.799 | 60 | PO-AS-SYA091126-1-R4 | **30** | 00262 **DRAFT** 4.197.000 | 4.200.000 | ✅ draft, Lanyard jadi add-on |
| 18 | KOV Factory kitchen | 10.054.000 | 7.113.000 | 126 | — | — | — | 0 | 🔴 |
| 19 | KOV Factory Barista | 7.365.000 | 3.570.000 | 47 | — | — | — | 0 | 🔴 |
| 20 | KOV Factory Barista | 8.187.000 | 6.738.350 | 102 | — | — | — | 0 | 🔴 |
| 21 | KOV Lab | 8.170.000 | 4.947.850 | 45 | — | — | — | 0 | 🔴 |
| 22 | KOV Lab KITCHEN | 12.964.000 | 9.499.000 | 136 | — | — | — | 0 | 🔴 |
| 23 | KOV Lab BARISTA | 12.690.000 | 9.720.160 | 132 | — | — | — | 0 | 🔴 |
| 24 | KOV Lab Pastry LAB | 9.773.000 | 6.364.510 | 69 | — | — | — | 0 | 🔴 |
| 25 | KOV Lab Pastry LAB | 3.227.000 | 1.857.000 | 23 | — | — | — | 0 | 🔴 |
| 26 | Kak Adnan | 12.128.000 | 7.051.000 | 68 | — | — | — | 6.064.000 | 🔴 |
| 27 | Kak Wily Magenta | 24.920.000 | 18.592.448 | 910 | — | — | — | 14.720.000 | 🔴 |
| 28 | PT Nesta Indo Media | 13.515.000 | 10.248.898 | 102 | — | — | — | 6.757.500 | 🔴 |
| 29 | Kak Irgy Adani | 1.255.000 | 680.330 | 15 | PO-AS-KIA261126-1 | 15 | — | 1.255.000 | 🟡 |
| 30 | (SAGA) Kak Agil | 335.000 | 269.630 | 5 | — | — | — | 335.000 | 🔴 |
| 31 | (SAGA) Kak Naufal | 3.310.000 | 2.244.792 | 29 | — | — | — | 3.210.000 | 🔴 |
| 32 | (SAGA) Kak Kevin | 8.730.000 | 5.977.100 | 85 | — | — | — | 8.150.000 | 🔴 |
| 33 | (SAGA) Womenpreneur | 130.000 | 124.000 | 1 | — | — | — | 65.000 | 🔴 |
| 34 | (SAGA) Monica Allste | 95.615.000 | 87.486.647 | 3.060 | — | — | — | **101.165.000** | 🔴 kelebihan bayar 5,55 jt |
| | **TOTAL** | **325.493.700** | **242.440.076** | | | | | **193.254.200** | |

**Rekap status:** 3 order sudah ada invoice (1 cocok nominal, 1 selisih 200 rb, 1 masih draft) · 14 order PO saja · 17 order tanpa PO.

### 3a. PO yang ada di sistem tapi tidak ada di Excel

| PO | Customer | Isi | Invoice |
|---|---|---|---|
| `PO-AS-KES1261126-1-R2` | CUS-AS-000114 kak Erwin Semesta | Vest Semesta 15 pcs | `INV-AS-2026-00264` ISSUED 2.325.000 (DP 1.175.000 masuk 27 Nov) |

Ini bukan kesalahan — hanya perlu dipastikan memang order tersendiri, karena **tidak ada di laporan Excel** sehingga omzet sistem +2.325.000 di luar 325.493.700.

---

## 4. Ketidaksesuaian PO vs Excel (ini inti "pastikan PO benar & sinkron")

| Order | PO di sistem | Excel | Dampak |
|---|---|---|---|
| Yasmin | 57 pcs | 58 pcs | Invoice dari PO otomatis 57 pcs (form invoice boleh ubah qty, tapi PO tetap 57) |
| Bu Eza | 21 pcs (ada 2 baris ukuran S: lengan panjang & pendek) | 19 pcs | Invoice 2 pcs lebih banyak dari order |
| Kak Bima | 45 pcs + add-on UPP/REQ | 46 pcs, invoice 9.570.000 | Nominal cocok, qty berbeda 1 (add-on menjelaskan) |
| Mamah Nada | 15 pcs | 14 pcs | Invoice 1 pcs lebih |
| Komo Coffe | 195 pcs, ada **TOPI 27** | 192 pcs, ada **Bordir 24**, tanpa Topi | Produk berbeda; invoice tidak akan sama komposisinya |
| Kak Syaza | Jersey 30 saja | Jersey 30 + Lanyard 30 | Lanyard dicatat sebagai add-on invoice (total sudah cocok 4.197.000) |
| Veronica | Jas 22 (Oktober) + Name Tag 26 (November) | Name Tag 26 = 390.000 | **Satu PO = satu invoice**; invoice dari aplikasi wajib memuat Jas 22 juga |
| Haifa | Jas 22 (Oktober) + Lanyard 23 (November) | Lanyard 23 = 572.700 | Sama: Jas ikut masuk invoice |

**Konsekuensi teknis yang penting** (dibaca dari kode `app/actions/crm.ts` + `lib/crm/invoice-grouping.ts`):
1. Invoice hanya bisa dibuat bila opportunity berstatus `NEGOSIASI` dan PO berstatus `AGREED` (semua 18 PO sudah memenuhi).
2. Satu PO hanya boleh punya **satu invoice terbit**; invoice terbit tidak bisa diedit (harus revisi atau batalkan).
3. Saat membuat invoice dari PO, **semua produk PO wajib muncul** di invoice (tidak bisa memilih sebagian produk), qty per baris boleh disesuaikan di form.
4. Sales Order (Pemasukan) hanya terbentuk lewat `finalizeDeal`, dan satu PO hanya boleh punya satu Sales Order.

Untuk Veronica & Haifa, tanpa keputusan, invoice November akan menagih Jas Oktober juga.

---

## 5. Oktober — status tiap order (32 order, Rp 292.495.100)

**Tidak ada satu pun PO / invoice / Sales Order.** Beberapa customer sudah ada di sistem sebagai `PROSPEK` (dibuat 26 Nov, stage FOLLOW_UP/NEGOSIASI, tanpa PO), sisanya harus dibuat.

| # | Order | Total | DP Okt | Lunas Okt | Sisa | Masuk Nov | Customer di sistem |
|---|---|---|---|---|---|---|---|
| 1 | Kak Pasha Entelmi | 1.605.000 | 0 | 1.605.000 | 0 | 0 | CRM-0013 Kak Pasha (customer lama) |
| 2 | Gibran | 130.443.000 | 0 | 130.443.000 | 0 | 0 | CRM-0029 Gibran |
| 3 | KOV Factory | 7.365.000 | 3.682.500 | 0 | 3.682.500 | 0 | CUS-AS-000100/101/102 (placeholder) |
| 4 | KOV Heritage | 5.250.000 | 5.250.000 | 0 | 0 | 2.625.000 | CRM-0504 KOV Heritage |
| 5 | Kak Najwa TETRALOGI | 20.935.000 | 10.467.500 | 0 | 10.467.500 | 10.467.500 | CUS-AS-000091 kak Najwa |
| 6 | Kak Hana | 2.187.000 | 0 | 2.187.000 | 0 | 0 | CRM-0028 Kak Hana |
| 7 | Kak Leo | 7.570.000 | 0 | 7.570.000 | 0 | 450.000 | tidak ada nama cocok |
| 8 | Kak Sasha | 840.000 | 0 | 840.000 | 0 | 0 | tidak ada nama cocok |
| 9 | Kak Amar | 4.857.000 | 0 | 4.857.000 | 0 | 0 | CRM-0515 Kak Amar PBIP |
| 10 | PT AEGIS | 240.000 | 0 | 240.000 | 0 | 0 | CRM-0008 PT AEGIS |
| 11 | PT Inti Buana | 3.330.000 | 0 | 3.330.000 | 0 | 0 | tidak ada nama cocok |
| 12 | Kak Desi | 4.535.000 | 0 | 4.535.000 | 0 | 0 | CRM-0059 Bu Desi |
| 13 | PT Nesta (azalia) | 20.760.000 | 10.380.000 | 10.380.000 | 0 | 10.380.000 | CUS-AS-000086 PT NESTA |
| 14 | Kak Monica | 5.096.000 | 0 | 5.096.000 | 0 | 0 | CRM-0005 SAGA Monica |
| 15 | Kak Abyan UNDIP | 1.800.000 | 0 | 1.800.000 | 0 | 0 | tidak ada nama cocok |
| 16 | Kak Amar (kedua) | 1.263.000 | 1.263.000 | 0 | 0 | 0 | CRM-0515 |
| 17 | Kak Haifa | 3.875.000 | 1.938.000 | 0 | 1.937.000 | 1.937.000 | CUS-AS-000032 |
| 18 | Kak Abhi | 8.365.000 | 4.258.000 | 0 | 4.107.000 | 4.107.000 | CUS-AS-000090 |
| 19 | Kak Rani | 7.300.000 | 0 | 7.300.000 | 0 | 0 | CUS-AS-000057 |
| 20 | Kak Bima | 2.650.000 | 1.000.000 | 1.650.000 | 0 | 1.495.000 | CRM-0521 |
| 21 | Kak Veronica | 3.885.000 | 1.942.500 | 1.942.500 | 0 | 1.942.500 | CUS-AS-000029 |
| 22 | Kak Kayla | 6.195.000 | 3.000.000 | 0 | 3.095.000 | 3.095.000 | CRM-0201 |
| 23 | Kak Tommy | 9.895.000 | 4.947.500 | 4.947.500 | 0 | 5.310.000 | CUS-AS-000058 |
| 24 | Bu Desi (2 produk) | 2.605.000 | 0 | 2.605.000 | 0 | 2.350.000 | CRM-0059 |
| 26 | Kak Lentera | 1.400.000 | 0 | 1.400.000 | 0 | 0 | CUS-AS-000092 |
| 27 | KOV HEAD | 12.020.000 | 0 | 0 | 12.020.000 | 0 | CUS-AS-000093..098 (headlead) |
| 28 | Kak Indah LYFE | 953.600 | 0 | 953.600 | 0 | 0 | CUS-AS-000030 |
| 29 | (SAGA) PSFF Unisula | 2.185.000 | 1.030.000 | 0 | 1.155.000 | 1.155.000 | CRM-0017 SAGA Unisula |
| 30 | (SAGA) Kak Ilham | 2.165.000 | 0 | 2.165.000 | 0 | 0 | tidak ada nama cocok |
| 31 | (SAGA) Kak Momo | 2.115.500 | 957.750 | 0 | 1.057.750 | 1.007.750 | — (deposit 100.000) |
| 32 | (SAGA) Kak Fafal | 2.025.000 | 0 | 2.025.000 | 0 | 0 | tidak ada nama cocok |
| 33 | (SAGA) Dafam | 6.785.000 | 3.392.500 | 0 | 3.392.500 | 3.392.500 | CRM-0460 Dafam |
| | **TOTAL** | **292.495.100** | **53.509.250** | **197.871.600** | **40.914.250** | **49.714.250** | |

Catatan sheet Oktober:
- Nomor 25 tidak ada di sheet (lompat 24 → 26). Jumlah order 32, total cocok dengan baris total 292.495.100.
- Sheet tidak memuat HPP/pengeluaran produksi per order (hanya kolom PENJAHIT & BERSIH). Rincian HPP Oktober tidak tersedia di file ini.
- Kolom SISA = total − DP − DEPOSIT (bukan total − semua yang sudah dibayar).
- **Potensi pencatatan ganda**: beberapa order sudah ditandai `LUNAS` di sheet Oktober tetapi uangnya masuk lagi di November: Tommy 4.947.500 + 362.500, PT Nesta 10.380.000, Veronica 1.942.500, KOV Heritage 2.625.000, Bu Desi 2.350.000, Leo 450.000, Bima 1.495.000.

---

### 5a. PO Oktober: tidak ada di Excel, dan tidak ada di sistem

Sheet `PROJECT OKT` **tidak memuat nomor PO sama sekali**. Kolomnya hanya: NO, NAMA ORDER, JENIS, JML, TOTAL INVOICE, DEPOSIT, DP, LUNAS, SISA, PENJAHIT, BERSIH. Tidak ada nomor PO, tanggal order, matriks ukuran, bahan/warna/pola, metode dekorasi, deadline, maupun HPP. (Satu-satunya kata "PO" di seluruh workbook ada di sheet CATATAN: "Lembur PO & INV" — catatan lembur, bukan nomor dokumen.)

Di Supabase: **0 PO, 0 invoice, 0 Sales Order** untuk Oktober.

Apa yang bisa dan tidak bisa diambil dari Excel untuk membuat PO di aplikasi:

| Kebutuhan PO/Invoice di aplikasi | Ada di Excel Okt? |
|---|---|
| Customer / nama order | ✅ (sebagian sudah ada di sistem) |
| Jenis produk & qty total | ✅ |
| Total invoice | ✅ |
| Nominal DP / lunas / sisa | ✅ |
| Penanda brand SAGA | ✅ (prefix "(SAGA)") |
| **Matriks ukuran (ukuran × lengan × qty)** | ❌ — wajib minimal 1 baris ber-qty untuk bisa membuat invoice |
| **Bahan, warna dasar, pola** | ❌ — wajib di form PO |
| **Metode dekorasi (min. 1)** | ❌ |
| **Deadline produksi & deadline desain** | ❌ |
| **Harga satuan per produk** | ❌ — hanya total per order |
| Tanggal order | ❌ — hanya bulan |

Kesiapan customer untuk 32 order Oktober: **7 order sudah punya customer + kartu pipeline** (KOV Factory, KOV Heritage, Najwa, Abhi, Tommy, Lentera, Indah), **25 order perlu customer/opportunity baru** (7 di antaranya customer benar-benar baru: Kak Leo, Kak Sasha, PT Inti Buana, Abyan UNDIP, Kak Ilham, Kak Momo, Kak Fafal).

Artinya Oktober **bisa** dimasukkan, tetapi tidak 100% dari Excel saja. Tiga pilihan:

- **A. Lengkapi data (paling benar):** client mengirim matriks ukuran, bahan/warna/pola, metode dekorasi, deadline, dan harga satuan per produk. PO & invoice yang tercetak akan identik dengan dokumen asli.
- **B. PO ringkas dari Excel:** 1 baris ukuran `REQ` per produk dengan qty total, bahan/warna/pola diisi keterangan yang tersedia, metode dekorasi `BORDIR/DTF` sesuai kolom HPP, deadline = akhir bulan. Cepat, tapi dokumen PO tidak mencerminkan ukuran sebenarnya → **jangan dicetak untuk customer/penjahit**; beri catatan `IMPORT-OKT-2026 · PO disusun dari laporan Excel, matriks ukuran menyusul`.
- **C. Tunggu PO asli:** kalau PO Oktober pernah dibuat di luar sistem (WA/nota), unggah dokumennya lalu saya susun dari situ.

Rekomendasi: **A untuk order besar** (Gibran 130 jt, Najwa 20,9 jt, Nesta 20,8 jt, KOV HEAD 12 jt) dan **B untuk order kecil** bila client tidak punya arsip ukuran.

## 6. Uang masuk November (sheet SALDO AKHIR) — 76 baris, Rp 272.151.450

Pemetaan otomatis (rinci ada di `data/tmp-finance/nov-payments-mapped.json`):

| Kelompok | Nilai |
|---|---|
| Order November | **193.254.200** |
| Order Oktober (dibayar di November) | **48.559.250** |
| Tagihan KOV Headlead (Montre/Sula/Heritage/Motion) | **6.080.000** |
| Invoice 264 Erwin Semesta | 1.175.000 |
| Deposit tanpa order (Bariq, Abrar, PT School, Arka, Setioko, Garapung, SIS, Pangestu) | 8.100.000 |
| Ongkir yang diterima | 537.000 |
| Order SAGA lain (event 815.000 + katalog Azizah/Ratna 605.000) | 1.420.000 |
| **Salah TF DFS** (bukan pendapatan) | 1.571.000 |
| **Tanpa keterangan** (16 Nov 100.000, 16 Nov 1.155.000, 20 Nov 10.200.000) | 11.455.000 |
| **TOTAL** | **272.151.450** |

Tanpa invoice/Sales Order, **Rp 193.254.200 + Rp 48.559.250 = Rp 241.813.450 penerimaan tidak bisa dicatat** di aplikasi (Pemasukan hanya menampilkan Sales Order yang punya invoice ISSUED + DealPayment).

---

## 7. Pertanyaan yang harus dijawab sebelum saya menulis apa pun

**A. Struktur dokumen**
1. **Harga satuan per item invoice** — Excel hanya memuat TOTAL per order (bukan harga per produk). Untuk order multi-produk (Arco 4 produk, Komo 6, KOV Pastry 3, Adnan 2, Willy 2, Nesta 2, Monica 4) harga per baris tidak bisa ditentukan. Pilihan: (a) client kirim rincian harga, (b) satu baris invoice "Paket …" dengan qty = total pcs, (c) alokasi proporsional. Rekomendasi **(a)**, sementara **(b)** bila belum ada.
2. **Hega Rp 200.000**: invoice terbit 4.575.000 (22 × 200.000 + UPP 105.000 + REQ 70.000), sedangkan Excel 4.775.000. Mana yang benar? Bila Excel benar → invoice 263 harus dibatalkan + invoice baru (tidak bisa diedit).
3. **Veronica & Haifa** — PO-nya gabungan Jas Oktober + aksesori November. Invoice November: hanya aksesori, atau Jas ikut ditagih di invoice yang sama? (Aplikasi mewajibkan semua produk PO masuk invoice.)
4. **Qty PO berbeda dari Excel** (Yasmin 57 vs 58, Eza 21 vs 19, Mamah Nada 15 vs 14, Komo 195 vs 192 + Topi vs Bordir, Bima 45 vs 46): pakai qty Excel di invoice saja, atau revisi PO dulu (menambah nomor R3 dst.)?
5. **Syaza**: PO hanya Jersey 30, Lanyard 30 masuk sebagai add-on invoice. Apakah Lanyard perlu masuk PO (revisi) supaya qty sistem = 60?
6. **Kak Erwin Semesta** (`INV-2026-00264`, 2.325.000) tidak ada di Excel. Tetap dipertahankan sebagai order tersendiri? (Rekomendasi: ya, jangan dihapus.)

**B. Cakupan Oktober**
7. Oktober diimpor juga (32 order, 292.495.100) atau hanya November dulu? Kalau hanya November, **Rp 48.559.250 pelunasan Oktober tidak bisa dicatat**. Rekomendasi: **import Oktober lebih dulu**, lalu November.
8. Untuk Oktober tidak ada data HPP per order. Apakah cukup dicatat invoice + pembayaran + Sales Order **tanpa HPP** (Total HPP/Laba di aplikasi akan 0 dan baru diisi saat data HPP tersedia)?
9. Potensi bayar ganda Oktober (Tommy, Nesta, Veronica, KOV Heritage, Bu Desi, Leo, Bima — lihat §5): uang November itu benar-benar pembayaran baru, atau sheet Oktober yang salah tandai `LUNAS`?

**C. Uang & biaya**
10. **HPP vs kas**: HPP per produk (242.440.076) dicatat sebagai biaya proyek (`Expense` kategori PROJECT, konvensi lama), dan dari sheet PENGELUARAN hanya baris **operasional Rp 16.451.447** yang diimpor (material tidak diimpor dua kali). Setuju? Kalau tidak, HPP per order akan melenceng dari Excel.
11. **Salary Rp 33.800.000** (bukan di PENGELUARAN) dicatat sebagai Expense November atau di luar sistem?
12. **Setoran tanpa order** (8,1 jt: Bariq, Abrar, PT School, Arka, Setioko 3 jt, Garapung 1,11 jt, SIS 1,07 jt, Pangestu 2,52 jt) dan **order SAGA event/katalog** (1,42 jt) dipetakan ke order mana? Model data tidak punya "deposit umum".
13. **Penerimaan tanpa keterangan** 20 Nov Rp 10.200.000 (dan 16 Nov 100.000 + 1.155.000) — ini uang siapa?
14. **Monica Allste** masuk November 101.165.000 vs invoice 95.615.000 → lebih 5.550.000. Kelebihan ini untuk apa?
15. **KOV Headlead** (Montre 2.030.000, Sula 70.000, Heritage 1.990.000, Motion 1.990.000) bukan order di Excel Oktober maupun November. Dibuatkan invoice tersendiri atau dicatat sebagai pelunasan order lama?
16. **KOV placeholder**: client membuat 15 customer "KOV LAB"/"KOV FACTORY" (CUS-AS-000099–113), satu opportunity per sub-order, tanpa PO. Sementara Excel hanya punya **9 order KOV**. Perlu keputusan: gabungkan ke 9 order tersebut, atau 15 entri itu memang 15 tagihan terpisah?
17. **Brand SAGA**: 5 order November (Agil, Naufal, Kevin, Womenpreneur, Monica Allste = Rp 108.420.000) harus dibuat di brand SAGA (`PO-SG`, `INV-SG`)? SAGA di sistem belum punya PO sejak September.

---

## 8. Rencana kerja setelah pertanyaan dijawab

Semua penulisan akan langsung ke **Supabase (production)**, jadi urutannya dibuat sangat konservatif:

- **F0 — Pengamanan**: backup logis tabel terkait (`pg_dump` skema public ke `data/backups/`), catat baseline (jumlah 9 tabel + sequence), simpan daftar ID yang akan dibuat, jalankan tanpa `--apply` dulu.
- **F1 — Dataset kanonik** (file, belum menyentuh DB): `okt-orders.json`, `nov-orders.json`, `customers.json`, `payments.json`, `expenses.json` + tabel review untuk owner.
- **F2 — Master customer**: pakai customer/opportunity yang sudah ada (17 PO November sudah lengkap); buat yang belum ada untuk 17 order tanpa PO + Oktober.
- **F3 — PO**: lengkapi 17 PO November yang belum ada (KOV 9, Adnan, Willy, Nesta, SAGA 5) + seluruh PO Oktober. Gunakan nomor dari sequence aplikasi, status `AGREED`.
- **F4 — Invoice**: 14 invoice November dari PO yang sudah ada + terbitkan `00262` (Syaza) + 17 invoice order baru + (bila disetujui) invoice Oktober. Total harus **persis 325.493.700** untuk November.
- **F5 — Sales Order + pembayaran**: `finalizeDeal` per invoice → SO ACTIVE, DealPayment, PaymentTransaction dari pemetaan kas (193.254.200 November + 48.559.250 Oktober), WO dibuat lalu ditutup `COMPLETED` agar kanban produksi tidak terisi data historis.
- **F6 — HPP**: `SalesOrderProductCost` + `Expense` PROJECT per produk (November 242.440.076).
- **F7 — Operasional**: 189 baris PENGELUARAN diklasifikasi → target 16.451.447 (material tidak diimpor ulang, kolom MANDIRI diabaikan).
- **F8 — Verifikasi**: total invoice, HPP, laba 83.053.624, expense, tidak ada nomor ganda, tidak ada FK yatim, cek halaman `/keuangan/pemasukan` & `/pengeluaran`.
- Setiap baris yang dibuat diberi penanda `IMPORT-NOV-2026` / `IMPORT-OKT-2026` agar bisa dibatalkan selektif. Script berjalan `--dry-run` (default) / `--apply` / `--verify`, satu transaksi per order.

---

## 9. Artefak audit (semua read-only)

- `data/tmp-finance/prod-master.json` — 616 customer, 482 opportunity, 411 invoice, 433 PO dari Supabase.
- `data/tmp-finance/prod-dump.json` — PO/Invoice/Payment/PendingDealPayment/Customer baru sejak Okt.
- `data/tmp-finance/prod-po-detail.json` — rincian item & ukuran tiap PO November + 15 placeholder KOV.
- `data/tmp-finance/prod-match.md` — pencocokan otomatis nama Excel → customer prod (Oktober & November).
- `data/tmp-finance/excel-orders.json`, `okt-orders.raw.json` — order November & Oktober hasil parsing Excel.
- `data/tmp-finance/nov-payments-mapped.json` — 76 penerimaan kas November + target order.
- `data/tmp-finance/prod-*.mjs` — skrip audit (koneksi read-only ke pooler Supabase).
