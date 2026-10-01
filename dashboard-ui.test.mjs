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

test("Monatsansicht erklärt Budgetplan, Bankstand und Prognose getrennt", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /budgetSummaryCard/);
  assert.match(app, /eyebrow: "BUDGETPLAN"/);
  assert.match(app, /eyebrow: "BANKSTAND"/);
  assert.match(app, /eyebrow: "PROGNOSE"/);
  assert.match(app, /function forecastForMonth/);
  assert.match(app, /Übertrag aus/);
  assert.match(app, /function carryoverForMonth/);
  assert.match(app, /Einmaliger Startsaldo/);
  assert.match(app, /Nur ein explizit gepflegter Startsaldo/);
  assert.match(app, /Einmaliger Startsaldo/);
  assert.match(app, /Tatsächlicher Übertrag aus/);
  assert.match(app, /Nur ein explizit gepflegter Startsaldo/);
  assert.match(app, /data-carryover-field="period"/);
  assert.match(app, /data-carryover-field="amount"/);
  assert.match(app, /n26Accounts\.map/);
  assert.doesNotMatch(app, /Erfasste Buchungen/);
  assert.doesNotMatch(app, /Abweichung zum N26-Bankstand/);
  assert.doesNotMatch(app, /function cumulativeActualBalanceThrough/);
  assert.match(app, /Geplanter Monatsendstand/);
  assert.doesNotMatch(app, /alreadyCategorizedN26Expense/);
  assert.doesNotMatch(app, /openN26Transactions|hasOpenN26Transactions/);
  assert.doesNotMatch(app, /forecastN26Adjustment/);
  assert.match(app, /remainingLoanExpenses/);
  assert.match(app, /Noch offene Kreditraten/);
  assert.match(app, /SEPA-Mandatsreferenz/);
  assert.match(app, /mandateReference/);
  assert.match(app, /remainingFixedExpenses/);
  assert.match(app, /remainingMonthShare/);
  assert.match(app, /historicalRemainder/);
  assert.match(app, /const income = current\.incomeActual \+ openCurrentIncome/);
  assert.match(app, /const expectedBankIncome = openCurrentIncome/);
  assert.match(app, /forecast\.expectedBankIncome/);
  assert.doesNotMatch(app, /Bevorstehender Gehaltseingang/);
  assert.doesNotMatch(app, /expectedMonthEndSalary/);
  assert.match(app, /zeitanteiliger Rest/);
  assert.match(app, /N26-KI-Zuordnung/);
  assert.match(app, /Neue N26-Buchungen werden im Hintergrund/);
  assert.doesNotMatch(app, /Buchungen anzeigen|Buchung anpassen/);
  assert.doesNotMatch(app, /Noch nicht zugeordnete N26-Buchungen/);
  assert.doesNotMatch(app, /assign-unassigned-n26|assign-all-unassigned-n26/);
  assert.match(app, /function learnN26CategoryRule/);
  assert.match(app, /data\.settings\.n26CategoryRules\[key\] = entry\.category/);
  assert.match(server, /runBackgroundAutomation\("banking-sync"\)/);
  assert.match(server, /autoClassifyN26Expenses/);
  assert.match(app, /const otherPlan = 0/);
  assert.match(app, /Prognose N26-Monatsende/);
  assert.match(app, /Voraussichtlicher N26-Stand/);
  assert.match(app, /Bank-Startsaldo/);
  assert.doesNotMatch(app, /N26-Stand zu Monatsbeginn/);
  assert.match(app, /monthTransactionCount/);
  assert.match(styles, /\.budget-summary-grid/);
  assert.match(styles, /\.budget-summary-grid[\s\S]*gap: 28px/);
  assert.match(styles, /\.month-grid-layout[\s\S]*gap: 28px/);
  assert.doesNotMatch(styles, /unassigned-n26-panel/);
  assert.match(styles, /\.summary-action\.button-cash/);
  assert.match(styles, /\.budget-summary-card/);
});

test("N26-Monatsabruf fällt bei einem Fehler auf den aktuellen Saldo zurück", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  assert.match(app, /fallbackResponse = await fetch\("\/api\/banking\/n26-budget"/);
  assert.match(server, /year: url\.searchParams\.get\("year"\)/);
  assert.match(server, /__APP_VERSION__/);
  assert.doesNotMatch(server, /requestUrl\.searchParams/);
});

test("Bargeldeinnahmen sind grün markiert und aus den Summen ausgeschlossen", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /data-action="add-cash-income"/);
  assert.match(app, /excludeFromActual: isCash \|\| isTransfer/);
  assert.match(app, /class="is-cash-income"/);
  assert.match(styles, /\.data-table tr\.is-cash-income td/);
});

test("Einnahmen und weitere Ausgaben zeigen Betragsspalten ohne Eingangsspalte", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /data-field="includeInPlan"/);
  assert.doesNotMatch(app, />Zum Plan addieren</);
  assert.match(app, /<th>Konto<\/th><th>Betrag<\/th><th>Zahlung<\/th>/);
  assert.match(app, /<th>Kategorie<\/th><th>Betrag<\/th><th>Status<\/th>/);
  assert.doesNotMatch(app, /<th>Eingang<\/th>/);
  assert.match(app, /readonly-booking-text/);
  assert.doesNotMatch(app, /data-label="Beschreibung">\$\{manual \? `<input/);
  assert.match(app, /const accountName = configuredBankAccountName\(item\)/);
  assert.match(app, /function configuredBankAccountName/);
  assert.match(app, /if \(!String\(item\.bankingTransactionId \|\| ""\)\.trim\(\)\) return String/);
  assert.match(app, /return String\(item\.account \|\| "–"\)/);
  assert.match(app, /mainAccount && \(item\.kind === "income" \|\| \/\^n26\$\/i\.test/);
  assert.match(app, /\/hauptkonto\/i\.test\(String\(entry\.custom_name/);
  assert.match(app, /account\?\.custom_name \|\| account\?\.display_name \|\| transaction\?\.account_name/);
  assert.match(app, /const amountEditable = manual && !isBankManagedEntry\(item\)/);
  assert.match(app, /data-label="Betrag">\$\{amountEditable \? actualInput/);
  assert.doesNotMatch(app, /data-label="Konto">\$\{manual \? `<input/);
  assert.doesNotMatch(app, /data-label="Datum">\$\{manual \? `<input/);
  assert.match(app, /currency-input-symbol/);
  assert.match(app, /const oneOffIncomePlan = 0/);
  assert.match(app, /const otherPlan = 0/);
});

test("Kosten nach Kategorie zeigen nach Entfernung der Plan-Spalte nur Fixkosten", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  assert.match(app, /Geplante Fixkosten dieses Monats/);
  assert.match(app, /categoryBars\(model\.fixed\)/);
  assert.match(app, /Keine geplanten Ausgaben in diesem Monat/);
});

test("Neueste Umsätze lassen sich durchsuchen, nach Richtung und freiem Zeitraum filtern", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /data-banking-transaction-search/);
  assert.match(app, /data-banking-transaction-direction/);
  assert.match(app, /Geldeingänge/);
  assert.match(app, /Geldausgänge/);
  assert.match(app, /data-banking-transaction-date-from/);
  assert.match(app, /data-banking-transaction-date-to/);
  assert.match(app, /reset-banking-transaction-filters/);
  assert.match(app, /function filteredBankingTransactions/);
  assert.match(app, /searchable\.includes\(query\)/);
  assert.match(styles, /\.transaction-filter-bar/);
});

test("Neueste Umsätze exportieren ausschließlich die aktuellen Filterergebnisse als Excel", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("./public/dashboard/index.html", import.meta.url), "utf8");
  assert.match(html, /xlsx-export\.js/);
  assert.match(app, /download-banking-transactions-excel/);
  assert.match(app, /const transactions = filteredBankingTransactions/);
  assert.match(app, /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
  assert.match(app, /\.xlsx`/);
});

test("Als erhalten markiertes Gehalt im Folgemonat zählt auch ohne nachträglich gespeichertes Datum", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  assert.match(app, /expectedPeriod && !paymentDate && \(stored\.status !== "Erhalten" \|\| num\(stored\.actual\) === null\)/);
});

test("Aufklappbare Kacheln lassen sich über die gesamte Kopfzeile bedienen", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /function toggleCollapsiblePanel/);
  assert.match(app, /event\.target\.closest\("\.panel\.is-collapsible > \.panel-header"\)/);
  assert.match(app, /header && !interactive/);
  assert.match(app, /toggleCollapsiblePanel\(header\.closest\("\.panel"\)\)/);
  assert.match(styles, /\.panel\.is-collapsible > \.panel-header\s*\{\s*cursor:\s*pointer/);
});

test("Dashboard reagiert auf die tatsächlich verfügbare Inhaltsbreite", () => {
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(styles, /container-name:\s*dashboard-content/);
  assert.match(styles, /repeat\(auto-fit, minmax\(min\(100%, 310px\), 1fr\)\)/);
  assert.match(styles, /@container dashboard-content \(max-width: 1080px\)/);
  assert.match(styles, /@container dashboard-content \(max-width: 760px\)/);
  assert.match(styles, /@container dashboard-content \(min-width: 1800px\)/);
  assert.match(styles, /grid-template-columns:\s*var\(--sidebar-width\) minmax\(0, 1fr\)/);
});

test("Desktop-Seitenleiste bleibt beim Scrollen sichtbar", () => {
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.ok(styles.includes("position: fixed;"));
  assert.ok(styles.includes("left: 0;"));
  assert.ok(styles.includes("width: var(--sidebar-width);"));
  assert.ok(styles.includes("overflow-y: auto;"));
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*\.sidebar\s*\{[\s\S]*position:\s*relative/);
});

test("Typ-Dropdown nutzt das Soft-UI-Design statt des Browser-Standards", () => {
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(styles, /\.cell-select\s*\{/);
  assert.match(styles, /appearance:\s*none/);
  assert.match(styles, /background-image:\s*url\("data:image\/svg\+xml/);
  assert.match(styles, /min-height:\s*38px/);
  assert.match(styles, /\.month-table \.cell-select/);
});

test("Neurendern erhält vertikale und horizontale Listenpositionen", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(app, /function captureRenderPosition/);
  assert.match(app, /left:\s*scroller\.scrollLeft/);
  assert.match(app, /top:\s*scroller\.scrollTop/);
  assert.match(app, /scroller\.scrollLeft = stored\.left/);
  assert.match(app, /scroller\.scrollTop = stored\.top/);
  assert.match(styles, /\.data-table th[\s\S]*background:\s*#e8edf2/);
  assert.match(styles, /background-clip:\s*padding-box/);
});

test("KI-Analyse berücksichtigt bestätigte Fixkosten und zeigt nur unklare Ausgaben", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  assert.match(app, /fixedCosts: model\.fixed\.map/);
  assert.match(app, /unclearExpenses: model\.other\.filter/);
  assert.match(server, /Behandle Fixkosten mit paid=true ebenfalls als bestätigt eingezogen und erledigt/);
  assert.match(server, /kind=fixed_cost und fixedCostId aus fixedCosts/);
  assert.match(server, /Erfinde weder Fixkosten-IDs noch Kategorien/);
  assert.match(server, /vorrangig bookingText \(den originalen N26-Buchungstext\)/);
  assert.match(server, /muss einer erlaubten Kategorie ungleich Sonstiges zugeordnet werden/);
  assert.match(server, /suggestedFixedCostId \|\| item\.suggestedCategory/);
  assert.match(server, /model: "N26-Buchungstext"/);
  assert.match(server, /Antworte ausschließlich als JSON-Objekt mit summary, findings und nextSteps/);
  assert.match(app, /data-ai-summary/);
  assert.match(app, /data-ai-finding-field="detail"/);
  assert.match(app, /data-action="add-ai-finding"/);
  assert.match(app, /data-action="delete-ai-finding"/);
  assert.match(app, /closedAiAnalysisPeriod = monthKey\(ui\.month\)/);
  assert.doesNotMatch(app, /data-ai-analysis-editor/);
});

test("KI-Automatik läuft im Hintergrund, protokolliert Änderungen und bereinigt die Prognose", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./public/dashboard/styles.css", import.meta.url), "utf8");
  assert.match(server, /initialAutomation/);
  assert.match(server, /kind=loan und loanId aus loans/);
  assert.match(app, /KI-Automatik – Änderungen je Monat/);
  assert.match(app, /zeitanteiliger Rest/);
  assert.match(app, /classifiedOtherActual/);
  assert.match(styles, /\.ai-change-list/);
});

test("Weitere Ausgaben zeigen nur eine Betragssumme und KI-Automatik ist erneut ausführbar", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  assert.match(app, /data-label="Betrag">\$\{money\(summary\.otherActual\)\}/);
  assert.doesNotMatch(app, /data-label="Plan">\$\{money\(summary\.otherPlan\)\}/);
  assert.doesNotMatch(app, /data-label="Plan">\$\{money\(summary\.incomePlan\)\}/);
  assert.match(app, /data-action="run-admin-automation"/);
  assert.match(app, /\/api\/admin\/automation\/run/);
  assert.match(server, /AI_AUTOMATION_MINUTES \* 60_000/);
  assert.match(server, /runBackgroundAutomation\("startup"\)/);
});

test("Weitere Ausgaben werden automatisch synchronisiert und manuelle Einträge sind KI-geschützt", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  const reconciliation = readFileSync(new URL("./bank-reconciliation.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(app, /Durch N26 ersetzen|import-n26-expenses/);
  assert.doesNotMatch(server, /import-n26-expenses|replaceMonthExpensesFromN26/);
  assert.match(app, /refreshDataFromServer/);
  assert.match(app, /x-data-version/);
  assert.match(app, /entrySource: "receipt"/);
  assert.match(app, /entrySource: "manual"/);
  assert.match(reconciliation, /Nur echte Bankumsätze werden automatisch verändert/);
});

test("ChatGPT ist zweite KI und sämtliche Konfiguration ist im Adminpanel änderbar", () => {
  const app = readFileSync(new URL("./public/dashboard/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  const compose = readFileSync(new URL("./docker-compose.yml", import.meta.url), "utf8");
  const installer = readFileSync(new URL("./install-unraid.sh", import.meta.url), "utf8");
  assert.match(server, /OPENAI_API_KEY/);
  assert.match(server, /https:\/\/api\.openai\.com\/v1/);
  assert.match(server, /selectedAiProviders/);
  assert.match(server, /completeWithAi/);
  assert.match(server, /\/api\/admin\/settings/);
  assert.match(server, /store: false/);
  assert.match(app, /data-admin-secret="openaiApiKey"/);
  assert.match(app, /data-admin-field="aiProvider"/);
  assert.match(app, /data-action="save-admin-settings"/);
  assert.match(app, /\/api\/ai\/analyze/);
  assert.match(compose, /OPENAI_API_KEY_FILE/);
  assert.match(compose, /\.\/config:\/app\/config\s*$/m);
  assert.match(installer, /migrate_legacy_secret OPENAI_API_KEY openai_api_key/);
});
