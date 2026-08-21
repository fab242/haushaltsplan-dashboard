import test from "node:test";
import assert from "node:assert/strict";
import { migrateIncomeBankMatches, migrateLoanBankMatches } from "./loan-bank-match.mjs";

test("vorhandener Kredit-Hinweis wird einmalig in Buchungstext verschoben", () => {
  const source = { loans: [{ id: "credit", note: "MONATLICHE RATE 274,00 EUR" }] };
  const result = migrateLoanBankMatches(source, "2026-08-21T12:00:00.000Z");
  assert.equal(result.changed, true);
  assert.deepEqual(result.migratedIds, ["credit"]);
  assert.equal(result.data.loans[0].bankMatch, "MONATLICHE RATE 274,00 EUR");
  assert.equal(result.data.loans[0].note, "");
});

test("bestehender eigener Buchungstext bleibt unverändert", () => {
  const source = { loans: [{ id: "credit", bankMatch: "Ratenkredit", note: "Interner Hinweis" }] };
  const result = migrateLoanBankMatches(source);
  assert.equal(result.changed, false);
  assert.equal(result.data.loans[0].bankMatch, "Ratenkredit");
  assert.equal(result.data.loans[0].note, "Interner Hinweis");
});

test("Einnahmen erhalten ein separates Buchungstextfeld ohne den Hinweis zu verändern", () => {
  const source = { recurringIncome: [{ id: "salary", note: "Basiswert aus der Vorlage" }] };
  const result = migrateIncomeBankMatches(source);
  assert.equal(result.changed, true);
  assert.equal(result.data.recurringIncome[0].bankMatch, "");
  assert.equal(result.data.recurringIncome[0].note, "Basiswert aus der Vorlage");
});
