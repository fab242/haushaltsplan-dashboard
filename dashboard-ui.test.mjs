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

test("Monatsansicht erklärt Plan, tatsächlichen Monat und Bankstand getrennt", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /budgetSummaryCard/);
  assert.match(app, /eyebrow: "PLAN"/);
  assert.match(app, /eyebrow: "TATSÄCHLICH"/);
  assert.match(app, /eyebrow: "BANK"/);
  assert.match(app, /summary\.oneOffIncomeActual/);
  assert.match(styles, /\.budget-summary-grid/);
  assert.match(styles, /\.budget-summary-card/);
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
  assert.match(app, />Zum Plan addieren</);
  assert.match(app, /type === "Umbuchung"/);
});
