import assert from "node:assert/strict";
import test from "node:test";
import { isFixedCostDue, migrateFixedCostSchedules } from "./fixed-cost-schedule.mjs";

test("Fixkostenintervalle werden ab der ersten Fälligkeit korrekt berechnet", () => {
  const quarterly = { frequency: "quarterly", firstDue: "2026-08" };
  assert.equal(isFixedCostDue(quarterly, 2026, 8), true);
  assert.equal(isFixedCostDue(quarterly, 2026, 9), false);
  assert.equal(isFixedCostDue(quarterly, 2026, 11), true);
  assert.equal(isFixedCostDue(quarterly, 2027, 2), true);
  assert.equal(isFixedCostDue({ frequency: "yearly", firstDue: "2026-08" }, 2027, 8), true);
  assert.equal(isFixedCostDue({ frequency: "monthly", firstDue: "" }, 2026, 8), true);
  assert.equal(isFixedCostDue({ frequency: "yearly", firstDue: "" }, 2026, 8), false);
});

test("alte Jahresrücklagen werden in echten Jahresbetrag und separate Rücklage migriert", () => {
  const source = { fixedCosts: [{ id: "prime", name: "Amazon Prime (p.a.)", amount: 7.4916666667, note: "Jahresbeitrag als Monatsrücklage" }] };
  const result = migrateFixedCostSchedules(source);
  assert.equal(result.changed, true);
  assert.deepEqual(result.migratedAnnualIds, ["prime"]);
  assert.equal(result.data.fixedCosts[0].frequency, "yearly");
  assert.equal(result.data.fixedCosts[0].amount, 89.9);
  assert.equal(result.data.fixedCosts[0].monthlyReserve, 7.4916666667);
  assert.equal(result.data.fixedCosts[0].firstDue, "");
});
