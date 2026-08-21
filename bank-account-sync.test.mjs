import test from "node:test";
import assert from "node:assert/strict";
import { mergePlanningAccounts } from "./bank-account-sync.mjs";

test("Bankkonten ergänzen die Stammdaten und erhalten manuelle Kontonamen", () => {
  const source = [{ id: "main", name: "Hauptkonto", iban: "", usage: "Fixkosten" }];
  const first = mergePlanningAccounts(source, [{
    account_uid: "uid-main", provider_name: "N26", display_name: "Fabian Herz",
    custom_name: "Hauptkonto", iban_masked: "DE12 **** 3456", currency: "EUR",
    cash_account_type: "CACC", balance: 123.45, last_sync_at: "2026-08-21T10:00:00Z",
  }]);
  assert.equal(first.accounts.length, 1);
  assert.equal(first.accounts[0].bankingAccountUid, "uid-main");
  assert.equal(first.accounts[0].bankingBalance, 123.45);
  assert.equal(first.accounts[0].usage, "Fixkosten");

  first.accounts[0].name = "Mein Hauptkonto";
  const second = mergePlanningAccounts(first.accounts, [{
    account_uid: "uid-main", provider_name: "N26", display_name: "Fabian Herz",
    custom_name: "Hauptkonto", balance: 200, currency: "EUR",
  }]);
  assert.equal(second.accounts[0].name, "Mein Hauptkonto");
  assert.equal(second.accounts[0].bankingBalance, 200);
});
