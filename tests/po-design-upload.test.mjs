import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [page, form, filePicker, actions, design] = await Promise.all([
  readFile(new URL("../app/(app)/crm/peluang/[id]/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/purchase-order-form.tsx", import.meta.url), "utf8"),
  readFile(new URL("../components/ui/file-picker.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/crm.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/design.ts", import.meta.url), "utf8"),
]);

test("form pembuatan PO menampilkan upload desain customer", () => {
  assert.match(page, /customerDesignsEditable=\{canOperate\}/);
  assert.match(form, /name={`designFiles-\$\{item\.key\}`}/);
  assert.match(form, /customerDesignsEditable = false/);
});

test("pratinjau desain baru memakai object URL dan bisa dibersihkan", () => {
  assert.match(filePicker, /onClear\?: \(\) => void;/);
  assert.match(filePicker, /onClear\?\.\(\);/);
  assert.match(form, /const \[designPreviews, setDesignPreviews\] = useState<Record<string, string\[\]>>/);
  assert.match(form, /URL\.createObjectURL\(file\)/);
  assert.match(form, /URL\.revokeObjectURL\(url\)/);
  assert.match(form, /onClear=\{\(\) => clearDesignPreviewUrls\(item\.key\)\}/);
  assert.match(form, /onChange=\{\(event\) => setDesignPreviewUrlsFor\(item\.key,/);
  assert.match(form, /Pratinjau desain/);
});

test("action buat PO memakai helper desain yang sama dengan revisi", () => {
  assert.match(actions, /async function preparePoDesignUploads\(formData: FormData, items: ParsedPoItem\[\], purchaseOrderId: string\)/);
  const create = actions.slice(actions.indexOf("export async function createPurchaseOrderDraftAction"), actions.indexOf("export async function updatePurchaseOrderDraftAction"));
  assert.match(create, /await preparePoDesignUploads\(formData, parsed\.data\.items, purchaseOrderId\)/);
  assert.match(create, /revisions: \{ create: poDesignRevisionData\(draftDesignUploads, preparedItems, actor\.id\) \}/);
  // Berkas yang sudah diunggah dilepas bila transaksi pembuatan PO gagal.
  assert.match(create, /await erpStorage\(PO_DESIGNS_BUCKET\)\.remove\(uploadedDesignPaths\)/);
  const revision = actions.slice(actions.indexOf("export async function createPurchaseOrderRevisionAction"));
  assert.match(revision, /await preparePoDesignUploads\(formData, parsed\.data\.items, purchaseOrderId\)/);
});

test("upload desain customer tidak menunggu deposit", () => {
  assert.doesNotMatch(actions, /Deposit desain belum dibayar/);
  assert.doesNotMatch(design, /assertDepositSettled/);
  assert.doesNotMatch(design, /Deposit desain belum dibayar/);
  assert.match(design, /requireActor\(DESIGN_UPLOADER_ROLES\)/);
});
