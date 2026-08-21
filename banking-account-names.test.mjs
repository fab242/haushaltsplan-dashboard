import assert from "node:assert/strict";
import test from "node:test";
import { PostgresDashboardDatabase } from "./postgres-database.mjs";

test("eigener Kontoname wird separat gespeichert", async () => {
  const calls = [];
  const database = Object.create(PostgresDashboardDatabase.prototype);
  database.pool = {
    query: async (sql, parameters) => {
      calls.push({ sql, parameters });
      return { rows: [{ account_uid: parameters[0], display_name: "Bankkonto", custom_name: parameters[1] }] };
    },
  };
  const result = await database.updateBankingAccountName("konto-1", "Haushaltskonto");
  assert.equal(result.custom_name, "Haushaltskonto");
  assert.deepEqual(calls[0].parameters, ["konto-1", "Haushaltskonto"]);
  assert.match(calls[0].sql, /SET custom_name = \$2/);
});

test("Banksynchronisierung überschreibt den eigenen Kontonamen nicht", async () => {
  let query = "";
  const database = Object.create(PostgresDashboardDatabase.prototype);
  database.pool = { query: async (sql) => { query = sql; return { rows: [] }; } };
  await database.upsertBankingAccount({ accountUid: "konto-1", sessionId: "sitzung-1", providerName: "Bank" });
  const updateClause = query.split("ON CONFLICT (account_uid) DO UPDATE SET")[1];
  assert.ok(updateClause);
  assert.doesNotMatch(updateClause, /custom_name/);
});
