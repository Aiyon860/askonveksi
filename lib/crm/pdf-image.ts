import "server-only";

import sharp from "sharp";

const PDF_IMAGE_MAX_PIXELS = 25_000_000;

export async function normalizePdfImage(bytes: Uint8Array, options?: { trim?: boolean }) {
  const render = (trim: boolean) => {
    let image = sharp(bytes, { limitInputPixels: PDF_IMAGE_MAX_PIXELS, failOn: "error" }).rotate();
    // Trim membuang margin satu warna (umumnya putih dari Canva) agar subjek memenuhi kotak PDF.
    if (trim) image = image.trim({ threshold: 10 });
    return image.resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer();
  };
  try {
    return new Uint8Array(await render(Boolean(options?.trim)));
  } catch (error) {
    // shortcut: gambar satu warna penuh membuat trim gagal; ulang tanpa trim, upgrade bila trim sering gagal diam-diam.
    if (!options?.trim) throw error;
    return new Uint8Array(await render(false));
  }
}
