import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Fixkostenstatus zeigt das Zahlungsdatum im Statusfeld", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /fixed-payment-status/);
  assert.match(app, /fixed-payment-date/);
  assert.match(app, /record\.paymentDate \|\|= defaultReceiptDate\(\)/);
  assert.match(styles, /\.fixed-payment-status\.is-paid \.status-select/);
});

test("Monatsansicht trennt Planüberschuss, N26-Kontostand und Monatsergebnis", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /kpi\("Planüberschuss", money\(summary\.balancePlan\)/);
  assert.match(app, /kpi\("N26-Kontostand", n26Balance/);
  assert.match(app, /kpi\("Monatsergebnis", summary\.balanceActual/);
  assert.match(app, /kpiBreakdown/);
  assert.match(styles, /\.kpi-breakdown/);
  assert.match(styles, /\.kpi-grid-five/);
});

test("Bargeldeinnahmen sind grün markiert und aus den Summen ausgeschlossen", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /data-action="add-cash-income"/);
  assert.match(app, /excludeFromActual: isCash \|\| isTransfer/);
  assert.match(app, /class="is-cash-income"/);
  assert.match(styles, /\.data-table tr\.is-cash-income td/);
});

test("Einmalige Einnahmen werden nur nach ausdrücklicher Auswahl eingeplant", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  assert.match(app, /item\.includeInPlan === true/);
  assert.match(app, /data-field="includeInPlan" data-type="boolean"/);
  assert.match(app, />Im Plan</);
  assert.match(app, /type === "Umbuchung"/);
});
