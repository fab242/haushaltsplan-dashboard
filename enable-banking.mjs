import { createHash, createSign, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const API_ORIGIN = "https://api.enablebanking.com";
const DAY_MS = 24 * 60 * 60_000;

export function overlapStartDate(latestDate, overlapDays = 2) {
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(String(latestDate || ""));
  if (!match) return null;
  const date = new Date(`${latestDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - Math.max(0, Number(overlapDays) || 0));
  return date.toISOString().slice(0, 10);
}

export function sessionRetryAt(session, now, cooldownHours = 6) {
  const explicit = Date.parse(session?.next_sync_at || "");
  if (Number.isFinite(explicit) && explicit > now) return new Date(explicit).toISOString();
  const lastSuccess = Date.parse(session?.last_sync_at || "");
  const fallback = lastSuccess + Math.max(1, Number(cooldownHours) || 6) * 60 * 60_000;
  return Number.isFinite(lastSuccess) && fallback > now ? new Date(fallback).toISOString() : null;
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function isoDate(value) {
  if (!value) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return match?.[1] || null;
}

function numberValue(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function maskedIban(account) {
  const iban = String(account?.account_id?.iban || "").replace(/\s+/g, "");
  return iban ? `${iban.slice(0, 4)}••••${iban.slice(-4)}` : "";
}

function transactionText(transaction) {
  const lines = transaction?.remittance_information || transaction?.remittance_information_unstructured || [];
  if (Array.isArray(lines)) {
    return lines.map((entry) => typeof entry === "string" ? entry : entry?.unstructured || entry?.reference || "")
      .filter(Boolean).join(" · ").slice(0, 1000);
  }
  return String(lines || transaction?.note || "").slice(0, 1000);
}

function counterpartyName(transaction) {
  return String(
    transaction?.creditor?.name
    || transaction?.debtor?.name
    || transaction?.creditor_name
    || transaction?.debtor_name
    || transaction?.ultimate_creditor?.name
    || transaction?.ultimate_debtor?.name
    || "",
  ).slice(0, 300);
}

function mandateReference(transaction) {
  const schema = String(transaction?.reference_number_schema || "").toUpperCase();
  if (schema === "SDDM") return String(transaction?.reference_number || "").trim().slice(0, 300);
  return String(transaction?.mandate_id || transaction?.mandateId || transaction?.mandate_reference || "").trim().slice(0, 300);
}

export function createEnableBankingJwt(applicationId, privateKey, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ typ: "JWT", alg: "RS256", kid: applicationId }));
  const body = base64url(JSON.stringify({
    iss: "enablebanking.com",
    aud: "api.enablebanking.com",
    iat: issuedAt,
    exp: issuedAt + 300,
  }));
  const unsigned = `${header}.${body}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  return `${unsigned}.${signer.sign(privateKey).toString("base64url")}`;
}

export function normalizeEnableBankingTransaction(accountUid, transaction) {
  const rawAmount = numberValue(transaction?.transaction_amount?.amount);
  if (rawAmount === null) return null;
  const indicator = String(transaction?.credit_debit_indicator || "").toUpperCase();
  const amount = indicator === "DBIT" ? -Math.abs(rawAmount) : indicator === "CRDT" ? Math.abs(rawAmount) : rawAmount;
  const stableParts = [
    accountUid,
    transaction.transaction_id || "",
    transaction.entry_reference || "",
    transaction.booking_date || "",
    transaction.value_date || "",
    transaction.transaction_amount?.currency || "",
    String(amount),
    counterpartyName(transaction),
    transactionText(transaction),
  ];
  const externalId = createHash("sha256").update(stableParts.join("\u001f")).digest("hex");
  return {
    externalId,
    accountUid,
    transactionId: String(transaction.transaction_id || ""),
    entryReference: String(transaction.entry_reference || ""),
    bookingDate: isoDate(transaction.booking_date || transaction.booking_date_time),
    valueDate: isoDate(transaction.value_date || transaction.value_date_time),
    amount,
    currency: String(transaction.transaction_amount?.currency || "EUR"),
    status: String(transaction.status || transaction.transaction_status || ""),
    counterparty: counterpartyName(transaction),
    remittance: transactionText(transaction),
    mandateReference: mandateReference(transaction),
    raw: transaction,
  };
}

export class EnableBankingConnector {
  constructor(database, notify = () => {}, options = {}) {
    this.database = database;
    this.notify = notify;
    this.fetch = options.fetch || globalThis.fetch;
    this.afterSync = options.afterSync || (async () => ({ matched: 0, matches: [] }));
    this.enabled = String(process.env.ENABLE_BANKING_ENABLED || "false").toLowerCase() === "true";
    this.applicationId = String(process.env.ENABLE_BANKING_APPLICATION_ID || "").trim();
    this.privateKeyFile = String(process.env.ENABLE_BANKING_PRIVATE_KEY_FILE || "/app/data/enable-banking-private.pem").trim();
    this.redirectUrl = String(process.env.ENABLE_BANKING_REDIRECT_URL || "").trim();
    this.country = String(process.env.ENABLE_BANKING_COUNTRY || "DE").trim().toUpperCase();
    this.syncMinutes = Math.max(0, Number(process.env.ENABLE_BANKING_SYNC_MINUTES || 360) || 0);
    this.cooldownHours = Math.max(6, Number(process.env.ENABLE_BANKING_COOLDOWN_HOURS || 6) || 6);
    this.overlapDays = Math.max(2, Number(process.env.ENABLE_BANKING_OVERLAP_DAYS || 2) || 2);
    this.accountRefreshHours = Math.max(24, Number(process.env.ENABLE_BANKING_ACCOUNT_REFRESH_HOURS || 168) || 168);
    this.initialDate = /^20\d{2}-\d{2}-\d{2}$/.test(String(process.env.ENABLE_BANKING_INITIAL_DATE || ""))
      ? String(process.env.ENABLE_BANKING_INITIAL_DATE)
      : "2000-01-01";
    this.now = options.now || Date.now;
    this.timer = null;
    this.running = false;
    this.lastRun = null;
    this.lastError = "";
    this.application = null;
  }

  configured() {
    return Boolean(this.enabled && this.applicationId && this.redirectUrl && existsSync(this.privateKeyFile));
  }

  status() {
    return {
      enabled: this.enabled,
      configured: this.configured(),
      applicationId: this.applicationId ? `${this.applicationId.slice(0, 8)}…` : "",
      privateKeyPresent: existsSync(this.privateKeyFile),
      redirectUrl: this.redirectUrl,
      country: this.country,
      syncMinutes: this.syncMinutes,
      cooldownHours: this.cooldownHours,
      overlapDays: this.overlapDays,
      accountRefreshHours: this.accountRefreshHours,
      initialDate: this.initialDate,
      lastRun: this.lastRun,
      lastError: this.lastError,
      application: this.application,
    };
  }

  privateKey() {
    if (!existsSync(this.privateKeyFile)) throw new Error(`Enable-Banking-Schlüsseldatei fehlt: ${this.privateKeyFile}`);
    return readFileSync(this.privateKeyFile, "utf8");
  }

  async request(pathname, { method = "GET", body } = {}) {
    if (!this.configured()) throw new Error("Enable Banking ist noch nicht vollständig konfiguriert.");
    const response = await this.fetch(`${API_ORIGIN}${pathname}`, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${createEnableBankingJwt(this.applicationId, this.privateKey())}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let payload = {};
    try { payload = text ? JSON.parse(text) : {}; } catch { payload = { message: text }; }
    if (!response.ok) {
      const error = new Error(payload.message || payload.error_description || `Enable Banking antwortet mit HTTP ${response.status}.`);
      error.statusCode = response.status;
      error.providerCode = payload.error || "";
      throw error;
    }
    return payload;
  }

  async testConnection() {
    const started = Date.now();
    this.application = await this.request("/application");
    this.lastError = "";
    return { ok: true, durationMs: Date.now() - started, application: this.application };
  }

  async providers(country = this.country) {
    const query = new URLSearchParams({ country, psu_type: "personal", service: "AIS" });
    const result = await this.request(`/aspsps?${query}`);
    return (result.aspsps || []).map((provider) => ({
      name: provider.name,
      country: provider.country,
      logo: provider.logo || "",
      beta: Boolean(provider.beta),
      maximumConsentValidity: Number(provider.maximum_consent_validity || 0),
    })).sort((left, right) => left.name.localeCompare(right.name, "de"));
  }

  async startAuthorization({ providerName, providerCountry = this.country }) {
    if (!providerName) throw new Error("Bitte eine Bank auswählen.");
    const state = randomUUID();
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    await this.database.createBankingAuthState({ state, providerName, providerCountry, expiresAt });
    let validitySeconds = 180 * 24 * 60 * 60;
    try {
      const provider = (await this.providers(providerCountry)).find((entry) => entry.name === providerName);
      if (provider?.maximumConsentValidity > 0) validitySeconds = Math.min(validitySeconds, provider.maximumConsentValidity);
    } catch { /* die Bank prüft und begrenzt die Gültigkeit zusätzlich selbst */ }
    const validUntil = new Date(Date.now() + validitySeconds * 1000).toISOString();
    const result = await this.request("/auth", {
      method: "POST",
      body: {
        access: { valid_until: validUntil, balances: true, transactions: true },
        aspsp: { name: providerName, country: providerCountry },
        state,
        redirect_url: this.redirectUrl,
        psu_type: "personal",
        language: "de",
        psu_id: "haushaltsplan-owner",
      },
    });
    return { url: result.url, authorizationId: result.authorization_id, state };
  }

  async finishAuthorization({ code, state }) {
    const pending = await this.database.consumeBankingAuthState(state);
    if (!pending) throw new Error("Die Bankverknüpfung ist abgelaufen oder der Statuscode ist ungültig.");
    const session = await this.request("/sessions", { method: "POST", body: { code } });
    await this.database.upsertBankingSession({
      sessionId: session.session_id,
      providerName: session.aspsp?.name || pending.provider_name,
      providerCountry: session.aspsp?.country || pending.provider_country,
      status: "AUTHORIZED",
      validUntil: session.access?.valid_until || null,
      authorizedAt: new Date().toISOString(),
      raw: session,
    });
    await this.syncSession(session.session_id, session);
    await this.runAfterSync();
    this.notify("banking");
    return session;
  }

  async runAfterSync() {
    try {
      return await this.afterSync();
    } catch (error) {
      console.error("Automatischer Fixkostenabgleich fehlgeschlagen:", error);
      return { matched: 0, matches: [], error: error.message || "Fixkostenabgleich fehlgeschlagen." };
    }
  }

  accountRecord(session, account, balancePayload = {}) {
    const balances = balancePayload.balances || [];
    const preferred = balances.find((entry) => ["CLAV", "ITAV", "CLBD", "ITBD"].includes(entry.balance_type)) || balances[0] || {};
    const name = account.name || account.product || account.details || session.aspsp?.name || "Bankkonto";
    return {
      accountUid: account.uid,
      sessionId: session.session_id,
      providerName: session.aspsp?.name || "",
      displayName: name,
      ibanMasked: maskedIban(account),
      currency: account.currency || preferred.balance_amount?.currency || "EUR",
      cashAccountType: account.cash_account_type || "",
      balance: numberValue(preferred.balance_amount?.amount),
      balanceType: preferred.balance_type || "",
      raw: account,
    };
  }

  async fetchTransactions(accountUid, from = this.initialDate) {
    const transactions = [];
    let continuationKey = "";
    for (let page = 0; page < 50; page += 1) {
      const query = new URLSearchParams({ date_from: from, strategy: "longest" });
      if (continuationKey) query.set("continuation_key", continuationKey);
      const payload = await this.request(`/accounts/${encodeURIComponent(accountUid)}/transactions?${query}`);
      transactions.push(...(payload.transactions || []));
      continuationKey = payload.continuation_key || "";
      if (!continuationKey) break;
    }
    return transactions;
  }

  async syncSession(sessionId, knownSession = null) {
    const databaseSession = knownSession?.provider_name ? knownSession : null;
    const storedAccounts = await this.database.listBankingAccountsForSession(sessionId);
    let session = databaseSession?.raw && Object.keys(databaseSession.raw).length
      ? structuredClone(databaseSession.raw)
      : knownSession;
    session ||= {};
    session.aspsp ||= {
      name: databaseSession?.provider_name || "Bank",
      country: databaseSession?.provider_country || this.country,
    };
    let listedAccounts = session.accounts?.length ? session.accounts : session.accounts_data || [];
    if (!listedAccounts.length && storedAccounts.length) listedAccounts = storedAccounts.map((account) => ({ ...account.raw, uid: account.account_uid }));
    if (!listedAccounts.length) {
      session = await this.request(`/sessions/${encodeURIComponent(sessionId)}`);
      session.aspsp ||= { name: databaseSession?.provider_name || "Bank", country: databaseSession?.provider_country || this.country };
      listedAccounts = session.accounts?.length ? session.accounts : session.accounts_data || [];
    }
    session.session_id ||= sessionId;
    let inserted = 0;
    let accountRefreshed = false;
    try {
      const lastAccountRefresh = Date.parse(databaseSession?.last_account_refresh_at || "");
      const refreshDetails = !storedAccounts.length || !Number.isFinite(lastAccountRefresh)
        || this.now() - lastAccountRefresh >= this.accountRefreshHours * 60 * 60_000;
      accountRefreshed = refreshDetails;
      for (const listedAccount of listedAccounts) {
        const accountUid = typeof listedAccount === "string" ? listedAccount : listedAccount?.uid;
        if (!accountUid) continue;
        const stored = storedAccounts.find((item) => item.account_uid === accountUid);
        let account = stored?.raw && Object.keys(stored.raw).length
          ? structuredClone(stored.raw)
          : typeof listedAccount === "string" ? { uid: accountUid } : { ...listedAccount };
        if (refreshDetails || !stored) {
          try {
            account = await this.request(`/accounts/${encodeURIComponent(accountUid)}/details`);
            accountRefreshed = true;
          } catch (error) {
            if (error.statusCode === 429) throw error;
            /* some banks return all details in the session */
          }
        }
        account.uid ||= accountUid;
        let balances = {};
        try { balances = await this.request(`/accounts/${encodeURIComponent(accountUid)}/balances`); } catch (error) {
          if (error.statusCode === 429) throw error;
          /* balance access is optional */
        }
        await this.database.upsertBankingAccount(this.accountRecord(session, account, balances));
        const latestDate = await this.database.latestBankingTransactionDate(accountUid);
        const from = overlapStartDate(latestDate, this.overlapDays) || this.initialDate;
        for (const raw of await this.fetchTransactions(accountUid, from)) {
          const transaction = normalizeEnableBankingTransaction(accountUid, raw);
          if (transaction && await this.database.upsertBankingTransaction(transaction)) inserted += 1;
        }
      }
      await this.database.upsertBankingSession({
        sessionId,
        providerName: session.aspsp?.name || "Bank",
        providerCountry: session.aspsp?.country || this.country,
        status: session.status || "AUTHORIZED",
        validUntil: session.access?.valid_until || null,
        authorizedAt: session.authorized || null,
        lastSyncAt: new Date().toISOString(),
        raw: session,
      });
      const nextSyncAt = new Date(this.now() + this.cooldownHours * 60 * 60_000).toISOString();
      await this.database.setBankingSessionSyncResult(sessionId, { nextSyncAt, accountRefreshed });
      return { sessionId, inserted, cached: false, nextSyncAt, accountDetailsRefreshed: accountRefreshed };
    } catch (error) {
      const failures = Number(databaseSession?.consecutive_failures || 0) + 1;
      const backoffHours = error.statusCode === 429
        ? Math.min(72, this.cooldownHours * (2 ** Math.max(0, failures - 1)))
        : this.cooldownHours;
      const nextSyncAt = new Date(this.now() + backoffHours * 60 * 60_000).toISOString();
      error.nextSyncAt = nextSyncAt;
      error.rateLimited = error.statusCode === 429;
      await this.database.setBankingSessionSyncResult(sessionId, {
        error: error.message, successful: false, nextSyncAt, accountRefreshed,
      }).catch(() => {});
      throw error;
    }
  }

  async syncAll() {
    if (this.running) return { running: true, results: [] };
    this.running = true;
    const results = [];
    try {
      for (const session of await this.database.listBankingSessions()) {
        const retryAt = sessionRetryAt(session, this.now(), this.cooldownHours);
        if (retryAt) {
          results.push({
            ok: true, providerName: session.provider_name, sessionId: session.session_id,
            inserted: 0, cached: true, skipped: true, retryAt,
          });
          continue;
        }
        try {
          results.push({ ok: true, providerName: session.provider_name, ...(await this.syncSession(session.session_id, session)) });
        } catch (error) {
          results.push({
            ok: Boolean(error.rateLimited), providerName: session.provider_name, sessionId: session.session_id,
            inserted: 0, cached: Boolean(error.rateLimited), rateLimited: Boolean(error.rateLimited),
            retryAt: error.nextSyncAt || null, error: error.message,
          });
        }
      }
      this.lastRun = new Date().toISOString();
      this.lastError = results.find((item) => !item.ok)?.error || "";
      const reconciliation = results.some((item) => item.ok) ? await this.runAfterSync() : { matched: 0, matches: [] };
      if (reconciliation.error && !this.lastError) this.lastError = reconciliation.error;
      if (results.some((item) => item.ok && !item.skipped)) this.notify("banking");
      return { running: false, results, inserted: results.reduce((sum, item) => sum + (item.inserted || 0), 0), reconciliation };
    } finally {
      this.running = false;
    }
  }

  async removeSession(sessionId) {
    if (this.configured()) {
      await this.request(`/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" }).catch(() => {});
    }
    const removed = await this.database.deleteBankingSession(sessionId);
    if (removed) this.notify("banking");
    return removed;
  }

  start() {
    if (!this.configured() || !this.syncMinutes) return;
    this.timer = setInterval(() => this.syncAll().catch((error) => {
      this.lastError = error.message;
      console.error("Enable-Banking-Synchronisierung fehlgeschlagen:", error);
    }), this.syncMinutes * 60_000);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
