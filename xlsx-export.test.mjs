import assert from "node:assert/strict";
import test from "node:test";

await import("./public/dashboard/xlsx-export.js");

function zipEntries(bytes) {
  const decoder = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = new Map();
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = decoder.decode(bytes.slice(nameStart, nameStart + nameLength));
    entries.set(name, decoder.decode(bytes.slice(dataStart, dataStart + size)));
    offset = dataStart + size;
  }
  return entries;
}

test("Excel-Export erzeugt eine gültig strukturierte XLSX mit typisierten Datums- und Betragszellen", () => {
  const workbook = globalThis.HaushaltsplanXlsx.buildTransactionWorkbook([{
    booking_date: "2026-10-01", account_name: "Hauptkonto", provider_name: "N26",
    counterparty: "Arbeitgeber GmbH", remittance: "Gehalt Oktober", amount: 3578.91,
  }, {
    booking_date: "2026-10-02", account_name: "Hauptkonto", provider_name: "N26",
    counterparty: "DM DROGERIE", remittance: "Kartenzahlung", amount: -18.45,
  }]);
  assert.equal(new DataView(workbook.buffer).getUint32(0, true), 0x04034b50);
  const entries = zipEntries(workbook);
  assert.deepEqual([...entries.keys()].sort(), [
    "[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels",
    "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml",
  ]);
  const sheet = entries.get("xl/worksheets/sheet1.xml");
  assert.match(sheet, /<autoFilter ref="A1:G3"/);
  assert.match(sheet, /Geldeingang/);
  assert.match(sheet, /Geldausgang/);
  assert.match(sheet, /<c r="G2" s="3"><v>3578\.91<\/v><\/c>/);
  assert.match(sheet, /<c r="A2" s="2"><v>\d+(?:\.\d+)?<\/v><\/c>/);
});
