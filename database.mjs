import { existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const SCHEMA_VERSION = 1;
const MONTH_SECTIONS = new Set(["income", "fixed", "loans", "oneOffExpenses"]);

const COLLECTIONS = [
  "accounts",
  "recurringIncome",
  "fixedCosts",
  "loans",
  "oneOffExpenses",
  "oneOffIncome",
];

const text = (value) => value === null || value === undefined ? "" : String(value);

const numberOrNull = (value) => {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function extras(object, knownKeys) {
  const source = object && typeof object === "object" ? object : {};
  return Object.fromEntries(Object.entries(source).filter(([key]) => !knownKeys.has(key)));
}

function jsonExtras(object, knownKeys) {
  return JSON.stringify(extras(object, knownKeys));
}

function withExtras(row, mapped) {
  return { ...parseJson(row.extra_json, {}), ...mapped };
}

export function validateDashboardData(candidate) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
  if (!candidate.settings || typeof candidate.settings !== "object" || Array.isArray(candidate.settings)) return false;
  if (!Number.isFinite(Number(candidate.settings.planYear))) return false;
  if (!COLLECTIONS.every((name) => Array.isArray(candidate[name]))) return false;
  return !candidate.months || (typeof candidate.months === "object" && !Array.isArray(candidate.months));
}

export class DashboardDatabase {
  constructor({ databaseFile, seedFile, legacyJsonFile }) {
    this.databaseFile = databaseFile;
    this.seedFile = seedFile;
    this.legacyJsonFile = legacyJsonFile;
    this.database = new DatabaseSync(databaseFile);
    this.configure();
    this.createSchema();
    this.initializeData();
  }

  configure() {
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = NORMAL");
    this.database.exec("PRAGMA busy_timeout = 5000");
  }

  createSchema() {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        plan_year INTEGER NOT NULL,
        currency TEXT NOT NULL,
        locale TEXT NOT NULL,
        quarter_months_json TEXT NOT NULL,
        server_address TEXT NOT NULL,
        server_port INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        iban TEXT NOT NULL,
        usage TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS recurring_income (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        account TEXT NOT NULL,
        frequency TEXT NOT NULL,
        amount REAL,
        note TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS fixed_costs (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        name TEXT NOT NULL,
        account TEXT NOT NULL,
        due TEXT NOT NULL,
        amount REAL,
        note TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS loans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        account TEXT NOT NULL,
        due TEXT NOT NULL,
        amount REAL,
        balance REAL,
        note TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS one_off_expenses (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        amount REAL,
        status TEXT NOT NULL,
        note TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS one_off_income (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        name TEXT NOT NULL,
        amount REAL,
        status TEXT NOT NULL,
        account TEXT NOT NULL,
        note TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS months (
        month_key TEXT PRIMARY KEY,
        notes TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS month_actuals (
        month_key TEXT NOT NULL REFERENCES months(month_key) ON DELETE CASCADE,
        section TEXT NOT NULL,
        item_id TEXT NOT NULL,
        actual REAL,
        status TEXT NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (month_key, section, item_id)
      );

      CREATE TABLE IF NOT EXISTS manual_income (
        id TEXT NOT NULL,
        month_key TEXT NOT NULL REFERENCES months(month_key) ON DELETE CASCADE,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        account TEXT NOT NULL,
        date TEXT NOT NULL,
        amount REAL,
        actual REAL,
        status TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (month_key, id)
      );

      CREATE TABLE IF NOT EXISTS manual_expenses (
        id TEXT NOT NULL,
        month_key TEXT NOT NULL REFERENCES months(month_key) ON DELETE CASCADE,
        date TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        amount REAL,
        actual REAL,
        status TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (month_key, id)
      );

      CREATE INDEX IF NOT EXISTS month_actuals_month_idx ON month_actuals(month_key);
      CREATE INDEX IF NOT EXISTS manual_income_month_idx ON manual_income(month_key, sort_order);
      CREATE INDEX IF NOT EXISTS manual_expenses_month_idx ON manual_expenses(month_key, sort_order);
    `);
    this.database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  initializeData() {
    const initialized = this.database.prepare("SELECT 1 AS present FROM settings WHERE id = 1").get();
    if (initialized) return;

    let initialData;
    let migrationSource = "seed";
    let importedLegacy = false;

    if (this.legacyJsonFile && existsSync(this.legacyJsonFile)) {
      try {
        const candidate = JSON.parse(readFileSync(this.legacyJsonFile, "utf8"));
        if (!validateDashboardData(candidate)) throw new Error("Ungültiges Haushaltsplan-Format");
        initialData = candidate;
        migrationSource = "legacy-json";
        importedLegacy = true;
      } catch (error) {
        const invalidFile = `${this.legacyJsonFile}.invalid-${Date.now()}`;
        try {
          renameSync(this.legacyJsonFile, invalidFile);
          console.warn(`Ungültige JSON-Datendatei nach ${invalidFile} verschoben.`);
        } catch {
          console.warn(`Ungültige JSON-Datendatei konnte nicht verschoben werden: ${error.message}`);
        }
      }
    }

    if (!initialData) {
      initialData = JSON.parse(readFileSync(this.seedFile, "utf8"));
      if (!validateDashboardData(initialData)) throw new Error("Die Startdaten sind ungültig.");
    }

    this.write(initialData);
    this.setMeta("migration_source", migrationSource);

    if (importedLegacy) {
      const importedFile = `${this.legacyJsonFile}.imported-${Date.now()}`;
      try {
        renameSync(this.legacyJsonFile, importedFile);
        this.setMeta("legacy_backup", importedFile);
        console.log(`Vorhandene JSON-Daten wurden importiert. Sicherung: ${importedFile}`);
      } catch (error) {
        console.warn(`JSON-Daten wurden importiert, die Ursprungsdatei blieb bestehen: ${error.message}`);
      }
    }
  }

  setMeta(key, value) {
    this.database.prepare(`
      INSERT INTO app_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, text(value));
  }

  getMeta(key, fallback = "") {
    return this.database.prepare("SELECT value FROM app_meta WHERE key = ?").get(key)?.value ?? fallback;
  }

  write(data) {
    if (!validateDashboardData(data)) throw new Error("Die Daten haben nicht das erwartete Haushaltsplan-Format.");

    const now = new Date().toISOString();
    const settings = data.settings || {};
    const knownTopLevel = new Set(["version", "settings", ...COLLECTIONS, "months", "updatedAt"]);
    const knownSettings = new Set(["planYear", "currency", "locale", "quarterMonths", "serverAddress", "serverPort"]);

    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const table of [
        "month_actuals", "manual_income", "manual_expenses", "months",
        "accounts", "recurring_income", "fixed_costs", "loans",
        "one_off_expenses", "one_off_income", "settings",
      ]) {
        this.database.exec(`DELETE FROM ${table}`);
      }

      this.database.prepare(`
        INSERT INTO settings (
          id, plan_year, currency, locale, quarter_months_json,
          server_address, server_port, extra_json
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        Number(settings.planYear),
        text(settings.currency || "EUR"),
        text(settings.locale || "de-DE"),
        JSON.stringify(Array.isArray(settings.quarterMonths) ? settings.quarterMonths : [3, 6, 9, 12]),
        text(settings.serverAddress || "192.168.0.83"),
        Number(settings.serverPort) || 7777,
        jsonExtras(settings, knownSettings),
      );

      const accountStatement = this.database.prepare(`
        INSERT INTO accounts (id, name, iban, usage, sort_order, extra_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const accountKeys = new Set(["id", "name", "iban", "usage"]);
      data.accounts.forEach((item, index) => accountStatement.run(
        text(item.id), text(item.name), text(item.iban), text(item.usage), index, jsonExtras(item, accountKeys),
      ));

      const recurringStatement = this.database.prepare(`
        INSERT INTO recurring_income (id, type, name, account, frequency, amount, note, sort_order, extra_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const recurringKeys = new Set(["id", "type", "name", "account", "frequency", "amount", "note"]);
      data.recurringIncome.forEach((item, index) => recurringStatement.run(
        text(item.id), text(item.type), text(item.name), text(item.account), text(item.frequency),
        numberOrNull(item.amount), text(item.note), index, jsonExtras(item, recurringKeys),
      ));

      const fixedStatement = this.database.prepare(`
        INSERT INTO fixed_costs (id, category, name, account, due, amount, note, sort_order, extra_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const fixedKeys = new Set(["id", "category", "name", "account", "due", "amount", "note"]);
      data.fixedCosts.forEach((item, index) => fixedStatement.run(
        text(item.id), text(item.category), text(item.name), text(item.account), text(item.due),
        numberOrNull(item.amount), text(item.note), index, jsonExtras(item, fixedKeys),
      ));

      const loanStatement = this.database.prepare(`
        INSERT INTO loans (id, name, account, due, amount, balance, note, sort_order, extra_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const loanKeys = new Set(["id", "name", "account", "due", "amount", "balance", "note"]);
      data.loans.forEach((item, index) => loanStatement.run(
        text(item.id), text(item.name), text(item.account), text(item.due), numberOrNull(item.amount),
        numberOrNull(item.balance), text(item.note), index, jsonExtras(item, loanKeys),
      ));

      const expenseStatement = this.database.prepare(`
        INSERT INTO one_off_expenses (id, date, name, category, amount, status, note, sort_order, extra_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const expenseKeys = new Set(["id", "date", "name", "category", "amount", "status", "note"]);
      data.oneOffExpenses.forEach((item, index) => expenseStatement.run(
        text(item.id), text(item.date), text(item.name), text(item.category), numberOrNull(item.amount),
        text(item.status), text(item.note), index, jsonExtras(item, expenseKeys),
      ));

      const incomeStatement = this.database.prepare(`
        INSERT INTO one_off_income (id, date, name, amount, status, account, note, sort_order, extra_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const incomeKeys = new Set(["id", "date", "name", "amount", "status", "account", "note"]);
      data.oneOffIncome.forEach((item, index) => incomeStatement.run(
        text(item.id), text(item.date), text(item.name), numberOrNull(item.amount), text(item.status),
        text(item.account), text(item.note), index, jsonExtras(item, incomeKeys),
      ));

      const monthStatement = this.database.prepare(`
        INSERT INTO months (month_key, notes, sort_order, extra_json) VALUES (?, ?, ?, ?)
      `);
      const actualStatement = this.database.prepare(`
        INSERT INTO month_actuals (month_key, section, item_id, actual, status, extra_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const manualIncomeStatement = this.database.prepare(`
        INSERT INTO manual_income (
          id, month_key, type, name, account, date, amount, actual, status, sort_order, extra_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const manualExpenseStatement = this.database.prepare(`
        INSERT INTO manual_expenses (
          id, month_key, date, name, category, amount, actual, status, sort_order, extra_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const monthKeys = new Set(["actuals", "manualIncome", "manualExpenses", "notes"]);
      const actualKeys = new Set(["actual", "status"]);
      const manualIncomeKeys = new Set(["id", "type", "name", "account", "date", "amount", "actual", "status"]);
      const manualExpenseKeys = new Set(["id", "date", "name", "category", "amount", "actual", "status"]);

      Object.entries(data.months || {}).forEach(([monthKey, month], monthIndex) => {
        const monthData = month && typeof month === "object" ? month : {};
        monthStatement.run(monthKey, text(monthData.notes), monthIndex, jsonExtras(monthData, monthKeys));

        for (const [section, records] of Object.entries(monthData.actuals || {})) {
          if (!MONTH_SECTIONS.has(section) || !records || typeof records !== "object") continue;
          for (const [itemId, record] of Object.entries(records)) {
            const actual = record && typeof record === "object" ? record : {};
            actualStatement.run(
              monthKey, section, itemId, numberOrNull(actual.actual), text(actual.status), jsonExtras(actual, actualKeys),
            );
          }
        }

        (Array.isArray(monthData.manualIncome) ? monthData.manualIncome : []).forEach((item, index) => {
          manualIncomeStatement.run(
            text(item.id), monthKey, text(item.type), text(item.name), text(item.account), text(item.date),
            numberOrNull(item.amount), numberOrNull(item.actual), text(item.status), index,
            jsonExtras(item, manualIncomeKeys),
          );
        });

        (Array.isArray(monthData.manualExpenses) ? monthData.manualExpenses : []).forEach((item, index) => {
          manualExpenseStatement.run(
            text(item.id), monthKey, text(item.date), text(item.name), text(item.category),
            numberOrNull(item.amount), numberOrNull(item.actual), text(item.status), index,
            jsonExtras(item, manualExpenseKeys),
          );
        });
      });

      this.setMeta("schema_version", SCHEMA_VERSION);
      this.setMeta("data_version", Number(data.version) || 1);
      this.setMeta("updated_at", text(data.updatedAt || now));
      this.setMeta("top_level_extra", JSON.stringify(extras(data, knownTopLevel)));
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  read() {
    const settingsRow = this.database.prepare("SELECT * FROM settings WHERE id = 1").get();
    if (!settingsRow) throw new Error("Die Haushaltsdatenbank ist noch nicht initialisiert.");

    const settings = withExtras(settingsRow, {
      planYear: Number(settingsRow.plan_year),
      currency: settingsRow.currency,
      locale: settingsRow.locale,
      quarterMonths: parseJson(settingsRow.quarter_months_json, [3, 6, 9, 12]),
      serverAddress: settingsRow.server_address,
      serverPort: Number(settingsRow.server_port),
    });

    const accounts = this.database.prepare("SELECT * FROM accounts ORDER BY sort_order, rowid").all().map((row) => withExtras(row, {
      id: row.id, name: row.name, iban: row.iban, usage: row.usage,
    }));
    const recurringIncome = this.database.prepare("SELECT * FROM recurring_income ORDER BY sort_order, rowid").all().map((row) => withExtras(row, {
      id: row.id, type: row.type, name: row.name, account: row.account, frequency: row.frequency,
      amount: row.amount, note: row.note,
    }));
    const fixedCosts = this.database.prepare("SELECT * FROM fixed_costs ORDER BY sort_order, rowid").all().map((row) => withExtras(row, {
      id: row.id, category: row.category, name: row.name, account: row.account, due: row.due,
      amount: row.amount, note: row.note,
    }));
    const loans = this.database.prepare("SELECT * FROM loans ORDER BY sort_order, rowid").all().map((row) => withExtras(row, {
      id: row.id, name: row.name, account: row.account, due: row.due, amount: row.amount,
      balance: row.balance, note: row.note,
    }));
    const oneOffExpenses = this.database.prepare("SELECT * FROM one_off_expenses ORDER BY sort_order, rowid").all().map((row) => withExtras(row, {
      id: row.id, date: row.date, name: row.name, category: row.category, amount: row.amount,
      status: row.status, note: row.note,
    }));
    const oneOffIncome = this.database.prepare("SELECT * FROM one_off_income ORDER BY sort_order, rowid").all().map((row) => withExtras(row, {
      id: row.id, date: row.date, name: row.name, amount: row.amount, status: row.status,
      account: row.account, note: row.note,
    }));

    const months = {};
    for (const row of this.database.prepare("SELECT * FROM months ORDER BY sort_order, month_key").all()) {
      months[row.month_key] = withExtras(row, {
        actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
        manualIncome: [],
        manualExpenses: [],
        notes: row.notes,
      });
    }

    for (const row of this.database.prepare("SELECT * FROM month_actuals ORDER BY month_key, section, item_id").all()) {
      if (!months[row.month_key] || !MONTH_SECTIONS.has(row.section)) continue;
      months[row.month_key].actuals[row.section][row.item_id] = withExtras(row, {
        actual: row.actual,
        status: row.status,
      });
    }

    for (const row of this.database.prepare("SELECT * FROM manual_income ORDER BY month_key, sort_order, rowid").all()) {
      if (!months[row.month_key]) continue;
      months[row.month_key].manualIncome.push(withExtras(row, {
        id: row.id, type: row.type, name: row.name, account: row.account, date: row.date,
        amount: row.amount, actual: row.actual, status: row.status,
      }));
    }

    for (const row of this.database.prepare("SELECT * FROM manual_expenses ORDER BY month_key, sort_order, rowid").all()) {
      if (!months[row.month_key]) continue;
      months[row.month_key].manualExpenses.push(withExtras(row, {
        id: row.id, date: row.date, name: row.name, category: row.category, amount: row.amount,
        actual: row.actual, status: row.status,
      }));
    }

    return {
      ...parseJson(this.getMeta("top_level_extra", "{}"), {}),
      version: Number(this.getMeta("data_version", "1")) || 1,
      settings,
      accounts,
      recurringIncome,
      fixedCosts,
      loans,
      oneOffExpenses,
      oneOffIncome,
      months,
      updatedAt: this.getMeta("updated_at", ""),
    };
  }

  reset() {
    const seed = JSON.parse(readFileSync(this.seedFile, "utf8"));
    this.write(seed);
    this.setMeta("migration_source", "reset-to-seed");
    return this.read();
  }

  status() {
    const tableCounts = {};
    for (const table of ["accounts", "recurring_income", "fixed_costs", "loans", "one_off_expenses", "one_off_income", "months", "month_actuals", "manual_income", "manual_expenses"]) {
      tableCounts[table] = Number(this.database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count);
    }
    return {
      engine: "sqlite",
      schemaVersion: SCHEMA_VERSION,
      databaseBytes: statSync(this.databaseFile).size,
      migrationSource: this.getMeta("migration_source", "unknown"),
      updatedAt: this.getMeta("updated_at", ""),
      tableCounts,
    };
  }

  close() {
    this.database.close();
  }
}
