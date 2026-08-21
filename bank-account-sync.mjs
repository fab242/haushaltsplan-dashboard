function normalized(value) {
  return String(value || "").trim().toLocaleLowerCase("de-DE");
}

export function mergePlanningAccounts(sourceAccounts, bankingAccounts) {
  const accounts = structuredClone(Array.isArray(sourceAccounts) ? sourceAccounts : []);
  let changed = false;
  for (const bank of bankingAccounts || []) {
    const uid = String(bank.account_uid || "").trim();
    if (!uid) continue;
    const bankName = String(bank.custom_name || bank.display_name || "Bankkonto").trim();
    let account = accounts.find((item) => String(item.bankingAccountUid || "") === uid);
    if (!account) {
      const candidates = accounts.filter((item) => normalized(item.name) === normalized(bankName));
      if (candidates.length === 1) account = candidates[0];
    }
    if (!account) {
      account = { id: `bank-${uid}`, name: bankName, iban: "", usage: "" };
      accounts.push(account);
      changed = true;
    }
    const next = {
      bankingAccountUid: uid,
      bankingProvider: String(bank.provider_name || ""),
      bankingDisplayName: String(bank.display_name || ""),
      bankingCurrency: String(bank.currency || "EUR"),
      bankingType: String(bank.cash_account_type || ""),
      bankingBalance: bank.balance === null || bank.balance === undefined ? null : Number(bank.balance),
      bankingLastSyncAt: bank.last_sync_at || null,
    };
    if (!account.name || account.id.startsWith("bank-")) next.name = bankName;
    if (bank.iban_masked) next.iban = String(bank.iban_masked);
    for (const [key, value] of Object.entries(next)) {
      if (account[key] !== value) {
        account[key] = value;
        changed = true;
      }
    }
  }
  return { accounts, changed };
}
