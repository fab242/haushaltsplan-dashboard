import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHomeAssistantSummary } from "./home-assistant-summary.mjs";

test("Home Assistant summary matches the dashboard monthly calculation", async () => {
  const seed = JSON.parse(await readFile(new URL("./public/dashboard/seed.json", import.meta.url), "utf8"));
  seed.months["2026-08"] = {
    actuals: {
      income: { "income-salary": { actual: 3250.27, status: "Erhalten" } },
      fixed: { "fixed-rent": { actual: 655, status: "Bezahlt" } },
      loans: {}, oneOffExpenses: {},
    },
    manualIncome: [],
    manualExpenses: [
      { id: "shop-1", date: "2026-08-18", name: "Kaufland", category: "Einkauf", amount: 30.56, actual: 30.56, status: "Bezahlt" },
    ],
    notes: "",
  };
  const summary = createHomeAssistantSummary(seed, {
    year: 2026, month: 8,
    invoices: [{ status: "pending" }],
    gmail: { enabled: true, configured: true, lastError: "" },
    version: "test",
  });
  assert.equal(summary.period.key, "2026-08");
  assert.equal(summary.kpis.incomePlan, 3250.27);
  assert.equal(summary.kpis.otherPlan, 30.56);
  assert.equal(summary.kpis.incomeActual, 3250.27);
  assert.equal(summary.counts.openInvoices, 1);
  assert.equal(summary.gmail.connected, true);
  assert.equal(summary.latestExpenses[0].name, "Kaufland");
  assert.equal(summary.categories.some((item) => item.name === "Einkauf" && item.amount === 30.56), true);
});

test("einmalige Einnahmen zählen standardmäßig nur im Ist", async () => {
  const seed = JSON.parse(await readFile(new URL("./public/dashboard/seed.json", import.meta.url), "utf8"));
  seed.recurringIncome = [{ id: "salary", name: "Gehalt", type: "Regelmäßig", amount: 3000, availabilityOffset: 0 }];
  seed.fixedCosts = [];
  seed.loans = [];
  seed.months["2026-08"] = {
    actuals: { income: { salary: { actual: 3000, status: "Erhalten" } }, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [
      { id: "sale", type: "Einmalig", name: "Verkauf", amount: 200, actual: 200, status: "Erhalten" },
      { id: "planned", type: "Einmalig", name: "Geplanter Verkauf", amount: 50, actual: 50, status: "Erhalten", includeInPlan: true },
      { id: "cash", type: "Bargeld", name: "Bargeld", amount: 80, actual: 80, status: "Erhalten" },
      { id: "transfer", type: "Umbuchung", name: "Eigenes Konto", amount: 100, actual: 100, status: "Erhalten" },
    ],
    manualExpenses: [], notes: "",
  };
  const summary = createHomeAssistantSummary(seed, { year: 2026, month: 8 });
  assert.equal(summary.kpis.recurringIncomePlan, 3000);
  assert.equal(summary.kpis.oneOffIncomePlan, 50);
  assert.equal(summary.kpis.incomePlan, 3050);
  assert.equal(summary.kpis.incomeActual, 3250);
  assert.equal(summary.kpis.recurringIncomeActual, 3000);
  assert.equal(summary.kpis.oneOffIncomeActual, 250);
  assert.equal(summary.kpis.fixedActual, 0);
  assert.equal(summary.kpis.loanActual, 0);
  assert.equal(summary.kpis.otherActual, 0);
});
