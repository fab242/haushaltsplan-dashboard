import assert from "node:assert/strict";
import test from "node:test";
import { applyN26ExpenseClassifications, categoryFromN26BookingText, cleanupN26FixedCostDuplicates, importUnmatchedN26Income, n26ExpenseClassificationBatch, reconcileN26FixedCosts, reconcileN26Income, reconcileN26LoanPayments, replaceMonthExpensesWithN26 } from "./bank-reconciliation.mjs";

function household() {
  return {
    settings: { planYear: 2026 },
    accounts: [], recurringIncome: [], loans: [], oneOffExpenses: [], oneOffIncome: [],
    fixedCosts: [
      { id: "rent", name: "Miete", account: "Haushaltskonto", amount: 655 },
      { id: "netflix", name: "Netflix", account: "Haushaltskonto", amount: 4.99 },
      { id: "credit", name: "Gutschrift", account: "Haushaltskonto", amount: -10 },
    ],
    months: {},
  };
}

function transaction(overrides = {}) {
  return {
    external_id: "transaction-1",
    provider_name: "N26",
    account_name: "Haushaltskonto",
    booking_date: "2026-08-20",
    value_date: "2026-08-20",
    amount: -655,
    currency: "EUR",
    status: "BOOK",
    counterparty: "Vermieter Mustermann",
    remittance: "Monatsmiete",
    ...overrides,
  };
}

test("eindeutiger N26-Abgang setzt Fixkosten auf bezahlt und übernimmt das Buchungsdatum", () => {
  const result = reconcileN26FixedCosts(household(), [transaction()], "2026-08-20T20:00:00.000Z");
  assert.equal(result.matched, 1);
  assert.deepEqual(result.data.months["2026-08"].actuals.fixed.rent, {
    actual: 655,
    status: "Bezahlt",
    paymentDate: "2026-08-20",
    bankingProvider: "N26",
    bankingTransactionId: "transaction-1",
    bankingAccount: "Haushaltskonto",
    bankingCounterparty: "Vermieter Mustermann",
    bankingMatchedAt: "2026-08-20T20:00:00.000Z",
  });
});

test("N26-Gehalt am Monatsende wird dem verfügbaren Folgemonat zugeordnet", () => {
  const data = household();
  data.recurringIncome = [{
    id: "salary",
    name: "Gehalt",
    account: "Hauptkonto",
    frequency: "monthly",
    availabilityOffset: 1,
    amount: 3250.27,
    amountSchedule: [],
    bankMatch: "ARBEITGEBER GMBH",
  }];
  const result = reconcileN26Income(data, [transaction({
    external_id: "salary-september",
    booking_date: "2026-09-30",
    value_date: "2026-09-30",
    amount: 3250.27,
    counterparty: "Arbeitgeber GmbH",
    remittance: "Gehalt September",
  })], "2026-09-30T18:00:00.000Z");
  assert.equal(result.matched, 1);
  assert.deepEqual(result.data.months["2026-10"].actuals.income.salary, {
    actual: 3250.27,
    status: "Erhalten",
    paymentDate: "2026-09-30",
    bankingProvider: "N26",
    bankingTransactionId: "salary-september",
    bankingAccount: "Haushaltskonto",
    bankingCounterparty: "Arbeitgeber GmbH",
    bankingMatchedAt: "2026-09-30T18:00:00.000Z",
  });
});

test("COMPUTACENTER-Gehalt wird trotz variablem Betrag und Betragsentwicklung dem Folgemonat zugeordnet", () => {
  const data = household();
  data.recurringIncome = [{
    id: "salary", name: "Gehalt", account: "Hauptkonto", frequency: "monthly",
    availabilityOffset: 1, amount: 3250, amountSchedule: [{ from: "2026-08", amount: 3350 }],
    bankMatch: "COMPUTACENTER AG",
  }];
  const result = reconcileN26Income(data, [transaction({
    external_id: "salary-july", booking_date: "2026-07-31", value_date: "2026-07-31",
    amount: 3478.91, counterparty: "COMPUTACENTER AG", remittance: "LOHN / GEHALT 07-2026",
  })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-08"].actuals.income.salary.actual, 3478.91);
  assert.equal(result.data.months["2026-08"].actuals.income.salary.paymentDate, "2026-07-31");
  assert.equal(data.recurringIncome[0].amountSchedule[0].amount, 3350);
});

test("eindeutiger Buchungstext ersetzt einen unvollständigen alten Gehaltswert", () => {
  const data = household();
  data.recurringIncome = [{
    id: "income-salary", name: "Gehalt", account: "Privatkonto", frequency: "monthly",
    availabilityOffset: 1, amount: 3250.27, amountSchedule: [], bankMatch: "Lohn/Gehalt 10009028",
  }];
  data.months["2026-08"] = {
    actuals: {
      income: { "income-salary": { actual: 3250.27, status: "Erhalten" } },
      fixed: {}, loans: {}, oneOffExpenses: {},
    },
    manualIncome: [], manualExpenses: [], notes: "",
  };
  const result = reconcileN26Income(data, [transaction({
    external_id: "salary-july", booking_date: "2026-07-30", value_date: "2026-07-30",
    amount: 3306.28, counterparty: "COMPUTACENTER AG +", remittance: "Lohn/Gehalt 10009028/202607",
    account_name: "Hauptkonto",
  })], "2026-08-21T15:00:00.000Z");
  assert.equal(result.matched, 1);
  assert.deepEqual(result.data.months["2026-08"].actuals.income["income-salary"], {
    actual: 3306.28,
    status: "Erhalten",
    paymentDate: "2026-07-30",
    bankingProvider: "N26",
    bankingTransactionId: "salary-july",
    bankingAccount: "Hauptkonto",
    bankingCounterparty: "COMPUTACENTER AG +",
    bankingMatchedAt: "2026-08-21T15:00:00.000Z",
  });
});

test("bereits als einmalig importiertes Juli-Gehalt wird nachträglich dem August-Gehalt zugeordnet", () => {
  const data = household();
  data.recurringIncome = [{
    id: "salary", name: "Gehalt", account: "Privatkonto", frequency: "monthly",
    availabilityOffset: 1, amount: 3250.27, amountSchedule: [], bankMatch: "COMPUTACENTER AG",
  }];
  data.months["2026-07"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [{
      id: "n26-income-salary-july", name: "COMPUTACENTER AG", amount: 3301.42,
      actual: 3301.42, status: "Erhalten", date: "2026-07-31", paymentDate: "2026-07-31",
      bankingTransactionId: "salary-july",
    }],
    manualExpenses: [], notes: "",
  };
  const result = reconcileN26Income(data, [transaction({
    external_id: "salary-july", booking_date: "2026-07-31", value_date: "2026-07-31",
    amount: 3301.42, counterparty: "COMPUTACENTER AG", remittance: "Lohn Juli 2026",
  })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-07"].manualIncome.length, 0);
  assert.equal(result.data.months["2026-08"].actuals.income.salary.status, "Erhalten");
  assert.equal(result.data.months["2026-08"].actuals.income.salary.paymentDate, "2026-07-31");
  assert.equal(result.data.months["2026-08"].actuals.income.salary.actual, 3301.42);
});

test("früher im Juli zugeordnetes regelmäßiges Gehalt wird nach Umstellung auf Folgemonat in August verschoben", () => {
  const data = household();
  data.recurringIncome = [{
    id: "salary", name: "Gehalt", account: "Privatkonto", frequency: "monthly",
    availabilityOffset: 1, amount: 3250.27, amountSchedule: [], bankMatch: "COMPUTACENTER AG",
  }];
  data.months["2026-07"] = {
    actuals: {
      income: { salary: {
        actual: 3298.14, status: "Erhalten", paymentDate: "2026-07-31",
        bankingProvider: "N26", bankingTransactionId: "salary-july-old",
      } },
      fixed: {}, loans: {}, oneOffExpenses: {},
    },
    manualIncome: [], manualExpenses: [], notes: "",
  };
  const result = reconcileN26Income(data, [transaction({
    external_id: "salary-july-old", booking_date: "2026-07-31", value_date: "2026-07-31",
    amount: 3298.14, counterparty: "COMPUTACENTER AG", remittance: "LOHN 07/2026",
  })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-07"].actuals.income.salary, undefined);
  assert.equal(result.data.months["2026-08"].actuals.income.salary.status, "Erhalten");
  assert.equal(result.data.months["2026-08"].actuals.income.salary.paymentDate, "2026-07-31");
  assert.equal(result.data.months["2026-08"].actuals.income.salary.actual, 3298.14);
});

test("Gehalt wird anhand des Lohntexts auch bei abweichendem Betrag erkannt", () => {
  const data = household();
  data.recurringIncome = [{
    id: "salary", name: "Gehalt", frequency: "monthly", availabilityOffset: 1,
    amount: 3250.27, amountSchedule: [], bankMatch: "",
  }];
  const result = reconcileN26Income(data, [transaction({
    external_id: "salary-semantic", booking_date: "2026-07-31", value_date: "2026-07-31",
    amount: 3412.88, counterparty: "COMPUTACENTER AG", remittance: "Gehalt Juli",
  })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-08"].actuals.income.salary.actual, 3412.88);
});

test("unbekannte N26-Gutschrift wird als einmalige Einnahme im Buchungsmonat importiert", () => {
  const data = household();
  const result = importUnmatchedN26Income(data, [transaction({
    external_id: "private-sale", booking_date: "2026-07-29", value_date: "2026-07-29",
    amount: 120, counterparty: "Max Mustermann", remittance: "Playmobil",
  })], "2026-08-21T12:00:00.000Z");
  assert.equal(result.imported, 1);
  assert.deepEqual(result.data.months["2026-07"].manualIncome[0], {
    id: "n26-income-private-sale", type: "Einmalig", name: "Max Mustermann",
    account: "Haushaltskonto", date: "2026-07-29", paymentDate: "2026-07-29",
    amount: 120, actual: 120, status: "Erhalten", note: "Playmobil",
    bankingProvider: "N26", bankingTransactionId: "private-sale",
    bankingAccount: "Haushaltskonto", bankingCounterparty: "Max Mustermann",
    importedAt: "2026-08-21T12:00:00.000Z",
  });
});

test("interne N26-Gutschrift wird nicht als einmalige Einnahme importiert", () => {
  const result = importUnmatchedN26Income(household(), [
    transaction({ external_id: "transfer-out", account_uid: "main", account_name: "Hauptkonto", amount: -300, remittance: "Von Hauptkonto nach Haushaltskonto" }),
    transaction({ external_id: "transfer-in", account_uid: "space", account_name: "Haushaltskonto", amount: 300, remittance: "Von Hauptkonto nach Haushaltskonto" }),
  ]);
  assert.equal(result.imported, 0);
});

test("gleicher Betrag auf verschiedenen N26-Konten ist ohne Transferhinweis keine Umbuchung", () => {
  const result = importUnmatchedN26Income(household(), [
    transaction({ external_id: "shop", account_uid: "household", account_name: "Haushaltskonto", amount: -50, counterparty: "Supermarkt" }),
    transaction({ external_id: "deposit", account_uid: "main", account_name: "Hauptkonto", amount: 50, counterparty: "Fabian Herz", remittance: "Auszahlung" }),
  ]);
  assert.equal(result.imported, 1);
  assert.equal(result.data.months["2026-08"].manualIncome[0].bankingTransactionId, "deposit");
});

test("eindeutige manuelle Einnahme wird mit passender N26-Gutschrift zusammengeführt", () => {
  const data = household();
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [{ id: "lightburn", type: "Einmalig", name: "Lightburn 1 Lizenz", date: "2026-08-17", amount: 52, actual: 52, status: "Erhalten" }],
    manualExpenses: [], notes: "",
  };
  const result = importUnmatchedN26Income(data, [transaction({
    external_id: "paypal-52", booking_date: "2026-08-16", value_date: "2026-08-16",
    amount: 52, counterparty: "PAYPAL", remittance: "INSTANT TRANSFER",
  })]);
  assert.equal(result.imported, 0);
  assert.equal(result.mergedDuplicateIncome, 1);
  assert.equal(result.data.months["2026-08"].manualIncome.length, 1);
  assert.equal(result.data.months["2026-08"].manualIncome[0].name, "Lightburn 1 Lizenz");
  assert.equal(result.data.months["2026-08"].manualIncome[0].bankingTransactionId, "paypal-52");
});

test("bereits doppelt gespeicherte PayPal-Einnahme wird nachträglich zusammengeführt", () => {
  const data = household();
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [
      { id: "lightburn", type: "Einmalig", name: "Lightburn 1 Lizenz", date: "2026-08-17", amount: 52, actual: 52, status: "Erhalten" },
      { id: "n26-income-paypal-52", type: "Einmalig", name: "PAYPAL", date: "2026-08-16", paymentDate: "2026-08-16", amount: 52, actual: 52, status: "Erhalten", bankingProvider: "N26", bankingTransactionId: "paypal-52", bankingAccount: "Hauptkonto" },
    ],
    manualExpenses: [], notes: "",
  };
  const result = importUnmatchedN26Income(data, [transaction({ external_id: "paypal-52", booking_date: "2026-08-16", value_date: "2026-08-16", amount: 52, counterparty: "PAYPAL" })]);
  assert.equal(result.mergedDuplicateIncome, 1);
  assert.equal(result.data.months["2026-08"].manualIncome.length, 1);
  assert.equal(result.data.months["2026-08"].manualIncome[0].bankingTransactionId, "paypal-52");
});

test("N26-Aufrundungsregeln werden nicht als Einnahme importiert und rückwirkend entfernt", () => {
  const data = household();
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [{
      id: "n26-income-roundup-old",
      name: "5x Aufrundungsregel",
      note: "5x Aufrundungsregel",
      amount: 1.75,
      actual: 1.75,
      status: "Erhalten",
      bankingProvider: "N26",
      bankingTransactionId: "roundup-old",
    }],
    manualExpenses: [], notes: "",
  };
  const result = importUnmatchedN26Income(data, [transaction({
    external_id: "roundup-new",
    account_uid: "n26-space",
    account_name: "Tattoo",
    amount: 2.5,
    counterparty: "",
    remittance: "5x Aufrundungsregel",
  })]);
  assert.equal(result.imported, 0);
  assert.equal(result.removedInternalIncome, 1);
  assert.deepEqual(result.data.months["2026-08"].manualIncome, []);
});

test("manuelle Einnahmen bleiben vom N26-Abgleich unberührt", () => {
  const data = household();
  data.recurringIncome = [{ id: "salary", name: "Gehalt", frequency: "monthly", availabilityOffset: 0, amount: 3000, bankMatch: "GEHALT" }];
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [{ id: "manual", name: "Privatverkauf", amount: 50, actual: 50, status: "Erhalten" }],
    manualExpenses: [], notes: "",
  };
  const result = reconcileN26Income(data, [transaction({ amount: 3000, counterparty: "Arbeitgeber", remittance: "Gehalt" })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-08"].manualIncome[0].name, "Privatverkauf");
});

test("mehrdeutige Beträge werden ohne eindeutigen Banktext nicht automatisch zugeordnet", () => {
  const data = household();
  data.fixedCosts.push({ id: "other", name: "Andere Miete", account: "Haushaltskonto", amount: 655 });
  const result = reconcileN26FixedCosts(data, [transaction({ counterparty: "Unbekannt", remittance: "Lastschrift" })]);
  assert.equal(result.matched, 0);
});

test("bereits manuell gepflegte Ist-Werte und vorgemerkte Umsätze bleiben unverändert", () => {
  const data = household();
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: { rent: { actual: 650, status: "Bezahlt" } }, loans: {}, oneOffExpenses: {} },
    manualIncome: [], manualExpenses: [], notes: "",
  };
  const result = reconcileN26FixedCosts(data, [
    transaction(),
    transaction({ external_id: "pending", amount: -4.99, status: "PDNG", counterparty: "Netflix" }),
  ]);
  assert.equal(result.matched, 0);
  assert.equal(result.data.months["2026-08"].actuals.fixed.rent.actual, 650);
});

test("manuell als bezahlt markierter Planbetrag wird nachträglich mit N26-Datum verknüpft", () => {
  const data = household();
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: { rent: { actual: 655, status: "Bezahlt" } }, loans: {}, oneOffExpenses: {} },
    manualIncome: [], manualExpenses: [], notes: "",
  };
  const result = reconcileN26FixedCosts(data, [transaction()]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-08"].actuals.fixed.rent.paymentDate, "2026-08-20");
  assert.equal(result.data.months["2026-08"].actuals.fixed.rent.bankingTransactionId, "transaction-1");
});

test("derselbe Bankumsatz wird nicht in einem späteren Lauf erneut verwendet", () => {
  const first = reconcileN26FixedCosts(household(), [transaction()]);
  const second = reconcileN26FixedCosts(first.data, [transaction()]);
  assert.equal(first.matched, 1);
  assert.equal(second.matched, 0);
});

test("quartalsweise Fixkosten werden nur im vorgesehenen Abbuchungsmonat zugeordnet", () => {
  const data = household();
  data.fixedCosts = [{
    id: "broadcast",
    name: "Rundfunkbeitrag",
    account: "Haushaltskonto",
    amount: 55.08,
    frequency: "quarterly",
    firstDue: "2026-07",
    bankMatch: "alter nicht passender Buchungstext",
    bankMatch: "ARD ZDF",
  }];
  const wrongMonth = reconcileN26FixedCosts(data, [transaction({
    external_id: "broadcast-august",
    amount: -55.08,
    counterparty: "ARD ZDF Beitragsservice",
  })]);
  assert.equal(wrongMonth.matched, 0);

  const dueMonth = reconcileN26FixedCosts(data, [transaction({
    external_id: "broadcast-october",
    booking_date: "2026-10-15",
    value_date: "2026-10-15",
    amount: -55.08,
    counterparty: "ARD ZDF Beitragsservice",
  })]);
  assert.equal(dueMonth.matched, 1);
  assert.equal(dueMonth.data.months["2026-10"].actuals.fixed.broadcast.paymentDate, "2026-10-15");
});

test("Rundfunkbeitrag wird über den Beitragsservice auch bei abweichendem Betrag erkannt", () => {
  const data = household();
  data.fixedCosts = [{
    id: "broadcast",
    name: "Rundfunk ARD, ZDF, DRadio",
    account: "Haushaltskonto",
    amount: 18.36,
  }];
  const result = reconcileN26FixedCosts(data, [transaction({
    external_id: "broadcast-payment",
    amount: -55.08,
    counterparty: "ARD ZDF Deutschlandradio Beitragsservice",
    remittance: "Rundfunkbeitrag",
  })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-08"].actuals.fixed.broadcast.actual, 55.08);
  assert.equal(result.data.months["2026-08"].actuals.fixed.broadcast.bankingTransactionId, "broadcast-payment");
});

test("Rundfunkbeitrag wird unabhängig vom Planmonat aus Weitere Ausgaben herausgehalten", () => {
  const data = household();
  data.fixedCosts = [{
    id: "broadcast",
    name: "Rundfunk ARD, ZDF, DRadio",
    account: "Haushaltskonto",
    amount: 55.08,
    frequency: "quarterly",
    firstDue: "2026-07",
  }];
  const result = replaceMonthExpensesWithN26(data, [transaction({
    external_id: "broadcast-august",
    amount: -55.08,
    counterparty: "ARD ZDF Deutschlandradio Beitragsservice",
  })], { year: 2026, month: 8 });
  assert.equal(result.excludedFixedCosts, 1);
  assert.equal(result.imported, 0);
});

test("August-Ausgaben werden durch N26-Abgänge ersetzt und Fixkostenumsätze ausgeschlossen", () => {
  const data = household();
  data.categories = ["Einkauf", "Sonstiges"];
  data.months["2026-08"] = {
    actuals: {
      income: {}, loans: {}, oneOffExpenses: {},
      fixed: { rent: { actual: 655, status: "Bezahlt", bankingTransactionId: "fixed-transaction" } },
    },
    manualIncome: [],
    manualExpenses: [{ id: "old", name: "Alter Eintrag", amount: 12 }],
    notes: "",
  };
  const result = replaceMonthExpensesWithN26(data, [
    transaction({ external_id: "fixed-transaction" }),
    transaction({ external_id: "shop", amount: -23.45, counterparty: "Drogerie", remittance: "Kartenzahlung" }),
    transaction({ external_id: "credit", amount: 50, counterparty: "Gutschrift" }),
    transaction({ external_id: "september", booking_date: "2026-09-01", amount: -8 }),
  ], { year: 2026, month: 8, importedAt: "2026-08-20T21:00:00.000Z" });
  assert.equal(result.removed, 1);
  assert.equal(result.imported, 1);
  assert.equal(result.excludedFixedCosts, 1);
  assert.deepEqual(result.data.months["2026-08"].manualExpenses[0], {
    id: "n26-expense-shop",
    date: "2026-08-20",
    name: "Drogerie",
    category: "Sonstiges",
    amount: 23.45,
    actual: 23.45,
    status: "Bezahlt",
    note: "Kartenzahlung",
    bankingProvider: "N26",
    bankingTransactionId: "shop",
    bankingAccount: "Haushaltskonto",
    bankingCounterparty: "Drogerie",
    categorySource: "pending-ai",
    importedAt: "2026-08-20T21:00:00.000Z",
  });
});

test("interne Umbuchungen zwischen eigenen N26-Konten werden nicht als Ausgabe importiert", () => {
  const data = household();
  const result = replaceMonthExpensesWithN26(data, [
    transaction({
      external_id: "internal-debit",
      account_uid: "n26-main",
      account_name: "Hauptkonto",
      amount: -300,
      counterparty: "Haushaltskonto",
      remittance: "Von Hauptkonto nach Haushaltskonto",
    }),
    transaction({
      external_id: "internal-credit",
      account_uid: "n26-household",
      account_name: "Haushaltskonto",
      booking_date: "2026-08-21",
      value_date: "2026-08-21",
      amount: 300,
      counterparty: "Hauptkonto",
      remittance: "Von Hauptkonto nach Haushaltskonto",
    }),
    transaction({
      external_id: "real-expense",
      account_uid: "n26-main",
      amount: -29.95,
      counterparty: "Supermarkt",
    }),
  ], { year: 2026, month: 8 });
  assert.equal(result.excludedInternalTransfers, 1);
  assert.equal(result.imported, 1);
  assert.equal(result.data.months["2026-08"].manualExpenses[0].bankingTransactionId, "real-expense");
});

test("eine Gutschrift auf demselben N26-Konto gilt nicht als interne Umbuchung", () => {
  const data = household();
  const result = replaceMonthExpensesWithN26(data, [
    transaction({ external_id: "debit", account_uid: "n26-main", amount: -50, counterparty: "Haendler" }),
    transaction({ external_id: "refund", account_uid: "n26-main", amount: 50, counterparty: "Erstattung" }),
  ], { year: 2026, month: 8 });
  assert.equal(result.excludedInternalTransfers, 0);
  assert.equal(result.imported, 1);
});

test("bereits importierter Rundfunkbeitrag wird rückwirkend zu den Fixkosten verschoben", () => {
  const data = household();
  data.fixedCosts = [{
    id: "fixed-gez",
    name: "Rundfunk ARD, ZDF, DRadio",
    account: "Haushaltskonto",
    amount: 55.08,
    frequency: "quarterly",
    firstDue: "2026-08",
    bankMatch: "Beitragsnr. 652356977 Aenderungen ganz bequem: www.rundfunkbeitrag.de",
  }];
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [],
    manualExpenses: [{
      id: "n26-expense-broadcast",
      date: "2026-08-17",
      name: "Rundfunk ARD, ZDF, DRadio",
      note: "Rundfunk 07.2026 - 09.2026 Beitragsnr. 652356977 Aenderungen ganz bequem: www.rundfunkbeitrag.de",
      actual: 55.08,
      amount: 55.08,
      status: "Bezahlt",
      category: "Sonstiges",
      bankingAccount: "Haushaltskonto",
      bankingProvider: "N26",
      bankingTransactionId: "broadcast-payment",
    }],
    notes: "",
  };
  const result = cleanupN26FixedCostDuplicates(data, "2026-08-21T08:00:00.000Z");
  assert.equal(result.cleaned, 1);
  assert.equal(result.data.months["2026-08"].manualExpenses.length, 0);
  assert.deepEqual(result.data.months["2026-08"].actuals.fixed["fixed-gez"], {
    actual: 55.08,
    status: "Bezahlt",
    paymentDate: "2026-08-17",
    bankingProvider: "N26",
    bankingTransactionId: "broadcast-payment",
    bankingAccount: "Haushaltskonto",
    bankingCounterparty: "Rundfunk ARD, ZDF, DRadio",
    bankingMatchedAt: "2026-08-21T08:00:00.000Z",
    bankingMatchSource: "master-data",
  });
});

test("eindeutige N26-Kreditrate wird als bezahlt markiert", () => {
  const data = household();
  data.loans = [
    { id: "loan-small", name: "PayPal", amount: 64.31 },
    { id: "loan-credit", name: "Easybank Kredit", amount: 274 },
  ];
  const result = reconcileN26LoanPayments(data, [transaction({
    external_id: "loan-payment",
    amount: -274,
    counterparty: "Fabian Herz",
    remittance: "Ihr Barclaycard Ratenkredit MONATLICHE RATE 274,00 EUR",
  })], "2026-08-21T09:00:00.000Z");
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-08"].actuals.loans["loan-credit"].actual, 274);
  assert.equal(result.data.months["2026-08"].actuals.loans["loan-credit"].paymentDate, "2026-08-20");
});

test("SEPA-Mandatsreferenz ordnet eine variable Kreditrate eindeutig zu", () => {
  const data = household();
  data.loans = [
    { id: "loan-a", name: "Kredit A", account: "Hauptkonto", amount: 200, mandateReference: "MANDAT-A" },
    { id: "loan-b", name: "Kredit B", account: "Hauptkonto", amount: 300, mandateReference: "MANDAT-B" },
  ];
  const result = reconcileN26LoanPayments(data, [transaction({
    external_id: "variable-loan-payment", booking_date: "2026-09-20", value_date: "2026-09-20",
    amount: -217.63, counterparty: "Kreditgeber", remittance: "Rate", mandate_reference: "MANDAT-B",
  })], "2026-09-20T12:00:00.000Z");
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-09"].actuals.loans["loan-b"].actual, 217.63);
  assert.equal(result.data.months["2026-09"].actuals.loans["loan-b"].bankingMandateReference, "MANDAT-B");
});

test("eigener Buchungstext trennt zwei gleich hohe Kreditraten sicher", () => {
  const data = household();
  data.loans = [
    { id: "loan-a", name: "Kredit A", amount: 100, bankMatch: "VERTRAG 4711" },
    { id: "loan-b", name: "Kredit B", amount: 100, bankMatch: "VERTRAG 8150" },
  ];
  const result = reconcileN26LoanPayments(data, [transaction({
    external_id: "loan-b-payment",
    amount: -100,
    counterparty: "Kreditgeber",
    remittance: "MONATLICHE RATE VERTRAG 8150",
  })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-08"].actuals.loans["loan-a"], undefined);
  assert.equal(result.data.months["2026-08"].actuals.loans["loan-b"].bankingTransactionId, "loan-b-payment");
});

test("bereits importierte Kreditrate wird aus Weitere Ausgaben entfernt", () => {
  const data = household();
  data.loans = [
    { id: "loan-small", name: "PayPal", amount: 64.31 },
    { id: "loan-credit", name: "Easybank Kredit", amount: 274 },
  ];
  data.months["2026-08"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [],
    manualExpenses: [{
      id: "n26-expense-loan",
      date: "2026-08-03",
      name: "Fabian Herz",
      note: "Ihr Barclaycard Ratenkredit MONATLICHE RATE 274,00 EUR",
      actual: 274,
      amount: 274,
      status: "Bezahlt",
      bankingAccount: "Hauptkonto",
      bankingProvider: "N26",
      bankingTransactionId: "loan-payment",
    }],
    notes: "",
  };
  const result = cleanupN26FixedCostDuplicates(data, "2026-08-21T09:00:00.000Z");
  assert.equal(result.cleaned, 1);
  assert.equal(result.data.months["2026-08"].manualExpenses.length, 0);
  assert.equal(result.data.months["2026-08"].actuals.loans["loan-credit"].bankingTransactionId, "loan-payment");
});


test("bloßer Kreditkartenname schließt eine variable Rate nicht", () => {
  const data = household();
  data.loans = [{ id: "amazon-visa", name: "Amazon Visa", amount: 124.27, bankMatch: "AMAZON VISA" }];
  const result = reconcileN26LoanPayments(data, [transaction({
    external_id: "amazon-partial",
    booking_date: "2026-09-03",
    value_date: "2026-09-03",
    amount: -12.80,
    counterparty: "Amazon Visa",
    remittance: "Teilzahlung",
  })]);
  assert.equal(result.matched, 0);
  assert.equal(result.data.months["2026-09"]?.actuals.loans["amazon-visa"], undefined);
});

test("variable Kreditkartenabrechnung wird mit hinterlegtem Banktext übernommen", () => {
  const data = household();
  data.loans = [{ id: "amazon-visa", name: "Amazon Visa", amount: 124.27, bankMatch: "AMAZON VISA" }];
  const result = reconcileN26LoanPayments(data, [transaction({
    external_id: "amazon-statement",
    booking_date: "2026-09-30",
    value_date: "2026-09-30",
    amount: -88.42,
    counterparty: "Amazon Visa",
    remittance: "BILLCOLL20260824100008075599,DDCOLL20260824USM007017295",
  })]);
  assert.equal(result.matched, 1);
  assert.equal(result.data.months["2026-09"].actuals.loans["amazon-visa"].actual, 88.42);
});

test("falsch automatisch als bezahlt markierte Teilrate wird wieder geöffnet", () => {
  const data = household();
  data.loans = [{ id: "amazon-visa", name: "Amazon Visa", amount: 124.27 }];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: {}, loans: {
      "amazon-visa": {
        actual: 12.80,
        status: "Bezahlt",
        paymentDate: "2026-09-03",
        bankingProvider: "N26",
        bankingTransactionId: "amazon-partial",
      },
    }, oneOffExpenses: {} },
    manualIncome: [], manualExpenses: [], notes: "",
  };
  const result = reconcileN26LoanPayments(data, []);
  assert.equal(result.matched, 0);
  assert.equal(result.clearedInvalidMatches, 1);
  assert.equal(result.data.months["2026-09"].actuals.loans["amazon-visa"], undefined);
});

test("KI-Prüfung erhält nur offene Fixkosten und Kategorien aus den Stammdaten", () => {
  const data = household();
  data.categories = ["Wohnen", "Familie", "Sonstiges"];
  data.fixedCosts = [
    { id: "support", name: "Unterhalt", category: "Familie", account: "Hauptkonto", amount: 706.5, frequency: "monthly", bankMatch: "Empfaenger Beispiel" },
    { id: "rent", name: "Miete", category: "Wohnen", account: "Haushaltskonto", amount: 655, frequency: "monthly" },
  ];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: { rent: { status: "Bezahlt", paymentDate: "2026-09-01" } }, loans: {}, oneOffExpenses: {} },
    manualIncome: [],
    manualExpenses: [{
      id: "n26-expense-support", date: "2026-09-01", name: "Empfaenger Beispiel", note: "Unterhalt September",
      amount: 706.5, actual: 706.5, category: "Sonstiges",
      bankingProvider: "N26", bankingTransactionId: "support-payment", bankingAccount: "Hauptkonto",
    }],
    notes: "",
  };
  const batch = n26ExpenseClassificationBatch(data);
  assert.deepEqual(batch.categories, ["Wohnen", "Familie"]);
  assert.equal(batch.items.length, 1);
  assert.deepEqual(batch.items[0].fixedCosts.map((item) => item.id), ["support"]);
  assert.equal(batch.items[0].fixedCosts[0].bankMatch, "Empfaenger Beispiel");
  assert.equal(batch.items[0].bookingText, "Unterhalt September");
  assert.equal(batch.items[0].counterparty, "Empfaenger Beispiel");
});

test("eindeutige KI-Zuordnung verschiebt eine laufende Ausgabe zu den Fixkosten", () => {
  const data = household();
  data.categories = ["Familie", "Sonstiges"];
  data.fixedCosts = [{ id: "support", name: "Unterhalt", category: "Familie", account: "Hauptkonto", amount: 650, frequency: "monthly" }];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} }, manualIncome: [],
    manualExpenses: [{
      id: "n26-expense-support", date: "2026-09-01", name: "Empfaenger Beispiel", actual: 706.5,
      amount: 706.5, category: "Sonstiges", categorySource: "pending-ai", bankingProvider: "N26",
      bankingTransactionId: "support-payment", bankingAccount: "Hauptkonto", bankingCounterparty: "Empfaenger Beispiel",
    }], notes: "",
  };
  const result = applyN26ExpenseClassifications(data, [{
    transactionId: "support-payment", kind: "fixed_cost", fixedCostId: "support", confidence: 0.94,
  }], "2026-09-20T12:00:00.000Z");
  assert.equal(result.fixedMatched, 1);
  assert.equal(result.data.months["2026-09"].manualExpenses.length, 0);
  assert.deepEqual(result.data.months["2026-09"].actuals.fixed.support, {
    actual: 706.5, status: "Bezahlt", paymentDate: "2026-09-01", bankingProvider: "N26",
    bankingTransactionId: "support-payment", bankingAccount: "Hauptkonto", bankingCounterparty: "Empfaenger Beispiel",
    bankingMatchedAt: "2026-09-20T12:00:00.000Z", bankingMatchSource: "ollama", bankingMatchConfidence: 0.94,
  });
});

test("unklare Fixkostenzuordnung bleibt offen und sonstige Ausgabe wird in eine Stammdatenkategorie eingeordnet", () => {
  const data = household();
  data.categories = ["Einkauf", "Sonstiges"];
  data.fixedCosts = [{ id: "support", name: "Unterhalt", amount: 700, frequency: "monthly" }];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} }, manualIncome: [],
    manualExpenses: [
      { id: "a", date: "2026-09-01", name: "Empfaenger Beispiel", actual: 706.5, category: "Sonstiges", categorySource: "pending-ai", bankingProvider: "N26", bankingTransactionId: "a" },
      { id: "b", date: "2026-09-02", name: "Supermarkt", actual: 42, category: "Sonstiges", categorySource: "pending-ai", bankingProvider: "N26", bankingTransactionId: "b" },
    ], notes: "",
  };
  const result = applyN26ExpenseClassifications(data, [
    { transactionId: "a", kind: "fixed_cost", fixedCostId: "support", confidence: 0.61 },
    { transactionId: "b", kind: "category", category: "Einkauf", confidence: 0.88, provider: "openai" },
  ]);
  assert.equal(result.fixedMatched, 0);
  assert.equal(result.categorized, 1);
  assert.equal(result.data.months["2026-09"].manualExpenses[0].categorySource, "pending-ai");
  assert.equal(result.data.months["2026-09"].manualExpenses[1].category, "Einkauf");
  assert.equal(result.data.months["2026-09"].manualExpenses[1].categorySource, "openai");
});

test("KI verschiebt eine eindeutige Kreditrate aus Weitere Ausgaben und protokolliert die Änderung", () => {
  const data = household();
  data.categories = ["Finanzen", "Sonstiges"];
  data.loans = [{ id: "card", name: "Kreditkarte", account: "Hauptkonto", amount: 200, bankMatch: "Monatsabrechnung" }];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} }, manualIncome: [],
    manualExpenses: [{
      id: "card-expense", date: "2026-09-01", name: "Kartenbank", note: "Monatsabrechnung",
      actual: 217.63, category: "Sonstiges", categorySource: "pending-ai", bankingProvider: "N26",
      bankingTransactionId: "card-payment", bankingAccount: "Hauptkonto",
    }], notes: "",
  };
  const batch = n26ExpenseClassificationBatch(data);
  assert.deepEqual(batch.items[0].loans.map((loan) => loan.id), ["card"]);
  const result = applyN26ExpenseClassifications(data, [{
    transactionId: "card-payment", kind: "loan", loanId: "card", confidence: 0.96,
  }], "2026-09-20T13:00:00.000Z");
  assert.equal(result.loanMatched, 1);
  assert.equal(result.data.months["2026-09"].manualExpenses.length, 0);
  assert.equal(result.data.months["2026-09"].actuals.loans.card.actual, 217.63);
  assert.equal(result.data.aiAutomationLog[0].action, "loan-paid");
  assert.equal(result.data.aiAutomationLog[0].month, "2026-09");
});

test("bezahlte weitere Ausgabe ohne N26-Kennung wird anhand Betrag und Stammdaten als Fixkosten erkannt", () => {
  const data = household();
  data.fixedCosts = [
    { id: "support-a", name: "Unterhalt Beispiel", amount: 585.5, frequency: "monthly" },
    { id: "support-b", name: "Unterhalt Beispiel", amount: 706.5, frequency: "monthly" },
  ];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} }, manualIncome: [],
    manualExpenses: [{ id: "manual-support", date: "2026-09-01", name: "Abweichender Empfaenger", note: "", amount: 706.5, actual: 706.5, category: "Sonstiges", status: "Bezahlt" }],
    notes: "",
  };
  const result = cleanupN26FixedCostDuplicates(data, "2026-09-20T14:00:00.000Z");
  assert.equal(result.cleaned, 1);
  assert.equal(result.data.months["2026-09"].manualExpenses.length, 0);
  assert.equal(result.data.months["2026-09"].actuals.fixed["support-b"].actual, 706.5);
  assert.equal(result.data.months["2026-09"].actuals.fixed["support-b"].status, "Bezahlt");
  assert.equal(result.data.months["2026-09"].actuals.fixed["support-b"].sourceExpenseId, "manual-support");
});

test("KI kategorisiert auch sonstige Ausgaben ohne N26-Metadaten", () => {
  const data = household();
  data.categories = ["Familie", "Einkauf", "Sonstiges"];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} }, manualIncome: [],
    manualExpenses: [{ id: "manual-shop", date: "2026-09-02", name: "Beispiel Markt", amount: 42, actual: 42, category: "Sonstiges", categorySource: "merchant-rule", status: "Bezahlt" }],
    notes: "",
  };
  const batch = n26ExpenseClassificationBatch(data);
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].transactionId, "manual-expense:2026-09:manual-shop");
  const result = applyN26ExpenseClassifications(data, [{
    transactionId: batch.items[0].transactionId, kind: "category", category: "Einkauf", confidence: 0.25, provider: "openai",
  }]);
  assert.equal(result.categorized, 1);
  assert.equal(result.data.months["2026-09"].manualExpenses[0].category, "Einkauf");
  assert.equal(result.data.months["2026-09"].manualExpenses[0].categorySource, "openai");
});

test("bereits bezahlte Fixkosten entfernen eine zusätzliche N26-Duplikatzeile", () => {
  const data = household();
  data.fixedCosts = [
    { id: "support-a", name: "Planposten A", amount: 585.5, frequency: "monthly" },
    { id: "support-b", name: "Planposten B", amount: 706.5, frequency: "monthly" },
  ];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: {
      "support-a": { actual: 585.5, status: "Bezahlt", paymentDate: "2026-09-01" },
      "support-b": { actual: 706.5, status: "Bezahlt", paymentDate: "2026-09-01" },
    }, loans: {}, oneOffExpenses: {} },
    manualIncome: [],
    manualExpenses: [
      { id: "duplicate-a", date: "2026-09-01", name: "Abweichender Empfaenger", note: "N26 Text A", amount: 585.5, actual: 585.5, category: "Sonstiges", status: "Bezahlt", bankingTransactionId: "n26-a" },
      { id: "duplicate-b", date: "2026-09-01", name: "Noch ein Empfaenger", note: "N26 Text B", amount: 706.5, actual: 706.5, category: "Sonstiges", status: "Bezahlt", bankingTransactionId: "n26-b" },
    ], notes: "",
  };
  const result = cleanupN26FixedCostDuplicates(data, "2026-09-21T08:00:00.000Z");
  assert.equal(result.cleaned, 2);
  assert.equal(result.data.months["2026-09"].manualExpenses.length, 0);
  assert.equal(result.data.months["2026-09"].actuals.fixed["support-a"].bankingTransactionId, "n26-a");
  assert.equal(result.data.months["2026-09"].actuals.fixed["support-b"].bankingTransactionId, "n26-b");
});

test("klare N26-Buchungstexte verwenden ausschließlich vorhandene Stammdatenkategorien", () => {
  const categories = ["Auto/Parken", "Einkauf", "IT", "Sonstiges"];
  assert.equal(categoryFromN26BookingText(categories, { bookingText: "PARKHAUS AM HIRSCHGARTEN" }), "Auto/Parken");
  assert.equal(categoryFromN26BookingText(categories, { counterparty: "DM DROGERIE SAGT DANKE" }), "Einkauf");
  assert.equal(categoryFromN26BookingText(categories, { name: "OPENAI* CHATGPT CREDIT" }), "IT");
  assert.equal(categoryFromN26BookingText(["Einkauf", "Sonstiges"], { name: "OPENAI* CHATGPT CREDIT" }), "");
});

test("bereits falsch kategorisierte Fixkosten werden erneut geprüft und entfernt", () => {
  const data = household();
  data.categories = ["Familie", "Bank", "Sonstiges"];
  data.fixedCosts = [{ id: "support", name: "Planposten", amount: 706.5, frequency: "monthly" }];
  data.months["2026-09"] = {
    actuals: { income: {}, fixed: { support: { actual: 706.5, status: "Bezahlt", paymentDate: "2026-09-01" } }, loans: {}, oneOffExpenses: {} },
    manualIncome: [],
    manualExpenses: [{ id: "wrong", date: "2026-09-01", name: "Abweichender Empfaenger", amount: 706.5, actual: 706.5, category: "Familie", status: "Bezahlt", bankingTransactionId: "n26-wrong" }],
    notes: "",
  };
  const batch = n26ExpenseClassificationBatch(data);
  assert.equal(batch.items[0].suggestedFixedCostId, "support");
  const result = applyN26ExpenseClassifications(data, [{ transactionId: "n26-wrong", kind: "fixed_cost", fixedCostId: "support", confidence: 1, provider: "booking-text-rule" }]);
  assert.equal(result.fixedMatched, 1);
  assert.equal(result.data.months["2026-09"].manualExpenses.length, 0);
});
