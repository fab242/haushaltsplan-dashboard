import { isFixedCostDue } from "./fixed-cost-schedule.mjs";

const BLOCKED_TRANSACTION_STATUS = /PEND|PDNG|INFO|CANC|RJCT|REJECT|REVOK/i;
const GENERIC_WORDS = new Set([
  "abo", "account", "bank", "beitrag", "gebuehr", "gebuhr", "konto", "monat",
  "monatlich", "payment", "rechnung", "versicherung", "zahlung",
]);

function text(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function cents(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(Math.abs(amount) * 100) : null;
}

function transactionDate(transaction) {
  const value = String(transaction.booking_date || transaction.value_date || "");
  return /^20\d{2}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function transactionText(transaction) {
  return text(`${transaction.counterparty || ""} ${transaction.remittance || ""}`);
}

function itemTerms(item) {
  const configured = String(item.bankMatch || "").trim();
  const itemName = text(item.name);
  const terms = configured ? configured.split(/[;,|\n]+/).map(text).filter(Boolean) : [];
  terms.push(...itemName.split(" ")
    .filter((word) => word.length >= 4 && !GENERIC_WORDS.has(word)));
  if (/rundfunk|dradio|deutschlandradio|ard zdf/.test(itemName)) {
    terms.push("ard zdf", "deutschlandradio", "beitragsservice");
  }
  return [...new Set(terms)];
}

function configuredTextMatches(item, transaction) {
  const configured = String(item.bankMatch || "").trim();
  if (!configured) return false;
  const haystack = transactionText(transaction);
  return configured.split(/[;,|\n]+/).map(text).filter(Boolean).some((term) => haystack.includes(term));
}

function textMatches(item, transaction) {
  const haystack = transactionText(transaction);
  return Boolean(haystack && itemTerms(item).some((term) => haystack.includes(term)));
}

function accountMatches(item, transaction) {
  const planned = text(item.account);
  const booked = text(transaction.account_name);
  return Boolean(planned && booked && (planned === booked || planned.includes(booked) || booked.includes(planned)));
}

function isEligibleTransaction(transaction, planYear, usedTransactionIds) {
  const date = transactionDate(transaction);
  const externalId = String(transaction.external_id || "");
  return /^n26(?:\s|$)/i.test(String(transaction.provider_name || ""))
    && Number(transaction.amount) < 0
    && String(transaction.currency || "EUR").toUpperCase() === "EUR"
    && !BLOCKED_TRANSACTION_STATUS.test(String(transaction.status || ""))
    && date.startsWith(`${planYear}-`)
    && externalId
    && !usedTransactionIds.has(externalId);
}

function emptyMonth() {
  return {
    actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
    manualIncome: [],
    manualExpenses: [],
    notes: "",
  };
}

function ensureMonth(data, monthKey) {
  data.months ||= {};
  data.months[monthKey] ||= emptyMonth();
  const month = data.months[monthKey];
  month.actuals ||= {};
  month.actuals.fixed ||= {};
  month.actuals.income ||= {};
  month.actuals.loans ||= {};
  month.actuals.oneOffExpenses ||= {};
  month.manualIncome ||= [];
  month.manualExpenses ||= [];
  month.notes ||= "";
  return month;
}

export function appendAutomationEvents(source, events, recordedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const existing = Array.isArray(data.aiAutomationLog) ? data.aiAutomationLog : [];
  const known = new Set(existing.map((entry) => `${entry.action}:${entry.transactionId || ""}:${entry.month || ""}`));
  for (const event of events || []) {
    const normalized = {
      id: String(event.id || `ai-${event.action || "change"}-${event.transactionId || crypto.randomUUID()}`),
      recordedAt: String(event.recordedAt || recordedAt),
      month: String(event.month || ""),
      action: String(event.action || "updated"),
      title: String(event.title || "Automatische Änderung").slice(0, 160),
      detail: String(event.detail || "").slice(0, 500),
      amount: Number.isFinite(Number(event.amount)) ? Math.abs(Number(event.amount)) : null,
      transactionId: String(event.transactionId || ""),
      source: String(event.source || "automation"),
      confidence: Number.isFinite(Number(event.confidence)) ? Math.max(0, Math.min(1, Number(event.confidence))) : null,
    };
    const key = `${normalized.action}:${normalized.transactionId}:${normalized.month}`;
    if (!normalized.transactionId || !known.has(key)) {
      existing.push(normalized);
      known.add(key);
    }
  }
  data.aiAutomationLog = existing
    .sort((left, right) => String(right.recordedAt).localeCompare(String(left.recordedAt)))
    .slice(0, 1000);
  return data;
}

function isEligibleFixedCost(item, month, monthKey) {
  const record = month?.actuals?.fixed?.[item.id] || {};
  const period = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(monthKey);
  const plannedCents = cents(item.amount);
  const actualCents = cents(record.actual);
  const untouched = record.actual === null || record.actual === undefined;
  const planValueWasCopiedManually = actualCents !== null && actualCents === plannedCents;
  return Number(item.amount) > 0
    && Boolean(period && isFixedCostDue(item, Number(period[1]), Number(period[2])))
    && !record.bankingTransactionId
    && (untouched || planValueWasCopiedManually);
}

function applyMatch(data, monthKey, item, transaction, matchedAt) {
  const month = ensureMonth(data, monthKey);
  const existing = month.actuals.fixed[item.id] || {};
  month.actuals.fixed[item.id] = {
    ...existing,
    actual: Math.abs(Number(transaction.amount)),
    status: "Bezahlt",
    paymentDate: transactionDate(transaction),
    bankingProvider: "N26",
    bankingTransactionId: String(transaction.external_id),
    bankingAccount: String(transaction.account_name || ""),
    bankingCounterparty: String(transaction.counterparty || ""),
    bankingMatchedAt: matchedAt,
  };
  return {
    month: monthKey,
    fixedCostId: item.id,
    name: item.name,
    amount: Math.abs(Number(transaction.amount)),
    date: transactionDate(transaction),
    transactionId: String(transaction.external_id),
  };
}

function existingUsedTransactionIds(data, { includeIncome = true, includeManualIncome = true, includeManualExpenses = true } = {}) {
  const used = new Set();
  for (const month of Object.values(data.months || {})) {
    for (const section of ["fixed", "loans", ...(includeIncome ? ["income"] : [])]) {
      for (const record of Object.values(month?.actuals?.[section] || {})) {
        if (record?.bankingTransactionId) used.add(String(record.bankingTransactionId));
      }
    }
    if (includeManualIncome) {
      for (const item of month?.manualIncome || []) {
        if (item?.bankingTransactionId) used.add(String(item.bankingTransactionId));
      }
    }
    if (includeManualExpenses) {
      for (const item of month?.manualExpenses || []) {
        if (item?.bankingTransactionId) used.add(String(item.bankingTransactionId));
      }
    }
  }
  return used;
}

function incomeBudgetPeriod(transaction, item) {
  const match = /^(20\d{2})-(0[1-9]|1[0-2])-\d{2}$/.exec(transactionDate(transaction));
  if (!match) return null;
  const offset = item.availabilityOffset === 0 ? 0 : 1;
  const serial = Number(match[1]) * 12 + Number(match[2]) - 1 + offset;
  const year = Math.floor(serial / 12);
  const month = ((serial % 12) + 12) % 12;
  return { year, month, key: `${year}-${String(month + 1).padStart(2, "0")}` };
}

function recurringIncomeAmount(item, budgetKey) {
  let amount = Number(item.amount) || 0;
  for (const change of item.amountSchedule || []) {
    if (String(change.from || "") > budgetKey) break;
    const candidate = Number(change.amount);
    if (Number.isFinite(candidate)) amount = candidate;
  }
  return amount;
}

function incomeDueForTransaction(data, item, transaction) {
  if (item.frequency !== "quarterly") return true;
  const paymentMonth = Number(transactionDate(transaction).slice(5, 7));
  return (data.settings?.quarterMonths || [3, 6, 9, 12]).map(Number).includes(paymentMonth);
}

function incomeCandidates(data, transaction) {
  const incomes = (data.recurringIncome || []).filter((item) => Number(item.amount) > 0 && incomeDueForTransaction(data, item, transaction));
  const configuredCandidates = incomes.filter((item) => configuredTextMatches(item, transaction));
  if (configuredCandidates.length === 1) return configuredCandidates;
  const semanticCandidates = incomes.filter((item) => textMatches(item, transaction));
  if (semanticCandidates.length === 1) return semanticCandidates;
  const amountCandidates = incomes.filter((item) => {
    const period = incomeBudgetPeriod(transaction, item);
    return period && cents(recurringIncomeAmount(item, period.key)) === cents(transaction.amount);
  });
  const textCandidates = amountCandidates.filter((item) => textMatches(item, transaction));
  if (textCandidates.length === 1) return textCandidates;
  const accountCandidates = amountCandidates.filter((item) => accountMatches(item, transaction));
  if (accountCandidates.length === 1) return accountCandidates;
  return amountCandidates.length === 1 ? amountCandidates : [];
}

export function reconcileN26Income(source, transactions, matchedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const usedTransactionIds = existingUsedTransactionIds(data, { includeIncome: false, includeManualIncome: false });
  const matches = [];
  for (const transaction of transactions || []) {
    const externalId = String(transaction.external_id || "");
    if (!/^n26(?:\s|$)/i.test(String(transaction.provider_name || ""))
      || Number(transaction.amount) <= 0
      || String(transaction.currency || "EUR").toUpperCase() !== "EUR"
      || BLOCKED_TRANSACTION_STATUS.test(String(transaction.status || ""))
      || !transactionDate(transaction)
      || !externalId
      || usedTransactionIds.has(externalId)) continue;
    const candidates = incomeCandidates(data, transaction);
    if (candidates.length !== 1) continue;
    const item = candidates[0];
    const period = incomeBudgetPeriod(transaction, item);
    if (!period || period.year < 2020 || period.year > 2100) continue;
    let conflictingIncomeUsage = false;
    let alreadyCorrect = false;
    for (const [storedMonthKey, storedMonth] of Object.entries(data.months || {})) {
      for (const [incomeId, record] of Object.entries(storedMonth?.actuals?.income || {})) {
        if (String(record?.bankingTransactionId || "") !== externalId) continue;
        if (incomeId !== item.id) conflictingIncomeUsage = true;
        else if (storedMonthKey === period.key) alreadyCorrect = true;
      }
    }
    if (conflictingIncomeUsage) continue;
    if (alreadyCorrect) {
      usedTransactionIds.add(externalId);
      continue;
    }
    const month = ensureMonth(data, period.key);
    const existing = month.actuals.income[item.id] || {};
    if (existing.bankingTransactionId) continue;
    const explicitlyMatched = configuredTextMatches(item, transaction);
    if (existing.actual !== null
      && existing.actual !== undefined
      && cents(existing.actual) !== cents(transaction.amount)
      && !explicitlyMatched) continue;
    for (const storedMonth of Object.values(data.months || {})) {
      const record = storedMonth?.actuals?.income?.[item.id];
      if (String(record?.bankingTransactionId || "") === externalId) delete storedMonth.actuals.income[item.id];
    }
    month.actuals.income[item.id] = {
      ...existing,
      actual: Number(transaction.amount),
      status: "Erhalten",
      paymentDate: transactionDate(transaction),
      bankingProvider: "N26",
      bankingTransactionId: externalId,
      bankingAccount: String(transaction.account_name || ""),
      bankingCounterparty: String(transaction.counterparty || ""),
      bankingMatchedAt: matchedAt,
    };
    for (const storedMonth of Object.values(data.months || {})) {
      storedMonth.manualIncome = (storedMonth.manualIncome || []).filter((entry) => String(entry.bankingTransactionId || "") !== externalId);
    }
    usedTransactionIds.add(externalId);
    matches.push({
      kind: "income",
      month: period.key,
      incomeId: item.id,
      name: item.name,
      amount: Number(transaction.amount),
      date: transactionDate(transaction),
      transactionId: externalId,
    });
  }
  if (matches.length) data.updatedAt = matchedAt;
  return { data, matched: matches.length, matches };
}

export function reconcileN26FixedCosts(source, transactions, matchedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const planYear = Number(data.settings?.planYear);
  const usedTransactionIds = existingUsedTransactionIds(data);
  const eligible = (transactions || []).filter((transaction) => isEligibleTransaction(transaction, planYear, usedTransactionIds));
  const byMonth = Map.groupBy(eligible, (transaction) => transactionDate(transaction).slice(0, 7));
  const matches = [];

  for (const [monthKey, monthTransactions] of byMonth) {
    const month = data.months?.[monthKey] || emptyMonth();
    const remainingItems = (data.fixedCosts || []).filter((item) => isEligibleFixedCost(item, month, monthKey));
    const remainingTransactions = [...monthTransactions];

    const matchPair = (item, transaction) => {
      matches.push(applyMatch(data, monthKey, item, transaction, matchedAt));
      remainingItems.splice(remainingItems.indexOf(item), 1);
      remainingTransactions.splice(remainingTransactions.indexOf(transaction), 1);
    };

    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const item of [...remainingItems]) {
        const candidates = remainingTransactions.filter((transaction) => cents(transaction.amount) === cents(item.amount));
        const strong = candidates.filter((transaction) => textMatches(item, transaction) || accountMatches(item, transaction));
        if (strong.length !== 1) continue;
        const transaction = strong[0];
        const competing = remainingItems.filter((other) => other !== item
          && cents(other.amount) === cents(transaction.amount)
          && (textMatches(other, transaction) || accountMatches(other, transaction)));
        if (competing.length) continue;
        matchPair(item, transaction);
        progressed = true;
      }
    }

    for (const item of [...remainingItems]) {
      const candidates = remainingTransactions.filter((transaction) => textMatches(item, transaction));
      if (candidates.length !== 1) continue;
      const transaction = candidates[0];
      const competing = remainingItems.filter((other) => other !== item && textMatches(other, transaction));
      if (!competing.length) matchPair(item, transaction);
    }

    const itemGroups = Map.groupBy(remainingItems.filter((item) => !text(item.bankMatch)), (item) => cents(item.amount));
    const transactionGroups = Map.groupBy(remainingTransactions, (transaction) => cents(transaction.amount));
    for (const [amount, items] of itemGroups) {
      const candidates = transactionGroups.get(amount) || [];
      if (items.length === 1 && candidates.length === 1) matchPair(items[0], candidates[0]);
    }
  }

  if (matches.length) data.updatedAt = matchedAt;
  return { data, matched: matches.length, matches };
}

function isVariableCreditCardStatement(transaction) {
  const descriptor = `${String(transaction.counterparty || "")} ${String(transaction.remittance || "")}`;
  return /(?:\bkreditkarten?abrechnung\b|\babrechnung\b|\brechnungs(?:nr\.?|nummer)\b|\bmonats(?:abrechnung|rechnung)\b|\bbillcoll|\bddcoll)/i.test(descriptor);
}

function isAmazonVisaStatement(transaction) {
  const counterparty = String(transaction.counterparty || "");
  const remittance = String(transaction.remittance || "");
  const descriptor = `${counterparty} ${remittance}`;
  if (!isVariableCreditCardStatement(transaction)) return false;
  return /\b(?:billcoll|ddcoll)\b/i.test(descriptor)
    || /\bamazon\b.*\bmonatsabrechnung\b/i.test(descriptor)
    || (/\briverty\s+bank(?:\s+s\.?\s*a\.?)?\b/i.test(counterparty)
      && /\bamazon\s+monatsabrechnung\b/i.test(remittance));
}

function loanCandidates(data, transaction) {
  const loans = (data.loans || []).filter((loan) => Number(loan.amount) > 0);
  const transactionMandate = text(transaction.mandate_reference || transaction.mandateReference);
  if (transactionMandate) {
    const mandateCandidates = loans.filter((loan) => text(loan.mandateReference) === transactionMandate);
    if (mandateCandidates.length === 1) return mandateCandidates;
  }
  const amountCandidates = loans.filter((loan) => cents(loan.amount) === cents(transaction.amount));
  const configuredCandidates = amountCandidates.filter((loan) => configuredTextMatches(loan, transaction));
  if (configuredCandidates.length === 1) return configuredCandidates;
  const textCandidates = amountCandidates.filter((loan) => textMatches(loan, transaction));
  if (textCandidates.length === 1) return textCandidates;
  const accountCandidates = amountCandidates.filter((loan) => accountMatches(loan, transaction));
  if (accountCandidates.length === 1) return accountCandidates;
  if (amountCandidates.length === 1) return amountCandidates;

  // Ein ausdrücklich hinterlegter Buchungstext ist auch bei wechselnden
  // Monatsraten eindeutig. Das betrifft z. B. easybank und Amazon Visa.
  const explicitVariableCandidates = loans.filter((loan) => {
    if (!String(loan.bankMatch || "").trim() || !configuredTextMatches(loan, transaction)) return false;
    // Eine gewöhnliche Zahlung an Amazon Visa ist keine Kartenabrechnung.
    // Nur der ausgewiesene Abrechnungslauf darf die Monatsrate schließen.
    if (/\bamazon\s+visa\b/i.test(String(loan.name || ""))) return isAmazonVisaStatement(transaction);
    return true;
  });
  if (explicitVariableCandidates.length === 1) return explicitVariableCandidates;

  // Kreditkartenabrechnungen haben häufig einen variablen Monatsbetrag.
  // Sie werden nur mit einem ausdrücklich hinterlegten Banktext abgeglichen,
  // nicht über den bloßen Kreditnamen.
  if (!isVariableCreditCardStatement(transaction)) return [];
  const variableCandidates = loans.filter((loan) => {
    if (String(loan.bankMatch || "").trim() && configuredTextMatches(loan, transaction)) return true;
    // Amazon Visa kennzeichnet seine Lastschriften mit BILLCOLL/DDCOLL,
    // ohne den Kartenname im Buchungstext zu wiederholen.
    const amazonVisa = /\bamazon\s+visa\b/i.test(String(loan.name || ""));
    const amazonStatement = isAmazonVisaStatement(transaction);
    return amazonVisa && amazonStatement;
  });
  return variableCandidates.length === 1 ? variableCandidates : [];
}

function clearInvalidAutoMatchedLoanPayments(data, transactions = []) {
  let cleared = 0;
  const loansById = new Map((data.loans || []).map((loan) => [loan.id, loan]));
  const transactionsById = new Map((transactions || []).map((transaction) => [String(transaction.external_id || ""), transaction]));
  for (const month of Object.values(data.months || {})) {
    for (const [loanId, record] of Object.entries(month?.actuals?.loans || {})) {
      const loan = loansById.get(loanId);
      const automaticallyMatched = record?.bankingProvider === "N26" && record?.bankingTransactionId;
      if (!automaticallyMatched || !loan || cents(record.actual) === cents(loan.amount)) continue;
      const transaction = transactionsById.get(String(record.bankingTransactionId));
      const candidates = transaction ? loanCandidates(data, transaction) : [];
      if (candidates.length === 1 && candidates[0].id === loanId) continue;
      delete month.actuals.loans[loanId];
      cleared += 1;
    }
  }
  return cleared;
}

export function reconcileN26LoanPayments(source, transactions, matchedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const clearedInvalidMatches = clearInvalidAutoMatchedLoanPayments(data, transactions);
  const planYear = Number(data.settings?.planYear);
  const usedTransactionIds = existingUsedTransactionIds(data);
  const eligible = (transactions || []).filter((transaction) => isEligibleTransaction(transaction, planYear, usedTransactionIds));
  const matches = [];
  for (const transaction of eligible) {
    const monthKey = transactionDate(transaction).slice(0, 7);
    const month = ensureMonth(data, monthKey);
    const candidates = loanCandidates(data, transaction).filter((loan) => {
      const record = month.actuals.loans?.[loan.id] || {};
      const actualCents = cents(record.actual);
      return !record.bankingTransactionId
        && (record.actual === null || record.actual === undefined || actualCents === cents(loan.amount));
    });
    if (candidates.length !== 1) continue;
    const loan = candidates[0];
    const existing = month.actuals.loans[loan.id] || {};
    month.actuals.loans[loan.id] = {
      ...existing,
      actual: Math.abs(Number(transaction.amount)),
      status: "Bezahlt",
      paymentDate: transactionDate(transaction),
      bankingProvider: "N26",
      bankingTransactionId: String(transaction.external_id),
      bankingAccount: String(transaction.account_name || ""),
      bankingCounterparty: String(transaction.counterparty || ""),
      ...((transaction.mandate_reference || transaction.mandateReference) ? { bankingMandateReference: String(transaction.mandate_reference || transaction.mandateReference) } : {}),
      bankingMatchedAt: matchedAt,
    };
    usedTransactionIds.add(String(transaction.external_id));
    matches.push({
      month: monthKey,
      loanId: loan.id,
      name: loan.name,
      amount: Math.abs(Number(transaction.amount)),
      date: transactionDate(transaction),
      transactionId: String(transaction.external_id),
    });
  }
  if (matches.length || clearedInvalidMatches) data.updatedAt = matchedAt;
  return { data, matched: matches.length, clearedInvalidMatches, matches };
}

function expenseName(transaction) {
  const counterparty = String(transaction.counterparty || "").trim();
  const remittance = String(transaction.remittance || "").trim();
  return (counterparty || remittance || "N26-Ausgabe").slice(0, 120);
}

function transactionDay(transaction) {
  const date = transactionDate(transaction);
  return date ? Date.parse(`${date}T00:00:00Z`) / 86_400_000 : null;
}

function bookedN26Transactions(transactions) {
  return (transactions || []).filter((transaction) => transactionDate(transaction)
    && /^n26(?:\s|$)/i.test(String(transaction.provider_name || ""))
    && String(transaction.currency || "EUR").toUpperCase() === "EUR"
    && !BLOCKED_TRANSACTION_STATUS.test(String(transaction.status || "")));
}

function hasInternalN26TransferText(item) {
  const value = `${String(item.counterparty || item.name || "")} ${String(item.remittance || item.note || "")}`;
  return /\b(?:\d+\s*x\s*)?aufrundungsregel\b|\beinkommensverteiler\b|\bvon\s+.+\s+nach\s+.+\b/i.test(value);
}

function internalN26TransferIds(transactions) {
  const booked = bookedN26Transactions(transactions);
  const credits = booked.filter((transaction) => Number(transaction.amount) > 0 && String(transaction.account_uid || ""));
  const usedCreditIds = new Set();
  const transferIds = new Set(booked
    .filter(hasInternalN26TransferText)
    .map((transaction) => String(transaction.external_id || ""))
    .filter(Boolean));
  const pairedTransferHint = (transaction) => /\bgesendet mit n26\b/i.test(`${transaction.counterparty || ""} ${transaction.remittance || ""}`);
  for (const debit of booked.filter((transaction) => Number(transaction.amount) < 0
    && String(transaction.account_uid || "")
    && pairedTransferHint(transaction))) {
    const debitDay = transactionDay(debit);
    const counterpart = credits.find((credit) => String(credit.account_uid) !== String(debit.account_uid)
      && !usedCreditIds.has(String(credit.external_id || ""))
      && pairedTransferHint(credit)
      && text(credit.counterparty) === text(debit.counterparty)
      && cents(credit.amount) === cents(debit.amount)
      && Math.abs(transactionDay(credit) - debitDay) <= 2);
    if (counterpart) {
      transferIds.add(String(debit.external_id || ""));
      transferIds.add(String(counterpart.external_id || ""));
      usedCreditIds.add(String(counterpart.external_id || ""));
    }
  }
  return transferIds;
}

export function importUnmatchedN26Income(source, transactions, importedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const internalTransferTransactionIds = internalN26TransferIds(transactions);
  let removedInternalIncome = 0;
  let mergedDuplicateIncome = 0;
  for (const month of Object.values(data.months || {})) {
    month.manualIncome = (month.manualIncome || []).filter((entry) => {
      const importedByN26 = String(entry.bankingProvider || "").toUpperCase() === "N26"
        && Boolean(entry.bankingTransactionId);
      const remove = importedByN26 && (hasInternalN26TransferText(entry)
        || internalTransferTransactionIds.has(String(entry.bankingTransactionId || "")));
      if (remove) removedInternalIncome += 1;
      return !remove;
    });
    const removedIds = new Set();
    for (const imported of month.manualIncome.filter((entry) => /^n26$/i.test(String(entry.bankingProvider || ""))
      && entry.bankingTransactionId)) {
      const importedDay = Date.parse(`${String(imported.date || imported.paymentDate || "")}T00:00:00Z`) / 86_400_000;
      const candidates = month.manualIncome.filter((entry) => entry !== imported
        && !entry.bankingTransactionId
        && !/^n26$/i.test(String(entry.bankingProvider || ""))
        && cents(entry.actual ?? entry.amount) === cents(imported.actual ?? imported.amount)
        && Number.isFinite(importedDay)
        && Math.abs((Date.parse(`${String(entry.date || entry.paymentDate || "")}T00:00:00Z`) / 86_400_000) - importedDay) <= 2);
      if (candidates.length !== 1) continue;
      Object.assign(candidates[0], {
        paymentDate: imported.paymentDate || imported.date || candidates[0].paymentDate || "",
        actual: Number(imported.actual ?? imported.amount),
        status: "Erhalten",
        bankingProvider: "N26",
        bankingTransactionId: imported.bankingTransactionId,
        bankingAccount: imported.bankingAccount || imported.account || "",
        bankingCounterparty: imported.bankingCounterparty || imported.name || "",
        importedAt: imported.importedAt || importedAt,
      });
      removedIds.add(imported.id);
      mergedDuplicateIncome += 1;
    }
    if (removedIds.size) month.manualIncome = month.manualIncome.filter((entry) => !removedIds.has(entry.id));
  }
  const usedTransactionIds = existingUsedTransactionIds(data);
  const matches = [];
  for (const transaction of bookedN26Transactions(transactions)) {
    const externalId = String(transaction.external_id || "");
    const date = transactionDate(transaction);
    if (Number(transaction.amount) <= 0 || !externalId || usedTransactionIds.has(externalId)
      || internalTransferTransactionIds.has(externalId)) continue;
    const monthKey = date.slice(0, 7);
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(monthKey)) continue;
    const month = ensureMonth(data, monthKey);
    const amount = Number(transaction.amount);
    const name = expenseName(transaction).replace(/^N26-Ausgabe$/, "N26-Einnahme");
    const transactionDayValue = transactionDay(transaction);
    const manualCandidates = month.manualIncome.filter((entry) => !entry.bankingTransactionId
      && !/^n26$/i.test(String(entry.bankingProvider || ""))
      && cents(entry.actual ?? entry.amount) === cents(amount)
      && Number.isFinite(transactionDayValue)
      && Math.abs((Date.parse(`${String(entry.date || entry.paymentDate || "")}T00:00:00Z`) / 86_400_000) - transactionDayValue) <= 2);
    if (manualCandidates.length === 1) {
      Object.assign(manualCandidates[0], {
        paymentDate: date,
        actual: amount,
        status: "Erhalten",
        bankingProvider: "N26",
        bankingTransactionId: externalId,
        bankingAccount: String(transaction.account_name || ""),
        bankingCounterparty: String(transaction.counterparty || ""),
        importedAt,
      });
      usedTransactionIds.add(externalId);
      mergedDuplicateIncome += 1;
      matches.push({ kind: "linkedManualIncome", month: monthKey, name: manualCandidates[0].name, amount, date, transactionId: externalId });
      continue;
    }
    month.manualIncome.push({
      id: `n26-income-${externalId}`,
      type: "Einmalig",
      name,
      account: String(transaction.account_name || ""),
      date,
      paymentDate: date,
      amount,
      actual: amount,
      status: "Erhalten",
      note: String(transaction.remittance || "").trim().slice(0, 500),
      bankingProvider: "N26",
      bankingTransactionId: externalId,
      bankingAccount: String(transaction.account_name || ""),
      bankingCounterparty: String(transaction.counterparty || ""),
      importedAt,
    });
    usedTransactionIds.add(externalId);
    matches.push({ kind: "manualIncome", month: monthKey, name, amount, date, transactionId: externalId });
  }
  if (matches.length || removedInternalIncome || mergedDuplicateIncome) data.updatedAt = importedAt;
  return { data, imported: matches.filter((match) => match.kind === "manualIncome").length, matched: matches.length, matches, removedInternalIncome, mergedDuplicateIncome };
}

function n26MerchantKey(transaction) {
  return String(transaction?.counterparty || transaction?.name || transaction?.remittance || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\b(gmbh|ag|se|sarl|ltd|inc|deutschland|niederlassung)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizedCategoryName(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/&/g, " und ").replace(/[^a-z0-9]+/g, " ").trim();
}

export function categoryFromN26BookingText(categories, transaction) {
  const available = (categories || []).map(String).filter((category) => category && category !== "Sonstiges");
  const byName = new Map(available.map((category) => [normalizedCategoryName(category), category]));
  const textValue = text(`${transaction?.bookingText || transaction?.remittance || transaction?.note || ""} ${transaction?.counterparty || transaction?.bankingCounterparty || ""} ${transaction?.name || ""}`);
  const rules = [
    { categories: ["auto parken", "parken", "auto", "mobilitat"], pattern: /\b(parkhaus|parkplatz|parking|parkgarage|apcoa|easypark|parkster)\b/ },
    { categories: ["einkauf", "lebensmittel", "haushalt"], pattern: /\b(dm|drogerie|rossmann|mueller|nahkauf|supermarkt|edeka|rewe|aldi|lidl|kaufland|netto|penny)\b/ },
    { categories: ["it", "software", "computer", "digital"], pattern: /\b(openai|chatgpt|github|microsoft|adobe|jetbrains|digitalocean|hetzner)\b/ },
  ];
  for (const rule of rules) {
    if (!rule.pattern.test(textValue)) continue;
    for (const categoryName of rule.categories) {
      if (byName.has(categoryName)) return byName.get(categoryName);
    }
  }
  return "";
}

function expenseClassificationId(expense, monthKey) {
  const bankingId = String(expense?.bankingTransactionId || "").trim();
  if (bankingId) return bankingId;
  const expenseId = String(expense?.id || "").trim();
  return expenseId ? `manual-expense:${monthKey}:${expenseId}` : "";
}

export function inferN26ExpenseCategory(data, transaction) {
  const merchant = n26MerchantKey(transaction);
  const categories = new Set((data.categories || []).map((category) => String(category)));
  const configured = String(data.settings?.n26CategoryRules?.[merchant] || "");
  if (configured && categories.has(configured)) return { category: configured, source: "merchant-rule" };

  for (const month of Object.values(data.months || {})) {
    for (const expense of month?.manualExpenses || []) {
      const category = String(expense.category || "");
      if (category && category !== "Sonstiges" && categories.has(category)
        && n26MerchantKey(expense) === merchant) {
        return { category, source: "merchant-history" };
      }
    }
  }
  const bookingTextCategory = categoryFromN26BookingText(data.categories, transaction);
  if (bookingTextCategory) return { category: bookingTextCategory, source: "booking-text-rule" };
  return { category: "Sonstiges", source: "pending-ai" };
}

export function n26ExpenseClassificationBatch(source, { limit = 80 } = {}) {
  const data = structuredClone(source);
  const categories = (data.categories || []).map(String).filter((category) => category && category !== "Sonstiges");
  const maximum = Math.max(1, Math.min(200, Number(limit) || 80));
  const items = [];
  for (const [monthKey, month] of Object.entries(data.months || {})) {
    const period = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(monthKey);
    if (!period) continue;
    const dueFixedCosts = (data.fixedCosts || []).filter((fixedCost) =>
      isFixedCostDue(fixedCost, Number(period[1]), Number(period[2])));
    const fixedCosts = dueFixedCosts.filter((fixedCost) => {
      const record = month?.actuals?.fixed?.[fixedCost.id] || {};
      return !record.bankingTransactionId && !record.paymentDate && record.status !== "Bezahlt";
    }).map((fixedCost) => ({
      id: String(fixedCost.id),
      name: String(fixedCost.name || "Fixkosten").slice(0, 120),
      category: String(fixedCost.category || "Sonstiges").slice(0, 80),
      account: String(fixedCost.account || "").slice(0, 80),
      plannedAmount: Number(fixedCost.amount || 0),
      bankMatch: String(fixedCost.bankMatch || "").slice(0, 200),
    }));
    const loans = (data.loans || []).filter((loan) => {
      const record = month?.actuals?.loans?.[loan.id] || {};
      return !record.bankingTransactionId && !record.paymentDate && record.status !== "Bezahlt";
    }).map((loan) => ({
      id: String(loan.id),
      name: String(loan.name || "Kreditrate").slice(0, 120),
      account: String(loan.account || "").slice(0, 80),
      plannedAmount: Number(loan.amount || 0),
      bankMatch: String(loan.bankMatch || "").slice(0, 200),
      mandateReference: String(loan.mandateReference || "").slice(0, 300),
    }));
    for (const expense of month?.manualExpenses || []) {
      const pendingClassification = String(expense.category || "Sonstiges") === "Sonstiges";
      const classificationId = expenseClassificationId(expense, monthKey);
      const amountMatches = dueFixedCosts.filter((fixedCost) => cents(fixedCost.amount) === cents(expense.actual ?? expense.amount));
      const suggestedFixedCostId = amountMatches.length === 1 ? String(amountMatches[0].id) : "";
      const suggestedCategory = categoryFromN26BookingText(categories, expense);
      const categoryNeedsCorrection = suggestedCategory && suggestedCategory !== String(expense.category || "");
      if (!classificationId || (!pendingClassification && !suggestedFixedCostId && !categoryNeedsCorrection)) continue;
      items.push({
        transactionId: classificationId,
        month: monthKey,
        date: String(expense.date || ""),
        name: String(expense.name || "").slice(0, 120),
        counterparty: String(expense.bankingCounterparty || expense.name || "").slice(0, 120),
        bookingText: String(expense.note || "").slice(0, 500),
        account: String(expense.bankingAccount || "").slice(0, 80),
        amount: Number(expense.actual ?? expense.amount ?? 0),
        fixedCosts,
        loans,
        suggestedFixedCostId,
        suggestedCategory,
      });
      if (items.length >= maximum) return { categories, items };
    }
  }
  return { categories, items };
}

export function applyN26ExpenseClassifications(source, assignments, classifiedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const normalized = new Map((assignments || []).map((assignment) => [String(assignment?.transactionId || ""), assignment]));
  const categories = new Set((data.categories || []).map(String));
  const claimedFixedCosts = new Set();
  let categorized = 0;
  let fixedMatched = 0;
  let loanMatched = 0;
  const events = [];

  for (const [monthKey, month] of Object.entries(data.months || {})) {
    const period = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(monthKey);
    if (!period || !Array.isArray(month.manualExpenses)) continue;
    const kept = [];
    for (const expense of month.manualExpenses) {
      const transactionId = expenseClassificationId(expense, monthKey);
      const assignment = normalized.get(transactionId);
      const aiSource = ["openai", "ollama", "booking-text-rule"].includes(String(assignment?.provider || "")) ? String(assignment.provider) : "ollama";
      if (!assignment) {
        kept.push(expense);
        continue;
      }

      if (String(assignment.kind || "") === "fixed_cost" && Number(assignment.confidence) >= 0.8) {
        const fixedCostId = String(assignment.fixedCostId || "");
        const fixedCost = (data.fixedCosts || []).find((candidate) => String(candidate.id) === fixedCostId);
        const record = month?.actuals?.fixed?.[fixedCostId] || {};
        const claimKey = `${monthKey}:${fixedCostId}`;
        if (fixedCost && isFixedCostDue(fixedCost, Number(period[1]), Number(period[2]))
          && !claimedFixedCosts.has(claimKey)) {
          month.actuals ||= {};
          month.actuals.fixed ||= {};
          month.actuals.fixed[fixedCostId] = {
            ...record,
            actual: record.actual ?? Math.abs(Number(expense.actual ?? expense.amount) || 0),
            status: "Bezahlt",
            paymentDate: String(record.paymentDate || expense.date || ""),
            bankingProvider: String(record.bankingProvider || expense.bankingProvider || "Manuell"),
            bankingTransactionId: String(record.bankingTransactionId || expense.bankingTransactionId || ""),
            ...(expense.bankingTransactionId ? {} : { sourceExpenseId: String(expense.id || "") }),
            bankingAccount: String(record.bankingAccount || expense.bankingAccount || fixedCost.account || ""),
            bankingCounterparty: String(record.bankingCounterparty || expense.bankingCounterparty || expense.name || ""),
            bankingMatchedAt: classifiedAt,
            bankingMatchSource: aiSource,
            bankingMatchConfidence: Math.max(0, Math.min(1, Number(assignment.confidence) || 0)),
          };
          claimedFixedCosts.add(claimKey);
          fixedMatched += 1;
          events.push({
            month: monthKey, action: "fixed-cost-paid", title: `${fixedCost.name || "Fixkosten"} als bezahlt markiert`,
            detail: `Aus „Weitere Ausgaben“ übernommen; tatsächlicher Betrag und Buchungsdatum wurden gespeichert.`,
            amount: Math.abs(Number(expense.actual ?? expense.amount) || 0), transactionId,
            source: aiSource, confidence: Number(assignment.confidence),
          });
          continue;
        }
      }

      if (String(assignment.kind || "") === "loan" && Number(assignment.confidence) >= 0.8) {
        const loanId = String(assignment.loanId || "");
        const loan = (data.loans || []).find((candidate) => String(candidate.id) === loanId);
        const record = month?.actuals?.loans?.[loanId] || {};
        const claimKey = `${monthKey}:loan:${loanId}`;
        if (loan && !record.bankingTransactionId && !record.paymentDate && record.status !== "Bezahlt"
          && !claimedFixedCosts.has(claimKey)) {
          month.actuals ||= {};
          month.actuals.loans ||= {};
          month.actuals.loans[loanId] = {
            ...record,
            actual: Math.abs(Number(expense.actual ?? expense.amount) || 0),
            status: "Bezahlt",
            paymentDate: String(expense.date || ""),
            bankingProvider: String(expense.bankingProvider || "Manuell"),
            bankingTransactionId: String(expense.bankingTransactionId || ""),
            ...(expense.bankingTransactionId ? {} : { sourceExpenseId: String(expense.id || "") }),
            bankingAccount: String(expense.bankingAccount || loan.account || ""),
            bankingCounterparty: String(expense.bankingCounterparty || expense.name || ""),
            bankingMatchedAt: classifiedAt,
            bankingMatchSource: aiSource,
            bankingMatchConfidence: Math.max(0, Math.min(1, Number(assignment.confidence) || 0)),
          };
          claimedFixedCosts.add(claimKey);
          loanMatched += 1;
          events.push({
            month: monthKey, action: "loan-paid", title: `${loan.name || "Kreditrate"} als bezahlt markiert`,
            detail: "Aus „Weitere Ausgaben“ übernommen; tatsächlicher Betrag und Buchungsdatum wurden gespeichert.",
            amount: Math.abs(Number(expense.actual ?? expense.amount) || 0), transactionId,
            source: aiSource, confidence: Number(assignment.confidence),
          });
          continue;
        }
      }

      const category = String(assignment.category || "");
      if (String(assignment.kind || "") === "category"
        && categories.has(category) && category !== "Sonstiges") {
        expense.category = category;
        expense.categorySource = aiSource;
        expense.categoryConfidence = Math.max(0, Math.min(1, Number(assignment.confidence) || 0));
        expense.categoryUpdatedAt = classifiedAt;
        categorized += 1;
        events.push({
          month: monthKey, action: "expense-categorized", title: `${expense.name || "Ausgabe"} kategorisiert`,
          detail: `Kategorie „${category}“ aus den Stammdaten zugeordnet.`,
          amount: Math.abs(Number(expense.actual ?? expense.amount) || 0), transactionId,
          source: aiSource, confidence: Number(assignment.confidence),
        });
      }
      kept.push(expense);
    }
    month.manualExpenses = kept;
  }
  const logged = appendAutomationEvents(data, events, classifiedAt);
  if (categorized || fixedMatched || loanMatched) logged.updatedAt = classifiedAt;
  return { data: logged, updated: categorized + fixedMatched + loanMatched, categorized, fixedMatched, loanMatched, events };
}

export function importUnmatchedN26Expenses(source, transactions, importedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const planYear = Number(data.settings?.planYear);
  const usedTransactionIds = existingUsedTransactionIds(data);
  const internalTransferTransactionIds = internalN26TransferIds(transactions);
  const matches = [];
  for (const transaction of transactions || []) {
    if (!isEligibleTransaction(transaction, planYear, usedTransactionIds)) continue;
    const externalId = String(transaction.external_id || "");
    if (internalTransferTransactionIds.has(externalId)) continue;
    const monthKey = transactionDate(transaction).slice(0, 7);
    const month = ensureMonth(data, monthKey);
    const inferred = inferN26ExpenseCategory(data, transaction);
    month.manualExpenses.push({
      id: `n26-expense-${externalId}`,
      date: transactionDate(transaction),
      name: expenseName(transaction),
      category: inferred.category,
      amount: Math.abs(Number(transaction.amount)),
      actual: Math.abs(Number(transaction.amount)),
      status: "Bezahlt",
      note: String(transaction.remittance || "").trim().slice(0, 500),
      bankingProvider: "N26",
      bankingTransactionId: externalId,
      bankingAccount: String(transaction.account_name || ""),
      bankingCounterparty: String(transaction.counterparty || ""),
      ...((transaction.mandate_reference || transaction.mandateReference) ? { bankingMandateReference: String(transaction.mandate_reference || transaction.mandateReference) } : {}),
      categorySource: inferred.source,
      importedAt,
    });
    usedTransactionIds.add(externalId);
    matches.push({ kind: "manualExpense", month: monthKey, name: expenseName(transaction), amount: Math.abs(Number(transaction.amount)), transactionId: externalId });
  }
  if (matches.length) data.updatedAt = importedAt;
  return { data, imported: matches.length, matches };
}

function fixedCostTextExclusionIds(data, transactions, targetYear, monthKey) {
  const ids = new Set();
  const fixedCosts = data.fixedCosts || [];
  for (const transaction of transactions || []) {
    if (!isEligibleTransaction(transaction, targetYear, new Set())
      || !transactionDate(transaction).startsWith(`${monthKey}-`)) continue;
    const haystack = transactionText(transaction);
    const candidates = fixedCosts.filter((item) => {
      const itemName = text(item.name);
      const directNameMatch = itemName.length >= 6 && haystack.includes(itemName);
      const explicitMatch = (String(item.bankMatch || "").trim()
        || /rundfunk|dradio|deutschlandradio|ard\s*,?\s*zdf/i.test(String(item.name || "")))
        && textMatches(item, transaction);
      return directNameMatch || explicitMatch;
    });
    if (candidates.length === 1) ids.add(String(transaction.external_id || ""));
  }
  return ids;
}

function loanPaymentExclusionIds(data, transactions, targetYear, monthKey) {
  const ids = new Set();
  for (const transaction of transactions || []) {
    if (!isEligibleTransaction(transaction, targetYear, new Set())
      || !transactionDate(transaction).startsWith(`${monthKey}-`)) continue;
    if (loanCandidates(data, transaction).length === 1) ids.add(String(transaction.external_id || ""));
  }
  return ids;
}

export function replaceMonthExpensesWithN26(source, transactions, { year, month, importedAt = new Date().toISOString() }) {
  const data = structuredClone(source);
  const targetYear = Number(year);
  const targetMonth = Number(month);
  if (!Number.isInteger(targetYear) || targetYear < 2020 || targetYear > 2100
    || !Number.isInteger(targetMonth) || targetMonth < 1 || targetMonth > 12) {
    throw new Error("Ungültiger Zielmonat für den N26-Ausgabenimport.");
  }
  const monthKey = `${targetYear}-${String(targetMonth).padStart(2, "0")}`;
  const usedFixedTransactionIds = existingUsedTransactionIds(data);
  const textMatchedFixedTransactionIds = fixedCostTextExclusionIds(data, transactions, targetYear, monthKey);
  const loanTransactionIds = loanPaymentExclusionIds(data, transactions, targetYear, monthKey);
  const excludedFixedTransactionIds = new Set([...usedFixedTransactionIds, ...textMatchedFixedTransactionIds]);
  const excludedPlannedTransactionIds = new Set([...excludedFixedTransactionIds, ...loanTransactionIds]);
  const internalTransferIds = internalN26TransferIds(transactions);
  const importedTransactions = (transactions || [])
    .filter((transaction) => isEligibleTransaction(transaction, targetYear, excludedPlannedTransactionIds))
    .filter((transaction) => transactionDate(transaction).startsWith(`${monthKey}-`))
    .filter((transaction) => !internalTransferIds.has(String(transaction.external_id || "")))
    .sort((left, right) => transactionDate(left).localeCompare(transactionDate(right))
      || String(left.external_id).localeCompare(String(right.external_id)));
  const target = ensureMonth(data, monthKey);
  const existingCategories = new Map(target.manualExpenses
    .filter((expense) => expense.bankingProvider === "N26" && expense.bankingTransactionId)
    .map((expense) => [String(expense.bankingTransactionId), {
      category: String(expense.category || "Sonstiges"),
      source: String(expense.categorySource || ""),
    }]));
  const removed = target.manualExpenses.length;
  target.manualExpenses = importedTransactions.map((transaction) => {
    const existingCategory = existingCategories.get(String(transaction.external_id));
    const category = existingCategory?.category || "Sonstiges";
    return ({
      id: `n26-expense-${transaction.external_id}`,
      date: transactionDate(transaction),
      name: expenseName(transaction),
      category,
      amount: Math.abs(Number(transaction.amount)),
      actual: Math.abs(Number(transaction.amount)),
      status: "Bezahlt",
      note: String(transaction.remittance || "").trim().slice(0, 500),
      bankingProvider: "N26",
      bankingTransactionId: String(transaction.external_id),
      bankingAccount: String(transaction.account_name || ""),
      bankingCounterparty: String(transaction.counterparty || ""),
      ...((transaction.mandate_reference || transaction.mandateReference) ? { bankingMandateReference: String(transaction.mandate_reference || transaction.mandateReference) } : {}),
      categorySource: category !== "Sonstiges" ? (existingCategory?.source || "merchant-history") : "pending-ai",
      importedAt,
    });
  });
  if (!Array.isArray(data.categories)) data.categories = [];
  if (!data.categories.includes("Sonstiges")) data.categories.push("Sonstiges");
  data.updatedAt = importedAt;
  return {
    data,
    month: monthKey,
    removed,
    imported: target.manualExpenses.length,
    excludedFixedCosts: (transactions || []).filter((transaction) => excludedFixedTransactionIds.has(String(transaction.external_id || ""))
      && transactionDate(transaction).startsWith(`${monthKey}-`)).length,
    excludedLoanPayments: (transactions || []).filter((transaction) => loanTransactionIds.has(String(transaction.external_id || ""))
      && transactionDate(transaction).startsWith(`${monthKey}-`)).length,
    excludedInternalTransfers: (transactions || []).filter((transaction) => internalTransferIds.has(String(transaction.external_id || ""))
      && Number(transaction.amount) < 0
      && transactionDate(transaction).startsWith(`${monthKey}-`)).length,
  };
}

export function cleanupN26FixedCostDuplicates(source, cleanedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const matches = [];
  for (const [monthKey, month] of Object.entries(data.months || {})) {
    const period = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(monthKey);
    if (!period || !Array.isArray(month.manualExpenses)) continue;
    const kept = [];
    for (const expense of month.manualExpenses) {
      const sourceId = expenseClassificationId(expense, monthKey);
      const isPaidExpense = String(expense.status || "").toLowerCase() === "bezahlt"
        || Boolean(expense.bankingTransactionId);
      if (!sourceId || !isPaidExpense) {
        kept.push(expense);
        continue;
      }
      const expenseNameText = text(expense.name);
      const transaction = {
        counterparty: expense.name,
        remittance: expense.note,
        amount: -(Number(expense.actual ?? expense.amount) || 0),
      };
      // Auch bereits als bezahlt markierte Fixkosten einbeziehen: Die zusätzliche Zeile unter
      // „Weitere Ausgaben“ ist dann ein Duplikat und muss trotzdem entfernt werden.
      const eligibleCandidates = (data.fixedCosts || []).filter((fixedCost) =>
        isFixedCostDue(fixedCost, Number(period[1]), Number(period[2])));
      const strongCandidates = eligibleCandidates.filter((fixedCost) => {
        const fixedNameText = text(fixedCost.name);
        const directNameMatch = fixedNameText.length >= 6
          && (expenseNameText.includes(fixedNameText) || fixedNameText.includes(expenseNameText));
        return directNameMatch || textMatches(fixedCost, transaction);
      });
      const strongAmountCandidates = strongCandidates.filter((fixedCost) => cents(fixedCost.amount) === cents(expense.actual ?? expense.amount));
      const uniqueAmountCandidates = eligibleCandidates.filter((fixedCost) => cents(fixedCost.amount) === cents(expense.actual ?? expense.amount));
      const candidates = strongAmountCandidates.length === 1 ? strongAmountCandidates
        : strongCandidates.length === 1 ? strongCandidates
          : uniqueAmountCandidates.length === 1 ? uniqueAmountCandidates : [];
      if (candidates.length !== 1) {
        kept.push(expense);
        continue;
      }
      const fixedCost = candidates[0];
      month.actuals ||= {};
      month.actuals.fixed ||= {};
      const existing = month.actuals.fixed[fixedCost.id] || {};
      month.actuals.fixed[fixedCost.id] = {
        ...existing,
        actual: existing.actual ?? Math.abs(Number(expense.actual ?? expense.amount) || 0),
        status: "Bezahlt",
        paymentDate: String(existing.paymentDate || expense.date || ""),
        bankingProvider: String(existing.bankingProvider || expense.bankingProvider || "Manuell"),
        bankingTransactionId: String(existing.bankingTransactionId || expense.bankingTransactionId || ""),
        ...(expense.bankingTransactionId ? {} : { sourceExpenseId: String(expense.id || "") }),
        bankingAccount: String(existing.bankingAccount || expense.bankingAccount || fixedCost.account || ""),
        bankingCounterparty: String(existing.bankingCounterparty || expense.bankingCounterparty || expense.name || ""),
        bankingMatchedAt: cleanedAt,
        bankingMatchSource: "master-data",
      };
      matches.push({
        kind: "fixed",
        month: monthKey,
        fixedCostId: fixedCost.id,
        name: fixedCost.name,
        transactionId: sourceId,
      });
      continue;
    }
    month.manualExpenses = kept;
  }
  for (const [monthKey, month] of Object.entries(data.months || {})) {
    if (!Array.isArray(month.manualExpenses)) continue;
    const kept = [];
    for (const expense of month.manualExpenses) {
      const sourceId = expenseClassificationId(expense, monthKey);
      const isPaidExpense = String(expense.status || "").toLowerCase() === "bezahlt"
        || Boolean(expense.bankingTransactionId);
      if (!sourceId || !isPaidExpense) {
        kept.push(expense);
        continue;
      }
      const transaction = {
        external_id: expense.bankingTransactionId,
        booking_date: expense.date,
        value_date: expense.date,
        amount: -(Number(expense.actual ?? expense.amount) || 0),
        counterparty: expense.name,
        remittance: expense.note,
        mandate_reference: expense.bankingMandateReference,
        account_name: expense.bankingAccount,
      };
      const candidates = loanCandidates(data, transaction);
      if (candidates.length !== 1) {
        kept.push(expense);
        continue;
      }
      const loan = candidates[0];
      const existing = month?.actuals?.loans?.[loan.id] || {};
      const sameBankingTransaction = expense.bankingTransactionId
        && String(existing.bankingTransactionId || "") === String(expense.bankingTransactionId);
      if ((existing.status === "Bezahlt" || existing.paymentDate || existing.bankingTransactionId) && !sameBankingTransaction) {
        kept.push(expense);
        continue;
      }
      month.actuals ||= {};
      month.actuals.loans ||= {};
      month.actuals.loans[loan.id] = {
        ...existing,
        actual: Math.abs(Number(expense.actual ?? expense.amount) || 0),
        status: "Bezahlt",
        paymentDate: String(expense.date || ""),
        bankingProvider: String(expense.bankingProvider || "Manuell"),
        bankingTransactionId: String(expense.bankingTransactionId || ""),
        ...(expense.bankingTransactionId ? {} : { sourceExpenseId: String(expense.id || "") }),
        bankingAccount: String(expense.bankingAccount || ""),
        bankingCounterparty: String(expense.name || ""),
        bankingMatchedAt: cleanedAt,
        bankingMatchSource: "master-data",
      };
      matches.push({
        kind: "loan",
        month: monthKey,
        loanId: loan.id,
        name: loan.name,
        transactionId: sourceId,
      });
    }
    month.manualExpenses = kept;
  }
  if (matches.length) data.updatedAt = cleanedAt;
  return { data, cleaned: matches.length, matches };
}
