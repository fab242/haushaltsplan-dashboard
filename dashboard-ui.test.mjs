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

test("Monatsansicht zeigt N26 als Ist-Restbudget und den Monatssaldo separat", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /kpi\("Restbudget · Ist", n26Balance/);
  assert.match(app, /kpi\("Monatssaldo · Ist", summary\.balanceActual/);
  assert.match(styles, /\.kpi-grid-five/);
});

test("Bargeldeinnahmen sind grün markiert und aus den Summen ausgeschlossen", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /data-action="add-cash-income"/);
  assert.match(app, /excludeFromActual: isCash/);
  assert.match(app, /class="is-cash-income"/);
  assert.match(styles, /\.data-table tr\.is-cash-income td/);
});
