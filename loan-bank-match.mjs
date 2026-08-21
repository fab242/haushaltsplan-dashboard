export function migrateLoanBankMatches(source, migratedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const migratedIds = [];
  let changed = false;
  for (const loan of data.loans || []) {
    if (typeof loan.bankMatch !== "string") {
      loan.bankMatch = "";
      changed = true;
    }
    const previousNote = String(loan.note || "").trim();
    if (!loan.bankMatch.trim() && previousNote) {
      loan.bankMatch = previousNote;
      loan.note = "";
      migratedIds.push(loan.id);
      changed = true;
    }
  }
  if (changed) data.updatedAt = migratedAt;
  return { data, changed, migratedIds };
}

export function migrateIncomeBankMatches(source, migratedAt = new Date().toISOString()) {
  const data = structuredClone(source);
  const initializedIds = [];
  for (const income of data.recurringIncome || []) {
    if (typeof income.bankMatch === "string") continue;
    income.bankMatch = "";
    initializedIds.push(income.id);
  }
  if (initializedIds.length) data.updatedAt = migratedAt;
  return { data, changed: initializedIds.length > 0, initializedIds };
}
