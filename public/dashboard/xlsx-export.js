(() => {
  "use strict";

  const encoder = new TextEncoder();

  function xml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&apos;");
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosTimestamp(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    return {
      time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
      date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    };
  }

  function header(size) {
    const bytes = new Uint8Array(size);
    return { bytes, view: new DataView(bytes.buffer) };
  }

  function concatenate(parts) {
    const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  function zip(files) {
    const timestamp = dosTimestamp();
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;
    for (const [name, content] of Object.entries(files)) {
      const nameBytes = encoder.encode(name);
      const data = encoder.encode(content);
      const checksum = crc32(data);
      const local = header(30);
      local.view.setUint32(0, 0x04034b50, true);
      local.view.setUint16(4, 20, true);
      local.view.setUint16(6, 0x0800, true);
      local.view.setUint16(8, 0, true);
      local.view.setUint16(10, timestamp.time, true);
      local.view.setUint16(12, timestamp.date, true);
      local.view.setUint32(14, checksum, true);
      local.view.setUint32(18, data.length, true);
      local.view.setUint32(22, data.length, true);
      local.view.setUint16(26, nameBytes.length, true);
      localParts.push(local.bytes, nameBytes, data);

      const central = header(46);
      central.view.setUint32(0, 0x02014b50, true);
      central.view.setUint16(4, 20, true);
      central.view.setUint16(6, 20, true);
      central.view.setUint16(8, 0x0800, true);
      central.view.setUint16(10, 0, true);
      central.view.setUint16(12, timestamp.time, true);
      central.view.setUint16(14, timestamp.date, true);
      central.view.setUint32(16, checksum, true);
      central.view.setUint32(20, data.length, true);
      central.view.setUint32(24, data.length, true);
      central.view.setUint16(28, nameBytes.length, true);
      central.view.setUint32(42, localOffset, true);
      centralParts.push(central.bytes, nameBytes);
      localOffset += local.bytes.length + nameBytes.length + data.length;
    }
    const centralDirectory = concatenate(centralParts);
    const end = header(22);
    end.view.setUint32(0, 0x06054b50, true);
    end.view.setUint16(8, Object.keys(files).length, true);
    end.view.setUint16(10, Object.keys(files).length, true);
    end.view.setUint32(12, centralDirectory.length, true);
    end.view.setUint32(16, localOffset, true);
    return concatenate([...localParts, centralDirectory, end.bytes]);
  }

  function inlineCell(reference, value, style = 0) {
    return `<c r="${reference}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  }

  function numberCell(reference, value, style = 0) {
    const number = Number(value);
    return `<c r="${reference}"${style ? ` s="${style}"` : ""}><v>${Number.isFinite(number) ? number : 0}</v></c>`;
  }

  function excelDate(value) {
    const parsed = Date.parse(`${String(value || "").slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(parsed) ? parsed / 86400000 + 25569 : null;
  }

  function buildTransactionWorkbook(transactions) {
    const headers = ["Datum", "Art", "Konto", "Bank", "Gegenpartei", "Verwendungszweck", "Betrag"];
    const rows = [
      `<row r="1" ht="22" customHeight="1">${headers.map((value, index) => inlineCell(`${String.fromCharCode(65 + index)}1`, value, 1)).join("")}</row>`,
    ];
    for (const [index, transaction] of transactions.entries()) {
      const row = index + 2;
      const date = String(transaction.booking_date || transaction.value_date || "").slice(0, 10);
      const serial = excelDate(date);
      const amount = Number(transaction.amount);
      rows.push(`<row r="${row}">${serial === null ? inlineCell(`A${row}`, date) : numberCell(`A${row}`, serial, 2)}${inlineCell(`B${row}`, amount >= 0 ? "Geldeingang" : "Geldausgang")}${inlineCell(`C${row}`, transaction.account_name || "")}${inlineCell(`D${row}`, transaction.provider_name || "")}${inlineCell(`E${row}`, transaction.counterparty || "")}${inlineCell(`F${row}`, transaction.remittance || "")}${numberCell(`G${row}`, amount, 3)}</row>`);
    }
    const lastRow = Math.max(1, transactions.length + 1);
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="13" customWidth="1"/><col min="2" max="2" width="16" customWidth="1"/><col min="3" max="4" width="20" customWidth="1"/><col min="5" max="5" width="28" customWidth="1"/><col min="6" max="6" width="48" customWidth="1"/><col min="7" max="7" width="16" customWidth="1"/></cols><sheetData>${rows.join("")}</sheetData><autoFilter ref="A1:G${lastRow}"/></worksheet>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd.mm.yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00 [$€-407]"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0B6670"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment vertical="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
    return zip({
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
      "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Umsätze" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
      "xl/styles.xml": styles,
      "xl/worksheets/sheet1.xml": sheet,
    });
  }

  globalThis.HaushaltsplanXlsx = { buildTransactionWorkbook };
})();
