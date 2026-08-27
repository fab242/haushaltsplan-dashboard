import readline from "node:readline";
import { readFile } from "node:fs/promises";
import pg from "pg";

const { Pool } = pg;
const SERVER_NAME = "haushaltsplan-lesezugriff";
const SERVER_VERSION = String(JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8")).version || "unbekannt");
const MAX_TRANSACTIONS = 100;

function required(name) {
  const value = String(process.env[name] || "").trim();
  if (!value) throw new Error(`MCP-Konfiguration unvollständig: ${name} fehlt.`);
  return value;
}

function connectionConfig() {
  const sslMode = String(process.env.MCP_PGSSLMODE || "disable").trim().toLowerCase();
  return {
    host: required("MCP_PGHOST"),
    port: Number(process.env.MCP_PGPORT || 5432),
    database: required("MCP_PGDATABASE"),
    user: required("MCP_PGUSER"),
    password: required("MCP_PGPASSWORD"),
    ssl: sslMode === "disable" ? false : {},
    max: 1,
    application_name: SERVER_NAME,
  };
}

function response(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function errorResponse(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function toolText(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function monthKey(value) {
  const candidate = String(value || "").trim();
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(candidate)) {
    throw new Error("Bitte month im Format JJJJ-MM angeben, z. B. 2026-08.");
  }
  return candidate;
}

function nextMonth(key) {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

function plannedAmount(item) {
  return Number(item?.amount ?? item?.plan ?? item?.value ?? 0) || 0;
}

function compactPlanItem(item) {
  return {
    id: String(item?.id || ""),
    name: String(item?.name || item?.label || ""),
    amount: plannedAmount(item),
    dueDay: item?.dueDay ?? item?.day ?? null,
    date: item?.date ?? null,
    status: item?.status ?? null,
    actual: item?.actual ?? null,
    paymentDate: item?.paymentDate ?? null,
    category: item?.category ?? null,
  };
}

function periodParts(key) {
  const [year, month] = key.split("-").map(Number);
  return { year, month: month - 1 };
}

function periodAtOffset(year, monthIndex, offset) {
  const serial = year * 12 + monthIndex + offset;
  return { year: Math.floor(serial / 12), month: ((serial % 12) + 12) % 12 };
}

function recurringAmountForBudgetMonth(item, budgetKey) {
  let amount = plannedAmount(item);
  for (const change of Array.isArray(item?.amountSchedule) ? item.amountSchedule : []) {
    if (String(change?.from || "") > budgetKey) break;
    const next = Number(change?.amount);
    if (Number.isFinite(next)) amount = next;
  }
  return amount;
}

function fixedCostIntervalMonths(frequency) {
  return ({ monthly: 1, quarterly: 3, semiannual: 6, yearly: 12 })[frequency] || 1;
}

function fixedCostDueInMonth(item, year, monthIndex) {
  const frequency = ["monthly", "quarterly", "semiannual", "yearly"].includes(item?.frequency)
    ? item.frequency : "monthly";
  const firstDue = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(String(item?.firstDue || ""));
  if (!firstDue) return frequency === "monthly";
  const startSerial = Number(firstDue[1]) * 12 + Number(firstDue[2]) - 1;
  const targetSerial = Number(year) * 12 + monthIndex;
  const difference = targetSerial - startSerial;
  return difference >= 0 && difference % fixedCostIntervalMonths(frequency) === 0;
}

function sum(items) {
  return Math.round(items.reduce((total, item) => total + plannedAmount(item), 0) * 100) / 100;
}

function manualIncomeIsInPlan(item) {
  const type = String(item?.type || "");
  return type !== "Bargeld" && type !== "Umbuchung" && !item?.excludeFromActual && item?.includeInPlan === true;
}

async function budgetPlan(pool, args) {
  const key = monthKey(args.month);
  const { year, month: monthIndex } = periodParts(key);
  const { data, updatedAt } = await readState(pool);
  const month = data.months?.[key] || {};

  const recurringIncome = (Array.isArray(data.recurringIncome) ? data.recurringIncome : [])
    .filter((item) => {
      const availabilityOffset = item?.availabilityOffset === 0 ? 0 : 1;
      const paymentPeriod = periodAtOffset(year, monthIndex, -availabilityOffset);
      return item?.frequency !== "quarterly"
        || (Array.isArray(data.settings?.quarterMonths) ? data.settings.quarterMonths : [3, 6, 9, 12])
          .includes(paymentPeriod.month + 1);
    })
    .map((item) => ({ ...compactPlanItem(item), amount: recurringAmountForBudgetMonth(item, key) }));

  const allManualIncome = Array.isArray(month.manualIncome) ? month.manualIncome : [];
  const oneTimeIncome = allManualIncome
    .filter(manualIncomeIsInPlan)
    .map(compactPlanItem);
  const excludedIncome = allManualIncome
    .filter((item) => !manualIncomeIsInPlan(item))
    .map((item) => ({
      ...compactPlanItem(item),
      reason: String(item?.type || "") === "Bargeld" ? "Bargeld" : String(item?.type || "") === "Umbuchung" ? "Interne Umbuchung" : "Nicht zum Plan addiert",
    }));

  const fixedCosts = (Array.isArray(data.fixedCosts) ? data.fixedCosts : [])
    .filter((item) => fixedCostDueInMonth(item, year, monthIndex))
    .map(compactPlanItem);
  const loans = Array.isArray(data.loans) ? data.loans.map(compactPlanItem) : [];

  const allOtherExpenses = Array.isArray(month.manualExpenses) ? month.manualExpenses : [];
  const otherExpenses = allOtherExpenses.filter((item) => !item?.excludeFromPlan).map(compactPlanItem);
  const excludedExpenses = allOtherExpenses.filter((item) => item?.excludeFromPlan).map((item) => ({
    ...compactPlanItem(item),
    reason: "Gebuchte Ist-Ausgabe – nicht zusätzlich im Budgetplan",
  }));

  const income = Math.round((sum(recurringIncome) + sum(oneTimeIncome)) * 100) / 100;
  const expenses = Math.round((sum(fixedCosts) + sum(loans) + sum(otherExpenses)) * 100) / 100;
  return {
    month: key,
    lastUpdatedAt: updatedAt,
    calculation: {
      oneTimeStartBalance: data.settings?.carryoverBaseline ?? null,
      plannedIncome: income,
      plannedExpenses: expenses,
      plannedMonthlyChange: Math.round((income - expenses) * 100) / 100,
      note: "Dies ist exakt die Budgetplan-Logik des Dashboards. Gebuchte N26-Ist-Ausgaben mit excludeFromPlan werden bewusst nicht mitgezählt.",
    },
    income: { recurring: recurringIncome, oneTime: oneTimeIncome, excludedFromPlan: excludedIncome },
    expenses: { fixedCosts, loans, other: otherExpenses, excludedFromPlan: excludedExpenses },
  };
}

async function n26Transactions(pool, args) {
  const key = monthKey(args.month);
  const limit = Math.max(1, Math.min(MAX_TRANSACTIONS, Number(args.limit) || 50));
  const result = await pool.query(`
    SELECT
      COALESCE(t.booking_date, t.value_date)::text AS date,
      t.amount::float8 AS amount,
      t.counterparty,
      t.remittance,
      COALESCE(NULLIF(a.custom_name, ''), a.display_name) AS account_name
    FROM haushaltsplan_banking_transaction t
    JOIN haushaltsplan_banking_account a ON a.account_uid = t.account_uid
    WHERE LOWER(a.provider_name) LIKE 'n26%'
      AND COALESCE(t.booking_date, t.value_date) >= $1::date
      AND COALESCE(t.booking_date, t.value_date) < $2::date
      AND UPPER(COALESCE(t.status, '')) NOT IN ('PDNG', 'PENDING')
    ORDER BY COALESCE(t.booking_date, t.value_date), t.id
    LIMIT $3
  `, [`${key}-01`, nextMonth(key), limit]);
  return { month: key, transactions: result.rows, limitedTo: limit };
}

async function n26Balances(pool) {
  const result = await pool.query(`
    SELECT
      COALESCE(NULLIF(custom_name, ''), display_name) AS account_name,
      balance::float8 AS balance,
      currency,
      last_sync_at
    FROM haushaltsplan_banking_account
    WHERE LOWER(provider_name) LIKE 'n26%'
    ORDER BY account_name
  `);
  const accounts = result.rows;
  return {
    accounts,
    total: Math.round(accounts.reduce((total, account) => total + Number(account.balance || 0), 0) * 100) / 100,
  };
}

const readOnlySecurity = {
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  securitySchemes: [{ type: "noauth" }],
  _meta: { securitySchemes: [{ type: "noauth" }] },
};

const tools = [
  {
    name: "budgetplan_erklaeren",
    ...readOnlySecurity,
    description: "Liest die Plan-Einnahmen, Plan-Ausgaben und ihre einzelnen Quellen für einen Monat. Schreibzugriff ist ausgeschlossen.",
    inputSchema: {
      type: "object",
      properties: { month: { type: "string", description: "Monat im Format JJJJ-MM" } },
      required: ["month"],
      additionalProperties: false,
    },
  },
  {
    name: "n26_umsätze_lesen",
    ...readOnlySecurity,
    description: "Liest höchstens 100 bereits gespeicherte, nicht-pendente N26-Umsätze eines Monats. Schreibzugriff ist ausgeschlossen.",
    inputSchema: {
      type: "object",
      properties: {
        month: { type: "string", description: "Monat im Format JJJJ-MM" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximalzahl, Standard 50" },
      },
      required: ["month"],
      additionalProperties: false,
    },
  },
  {
    name: "n26_salden_lesen",
    ...readOnlySecurity,
    description: "Liest die zuletzt synchronisierten N26-Kontosalden. Schreibzugriff ist ausgeschlossen.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

async function callTool(pool, name, args) {
  if (name === "budgetplan_erklaeren") return budgetPlan(pool, args || {});
  if (name === "n26_umsätze_lesen") return n26Transactions(pool, args || {});
  if (name === "n26_salden_lesen") return n26Balances(pool);
  throw new Error(`Unbekanntes Werkzeug: ${name}`);
}

const pool = new Pool(connectionConfig());
await pool.query("SELECT 1");

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
    const id = request.id;
    let result;
    if (request.method === "initialize") {
      result = {
        protocolVersion: request.params?.protocolVersion || "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      };
    } else if (request.method === "tools/list") {
      result = { tools };
    } else if (request.method === "tools/call") {
      result = toolText(await callTool(pool, request.params?.name, request.params?.arguments));
    } else if (request.method === "ping") {
      result = {};
    } else if (id === undefined) {
      continue;
    } else {
      throw new Error(`Nicht unterstützte MCP-Methode: ${request.method}`);
    }
    if (id !== undefined) process.stdout.write(`${JSON.stringify(response(id, result))}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify(errorResponse(request?.id, -32603, error.message || "Interner Fehler"))}\n`);
  }
}

await pool.end();
