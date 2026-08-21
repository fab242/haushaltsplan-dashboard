import { isFixedCostDue } from "./fixed-cost-schedule.mjs";

const MONTH_NAMES = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];

const asNumber = (value) => {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const sum = (values) => values.reduce((total, value) => total + (asNumber(value) ?? 0), 0);
const pad = (value) => String(value).padStart(2, "0");

function periodAtOffset(year, monthIndex, offset) {
  const serial = Number(year) * 12 + Number(monthIndex) + Number(offset);
  const periodYear = Math.floor(serial / 12);
  const periodMonth = ((serial % 12) + 12) % 12;
  return { year: periodYear, month: periodMonth, key: `${periodYear}-${pad(periodMonth + 1)}` };
}

function recurringAmount(item, budgetKey) {
  let amount = asNumber(item.amount) ?? 0;
  for (const change of [...(item.amountSchedule || [])].sort((left, right) => String(left.from).localeCompare(String(right.from)))) {
    if (String(change.from || "") > budgetKey) break;
    amount = asNumber(change.amount) ?? amount;
  }
  return amount;
}

function actual(month, section, id) {
  return asNumber(month?.actuals?.[section]?.[id]?.actual);
}

function sortNewest(items) {
  return items.map((item, index) => ({ item, index })).sort((left, right) => {
    const byDate = String(right.item.date || "").localeCompare(String(left.item.date || ""));
    return byDate || right.index - left.index;
  }).map(({ item }) => item);
}

export function createHomeAssistantSummary(data, { year, month, invoices = [], gmail = {}, version = "" } = {}) {
  const now = new Date();
  const selectedYear = Number.isInteger(Number(year)) ? Number(year) : now.getFullYear();
  const selectedMonth = Number.isInteger(Number(month)) ? Math.max(1, Math.min(12, Number(month))) : now.getMonth() + 1;
  const monthIndex = selectedMonth - 1;
  const key = `${selectedYear}-${pad(selectedMonth)}`;
  const stored = data.months?.[key] || {};
  const budgetPeriod = periodAtOffset(selectedYear, monthIndex, 0);

  const income = (data.recurringIncome || []).map((item) => {
    const availabilityOffset = item.availabilityOffset === 0 ? 0 : 1;
    const paymentPeriod = periodAtOffset(selectedYear, monthIndex, -availabilityOffset);
    if (item.frequency === "quarterly" && !(data.settings?.quarterMonths || [3, 6, 9, 12]).includes(paymentPeriod.month + 1)) return null;
    return {
      id: item.id,
      name: item.name,
      type: item.type || "Regelmäßig",
      plan: recurringAmount(item, budgetPeriod.key),
      actual: actual(stored, "income", item.id),
      status: stored.actuals?.income?.[item.id]?.status || "Offen",
    };
  }).filter(Boolean);
  for (const item of stored.manualIncome || []) {
    const isCash = item.type === "Bargeld";
    const isTransfer = item.type === "Umbuchung" || Boolean(item.excludeFromActual);
    const includeInPlan = !isCash && !isTransfer && item.includeInPlan === true;
    income.push({
      id: item.id, name: item.name, type: item.type || "Einmalig",
      plan: asNumber(item.amount) ?? 0, actual: asNumber(item.actual), status: item.status || "Offen",
      includeInPlan,
      excludeFromPlan: !includeInPlan,
      excludeFromActual: isCash || isTransfer,
    });
  }

  const fixed = (data.fixedCosts || [])
    .filter((item) => isFixedCostDue(item, selectedYear, selectedMonth))
    .map((item) => ({
      id: item.id, name: item.name, category: item.category || "Sonstiges",
      plan: asNumber(item.amount) ?? 0, actual: actual(stored, "fixed", item.id),
      status: stored.actuals?.fixed?.[item.id]?.status || "Offen",
    }));
  const loans = (data.loans || []).map((item) => ({
    id: item.id, name: item.name, category: "Kredit",
    plan: asNumber(item.amount) ?? 0, actual: actual(stored, "loans", item.id),
    status: stored.actuals?.loans?.[item.id]?.status || "Offen",
  }));
  const other = sortNewest(stored.manualExpenses || []).map((item) => ({
    id: item.id, date: item.date || "", name: item.name, category: item.category || "Sonstiges",
    plan: asNumber(item.amount) ?? 0, actual: asNumber(item.actual), status: item.status || "Offen",
    excludeFromPlan: Boolean(item.excludeFromPlan && !item.date),
  }));

  const actualValues = [...income.filter((item) => !item.excludeFromActual), ...fixed, ...loans, ...other].map((item) => item.actual);
  const hasActual = actualValues.some((value) => value !== null);
  const recurringIncomePlan = sum(income.filter((item) => item.type !== "Einmalig" && item.type !== "Bargeld" && item.type !== "Umbuchung").map((item) => item.plan));
  const oneOffIncomePlan = sum(income.filter((item) => item.type === "Einmalig" && !item.excludeFromPlan).map((item) => item.plan));
  const incomePlan = sum(income.filter((item) => !item.excludeFromPlan).map((item) => item.plan));
  const fixedPlan = sum(fixed.map((item) => item.plan));
  const fixedReservePlan = sum((data.fixedCosts || []).map((item) => item.monthlyReserve));
  const loanPlan = sum(loans.map((item) => item.plan));
  const otherPlan = sum(other.filter((item) => !item.excludeFromPlan).map((item) => item.plan));
  const expensePlan = fixedPlan + loanPlan + otherPlan;
  const recurringIncomeActual = sum(income.filter((item) => item.type !== "Einmalig" && item.type !== "Bargeld" && item.type !== "Umbuchung").map((item) => item.actual));
  const oneOffIncomeActual = sum(income.filter((item) => item.type === "Einmalig" && !item.excludeFromActual).map((item) => item.actual));
  const incomeActual = sum(income.filter((item) => !item.excludeFromActual).map((item) => item.actual));
  const fixedActual = sum(fixed.map((item) => item.actual));
  const loanActual = sum(loans.map((item) => item.actual));
  const otherActual = sum(other.map((item) => item.actual));
  const expenseActual = fixedActual + loanActual + otherActual;

  const grouped = new Map();
  for (const item of [...fixed, ...other]) {
    if (item.excludeFromPlan) continue;
    grouped.set(item.category, (grouped.get(item.category) || 0) + item.plan);
  }
  const categories = [...grouped.entries()].filter(([, amount]) => Math.abs(amount) >= 0.005)
    .sort((left, right) => right[1] - left[1]).map(([name, amount]) => ({ name, amount }));

  return {
    status: "ok",
    version,
    currency: data.settings?.currency || "EUR",
    period: { year: selectedYear, month: selectedMonth, key, label: `${MONTH_NAMES[monthIndex]} ${selectedYear}` },
    kpis: {
      incomePlan, recurringIncomePlan, oneOffIncomePlan,
      incomeActual: hasActual ? incomeActual : null,
      recurringIncomeActual: hasActual ? recurringIncomeActual : null,
      oneOffIncomeActual: hasActual ? oneOffIncomeActual : null,
      fixedPlan, fixedReservePlan, loanPlan, otherPlan, expensePlan,
      fixedActual: hasActual ? fixedActual : null,
      loanActual: hasActual ? loanActual : null,
      otherActual: hasActual ? otherActual : null,
      expenseActual: hasActual ? expenseActual : null,
      balancePlan: incomePlan - expensePlan,
      balanceActual: hasActual ? incomeActual - expenseActual : null,
    },
    counts: {
      income: income.length, fixed: fixed.length, loans: loans.length, otherExpenses: other.length,
      openExpenses: [...fixed, ...loans, ...other].filter((item) => item.status !== "Bezahlt").length,
      openInvoices: invoices.filter((item) => item.status === "pending").length,
    },
    categories,
    latestExpenses: other.slice(0, 10),
    gmail: {
      enabled: Boolean(gmail.enabled), configured: Boolean(gmail.configured),
      connected: Boolean(gmail.enabled && gmail.configured && !gmail.lastError),
      lastRun: gmail.lastRun || null, lastError: gmail.lastError || "",
    },
    generatedAt: new Date().toISOString(),
  };
}
