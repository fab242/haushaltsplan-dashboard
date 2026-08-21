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
