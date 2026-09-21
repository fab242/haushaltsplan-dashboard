import { existsSync, readFileSync, statSync } from "node:fs";
import pg from "pg";
import { DashboardDatabase as SQLiteDashboardDatabase, validateDashboardData } from "./database.mjs";
import { appendAutomationEvents, applyN26ExpenseClassifications, cleanupN26FixedCostDuplicates, importUnmatchedN26Expenses, importUnmatchedN26Income, n26ExpenseClassificationBatch, reconcileN26FixedCosts, reconcileN26Income, reconcileN26LoanPayments, replaceMonthExpensesWithN26 } from "./bank-reconciliation.mjs";
import { mergePlanningAccounts } from "./bank-account-sync.mjs";
import { migrateFixedCostSchedules } from "./fixed-cost-schedule.mjs";
import { migrateIncomeBankMatches, migrateLoanBankMatches } from "./loan-bank-match.mjs";

const { Pool } = pg;
const SCHEMA_VERSION = 12;

function readJsonFile(file) {
  const candidate = JSON.parse(readFileSync(file, "utf8"));
  if (!validateDashboardData(candidate)) throw new Error(`Ungültige Haushaltsplan-Daten in ${file}`);
  return candidate;
}

function connectionConfig() {
  const connectionString = String(process.env.DATABASE_URL || "").trim();
  const sslMode = String(process.env.PGSSLMODE || "disable").trim().toLowerCase();
  const ssl = sslMode === "disable" ? { ssl: false } : {};
  if (connectionString) return { connectionString, ...ssl };

  const required = ["PGHOST", "PGDATABASE", "PGUSER"];
  const missing = required.filter((name) => !String(process.env[name] || "").trim());
  if (missing.length) {
    throw new Error(`PostgreSQL-Konfiguration unvollständig: ${missing.join(", ")} fehlt.`);
  }
  return ssl;
}

export class PostgresDashboardDatabase {
  static async connect({ seedFile, sqliteFile, legacyJsonFile }) {
    const pool = new Pool({
      ...connectionConfig(),
      max: Number(process.env.PGPOOL_MAX || 5),
      connectionTimeoutMillis: Number(process.env.PGCONNECT_TIMEOUT_MS || 10000),
      idleTimeoutMillis: 30000,
      application_name: "haushaltsplan-dashboard",
    });
    const database = new PostgresDashboardDatabase({ pool, seedFile, sqliteFile, legacyJsonFile });
    try {
      await database.configure();
      await database.initializeData();
      await database.migrateFixedCostSchedules();
      await database.migrateLoanBankMatches();
      await database.cleanupN26FixedCostDuplicates();
      await database.syncPlanningAccountsFromBanking();
      return database;
    } catch (error) {
      await pool.end().catch(() => {});
      throw error;
    }
  }

  constructor({ pool, seedFile, sqliteFile, legacyJsonFile }) {
    this.pool = pool;
    this.seedFile = seedFile;
    this.sqliteFile = sqliteFile;
    this.legacyJsonFile = legacyJsonFile;
  }

  async configure() {
    await this.pool.query("SELECT 1");
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS haushaltsplan_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        data JSONB NOT NULL,
        schema_version INTEGER NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS haushaltsplan_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS haushaltsplan_invoice_inbox (
        id BIGSERIAL PRIMARY KEY,
        gmail_message_id TEXT NOT NULL,
        attachment_hash TEXT NOT NULL UNIQUE,
        sender TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        filename TEXT NOT NULL DEFAULT '',
        merchant TEXT NOT NULL DEFAULT '',
        invoice_date DATE,
        due_date DATE,
        amount NUMERIC(14,2),
        invoice_number TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Sonstiges',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'imported', 'rejected', 'error')),
        error TEXT NOT NULL DEFAULT '',
        imported_expense_id TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS invoice_inbox_status_idx
        ON haushaltsplan_invoice_inbox(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS haushaltsplan_banking_auth_state (
        state TEXT PRIMARY KEY,
        provider_name TEXT NOT NULL,
        provider_country TEXT NOT NULL DEFAULT 'DE',
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS haushaltsplan_banking_session (
        session_id TEXT PRIMARY KEY,
        provider_name TEXT NOT NULL,
        provider_country TEXT NOT NULL DEFAULT 'DE',
        status TEXT NOT NULL DEFAULT 'AUTHORIZED',
        valid_until TIMESTAMPTZ,
        authorized_at TIMESTAMPTZ,
        last_sync_at TIMESTAMPTZ,
        last_error TEXT NOT NULL DEFAULT '',
        next_sync_at TIMESTAMPTZ,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        last_account_refresh_at TIMESTAMPTZ,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      ALTER TABLE haushaltsplan_banking_session
        ADD COLUMN IF NOT EXISTS next_sync_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS last_account_refresh_at TIMESTAMPTZ;

      CREATE TABLE IF NOT EXISTS haushaltsplan_banking_account (
        account_uid TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES haushaltsplan_banking_session(session_id) ON DELETE CASCADE,
        provider_name TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        iban_masked TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL DEFAULT 'EUR',
        cash_account_type TEXT NOT NULL DEFAULT '',
        balance NUMERIC(18,2),
        balance_type TEXT NOT NULL DEFAULT '',
        last_sync_at TIMESTAMPTZ,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS banking_account_session_idx
        ON haushaltsplan_banking_account(session_id);

      ALTER TABLE haushaltsplan_banking_account
        ADD COLUMN IF NOT EXISTS custom_name TEXT NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS haushaltsplan_banking_transaction (
        id BIGSERIAL PRIMARY KEY,
        external_id TEXT NOT NULL UNIQUE,
        account_uid TEXT NOT NULL REFERENCES haushaltsplan_banking_account(account_uid) ON DELETE CASCADE,
        transaction_id TEXT NOT NULL DEFAULT '',
        entry_reference TEXT NOT NULL DEFAULT '',
        booking_date DATE,
        value_date DATE,
        amount NUMERIC(18,2) NOT NULL,
        currency TEXT NOT NULL DEFAULT 'EUR',
        status TEXT NOT NULL DEFAULT '',
        counterparty TEXT NOT NULL DEFAULT '',
        remittance TEXT NOT NULL DEFAULT '',
        mandate_reference TEXT NOT NULL DEFAULT '',
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS banking_transaction_account_date_idx
        ON haushaltsplan_banking_transaction(account_uid, booking_date DESC, id DESC);

      ALTER TABLE haushaltsplan_banking_transaction
        ADD COLUMN IF NOT EXISTS mandate_reference TEXT NOT NULL DEFAULT '';
    `);
    await this.pool.query(
      "UPDATE haushaltsplan_state SET schema_version = $1 WHERE id = 1 AND schema_version < $1",
      [SCHEMA_VERSION],
    );
  }

  async initializeData() {
    const initialized = await this.pool.query("SELECT 1 FROM haushaltsplan_state WHERE id = 1");
    if (initialized.rowCount) return;

    let initialData;
    let migrationSource = "seed";

    if (this.sqliteFile && existsSync(this.sqliteFile) && statSync(this.sqliteFile).size > 0) {
      const sqlite = new SQLiteDashboardDatabase({
        databaseFile: this.sqliteFile,
        seedFile: this.seedFile,
        legacyJsonFile: this.legacyJsonFile,
      });
      try {
        initialData = sqlite.read();
        migrationSource = "sqlite";
      } finally {
        sqlite.close();
      }
    } else if (this.legacyJsonFile && existsSync(this.legacyJsonFile)) {
      initialData = readJsonFile(this.legacyJsonFile);
      migrationSource = "legacy-json";
    } else {
      initialData = readJsonFile(this.seedFile);
    }

    await this.write(initialData);
    await this.setMeta("migration_source", migrationSource);
    if (migrationSource === "sqlite") await this.setMeta("sqlite_backup", this.sqliteFile);
    console.log(`PostgreSQL initialisiert; Datenquelle: ${migrationSource}.`);
  }

  async migrateFixedCostSchedules() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await client.query("SELECT data, schema_version FROM haushaltsplan_state WHERE id = 1 FOR UPDATE");
      const result = migrateFixedCostSchedules(state.rows[0]?.data);
      const schemaUpgrade = Number(state.rows[0]?.schema_version || 0) < SCHEMA_VERSION;
      if (result.changed || schemaUpgrade) {
        result.data.updatedAt = new Date().toISOString();
        await client.query(`
          UPDATE haushaltsplan_state
          SET data = $1::jsonb, schema_version = $2, updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `, [JSON.stringify(result.data), SCHEMA_VERSION]);
        await client.query(`
          INSERT INTO haushaltsplan_meta (key, value) VALUES ('fixed_cost_schedule_migration', $1)
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        `, [JSON.stringify({ migratedAnnualIds: result.migratedAnnualIds, migratedAt: result.data.updatedAt })]);
      }
      await client.query("COMMIT");
      if (result.migratedAnnualIds.length) {
        console.log(`${result.migratedAnnualIds.length} jährliche Fixkosten wurden auf echte Abbuchungsbeträge umgestellt; Fälligkeitsmonate bitte ergänzen.`);
      }
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async cleanupN26FixedCostDuplicates() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await client.query("SELECT data, schema_version FROM haushaltsplan_state WHERE id = 1 FOR UPDATE");
      const result = cleanupN26FixedCostDuplicates(state.rows[0]?.data);
      const loggedData = appendAutomationEvents(result.data, result.matches.map((match) => ({
        month: match.month,
        action: match.kind === "loan" ? "loan-paid" : "fixed-cost-paid",
        title: `${match.name || (match.kind === "loan" ? "Kreditrate" : "Fixkosten")} als bezahlt markiert`,
        detail: "Bezahlte Ausgabe anhand der Stammdaten automatisch aus „Weitere Ausgaben“ verschoben.",
        transactionId: match.transactionId,
        source: "bank-rule",
        confidence: 1,
      })));
      const schemaUpgrade = Number(state.rows[0]?.schema_version || 0) < SCHEMA_VERSION;
      if (result.cleaned || schemaUpgrade) {
        await client.query(`
          UPDATE haushaltsplan_state
          SET data = $1::jsonb, schema_version = $2, updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `, [JSON.stringify(loggedData), SCHEMA_VERSION]);
        await client.query(`
          INSERT INTO haushaltsplan_meta (key, value) VALUES ('n26_fixed_cost_duplicate_cleanup', $1)
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        `, [JSON.stringify({ cleaned: result.cleaned, matches: result.matches, cleanedAt: result.data.updatedAt || new Date().toISOString() })]);
      }
      await client.query("COMMIT");
      if (result.cleaned) console.log(`${result.cleaned} vorhandene Fixkosten-/Kreditratenduplikate aus „Weitere Ausgaben“ bereinigt.`);
      return { ...result, data: loggedData };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async migrateLoanBankMatches() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await client.query("SELECT data FROM haushaltsplan_state WHERE id = 1 FOR UPDATE");
      const loanResult = migrateLoanBankMatches(state.rows[0]?.data);
      const incomeResult = migrateIncomeBankMatches(loanResult.data);
      if (loanResult.changed || incomeResult.changed) {
        await client.query(`
          UPDATE haushaltsplan_state
          SET data = $1::jsonb, schema_version = $2, updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `, [JSON.stringify(incomeResult.data), SCHEMA_VERSION]);
      }
      await client.query("COMMIT");
      if (loanResult.migratedIds.length) console.log(`${loanResult.migratedIds.length} Kredit-Buchungstexte wurden aus dem bisherigen Hinweisfeld übernommen.`);
      if (incomeResult.initializedIds.length) console.log(`${incomeResult.initializedIds.length} Einnahmen wurden um ein separates N26-Buchungstextfeld erweitert.`);
      return { data: incomeResult.data, changed: loanResult.changed || incomeResult.changed, loanResult, incomeResult };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async getRuntimeConfig() {
    try { const parsed = JSON.parse(await this.getMeta("runtime_config", "{}")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; }
    catch { return {}; }
  }

  async setRuntimeConfig(config) {
    await this.setMeta("runtime_config", JSON.stringify(config));
    return config;
  }

  async setMeta(key, value) {
    await this.pool.query(`
      INSERT INTO haushaltsplan_meta (key, value) VALUES ($1, $2)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `, [key, String(value)]);
  }

  async getMeta(key, fallback = "") {
    const result = await this.pool.query("SELECT value FROM haushaltsplan_meta WHERE key = $1", [key]);
    return result.rows[0]?.value ?? fallback;
  }

  async write(candidate) {
    if (!validateDashboardData(candidate)) throw new Error("Die Haushaltsplan-Daten sind ungültig.");
    const loanMigration = migrateLoanBankMatches(candidate);
    const incomeMigration = migrateIncomeBankMatches(loanMigration.data);
    const cleanup = cleanupN26FixedCostDuplicates(incomeMigration.data);
    const sanitized = cleanup.data;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`
        INSERT INTO haushaltsplan_state (id, data, schema_version, updated_at)
        VALUES (1, $1::jsonb, $2, CURRENT_TIMESTAMP)
        ON CONFLICT (id) DO UPDATE SET
          data = EXCLUDED.data,
          schema_version = EXCLUDED.schema_version,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(sanitized), SCHEMA_VERSION]);
      await client.query("COMMIT");
      return { data: sanitized, cleaned: cleanup.cleaned, matches: cleanup.matches };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async read() {
    const result = await this.pool.query("SELECT data FROM haushaltsplan_state WHERE id = 1");
    const data = result.rows[0]?.data;
    if (!validateDashboardData(data)) throw new Error("PostgreSQL enthält keine gültigen Haushaltsplan-Daten.");
    return data;
  }

  async listN26CategorizationCandidates({ limit = 80 } = {}) {
    return n26ExpenseClassificationBatch(await this.read(), { limit });
  }

  async automationSummary({ limit = 200 } = {}) {
    const data = await this.read();
    const entries = (Array.isArray(data.aiAutomationLog) ? data.aiAutomationLog : [])
      .slice(0, Math.max(1, Math.min(500, Number(limit) || 200)));
    return { entries, lastRunAt: entries[0]?.recordedAt || null };
  }

  async applyN26ExpenseCategories(assignments, categorizedAt = new Date().toISOString()) {
    if (!Array.isArray(assignments) || !assignments.length) return { updated: 0, categorized: 0, fixedMatched: 0, loanMatched: 0, events: [] };
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await client.query("SELECT data FROM haushaltsplan_state WHERE id = 1 FOR UPDATE");
      const result = applyN26ExpenseClassifications(state.rows[0]?.data, assignments, categorizedAt);
      if (result.updated) {
        await client.query(`
          UPDATE haushaltsplan_state
          SET data = $1::jsonb, schema_version = $2, updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `, [JSON.stringify(result.data), SCHEMA_VERSION]);
      }
      await client.query("COMMIT");
      return { updated: result.updated, categorized: result.categorized, fixedMatched: result.fixedMatched, loanMatched: result.loanMatched, events: result.events };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async reset() {
    const seed = readJsonFile(this.seedFile);
    const written = await this.write(seed);
    await this.setMeta("migration_source", "reset-seed");
    return written.data;
  }

  async status() {
    const [identity, size, row, migrationSource] = await Promise.all([
      this.pool.query("SELECT current_database() AS database, current_user AS username"),
      this.pool.query("SELECT pg_database_size(current_database())::text AS bytes"),
      this.pool.query("SELECT schema_version, updated_at FROM haushaltsplan_state WHERE id = 1"),
      this.getMeta("migration_source", "unknown"),
    ]);
    return {
      engine: "postgresql",
      schemaVersion: Number(row.rows[0]?.schema_version || SCHEMA_VERSION),
      database: identity.rows[0]?.database || "",
      username: identity.rows[0]?.username || "",
      databaseBytes: Number(size.rows[0]?.bytes || 0),
      updatedAt: row.rows[0]?.updated_at || null,
      migrationSource,
      sqliteBackup: await this.getMeta("sqlite_backup", ""),
    };
  }

  async insertInvoice(invoice) {
    const result = await this.pool.query(`
      INSERT INTO haushaltsplan_invoice_inbox (
        gmail_message_id, attachment_hash, sender, subject, filename, merchant,
        invoice_date, due_date, amount, invoice_number, category, status, error
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (attachment_hash) DO NOTHING
      RETURNING *
    `, [
      String(invoice.gmailMessageId || ""), String(invoice.attachmentHash || ""),
      String(invoice.sender || ""), String(invoice.subject || ""), String(invoice.filename || ""),
      String(invoice.merchant || ""), invoice.invoiceDate || null, invoice.dueDate || null,
      invoice.amount ?? null, String(invoice.invoiceNumber || ""), String(invoice.category || "Sonstiges"),
      String(invoice.status || "pending"), String(invoice.error || ""),
    ]);
    return result.rows[0] || null;
  }

  async listInvoices({ status = "pending", limit = 100 } = {}) {
    const values = [];
    const where = status === "all" ? "" : `WHERE status = $${values.push(status)}`;
    values.push(Math.max(1, Math.min(250, Number(limit) || 100)));
    const result = await this.pool.query(`
      SELECT id, gmail_message_id, sender, subject, filename, merchant,
             invoice_date::text AS invoice_date, due_date::text AS due_date, amount::float8 AS amount, invoice_number,
             category, status, error, imported_expense_id, created_at, updated_at
      FROM haushaltsplan_invoice_inbox
      ${where}
      ORDER BY COALESCE(invoice_date, created_at::date) DESC, created_at DESC
      LIMIT $${values.length}
    `, values);
    return result.rows;
  }

  async getInvoice(id) {
    const result = await this.pool.query(`
      SELECT id, gmail_message_id, sender, subject, filename, merchant,
             invoice_date::text AS invoice_date, due_date::text AS due_date, amount::float8 AS amount, invoice_number,
             category, status, error, imported_expense_id, created_at, updated_at
      FROM haushaltsplan_invoice_inbox WHERE id = $1
    `, [Number(id)]);
    return result.rows[0] || null;
  }

  async updateInvoice(id, patch) {
    const allowed = new Map([
      ["merchant", "merchant"], ["invoiceDate", "invoice_date"], ["dueDate", "due_date"],
      ["amount", "amount"], ["invoiceNumber", "invoice_number"], ["category", "category"],
      ["status", "status"], ["error", "error"], ["importedExpenseId", "imported_expense_id"],
    ]);
    const entries = Object.entries(patch || {}).filter(([key]) => allowed.has(key));
    if (!entries.length) return this.getInvoice(id);
    const nullable = new Set(["invoiceDate", "dueDate", "amount"]);
    const values = entries.map(([key, value]) => value === "" && nullable.has(key) ? null : value);
    const assignments = entries.map(([key], index) => `${allowed.get(key)} = $${index + 1}`);
    values.push(Number(id));
    const result = await this.pool.query(`
      UPDATE haushaltsplan_invoice_inbox
      SET ${assignments.join(", ")}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $${values.length}
      RETURNING id
    `, values);
    return result.rowCount ? this.getInvoice(id) : null;
  }

  async createBankingAuthState({ state, providerName, providerCountry = "DE", expiresAt }) {
    await this.pool.query("DELETE FROM haushaltsplan_banking_auth_state WHERE expires_at < CURRENT_TIMESTAMP");
    await this.pool.query(`
      INSERT INTO haushaltsplan_banking_auth_state (state, provider_name, provider_country, expires_at)
      VALUES ($1, $2, $3, $4)
    `, [state, providerName, providerCountry, expiresAt]);
  }

  async consumeBankingAuthState(state) {
    const result = await this.pool.query(`
      DELETE FROM haushaltsplan_banking_auth_state
      WHERE state = $1 AND expires_at >= CURRENT_TIMESTAMP
      RETURNING provider_name, provider_country
    `, [state]);
    return result.rows[0] || null;
  }

  async upsertBankingSession(session) {
    await this.pool.query(`
      INSERT INTO haushaltsplan_banking_session (
        session_id, provider_name, provider_country, status, valid_until,
        authorized_at, last_sync_at, last_error, raw, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,CURRENT_TIMESTAMP)
      ON CONFLICT (session_id) DO UPDATE SET
        provider_name = EXCLUDED.provider_name,
        provider_country = EXCLUDED.provider_country,
        status = EXCLUDED.status,
        valid_until = EXCLUDED.valid_until,
        authorized_at = COALESCE(EXCLUDED.authorized_at, haushaltsplan_banking_session.authorized_at),
        last_sync_at = COALESCE(EXCLUDED.last_sync_at, haushaltsplan_banking_session.last_sync_at),
        last_error = EXCLUDED.last_error,
        raw = EXCLUDED.raw,
        updated_at = CURRENT_TIMESTAMP
    `, [
      session.sessionId, session.providerName, session.providerCountry || "DE",
      session.status || "AUTHORIZED", session.validUntil || null, session.authorizedAt || null,
      session.lastSyncAt || null, session.lastError || "", JSON.stringify(session.raw || {}),
    ]);
  }

  async setBankingSessionSyncResult(sessionId, {
    error = "", successful = !error, nextSyncAt = null, accountRefreshed = false,
  } = {}) {
    await this.pool.query(`
      UPDATE haushaltsplan_banking_session
      SET last_sync_at = CASE WHEN $3 THEN CURRENT_TIMESTAMP ELSE last_sync_at END,
          last_error = $2,
          next_sync_at = $4,
          consecutive_failures = CASE WHEN $3 THEN 0 ELSE consecutive_failures + 1 END,
          last_account_refresh_at = CASE WHEN $5 THEN CURRENT_TIMESTAMP ELSE last_account_refresh_at END,
          updated_at = CURRENT_TIMESTAMP
      WHERE session_id = $1
    `, [sessionId, String(error || ""), Boolean(successful), nextSyncAt, Boolean(accountRefreshed)]);
  }

  async listBankingSessions() {
    const result = await this.pool.query(`
      SELECT session_id, provider_name, provider_country, status, valid_until,
             authorized_at, last_sync_at, last_error, next_sync_at,
             consecutive_failures, last_account_refresh_at, raw
      FROM haushaltsplan_banking_session
      ORDER BY provider_name, created_at
    `);
    return result.rows;
  }

  async listBankingAccountsForSession(sessionId) {
    const result = await this.pool.query(`
      SELECT account_uid, session_id, provider_name, display_name, custom_name, iban_masked,
             currency, cash_account_type, balance::float8 AS balance, balance_type,
             last_sync_at, raw
      FROM haushaltsplan_banking_account
      WHERE session_id = $1
      ORDER BY account_uid
    `, [sessionId]);
    return result.rows;
  }

  async latestBankingTransactionDate(accountUid) {
    const result = await this.pool.query(`
      SELECT MAX(COALESCE(booking_date, value_date))::text AS latest_date
      FROM haushaltsplan_banking_transaction
      WHERE account_uid = $1
    `, [accountUid]);
    return result.rows[0]?.latest_date || null;
  }

  async deleteBankingSession(sessionId) {
    const result = await this.pool.query(
      "DELETE FROM haushaltsplan_banking_session WHERE session_id = $1 RETURNING session_id",
      [sessionId],
    );
    return Boolean(result.rowCount);
  }

  async upsertBankingAccount(account) {
    await this.pool.query(`
      INSERT INTO haushaltsplan_banking_account (
        account_uid, session_id, provider_name, display_name, iban_masked, currency,
        cash_account_type, balance, balance_type, last_sync_at, raw, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CURRENT_TIMESTAMP,$10::jsonb,CURRENT_TIMESTAMP)
      ON CONFLICT (account_uid) DO UPDATE SET
        session_id = EXCLUDED.session_id,
        provider_name = EXCLUDED.provider_name,
        display_name = EXCLUDED.display_name,
        iban_masked = EXCLUDED.iban_masked,
        currency = EXCLUDED.currency,
        cash_account_type = EXCLUDED.cash_account_type,
        balance = EXCLUDED.balance,
        balance_type = EXCLUDED.balance_type,
        last_sync_at = CURRENT_TIMESTAMP,
        raw = EXCLUDED.raw,
        updated_at = CURRENT_TIMESTAMP
    `, [
      account.accountUid, account.sessionId, account.providerName, account.displayName || "",
      account.ibanMasked || "", account.currency || "EUR", account.cashAccountType || "",
      account.balance ?? null, account.balanceType || "", JSON.stringify(account.raw || {}),
    ]);
  }

  async updateBankingAccountName(accountUid, customName) {
    const result = await this.pool.query(`
      UPDATE haushaltsplan_banking_account
      SET custom_name = $2, updated_at = CURRENT_TIMESTAMP
      WHERE account_uid = $1
      RETURNING account_uid, display_name, custom_name
    `, [accountUid, customName]);
    return result.rows[0] || null;
  }

  async syncPlanningAccountsFromBanking() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await client.query("SELECT data FROM haushaltsplan_state WHERE id = 1 FOR UPDATE");
      const bankAccounts = await client.query(`
        SELECT account_uid, provider_name, display_name, custom_name, iban_masked, currency,
               cash_account_type, balance::float8 AS balance, last_sync_at
        FROM haushaltsplan_banking_account
        ORDER BY provider_name, COALESCE(NULLIF(custom_name, ''), display_name)
      `);
      const data = structuredClone(state.rows[0]?.data);
      const merged = mergePlanningAccounts(data.accounts, bankAccounts.rows);
      if (merged.changed) {
        data.accounts = merged.accounts;
        data.updatedAt = new Date().toISOString();
        await client.query(`
          UPDATE haushaltsplan_state
          SET data = $1::jsonb, schema_version = $2, updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `, [JSON.stringify(data), SCHEMA_VERSION]);
      }
      await client.query("COMMIT");
      return { synced: bankAccounts.rowCount, changed: merged.changed };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async upsertBankingTransaction(transaction) {
    const result = await this.pool.query(`
      INSERT INTO haushaltsplan_banking_transaction (
        external_id, account_uid, transaction_id, entry_reference, booking_date,
        value_date, amount, currency, status, counterparty, remittance, mandate_reference, raw
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
      ON CONFLICT (external_id) DO UPDATE SET
        booking_date = EXCLUDED.booking_date,
        value_date = EXCLUDED.value_date,
        amount = EXCLUDED.amount,
        currency = EXCLUDED.currency,
        status = EXCLUDED.status,
        counterparty = EXCLUDED.counterparty,
        remittance = EXCLUDED.remittance,
        mandate_reference = EXCLUDED.mandate_reference,
        raw = EXCLUDED.raw,
        updated_at = CURRENT_TIMESTAMP
      RETURNING (xmax = 0) AS inserted
    `, [
      transaction.externalId, transaction.accountUid, transaction.transactionId || "",
      transaction.entryReference || "", transaction.bookingDate || null, transaction.valueDate || null,
      transaction.amount, transaction.currency || "EUR", transaction.status || "",
      transaction.counterparty || "", transaction.remittance || "", transaction.mandateReference || "", JSON.stringify(transaction.raw || {}),
    ]);
    return Boolean(result.rows[0]?.inserted);
  }

  async bankingOverview({ transactionLimit = null } = {}) {
    const normalizedTransactionLimit = transactionLimit === null || transactionLimit === undefined
      ? null
      : Math.max(1, Math.min(100000, Number(transactionLimit) || 100));
    const [sessions, accounts, transactions] = await Promise.all([
      this.listBankingSessions(),
      this.pool.query(`
        SELECT account_uid, session_id, provider_name, display_name, custom_name, iban_masked, currency,
               cash_account_type, balance::float8 AS balance, balance_type, last_sync_at
        FROM haushaltsplan_banking_account
        ORDER BY provider_name, COALESCE(NULLIF(custom_name, ''), display_name)
      `),
      this.pool.query(`
        SELECT t.external_id, t.account_uid, t.transaction_id, t.entry_reference,
               t.booking_date::text AS booking_date, t.value_date::text AS value_date,
               t.amount::float8 AS amount, t.currency, t.status, t.counterparty, t.remittance, t.mandate_reference,
               a.provider_name, COALESCE(NULLIF(a.custom_name, ''), a.display_name) AS account_name
        FROM haushaltsplan_banking_transaction t
        JOIN haushaltsplan_banking_account a ON a.account_uid = t.account_uid
        ORDER BY COALESCE(t.booking_date, t.value_date) DESC NULLS LAST, t.id DESC
        LIMIT $1
      `, [normalizedTransactionLimit]),
    ]);
    return { sessions, accounts: accounts.rows, transactions: transactions.rows };
  }

  async n26BudgetBalance({ year = null, month = null } = {}) {
    const result = await this.pool.query(`
      SELECT
        COUNT(*)::int AS account_count,
        COUNT(balance)::int AS balance_count,
        COALESCE(SUM(balance), 0)::float8 AS balance,
        MAX(last_sync_at) AS last_sync_at
      FROM haushaltsplan_banking_account
      WHERE LOWER(provider_name) LIKE 'n26%'
    `);
    const row = result.rows[0] || {};
    const budget = {
      available: Number(row.balance_count || 0) > 0,
      balance: Number(row.balance || 0),
      accountCount: Number(row.account_count || 0),
      lastSyncAt: row.last_sync_at || null,
      accounts: [],
    };
    const currentAccountsResult = await this.pool.query(`
      SELECT
        account_uid,
        COALESCE(NULLIF(custom_name, ''), display_name) AS name,
        balance::float8 AS balance
      FROM haushaltsplan_banking_account
      WHERE LOWER(provider_name) LIKE 'n26%'
        AND balance IS NOT NULL
        AND ABS(balance) >= 0.005
      ORDER BY ABS(balance) DESC, COALESCE(NULLIF(custom_name, ''), display_name)
    `);
    budget.accounts = currentAccountsResult.rows.map((account) => ({
      accountUid: account.account_uid,
      name: account.name || "N26-Konto",
      balance: Number(account.balance || 0),
    }));
    const normalizedYear = Number(year);
    const normalizedMonth = Number(month);
    if (!Number.isInteger(normalizedYear) || !Number.isInteger(normalizedMonth)
      || normalizedYear < 2020 || normalizedYear > 2100 || normalizedMonth < 1 || normalizedMonth > 12) {
      return budget;
    }

    const periodStart = `${normalizedYear}-${String(normalizedMonth).padStart(2, "0")}-01`;
    const following = new Date(Date.UTC(normalizedYear, normalizedMonth, 1));
    const nextPeriodStart = following.toISOString().slice(0, 10);
    const movementResult = await this.pool.query(`
      SELECT
        COALESCE(SUM(t.amount) FILTER (
          WHERE COALESCE(t.booking_date, t.value_date) >= $1::date
            AND COALESCE(t.booking_date, t.value_date) < $2::date
        ), 0)::float8 AS month_movement,
        COALESCE(SUM(t.amount) FILTER (
          WHERE COALESCE(t.booking_date, t.value_date) >= $2::date
        ), 0)::float8 AS later_movement,
        COUNT(*) FILTER (
          WHERE COALESCE(t.booking_date, t.value_date) >= $1::date
            AND COALESCE(t.booking_date, t.value_date) < $2::date
        )::int AS month_transaction_count,
        MIN(COALESCE(t.booking_date, t.value_date))::text AS history_starts_at
      FROM haushaltsplan_banking_transaction t
      JOIN haushaltsplan_banking_account a ON a.account_uid = t.account_uid
      WHERE LOWER(a.provider_name) LIKE 'n26%'
        AND UPPER(COALESCE(t.status, '')) NOT IN ('PDNG', 'PENDING')
    `, [periodStart, nextPeriodStart]);
    const movement = movementResult.rows[0] || {};
    const monthMovement = Number(movement.month_movement || 0);
    const laterMovement = Number(movement.later_movement || 0);
    const closingBalance = Math.round((budget.balance - laterMovement) * 100) / 100;
    const historyStartsAt = movement.history_starts_at || null;
    const lastSyncDate = budget.lastSyncAt ? String(budget.lastSyncAt).slice(0, 10) : null;
    const periodAvailable = budget.available
      && Boolean(historyStartsAt && historyStartsAt <= periodStart)
      && Boolean(lastSyncDate && periodStart <= lastSyncDate);

    const periodAccountsResult = await this.pool.query(`
      SELECT
        a.account_uid,
        COALESCE(NULLIF(a.custom_name, ''), a.display_name) AS name,
        ROUND((COALESCE(a.balance, 0) - COALESCE(SUM(t.amount) FILTER (
          WHERE COALESCE(t.booking_date, t.value_date) >= $1::date
            AND UPPER(COALESCE(t.status, '')) NOT IN ('PDNG', 'PENDING')
        ), 0))::numeric, 2)::float8 AS balance
      FROM haushaltsplan_banking_account a
      LEFT JOIN haushaltsplan_banking_transaction t ON t.account_uid = a.account_uid
      WHERE LOWER(a.provider_name) LIKE 'n26%'
      GROUP BY a.account_uid, a.custom_name, a.display_name, a.balance
      HAVING ABS(COALESCE(a.balance, 0) - COALESCE(SUM(t.amount) FILTER (
        WHERE COALESCE(t.booking_date, t.value_date) >= $1::date
          AND UPPER(COALESCE(t.status, '')) NOT IN ('PDNG', 'PENDING')
      ), 0)) >= 0.005
      ORDER BY ABS(COALESCE(a.balance, 0) - COALESCE(SUM(t.amount) FILTER (
        WHERE COALESCE(t.booking_date, t.value_date) >= $1::date
          AND UPPER(COALESCE(t.status, '')) NOT IN ('PDNG', 'PENDING')
      ), 0)) DESC, COALESCE(NULLIF(a.custom_name, ''), a.display_name)
    `, [nextPeriodStart]);

    return {
      ...budget,
      period: `${normalizedYear}-${String(normalizedMonth).padStart(2, "0")}`,
      periodAvailable,
      openingBalance: periodAvailable ? Math.round((closingBalance - monthMovement) * 100) / 100 : null,
      closingBalance: periodAvailable ? closingBalance : null,
      accounts: periodAvailable ? periodAccountsResult.rows.map((account) => ({
        accountUid: account.account_uid,
        name: account.name || "N26-Konto",
        balance: Number(account.balance || 0),
      })) : budget.accounts,
      monthMovement,
      monthTransactionCount: Number(movement.month_transaction_count || 0),
      historyStartsAt,
    };
  }

  async reconcileN26FixedCosts() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await client.query("SELECT data FROM haushaltsplan_state WHERE id = 1 FOR UPDATE");
      const transactions = await client.query(`
        SELECT t.external_id, t.account_uid, t.booking_date::text AS booking_date, t.value_date::text AS value_date,
               t.amount::float8 AS amount, t.currency, t.status, t.counterparty, t.remittance, t.mandate_reference,
               a.provider_name, COALESCE(NULLIF(a.custom_name, ''), a.display_name) AS account_name
        FROM haushaltsplan_banking_transaction t
        JOIN haushaltsplan_banking_account a ON a.account_uid = t.account_uid
        WHERE LOWER(a.provider_name) LIKE 'n26%' AND t.amount <> 0
        ORDER BY COALESCE(t.booking_date, t.value_date), t.id
      `);
      const fixedResult = reconcileN26FixedCosts(state.rows[0]?.data, transactions.rows);
      const loanResult = reconcileN26LoanPayments(fixedResult.data, transactions.rows);
      const incomeResult = reconcileN26Income(loanResult.data, transactions.rows);
      const manualIncomeResult = importUnmatchedN26Income(incomeResult.data, transactions.rows);
      const expenseResult = importUnmatchedN26Expenses(manualIncomeResult.data, transactions.rows);
      const duplicateCleanup = cleanupN26FixedCostDuplicates(expenseResult.data);
      const automationEvents = [
        ...fixedResult.matches.map((match) => ({
          month: match.month, action: "fixed-cost-paid", title: `${match.name || "Fixkosten"} als bezahlt markiert`,
          detail: "Eindeutig anhand der N26-Buchung erkannt.", amount: match.amount,
          transactionId: match.transactionId, source: "bank-rule", confidence: 1,
        })),
        ...loanResult.matches.map((match) => ({
          month: match.month, action: "loan-paid", title: `${match.name || "Kreditrate"} als bezahlt markiert`,
          detail: "Eindeutig anhand der N26-Buchung erkannt.", amount: match.amount,
          transactionId: match.transactionId, source: "bank-rule", confidence: 1,
        })),
        ...duplicateCleanup.matches.map((match) => ({
          month: match.month, action: match.kind === "loan" ? "loan-paid" : "fixed-cost-paid",
          title: `${match.name || (match.kind === "loan" ? "Kreditrate" : "Fixkosten")} als bezahlt markiert`,
          detail: "Bereits importierte N26-Ausgabe automatisch aus „Weitere Ausgaben“ verschoben.",
          transactionId: match.transactionId, source: "bank-rule", confidence: 1,
        })),
      ];
      const finalData = appendAutomationEvents(duplicateCleanup.data, automationEvents);
      const matched = fixedResult.matched + loanResult.matched + incomeResult.matched + manualIncomeResult.imported + expenseResult.imported;
      const removedInternalIncome = Number(manualIncomeResult.removedInternalIncome || 0);
      const mergedDuplicateIncome = Number(manualIncomeResult.mergedDuplicateIncome || 0);
      if (matched || removedInternalIncome || mergedDuplicateIncome || duplicateCleanup.cleaned) {
        await client.query(`
          UPDATE haushaltsplan_state
          SET data = $1::jsonb, schema_version = $2, updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `, [JSON.stringify(finalData), SCHEMA_VERSION]);
      }
      await client.query("COMMIT");
      return {
        matched,
        matches: [...fixedResult.matches, ...loanResult.matches, ...incomeResult.matches, ...manualIncomeResult.matches, ...expenseResult.matches],
        fixedMatched: fixedResult.matched,
        loanMatched: loanResult.matched,
        incomeMatched: incomeResult.matched,
        manualIncomeImported: manualIncomeResult.imported,
        expenseImported: expenseResult.imported,
        duplicatesMoved: duplicateCleanup.cleaned,
        removedInternalIncome,
        mergedDuplicateIncome,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async replaceMonthExpensesFromN26({ year, month }) {
    const targetYear = Number(year);
    const targetMonth = Number(month);
    if (!Number.isInteger(targetYear) || targetYear < 2020 || targetYear > 2100
      || !Number.isInteger(targetMonth) || targetMonth < 1 || targetMonth > 12) {
      throw new Error("Ungültiger Zielmonat für den N26-Ausgabenimport.");
    }
    const monthKey = `${targetYear}-${String(targetMonth).padStart(2, "0")}`;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await client.query("SELECT data FROM haushaltsplan_state WHERE id = 1 FOR UPDATE");
      const transactions = await client.query(`
        SELECT t.external_id, t.account_uid, t.booking_date::text AS booking_date, t.value_date::text AS value_date,
               t.amount::float8 AS amount, t.currency, t.status, t.counterparty, t.remittance, t.mandate_reference,
               a.provider_name, COALESCE(NULLIF(a.custom_name, ''), a.display_name) AS account_name
        FROM haushaltsplan_banking_transaction t
        JOIN haushaltsplan_banking_account a ON a.account_uid = t.account_uid
        WHERE LOWER(a.provider_name) LIKE 'n26%'
          AND COALESCE(t.booking_date, t.value_date) >= ($1::date - INTERVAL '2 days')
          AND COALESCE(t.booking_date, t.value_date) < ($1::date + INTERVAL '1 month 2 days')
        ORDER BY COALESCE(t.booking_date, t.value_date), t.id
      `, [`${monthKey}-01`]);
      const fixedReconciliation = reconcileN26FixedCosts(state.rows[0]?.data, transactions.rows);
      const loanReconciliation = reconcileN26LoanPayments(fixedReconciliation.data, transactions.rows);
      const result = replaceMonthExpensesWithN26(loanReconciliation.data, transactions.rows, {
        year: targetYear,
        month: targetMonth,
      });
      await client.query(`
        UPDATE haushaltsplan_state
        SET data = $1::jsonb, schema_version = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `, [JSON.stringify(result.data), SCHEMA_VERSION]);
      await client.query("COMMIT");
      return {
        month: result.month,
        removed: result.removed,
        imported: result.imported,
        excludedFixedCosts: result.excludedFixedCosts,
        excludedLoanPayments: result.excludedLoanPayments,
        excludedInternalTransfers: result.excludedInternalTransfers,
        matchedFixedCosts: fixedReconciliation.matched,
        matchedLoanPayments: loanReconciliation.matched,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async close() {
    await this.pool.end();
  }
}
