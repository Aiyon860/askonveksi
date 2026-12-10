import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { effectiveRosterExtraLabel, rosterExtraLabelOrNull } from "../lib/crm/constants.ts";

const [schema, migration, form, pdf, rosterImport, template, correction] = await Promise.all([
  readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8"),
  readFile(new URL("../prisma/migrations/20261210020000_purchase_order_item_roster_extra_label/migration.sql", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/purchase-order-form.tsx", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/purchase-order-pdf.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/roster-import.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/api/crm/roster-template/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/purchase-order-correction.ts", import.meta.url), "utf8"),
]);

test("label kosong memakai generik Keterangan, label terisi dipakai apa adanya", () => {
  assert.equal(effectiveRosterExtraLabel(null), "Keterangan");
  assert.equal(effectiveRosterExtraLabel(undefined), "Keterangan");
  assert.equal(effectiveRosterExtraLabel("   "), "Keterangan");
  assert.equal(effectiveRosterExtraLabel(" Nama Punggung "), "Nama Punggung");
  assert.equal(rosterExtraLabelOrNull(""), null);
  assert.equal(rosterExtraLabelOrNull("  "), null);
  assert.equal(rosterExtraLabelOrNull(" Posisi "), "Posisi");
});

test("label tersimpan per produk sebagai kolom nullable tanpa mengubah nilai jabatan lama", () => {
  assert.match(schema, /rosterExtraLabel\s+String\?\s+@db\.VarChar\(24\)/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS "rosterExtraLabel" VARCHAR\(24\)/);
  assert.match(schema, /jabatan\s+String\?\s+@db\.VarChar\(80\)/);
});

test("form memakai placeholder generik dan judul kolom mengikuti label produk", () => {
  assert.match(form, /placeholder=\{`\$\{DEFAULT_ROSTER_EXTRA_LABEL\} \(default\)`\}/);
  assert.match(form, /name=\{`\$\{prefix\}rosterExtraLabel`\}/);
  assert.match(form, /\{rosterExtraLabel\}<\/FieldLabel>/);
  assert.doesNotMatch(form, /htmlFor=\{`roster-jabatan-\$\{item\.key\}-\$\{row\.key\}`\}>Jabatan<\/FieldLabel>/);
});

test("form roster memperkecil kolom Nama dan memperlebar kolom keterangan", () => {
  assert.match(form, /5rem_minmax\(7rem,12rem\)_minmax\(0,1fr\)_6rem_7rem/);
});

test("PDF mencetak judul kolom dari label produk dengan fallback generik", () => {
  assert.match(pdf, /const resolvedExtraLabel = effectiveRosterExtraLabel\(extraLabel\)/);
  assert.match(pdf, /header: resolvedExtraLabel/);
  assert.doesNotMatch(pdf, /header: "Jabatan"/);
});

test("import Excel menerima header kolom tambahan bebas dan template memakai header generik", () => {
  assert.match(rosterImport, /extraIndexes\.length > 1/);
  assert.match(rosterImport, /Kolom tambahan roster hanya boleh satu/);
  assert.match(rosterImport, /value === "jabatan"/);
  assert.match(template, /header: "Keterangan"/);
  assert.doesNotMatch(template, /header: "Jabatan"/);
});

test("koreksi PO mencatat perubahan label kolom roster", () => {
  assert.match(correction, /addDiff\("rosterExtraLabel", `Label kolom roster \$\{current\.name\}`/);
  assert.match(correction, /rosterExtraLabel: rosterExtraLabelOrNull\(item\.rosterExtraLabel\)/);
});
