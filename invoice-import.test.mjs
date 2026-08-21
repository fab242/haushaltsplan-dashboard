import test from "node:test";
import assert from "node:assert/strict";
import { parseInvoiceText } from "./receipt-ocr.mjs";
import { GmailInvoiceImporter } from "./gmail-invoices.mjs";

test("invoice parser extracts merchant, dates, amount and invoice number", () => {
  assert.deepEqual(parseInvoiceText(`
    Kaufland GmbH
    Rechnungsnummer: RE-2026/4711
    Rechnungsdatum 18.08.2026
    Zahlbar bis 30.08.2026
    Gesamtbetrag 30,56 EUR
  `), {
    merchant: "Kaufland",
    invoiceDate: "2026-08-18",
    dueDate: "2026-08-30",
    amount: 30.56,
    invoiceNumber: "RE-2026/4711",
  });
});

test("gmail importer stays inactive without explicit configuration", () => {
  const importer = new GmailInvoiceImporter({});
  assert.equal(importer.status().enabled, false);
  assert.equal(importer.status().running, false);
});

test("gmail connection test opens the invoice label read-only without processing messages", async () => {
  const previous = {
    enabled: process.env.GMAIL_ENABLED,
    user: process.env.GMAIL_USER,
    password: process.env.GMAIL_APP_PASSWORD,
  };
  process.env.GMAIL_ENABLED = "true";
  process.env.GMAIL_USER = "test@gmail.com";
  process.env.GMAIL_APP_PASSWORD = "example-app-password";
  const calls = [];
  class TestImporter extends GmailInvoiceImporter {
    createClient() {
      return {
        connect: async () => calls.push("connect"),
        list: async () => [{ path: this.sourceLabel }, { path: this.processedLabel }],
        mailboxOpen: async (label, options) => {
          calls.push(["mailboxOpen", label, options]);
          return { exists: 3 };
        },
        logout: async () => calls.push("logout"),
      };
    }
  }
  try {
    const importer = new TestImporter({});
    const result = await importer.testConnection();
    assert.equal(result.ok, true);
    assert.equal(result.messages, 3);
    assert.deepEqual(calls[1], ["mailboxOpen", "Haushaltsplan/Rechnungen", { readOnly: true }]);
    assert.equal(calls.some((entry) => entry === "messageMove"), false);
  } finally {
    if (previous.enabled === undefined) delete process.env.GMAIL_ENABLED; else process.env.GMAIL_ENABLED = previous.enabled;
    if (previous.user === undefined) delete process.env.GMAIL_USER; else process.env.GMAIL_USER = previous.user;
    if (previous.password === undefined) delete process.env.GMAIL_APP_PASSWORD; else process.env.GMAIL_APP_PASSWORD = previous.password;
  }
});
