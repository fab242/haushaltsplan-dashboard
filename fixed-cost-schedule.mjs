const INTERVAL_MONTHS = new Map([
  ["monthly", 1],
  ["quarterly", 3],
  ["semiannual", 6],
  ["yearly", 12],
]);

export function fixedCostIntervalMonths(value) {
  return INTERVAL_MONTHS.get(String(value || "monthly")) || 1;
}

export function isFixedCostDue(item, year, month) {
  const targetYear = Number(year);
  const targetMonth = Number(month);
  if (!Number.isInteger(targetYear) || !Number.isInteger(targetMonth) || targetMonth < 1 || targetMonth > 12) return false;
  const frequency = INTERVAL_MONTHS.has(String(item?.frequency)) ? String(item.frequency) : "monthly";
  const firstDue = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(String(item?.firstDue || ""));
  if (!firstDue) return frequency === "monthly";
  const startSerial = Number(firstDue[1]) * 12 + Number(firstDue[2]) - 1;
  const targetSerial = targetYear * 12 + targetMonth - 1;
  const difference = targetSerial - startSerial;
  return difference >= 0 && difference % fixedCostIntervalMonths(frequency) === 0;
}

function numberOrNull(value) {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isLegacyAnnualReserve(item) {
  return /\(p\.?\s*a\.?(?:\)|\s|$)/i.test(String(item?.name || ""))
    || /jahresbeitrag\s+als\s+monatsr(?:ü|u)cklage/i.test(String(item?.note || ""));
}

export function migrateFixedCostSchedules(source) {
  const data = structuredClone(source);
  const migratedAnnualIds = [];
  let changed = false;
  for (const item of data.fixedCosts || []) {
    if (!INTERVAL_MONTHS.has(String(item.frequency))) {
      if (isLegacyAnnualReserve(item)) {
        const previousMonthlyAmount = numberOrNull(item.amount);
        item.frequency = "yearly";
        item.firstDue = "";
        item.monthlyReserve = previousMonthlyAmount;
        if (previousMonthlyAmount !== null) item.amount = Math.round(previousMonthlyAmount * 1200) / 100;
        migratedAnnualIds.push(String(item.id || ""));
      } else {
        item.frequency = "monthly";
        item.firstDue = "";
        item.monthlyReserve = numberOrNull(item.monthlyReserve);
      }
      changed = true;
    }
    if (typeof item.firstDue !== "string") {
      item.firstDue = "";
      changed = true;
    }
    if (item.monthlyReserve === undefined) {
      item.monthlyReserve = null;
      changed = true;
    }
    if (typeof item.bankMatch !== "string") {
      item.bankMatch = "";
      changed = true;
    }
  }
  return { data, changed, migratedAnnualIds };
}
