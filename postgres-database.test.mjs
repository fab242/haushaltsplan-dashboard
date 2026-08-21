import test from "node:test";
import assert from "node:assert/strict";
import { PostgresDashboardDatabase } from "./postgres-database.mjs";

test("N26-Budget summiert ausschließlich N26-Konten und Unterkonten", async () => {
  let query = "";
  const database = new PostgresDashboardDatabase({
    pool: {
      async query(sql) {
        query = sql;
        return { rows: [{ account_count: 7, balance_count: 7, balance: "335.13", last_sync_at: "2026-08-21T08:00:00.000Z" }] };
      },
    },
  });

  const result = await database.n26BudgetBalance();

  assert.match(query, /LOWER\(provider_name\) LIKE 'n26%'/);
  assert.deepEqual(result, {
    available: true,
    balance: 335.13,
    accountCount: 7,
    lastSyncAt: "2026-08-21T08:00:00.000Z",
  });
});

test("N26-Budget meldet fehlende Salden ausdrücklich", async () => {
  const database = new PostgresDashboardDatabase({
    pool: { async query() { return { rows: [{ account_count: 0, balance_count: 0, balance: 0, last_sync_at: null }] }; } },
  });

  assert.deepEqual(await database.n26BudgetBalance(), {
    available: false,
    balance: 0,
    accountCount: 0,
    lastSyncAt: null,
  });
});

test("Bankübersicht lädt ohne Begrenzung alle gespeicherten Umsätze", async () => {
  const calls = [];
  const database = new PostgresDashboardDatabase({
    pool: {
      async query(sql, parameters) {
        calls.push({ sql, parameters });
        return { rows: [] };
      },
    },
  });

  await database.bankingOverview();

  const transactionQuery = calls.find((call) => /FROM haushaltsplan_banking_transaction t/.test(call.sql));
  assert.ok(transactionQuery);
  assert.deepEqual(transactionQuery.parameters, [null]);
});
