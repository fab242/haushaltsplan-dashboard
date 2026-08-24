import test from "node:test";
import assert from "node:assert/strict";
import { PostgresDashboardDatabase } from "./postgres-database.mjs";

test("N26-Budget summiert ausschließlich N26-Konten und Unterkonten", async () => {
  let query = "";
  const database = new PostgresDashboardDatabase({
    pool: {
      async query(sql) {
        query = sql;
        if (/COUNT\(\*\)::int AS account_count/.test(sql)) {
          return { rows: [{ account_count: 7, balance_count: 7, balance: "335.13", last_sync_at: "2026-08-21T08:00:00.000Z" }] };
        }
        return { rows: [{ account_uid: "main", name: "Hauptkonto", balance: 335.13 }] };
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
    accounts: [{ accountUid: "main", name: "Hauptkonto", balance: 335.13 }],
  });
});

test("N26-Budget meldet fehlende Salden ausdrücklich", async () => {
  const database = new PostgresDashboardDatabase({
    pool: { async query(sql) {
      return /COUNT\(\*\)::int AS account_count/.test(sql)
        ? { rows: [{ account_count: 0, balance_count: 0, balance: 0, last_sync_at: null }] }
        : { rows: [] };
    } },
  });

  assert.deepEqual(await database.n26BudgetBalance(), {
    available: false,
    balance: 0,
    accountCount: 0,
    lastSyncAt: null,
    accounts: [],
  });
});

test("N26-Budget rekonstruiert Monatsanfang und Monatsende aus dem aktuellen Saldo", async () => {
  const calls = [];
  const database = new PostgresDashboardDatabase({
    pool: {
      async query(sql, parameters) {
        calls.push({ sql, parameters });
        if (/COUNT\(\*\)::int AS account_count/.test(sql)) {
          return { rows: [{ account_count: 7, balance_count: 7, balance: -110.78, last_sync_at: "2026-08-21T16:07:00.000Z" }] };
        }
        if (/SELECT\s+account_uid,/.test(sql)) return { rows: [{ account_uid: "main", name: "Hauptkonto", balance: -110.78 }] };
        if (/GROUP BY a\.account_uid/.test(sql)) return { rows: [{ account_uid: "main", name: "Hauptkonto", balance: -110.78 }] };
        return { rows: [{
          month_movement: 921.05,
          later_movement: 0,
          month_transaction_count: 42,
          history_starts_at: "2026-04-21",
        }] };
      },
    },
  });

  const result = await database.n26BudgetBalance({ year: 2026, month: 8 });

  const movementCall = calls.find((call) => Array.isArray(call.parameters) && call.parameters.length === 2);
  assert.deepEqual(movementCall.parameters, ["2026-08-01", "2026-09-01"]);
  assert.equal(result.periodAvailable, true);
  assert.equal(result.openingBalance, -1031.83);
  assert.equal(result.closingBalance, -110.78);
  assert.equal(result.monthMovement, 921.05);
  assert.equal(result.monthTransactionCount, 42);
  assert.deepEqual(result.accounts, [{ accountUid: "main", name: "Hauptkonto", balance: -110.78 }]);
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

test("Bankübersicht gibt gleich benannte Buchungen mit unterschiedlichen IDs vollständig zurück", async () => {
  const transactionRows = [
    { external_id: "e429", booking_date: "2026-08-18", amount: 30, counterparty: "BAHN-BKK" },
    { external_id: "ce5e", booking_date: "2026-08-20", amount: 90, counterparty: "BAHN-BKK" },
  ];
  let queryIndex = 0;
  const database = new PostgresDashboardDatabase({
    pool: {
      async query() {
        queryIndex += 1;
        return { rows: queryIndex === 2 ? transactionRows : [] };
      },
    },
  });
  database.listBankingSessions = async () => [];

  const result = await database.bankingOverview();

  assert.deepEqual(result.transactions.map((item) => item.external_id), ["e429", "ce5e"]);
});
