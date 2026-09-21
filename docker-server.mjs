import http from "node:http";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDashboardData } from "./database.mjs";
import { PostgresDashboardDatabase } from "./postgres-database.mjs";
import { scanReceiptImage } from "./receipt-ocr.mjs";
import { GmailInvoiceImporter } from "./gmail-invoices.mjs";
import { EnableBankingConnector } from "./enable-banking.mjs";

const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.join(APP_ROOT, "public", "dashboard");
const SEED_FILE = path.join(PUBLIC_ROOT, "seed.json");
const PACKAGE_FILE = path.join(APP_ROOT, "package.json");
const CONFIG_FILE = process.env.CONFIG_FILE || path.join(APP_ROOT, "config", "settings.json");
const CONFIG_ENV_KEYS = [
  "PUID", "PGID", "TZ",
  "PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGSSLMODE", "PGPOOL_MAX",
  "DASHBOARD_USER",
  "GMAIL_ENABLED", "GMAIL_USER", "GMAIL_INVOICE_LABEL", "GMAIL_PROCESSED_LABEL", "GMAIL_POLL_MINUTES",
  "AI_PROVIDER", "AI_AUTOMATION_MINUTES",
  "OLLAMA_ENABLED", "OLLAMA_BASE_URL", "OLLAMA_MODEL",
  "OPENAI_ENABLED", "OPENAI_BASE_URL", "OPENAI_MODEL",
  "ENABLE_BANKING_ENABLED", "ENABLE_BANKING_REDIRECT_URL", "ENABLE_BANKING_COUNTRY",
  "ENABLE_BANKING_SYNC_MINUTES", "ENABLE_BANKING_COOLDOWN_HOURS", "ENABLE_BANKING_OVERLAP_DAYS",
  "ENABLE_BANKING_ACCOUNT_REFRESH_HOURS", "ENABLE_BANKING_INITIAL_DATE",
  "HOME_ASSISTANT_ORIGIN",
];
let fileConfig = {};
try {
  const config = JSON.parse(await readFile(CONFIG_FILE, "utf8"));
  fileConfig = config && typeof config === "object" && !Array.isArray(config) ? config : {};
  for (const key of CONFIG_ENV_KEYS) {
    if (process.env[key] === undefined && config[key] !== undefined && config[key] !== null) {
      process.env[key] = String(config[key]);
    }
  }
} catch (error) {
  console.warn(`Konfigurationsdatei konnte nicht gelesen werden: ${error.message}`);
}
const SQLITE_DATABASE_FILE = path.resolve(process.env.SQLITE_DATABASE_FILE || process.env.DATABASE_FILE || path.join(APP_ROOT, "data", "household.sqlite"));
const LEGACY_JSON_FILE = path.resolve(process.env.LEGACY_JSON_FILE || path.join(APP_ROOT, "data", "household.json"));
const PORT = Number(process.env.PORT) || 7777;
const HOST = process.env.HOST || "0.0.0.0";
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 30 * 1024 * 1024;
const SECRET_ENV_NAMES = ["PGPASSWORD", "DASHBOARD_PASSWORD", "GMAIL_APP_PASSWORD", "ENABLE_BANKING_APPLICATION_ID", "OPENAI_API_KEY"];
const ADMIN_EDITABLE_SECRETS = new Map([
  ["pgPassword", { filename: "pg_password", env: "PGPASSWORD" }],
  ["dashboardPassword", { filename: "dashboard_password", env: "DASHBOARD_PASSWORD" }],
  ["gmailAppPassword", { filename: "gmail_app_password", env: "GMAIL_APP_PASSWORD" }],
  ["enableBankingApplicationId", { filename: "enable_banking_application_id", env: "ENABLE_BANKING_APPLICATION_ID" }],
  ["openaiApiKey", { filename: "openai_api_key", env: "OPENAI_API_KEY" }],
]);
const SECRET_DIRECTORY = "/run/haushaltsplan-secrets";
for (const name of SECRET_ENV_NAMES) {
  const secretFile = String(process.env[`${name}_FILE`] || "").trim();
  if (!process.env[name] && secretFile) {
    try { process.env[name] = (await readFile(secretFile, "utf8")).replace(/\r?\n$/, ""); }
    catch { console.warn(`Secret-Datei für ${name} konnte nicht gelesen werden.`); }
  }
}
let AUTH_USER = process.env.DASHBOARD_USER || "";
let AUTH_PASSWORD = process.env.DASHBOARD_PASSWORD || "";
let AUTH_ENABLED = Boolean(AUTH_USER && AUTH_PASSWORD);
const OLLAMA_ENABLED = String(process.env.OLLAMA_ENABLED || "false").toLowerCase() === "true";
const OLLAMA_BASE_URL = String(process.env.OLLAMA_BASE_URL || "http://host.docker.internal:11434").replace(/\/+$/, "");
const OLLAMA_MODEL = String(process.env.OLLAMA_MODEL || "gemma4:e4b").trim();
const OPENAI_ENABLED = String(process.env.OPENAI_ENABLED || "false").toLowerCase() === "true";
const OPENAI_BASE_URL = String(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
const OPENAI_MODEL = String(process.env.OPENAI_MODEL || "gpt-5-mini").trim();
const AI_AUTOMATION_MINUTES = Math.min(1440, Math.max(5, Number(process.env.AI_AUTOMATION_MINUTES || 15) || 15));
const APP_VERSION = String(JSON.parse(await readFile(PACKAGE_FILE, "utf8")).version || "unbekannt");
const HOME_ASSISTANT_ORIGIN = (() => {
  try { return new URL(String(process.env.HOME_ASSISTANT_ORIGIN || "")).origin; }
  catch { return ""; }
})();
const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
]);

await mkdir(path.dirname(SQLITE_DATABASE_FILE), { recursive: true });

const database = await PostgresDashboardDatabase.connect({
  sqliteFile: SQLITE_DATABASE_FILE,
  seedFile: SEED_FILE,
  legacyJsonFile: LEGACY_JSON_FILE,
});
const runtimeDefaults = {
  aiProvider: String(process.env.AI_PROVIDER || "auto").toLowerCase(),
  ollamaEnabled: OLLAMA_ENABLED, ollamaBaseUrl: OLLAMA_BASE_URL, ollamaModel: OLLAMA_MODEL,
  openaiEnabled: OPENAI_ENABLED, openaiBaseUrl: OPENAI_BASE_URL, openaiModel: OPENAI_MODEL,
};
let runtimeConfig = { ...runtimeDefaults, ...(await database.getRuntimeConfig()) };
const activeOllamaConfig = () => ({ enabled: Boolean(runtimeConfig.ollamaEnabled), baseUrl: String(runtimeConfig.ollamaBaseUrl || OLLAMA_BASE_URL).replace(/\/+$/, ""), model: String(runtimeConfig.ollamaModel || OLLAMA_MODEL).trim() });
const activeOpenAiConfig = () => ({
  enabled: Boolean(runtimeConfig.openaiEnabled),
  baseUrl: String(runtimeConfig.openaiBaseUrl || OPENAI_BASE_URL).replace(/\/+$/, ""),
  model: String(runtimeConfig.openaiModel || OPENAI_MODEL).trim(),
  configured: Boolean(process.env.OPENAI_API_KEY),
});
const activeAiConfig = () => ({ provider: ["auto", "openai", "ollama"].includes(runtimeConfig.aiProvider) ? runtimeConfig.aiProvider : "auto", ollama: activeOllamaConfig(), openai: activeOpenAiConfig() });
const gmailImporter = new GmailInvoiceImporter(database);
let automationRuntime = { running: false, lastRunAt: null, lastError: "", reason: "", result: null };

async function runBackgroundAutomation(reason = "scheduled") {
  if (automationRuntime.running) return { running: true, ...(automationRuntime.result || {}) };
  automationRuntime = { ...automationRuntime, running: true, reason, lastError: "" };
  try {
    const cleanup = await database.cleanupN26FixedCostDuplicates();
    const classification = await autoClassifyN26Expenses();
    const result = { cleanup: cleanup.cleaned || 0, classification };
    automationRuntime = { running: false, lastRunAt: new Date().toISOString(), lastError: classification.error || "", reason, result };
    return result;
  } catch (error) {
    automationRuntime = { ...automationRuntime, running: false, lastRunAt: new Date().toISOString(), lastError: error.message || "Automatik fehlgeschlagen." };
    throw error;
  }
}
const enableBanking = new EnableBankingConnector(database, () => {}, {
  afterSync: async () => {
    const accounts = await database.syncPlanningAccountsFromBanking();
    const result = await database.reconcileN26FixedCosts();
    const automation = await runBackgroundAutomation("banking-sync");
    const classification = automation.classification || {};
    return { ...result, categorization: classification, classification, accountsSynced: accounts.synced, accountsChanged: accounts.changed };
  },
});

function sanitizeRuntimeConfig(payload) {
  const value = payload && typeof payload === "object" ? payload : {};
  const baseUrl = String(value.ollamaBaseUrl || "").trim().replace(/\/+$/, "");
  const model = String(value.ollamaModel || "").trim();
  const openaiBaseUrl = String(value.openaiBaseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, "");
  const openaiModel = String(value.openaiModel || "").trim();
  const aiProvider = String(value.aiProvider || "auto").toLowerCase();
  if (!["auto", "openai", "ollama"].includes(aiProvider)) throw new Error("Bitte einen gültigen KI-Anbieter auswählen.");
  if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw new Error("Die Ollama-Adresse muss mit http:// oder https:// beginnen.");
  if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(model)) throw new Error("Der Ollama-Modellname enthält ungültige Zeichen.");
  if (openaiBaseUrl !== "https://api.openai.com/v1") throw new Error("Für ChatGPT ist ausschließlich die offizielle OpenAI-API-Adresse zulässig.");
  if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(openaiModel)) throw new Error("Der OpenAI-Modellname enthält ungültige Zeichen.");
  return {
    aiProvider,
    ollamaEnabled: Boolean(value.ollamaEnabled), ollamaBaseUrl: baseUrl, ollamaModel: model,
    openaiEnabled: Boolean(value.openaiEnabled), openaiBaseUrl, openaiModel,
  };
}

const ADMIN_SETTING_DEFINITIONS = [
  ["PUID", "PUID", "number", "System"], ["PGID", "PGID", "number", "System"], ["TZ", "Zeitzone", "text", "System"],
  ["PGHOST", "PostgreSQL-Host", "text", "PostgreSQL"], ["PGPORT", "PostgreSQL-Port", "number", "PostgreSQL"], ["PGDATABASE", "PostgreSQL-Datenbank", "text", "PostgreSQL"], ["PGUSER", "PostgreSQL-Benutzer", "text", "PostgreSQL"], ["PGSSLMODE", "PostgreSQL TLS", "select", "PostgreSQL", ["disable", "prefer", "require", "verify-ca", "verify-full"]], ["PGPOOL_MAX", "PostgreSQL Pool", "number", "PostgreSQL"],
  ["DASHBOARD_USER", "Dashboard-Benutzer", "text", "Dashboard"], ["HOME_ASSISTANT_ORIGIN", "Home-Assistant-Origin", "url", "Dashboard"],
  ["GMAIL_ENABLED", "Gmail-Import", "boolean", "Gmail"], ["GMAIL_USER", "Gmail-Benutzer", "text", "Gmail"], ["GMAIL_INVOICE_LABEL", "Rechnungslabel", "text", "Gmail"], ["GMAIL_PROCESSED_LABEL", "Verarbeitet-Label", "text", "Gmail"], ["GMAIL_POLL_MINUTES", "Abrufintervall (Minuten)", "number", "Gmail"],
  ["ENABLE_BANKING_ENABLED", "Enable Banking", "boolean", "Banking"], ["ENABLE_BANKING_REDIRECT_URL", "Banking-Callback", "url", "Banking"], ["ENABLE_BANKING_COUNTRY", "Banking-Land", "text", "Banking"], ["ENABLE_BANKING_SYNC_MINUTES", "Sync-Intervall (Minuten)", "number", "Banking"], ["ENABLE_BANKING_COOLDOWN_HOURS", "Cooldown (Stunden)", "number", "Banking"], ["ENABLE_BANKING_OVERLAP_DAYS", "Überlappung (Tage)", "number", "Banking"], ["ENABLE_BANKING_ACCOUNT_REFRESH_HOURS", "Konten-Aktualisierung (Stunden)", "number", "Banking"], ["ENABLE_BANKING_INITIAL_DATE", "Banking-Startdatum", "date", "Banking"],
  ["AI_AUTOMATION_MINUTES", "KI-Automatik (Minuten)", "number", "KI"],
];
const ADMIN_SETTING_KEYS = new Set(ADMIN_SETTING_DEFINITIONS.map(([key]) => key));

function editableSettings() {
  return ADMIN_SETTING_DEFINITIONS.map(([key, label, type, group, options]) => ({
    key, label, type, group, ...(options ? { options } : {}),
    value: String(fileConfig[key] ?? process.env[key] ?? ""),
  }));
}

function sanitizeEditableSettings(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Die Einstellungen sind ungültig.");
  const next = { ...fileConfig };
  for (const [key, raw] of Object.entries(payload)) {
    if (!ADMIN_SETTING_KEYS.has(key)) throw new Error(`Die Einstellung ${key} darf nicht geändert werden.`);
    const definition = ADMIN_SETTING_DEFINITIONS.find(([candidate]) => candidate === key);
    const type = definition[2];
    let value = type === "boolean" ? (raw === true || String(raw).toLowerCase() === "true" ? "true" : "false") : String(raw ?? "").trim();
    if (value.length > 1000 || /\0|\r|\n/.test(value)) throw new Error(`${definition[1]} enthält einen ungültigen Wert.`);
    if (type === "number" && (!/^\d+$/.test(value) || Number(value) < 0 || Number(value) > 100000)) throw new Error(`${definition[1]} muss eine gültige positive Zahl sein.`);
    if (type === "date" && value && !/^20\d{2}-\d{2}-\d{2}$/.test(value)) throw new Error(`${definition[1]} ist kein gültiges Datum.`);
    if (type === "url" && value && !/^https?:\/\/[^\s]+$/i.test(value)) throw new Error(`${definition[1]} muss mit http:// oder https:// beginnen.`);
    if (definition[4] && !definition[4].includes(value)) throw new Error(`${definition[1]} enthält keine erlaubte Auswahl.`);
    next[key] = value;
  }
  return next;
}
function adminStatusPayload(databaseStatus) {
  return { protected: AUTH_ENABLED, runtimeConfig: activeAiConfig(), settings: editableSettings(), automationIntervalMinutes: AI_AUTOMATION_MINUTES,
    database: { engine: databaseStatus.engine, database: databaseStatus.database, username: databaseStatus.username, updatedAt: databaseStatus.updatedAt },
    secrets: SECRET_ENV_NAMES.map((name) => ({ name, configured: Boolean(process.env[name]) })),
    github: { note: "GitHub-Tokens werden bewusst nicht im Dashboard oder Container gespeichert." } };
}
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function addSecurityHeaders(response) {
  response.setHeader("X-Haushaltsplan-Version", APP_VERSION);
  const additionalFrameAncestor = HOME_ASSISTANT_ORIGIN ? ` ${HOME_ASSISTANT_ORIGIN}` : "";
  response.setHeader("Content-Security-Policy", `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'${additionalFrameAncestor}`);
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
}

const ADMIN_SESSIONS = new Map();
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function parseCookies(request) {
  return Object.fromEntries(String(request.headers.cookie || "").split(";").map((part) => {
    const separator = part.indexOf("=");
    return separator < 0 ? [] : [part.slice(0, separator).trim(), decodeURIComponent(part.slice(separator + 1).trim())];
  }).filter((entry) => entry.length === 2));
}
function basicAuthorized(request) {
  const header = request.headers.authorization || "";
  if (!header.startsWith("Basic ")) return false;
  try {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    return separator >= 0 && decoded.slice(0, separator) === AUTH_USER && decoded.slice(separator + 1) === AUTH_PASSWORD;
  } catch { return false; }
}
function authorized(request) {
  if (!AUTH_ENABLED) return false;
  if (basicAuthorized(request)) return true;
  const token = parseCookies(request).haushaltsplan_admin;
  const expiresAt = token ? ADMIN_SESSIONS.get(token) : 0;
  if (!expiresAt || expiresAt <= Date.now()) {
    if (token) ADMIN_SESSIONS.delete(token);
    return false;
  }
  return true;
}
function createAdminSession() {
  const token = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  ADMIN_SESSIONS.set(token, Date.now() + ADMIN_SESSION_TTL_MS);
  return token;
}
async function readRequestForm(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) throw new Error("Anmeldung ist zu groß.");
    chunks.push(chunk);
  }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
}
function sendAdminLoginPage(response, failed) {
  const message = failed ? '<p class="error">Benutzername oder Passwort ist nicht korrekt.</p>' : "";
  const body = '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Administration anmelden</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#09181f;color:#edf7fa;font:16px system-ui,sans-serif}.card{width:min(390px,calc(100% - 40px));padding:30px;border:1px solid #3e6573;border-radius:20px;background:#142a34;box-shadow:0 16px 40px #0008}h1{margin:0 0 8px}p{color:#b6cbd2}label{display:grid;gap:7px;margin-top:16px}input{box-sizing:border-box;width:100%;padding:12px;border:1px solid #4e7887;border-radius:10px;background:#0c2029;color:#fff;font:inherit}button{width:100%;margin-top:24px;padding:12px;border:0;border-radius:10px;background:#68c9a3;color:#0b2621;font-weight:700;font:inherit;cursor:pointer}.error{padding:10px;border-radius:10px;background:#4a2630;color:#ffd8df}</style><main class="card"><h1>Administration</h1><p>Bitte mit dem Dashboard-Benutzer anmelden.</p>'+message+'<form method="post" action="/api/admin/login"><label>Benutzername<input name="username" autocomplete="username" required autofocus></label><label>Passwort<input type="password" name="password" autocomplete="current-password" required></label><button type="submit">Anmelden</button></form></main></html>';
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
  response.end(body);
}

async function readRequestJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("Das Backup ist größer als 2 MB.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Die Anfrage enthält kein gültiges JSON.");
    error.statusCode = 400;
    throw error;
  }
}

function analysisNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : 0;
}

function cleanOllamaAnalysisPayload(payload) {
  const period = /^20\d{2}-(0[1-9]|1[0-2])$/.test(String(payload?.period || "")) ? String(payload.period) : "";
  if (!period) {
    const error = new Error("Für die Analyse fehlt ein gültiger Budgetmonat.");
    error.statusCode = 400;
    throw error;
  }
  const totals = payload?.totals && typeof payload.totals === "object" ? payload.totals : {};
  const forecast = payload?.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const categories = Array.isArray(payload?.categories) ? payload.categories.slice(0, 15).map((entry) => ({
    category: String(entry?.category || "Sonstiges").slice(0, 60),
    plan: analysisNumber(entry?.plan),
    actual: analysisNumber(entry?.actual),
  })) : [];
  const loans = Array.isArray(payload?.loans) ? payload.loans.slice(0, 20).map((entry) => ({
    name: String(entry?.name || "Kredit").slice(0, 80),
    plan: analysisNumber(entry?.plan),
    actual: analysisNumber(entry?.actual),
    paid: entry?.paid === true,
    paymentDate: /^20\d{2}-\d{2}-\d{2}$/.test(String(entry?.paymentDate || "")) ? String(entry.paymentDate) : "",
  })) : [];
  const fixedCosts = Array.isArray(payload?.fixedCosts) ? payload.fixedCosts.slice(0, 40).map((entry) => ({
    name: String(entry?.name || "Fixkosten").slice(0, 80),
    plan: analysisNumber(entry?.plan),
    actual: analysisNumber(entry?.actual),
    paid: entry?.paid === true,
    paymentDate: /^20\d{2}-\d{2}-\d{2}$/.test(String(entry?.paymentDate || "")) ? String(entry.paymentDate) : "",
  })) : [];
  const unclearExpenses = Array.isArray(payload?.unclearExpenses) ? payload.unclearExpenses.slice(0, 40).map((entry) => ({
    date: /^20\d{2}-\d{2}-\d{2}$/.test(String(entry?.date || "")) ? String(entry.date) : "",
    name: String(entry?.name || "Ausgabe").slice(0, 120),
    amount: analysisNumber(entry?.amount),
  })) : [];
  return {
    period,
    totals: {
      incomePlan: analysisNumber(totals.incomePlan), incomeActual: analysisNumber(totals.incomeActual),
      fixedPlan: analysisNumber(totals.fixedPlan), fixedActual: analysisNumber(totals.fixedActual),
      loansPlan: analysisNumber(totals.loansPlan), loansActual: analysisNumber(totals.loansActual),
      otherPlan: analysisNumber(totals.otherPlan), otherActual: analysisNumber(totals.otherActual),
    },
    forecast: { income: analysisNumber(forecast.income), expenses: analysisNumber(forecast.expenses), balance: analysisNumber(forecast.balance) },
    categories,
    loans,
    fixedCosts,
    unclearExpenses,
  };
}

function cleanAiAnalysisResult(value) {
  const allowedStatuses = new Set(["open", "resolved", "ignored"]);
  return {
    summary: String(value?.summary || "").trim().slice(0, 4000),
    findings: (Array.isArray(value?.findings) ? value.findings : []).slice(0, 30).map((finding, index) => ({
      id: String(finding?.id || `finding-${index + 1}`).trim().slice(0, 80),
      title: String(finding?.title || "Auffälligkeit").trim().slice(0, 160),
      detail: String(finding?.detail || "").trim().slice(0, 1200),
      reference: String(finding?.reference || "").trim().slice(0, 240),
      status: allowedStatuses.has(String(finding?.status || "")) ? String(finding.status) : "open",
    })).filter((finding) => finding.title || finding.detail),
    nextSteps: (Array.isArray(value?.nextSteps) ? value.nextSteps : []).slice(0, 10)
      .map((step) => String(step || "").trim().slice(0, 400)).filter(Boolean),
  };
}

function selectedAiProviders() {
  const config = activeAiConfig();
  const available = [];
  if (config.openai.enabled && config.openai.configured) available.push("openai");
  if (config.ollama.enabled) available.push("ollama");
  if (config.provider === "auto") return available;
  return available.includes(config.provider) ? [config.provider] : [];
}

function openAiOutputText(result) {
  if (String(result?.output_text || "").trim()) return String(result.output_text).trim();
  return (Array.isArray(result?.output) ? result.output : []).flatMap((item) => Array.isArray(item?.content) ? item.content : [])
    .filter((part) => part?.type === "output_text" && part.text).map((part) => String(part.text)).join("\n").trim();
}

async function requestAiProvider(provider, prompt, { json = false, timeoutMs = 180_000 } = {}) {
  if (provider === "openai") {
    const config = activeOpenAiConfig();
    const upstream = await fetch(`${config.baseUrl}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model: config.model, input: prompt, store: false, max_output_tokens: json ? 4000 : 2000, ...(json ? { text: { format: { type: "json_object" } } } : {}) }),
    });
    const result = await upstream.json().catch(() => ({}));
    const output = openAiOutputText(result);
    if (!upstream.ok || !output) throw new Error(result?.error?.message || "ChatGPT konnte keine Antwort erzeugen.");
    return { text: output.slice(0, 24000), provider, model: config.model };
  }
  const config = activeOllamaConfig();
  const upstream = await fetch(`${config.baseUrl}/api/generate`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model: config.model, prompt, stream: false, think: false, ...(json ? { format: "json" } : {}), options: { temperature: json ? 0 : 0.2, num_predict: json ? 1600 : 800 } }),
  });
  const result = await upstream.json().catch(() => ({}));
  const output = String(result.response || "").trim();
  if (!upstream.ok || !output) throw new Error(result.error || "Ollama konnte keine Antwort erzeugen.");
  return { text: output.slice(0, 24000), provider, model: config.model };
}

async function completeWithAi(prompt, options = {}) {
  const providers = selectedAiProviders();
  if (!providers.length) {
    const error = new Error("Kein einsatzbereiter KI-Anbieter konfiguriert. Bitte ChatGPT oder Ollama im Adminpanel aktivieren.");
    error.statusCode = 503;
    throw error;
  }
  const errors = [];
  for (const provider of providers) {
    try { return await requestAiProvider(provider, prompt, options); }
    catch (error) { errors.push(`${provider === "openai" ? "ChatGPT" : "Ollama"}: ${error.message}`); }
  }
  const error = new Error(errors.join(" · ") || "Die KI ist nicht erreichbar.");
  error.statusCode = 502;
  throw error;
}

function parseAiJsonOutput(value) {
  const cleaned = String(value || "").replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
  try { return JSON.parse(cleaned); }
  catch {
    const objectStart = cleaned.indexOf("{");
    const objectEnd = cleaned.lastIndexOf("}");
    if (objectStart >= 0 && objectEnd > objectStart) return JSON.parse(cleaned.slice(objectStart, objectEnd + 1));
    const arrayStart = cleaned.indexOf("[");
    const arrayEnd = cleaned.lastIndexOf("]");
    if (arrayStart >= 0 && arrayEnd > arrayStart) return JSON.parse(cleaned.slice(arrayStart, arrayEnd + 1));
    throw new Error("Die KI-Antwort enthält keine gültige Kategorisierung.");
  }
}

async function completeJsonWithAi(prompt, { validate = () => true, timeoutMs = 180_000 } = {}) {
  const providers = selectedAiProviders();
  if (!providers.length) {
    const error = new Error("Kein einsatzbereiter KI-Anbieter konfiguriert. Bitte ChatGPT oder Ollama im Adminpanel aktivieren.");
    error.statusCode = 503;
    throw error;
  }
  const errors = [];
  for (const provider of providers) {
    try {
      const completion = await requestAiProvider(provider, prompt, { json: true, timeoutMs });
      const data = parseAiJsonOutput(completion.text);
      if (!validate(data)) throw new Error("Die Antwort ist unvollständig oder entspricht nicht dem erwarteten Format.");
      return { ...completion, data };
    } catch (error) { errors.push(`${provider === "openai" ? "ChatGPT" : "Ollama"}: ${error.message}`); }
  }
  const error = new Error(errors.join(" · ") || "Die KI lieferte keine verwertbare Antwort.");
  error.statusCode = 502;
  throw error;
}

async function autoClassifyN26Expenses() {
  const total = { updated: 0, categorized: 0, fixedMatched: 0, loanMatched: 0, considered: 0, passes: 0, events: [] };
  try {
    for (let pass = 0; pass < 10; pass += 1) {
      const batch = await database.listN26CategorizationCandidates({ limit: 80 });
      if (!batch.items.length) return total.updated ? total : { ...total, skipped: "empty" };
      if (!batch.categories.length) return { ...total, error: "In den Stammdaten ist keine Kategorie außer „Sonstiges“ hinterlegt." };
      const bookingTextAssignments = batch.items.filter((item) => item.suggestedFixedCostId || item.suggestedCategory).map((item) => item.suggestedFixedCostId ? ({
        transactionId: item.transactionId,
        kind: "fixed_cost",
        fixedCostId: item.suggestedFixedCostId,
        confidence: 1,
        provider: "booking-text-rule",
        model: "Stammdatenabgleich",
      }) : ({
        transactionId: item.transactionId,
        kind: "category",
        category: item.suggestedCategory,
        confidence: 1,
        provider: "booking-text-rule",
        model: "N26-Buchungstext",
      }));
      if (bookingTextAssignments.length) {
        const applied = await database.applyN26ExpenseCategories(bookingTextAssignments);
        total.considered += bookingTextAssignments.length;
        total.passes += 1;
        for (const key of ["updated", "categorized", "fixedMatched", "loanMatched"]) total[key] += Number(applied[key] || 0);
        total.events.push(...(applied.events || []));
        if (applied.updated) continue;
      }
      if (!selectedAiProviders().length) return total.updated ? total : { ...total, skipped: "disabled" };
      const prompt = [
        "Verwalte diese deutschen Bankausgaben anhand der angebotenen Stammdaten.",
        "Antworte ausschließlich als JSON-Objekt mit dem Feld assignments.",
        "Erzeuge für ausnahmslos jede gelieferte transactionId genau einen Eintrag mit kind und confidence zwischen 0 und 1.",
        "Eindeutige Fixkosten: kind=fixed_cost und fixedCostId aus fixedCosts.",
        "Eindeutige Kreditraten: kind=loan und loanId aus loans.",
        "Fixkosten oder Kredite nur bei klarer Übereinstimmung mit den angebotenen Stammdaten wählen.",
        "Alle übrigen Ausgaben: kind=category und category aus der erlaubten Liste.",
        "Nutze für die Kategorieentscheidung vorrangig bookingText (den originalen N26-Buchungstext), danach counterparty und name.",
        "Jede Ausgabe, die weder Fixkosten noch Kreditrate ist, muss einer erlaubten Kategorie ungleich Sonstiges zugeordnet werden – auch bei geringer Sicherheit.",
        "Erfinde weder Fixkosten-IDs noch Kategorien. Erfinde auch keine Kredit-IDs.",
        "Bei Unsicherheit kategorisiere die Ausgabe, statt Fixkosten oder Kredit zu schließen.",
        `Erlaubte Kategorien: ${JSON.stringify(batch.categories)}`,
        `Ausgaben: ${JSON.stringify(batch.items)}`,
      ].join("\n");
      const allowedIds = new Set(batch.items.map((item) => item.transactionId));
      const canonicalCategories = new Map(batch.categories.map((category) => [String(category).trim().toLocaleLowerCase("de"), String(category)]));
      const itemsById = new Map(batch.items.map((item) => [item.transactionId, item]));
      const completion = await completeJsonWithAi(prompt, {
        timeoutMs: 180_000,
        validate: (value) => {
          const rows = Array.isArray(value) ? value : value?.assignments;
          return Array.isArray(rows) && new Set(rows.map((row) => String(row?.transactionId || ""))).size >= allowedIds.size
            && [...allowedIds].every((id) => rows.some((row) => {
              if (String(row?.transactionId || "") !== id) return false;
              const item = itemsById.get(id);
              if (String(row?.kind || "") === "fixed_cost") return Number(row?.confidence) >= 0.8
                && (item?.fixedCosts || []).some((fixedCost) => fixedCost.id === String(row?.fixedCostId || ""));
              if (String(row?.kind || "") === "loan") return Number(row?.confidence) >= 0.8
                && (item?.loans || []).some((loan) => loan.id === String(row?.loanId || ""));
              return String(row?.kind || "") === "category"
                && canonicalCategories.has(String(row?.category || "").trim().toLocaleLowerCase("de"));
            }));
        },
      });
      const parsed = completion.data;
      const assignments = (Array.isArray(parsed) ? parsed : parsed.assignments || []).map((assignment) => {
        const canonicalCategory = canonicalCategories.get(String(assignment?.category || "").trim().toLocaleLowerCase("de"));
        return { ...assignment, ...(canonicalCategory ? { category: canonicalCategory } : {}), confidence: Number.isFinite(Number(assignment?.confidence)) ? Number(assignment.confidence) : 0.7 };
      }).filter((assignment) => {
        const transactionId = String(assignment?.transactionId || "");
        const item = itemsById.get(transactionId);
        if (!allowedIds.has(transactionId)) return false;
        if (String(assignment?.kind || "") === "fixed_cost") return Number(assignment?.confidence) >= 0.8
          && (item?.fixedCosts || []).some((fixedCost) => fixedCost.id === String(assignment?.fixedCostId || ""));
        if (String(assignment?.kind || "") === "loan") return Number(assignment?.confidence) >= 0.8
          && (item?.loans || []).some((loan) => loan.id === String(assignment?.loanId || ""));
        return String(assignment?.kind || "") === "category" && canonicalCategories.has(String(assignment?.category || "").trim().toLocaleLowerCase("de"));
      });
      const applied = await database.applyN26ExpenseCategories(assignments.map((assignment) => ({ ...assignment, provider: completion.provider, model: completion.model })));
      total.considered += batch.items.length;
      total.passes += 1;
      for (const key of ["updated", "categorized", "fixedMatched", "loanMatched"]) total[key] += Number(applied[key] || 0);
      total.events.push(...(applied.events || []));
      if (!applied.updated) break;
    }
    return total;
  } catch (error) {
    console.warn(`Automatische Fixkosten-/Ausgabenklassifizierung übersprungen: ${error.message}`);
    return { ...total, error: error.message || "Kategorisierung fehlgeschlagen." };
  }
}

async function readRequestBuffer(request, maximumBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximumBytes) {
      const error = new Error("Das Foto ist größer als 30 MB.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!size) {
    const error = new Error("Es wurde kein Foto übertragen.");
    error.statusCode = 400;
    throw error;
  }
  return Buffer.concat(chunks);
}

async function serveFile(response, file) {
  const details = await stat(file);
  if (!details.isFile()) return false;
  if (path.basename(file) === "index.html") {
    const body = (await readFile(file, "utf8")).replaceAll("__APP_VERSION__", APP_VERSION);
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store, max-age=0",
    });
    response.end(body);
    return true;
  }
  response.writeHead(200, {
    "Content-Type": MIME_TYPES.get(path.extname(file).toLowerCase()) || "application/octet-stream",
    "Content-Length": details.size,
    "Cache-Control": "no-store, max-age=0",
  });
  createReadStream(file).pipe(response);
  return true;
}

async function handleRequest(request, response) {
  addSecurityHeaders(response);
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === "/api/health" && request.method === "GET") {
    const databaseStatus = await database.status();
    sendJson(response, 200, {
      status: "ok",
      version: APP_VERSION,
      storage: databaseStatus.engine,
      schemaVersion: databaseStatus.schemaVersion,
      authenticated: AUTH_ENABLED,
      gmail: {
        enabled: gmailImporter.status().enabled,
        configured: gmailImporter.status().configured,
        lastRun: gmailImporter.status().lastRun,
        lastError: Boolean(gmailImporter.status().lastError),
      },
      banking: {
        enabled: enableBanking.status().enabled,
        configured: enableBanking.status().configured,
        lastRun: enableBanking.status().lastRun,
        lastError: Boolean(enableBanking.status().lastError),
      },
      ollama: activeOllamaConfig(),
      ai: activeAiConfig(),
    });
    return;
  }

  if (pathname === "/api/banking/callback" && request.method === "GET") {
    const error = url.searchParams.get("error");
    if (error) {
      const description = url.searchParams.get("error_description") || error;
      response.writeHead(303, { Location: `/dashboard/?banking=error&message=${encodeURIComponent(description)}` });
      response.end();
      return;
    }
    const code = url.searchParams.get("code") || "";
    const state = url.searchParams.get("state") || "";
    if (!code || !state) {
      response.writeHead(303, { Location: "/dashboard/?banking=error&message=Unvollstaendige%20Bankantwort" });
      response.end();
      return;
    }
    try {
      await enableBanking.finishAuthorization({ code, state });
      response.writeHead(303, { Location: "/dashboard/?banking=connected" });
    } catch (callbackError) {
      response.writeHead(303, { Location: `/dashboard/?banking=error&message=${encodeURIComponent(callbackError.message)}` });
    }
    response.end();
    return;
  }

  if (["/privacy", "/terms"].includes(pathname) && ["GET", "HEAD"].includes(request.method)) {
    const publicPage = path.join(PUBLIC_ROOT, pathname === "/privacy" ? "privacy.html" : "terms.html");
    if (request.method === "HEAD") {
      const details = await stat(publicPage);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": details.size, "Cache-Control": "no-store" });
      response.end();
    } else {
      await serveFile(response, publicPage);
    }
    return;
  }

  if (pathname === "/api/admin/login" && request.method === "GET") {
    if (!AUTH_ENABLED) {
      response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      response.end("Administration ist nicht aktiviert.");
    } else if (authorized(request)) {
      response.writeHead(303, { Location: "/dashboard/?admin=1" });
      response.end();
    } else {
      sendAdminLoginPage(response, url.searchParams.get("error") === "1");
    }
    return;
  }
  if (pathname === "/api/admin/login" && request.method === "POST") {
    if (!AUTH_ENABLED) { sendJson(response, 403, { error: "Administration ist nicht aktiviert." }); return; }
    try {
      const form = await readRequestForm(request);
      if (form.username !== AUTH_USER || form.password !== AUTH_PASSWORD) {
        response.writeHead(303, { Location: "/api/admin/login?error=1" }); response.end(); return;
      }
      const token = createAdminSession();
      response.writeHead(303, { Location: "/dashboard/?admin=1", "Set-Cookie": "haushaltsplan_admin=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800" });
      response.end();
    } catch {
      response.writeHead(303, { Location: "/api/admin/login?error=1" }); response.end();
    }
    return;
  }

  if (pathname === "/api/data" && request.method === "GET") {
    sendJson(response, 200, await database.read());
    return;
  }

  if (pathname.startsWith("/api/admin/") && !AUTH_ENABLED) {
    sendJson(response, 403, { error: "Die Administration ist erst nach Aktivierung von DASHBOARD_USER und DASHBOARD_PASSWORD verfügbar." }); return;
  }
  if (pathname.startsWith("/api/admin/") && !authorized(request)) {
    sendJson(response, 401, { error: "Bitte zuerst über die Administrationsseite anmelden." });
    return;
  }
  if (pathname === "/api/admin/status" && request.method === "GET") {
    sendJson(response, 200, { ...adminStatusPayload(await database.status()), automation: { ...(await database.automationSummary({ limit: 300 })), runtime: automationRuntime } }); return;
  }
  if (pathname === "/api/admin/automation/run" && request.method === "POST") {
    sendJson(response, 200, await runBackgroundAutomation("manual-admin")); return;
  }
  if (pathname === "/api/admin/runtime-config" && request.method === "PUT") {
    try { runtimeConfig = sanitizeRuntimeConfig(await readRequestJson(request)); await database.setRuntimeConfig(runtimeConfig); sendJson(response, 200, { saved: true, runtimeConfig: activeAiConfig() }); }
    catch (error) { sendJson(response, 422, { error: error.message || "Die Konfiguration ist ungültig." }); } return;
  }
  if (pathname === "/api/admin/settings" && request.method === "PUT") {
    try {
      const next = sanitizeEditableSettings(await readRequestJson(request));
      const temporary = CONFIG_FILE + ".new-" + randomUUID();
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o660 });
      await rename(temporary, CONFIG_FILE);
      fileConfig = next;
      for (const key of CONFIG_ENV_KEYS) if (next[key] !== undefined) process.env[key] = String(next[key]);
      AUTH_USER = process.env.DASHBOARD_USER || "";
      AUTH_ENABLED = Boolean(AUTH_USER && AUTH_PASSWORD);
      sendJson(response, 200, { saved: true, restartRequired: true, settings: editableSettings() });
    } catch (error) { sendJson(response, 422, { error: error.message || "Einstellungen konnten nicht gespeichert werden." }); }
    return;
  }
  if (pathname === "/api/admin/secrets" && request.method === "PUT") {
    try {
      const payload = await readRequestJson(request);
      const updated = [];
      for (const [field, secret] of ADMIN_EDITABLE_SECRETS) {
        if (payload[field] === undefined) continue;
        const value = String(payload[field] || "");
        if (!value || value.length > 4096 || /\0/.test(value)) throw new Error("Ein Zugangswert ist ungültig.");
        const target = path.join(SECRET_DIRECTORY, secret.filename);
        const temporary = target + ".new-" + randomUUID();
        await writeFile(temporary, value, { mode: 0o660 });
        await rename(temporary, target);
        process.env[secret.env] = value;
        if (secret.env === "DASHBOARD_PASSWORD") {
          AUTH_PASSWORD = value;
          AUTH_ENABLED = Boolean(AUTH_USER && AUTH_PASSWORD);
        }
        updated.push(field);
      }
      if (!updated.length) throw new Error("Es wurde kein neuer Zugangswert eingegeben.");
      sendJson(response, 200, { saved: true, updated, restartRequired: updated.some((field) => field !== "openaiApiKey" && field !== "dashboardPassword") });
    } catch (error) {
      sendJson(response, 422, { error: error.message || "Zugangsdaten konnten nicht gespeichert werden." });
    }
    return;
  }
  if (pathname === "/api/admin/test/database" && request.method === "POST") {
    const status = await database.status();
    sendJson(response, 200, { ok: true, message: `PostgreSQL verbunden: ${status.database} als ${status.username}.` }); return;
  }
  if (pathname === "/api/admin/test/ollama" && request.method === "POST") {
    try {
      const config = activeOllamaConfig();
      const upstream = await fetch(`${config.baseUrl}/api/tags`, { signal: AbortSignal.timeout(10_000) });
      const result = await upstream.json().catch(() => ({}));
      if (!upstream.ok) throw new Error(result.error || "Ollama antwortet nicht.");
      const models = (result.models || []).map((entry) => entry.name).filter(Boolean);
      sendJson(response, 200, { ok: true, message: `Ollama erreichbar. Modelle: ${models.join(", ") || "keine"}.` });
    } catch (error) { sendJson(response, 502, { ok: false, error: error.message || "Ollama ist nicht erreichbar." }); }
    return;
  }
  if (pathname === "/api/admin/test/openai" && request.method === "POST") {
    try {
      const config = activeOpenAiConfig();
      if (!config.enabled) throw new Error("ChatGPT ist nicht aktiviert.");
      if (!config.configured) throw new Error("Der OpenAI-API-Schlüssel fehlt.");
      const result = await requestAiProvider("openai", "Antworte ausschließlich mit: Verbindung erfolgreich", { timeoutMs: 30_000 });
      sendJson(response, 200, { ok: true, message: `ChatGPT erreichbar (${result.model}).` });
    } catch (error) { sendJson(response, 502, { ok: false, error: error.message || "ChatGPT ist nicht erreichbar." }); }
    return;
  }
  if (pathname === "/api/admin/test/banking" && request.method === "POST") {
    try {
      const result = await enableBanking.testConnection();
      sendJson(response, 200, { ok: Boolean(result.ok), message: result.ok ? "Enable Banking ist erreichbar." : result.error || "Enable Banking ist nicht erreichbar." });
    } catch (error) { sendJson(response, 502, { ok: false, error: error.message || "Enable Banking ist nicht erreichbar." }); }
    return;
  }
  if (pathname === "/api/admin/test/gmail" && request.method === "POST") {
    try { const result = await gmailImporter.testConnection(); sendJson(response, 200, { ok: true, message: `Gmail erreichbar (${result.messages} Nachrichten im Eingangslabel).` }); }
    catch (error) { sendJson(response, error.statusCode || 502, { ok: false, error: error.message || "Gmail ist nicht erreichbar." }); }
    return;
  }
  if (pathname === "/api/ollama/status" && request.method === "GET") {
    sendJson(response, 200, activeOllamaConfig()); return;
  }
  if (pathname === "/api/ai/status" && request.method === "GET") {
    sendJson(response, 200, activeAiConfig()); return;
  }

  if (["/api/ai/analyze", "/api/ollama/analyze"].includes(pathname) && request.method === "POST") {
    try {
      const payload = cleanOllamaAnalysisPayload(await readRequestJson(request));
      const prompt = [
        "Du analysierst eine anonymisierte Monatsübersicht eines privaten Haushalts.",
        "Antworte ausschließlich als JSON-Objekt mit summary, findings und nextSteps.",
        "summary ist ein kurzes sachliches Fazit als Text.",
        "findings ist eine Liste einzelner Auffälligkeiten mit id, title, detail, reference und status=open.",
        "reference nennt nur dann eine konkrete Buchung mit Datum oder Bezeichnung, wenn die Daten sie enthalten.",
        "nextSteps ist eine kurze Liste unverbindlicher nächster Prüfschritte.",
        "Nenne nur Beobachtungen und unverbindliche Vorschläge. Erfinde keine Daten.",
        "Behandle Kreditraten mit paid=true als bestätigt eingezogen und erledigt. Führe sie weder als fehlend noch als Unklarheit auf.",
        "Dokumentiere bei Krediten ausschließlich echte Unklarheiten, also Einträge mit paid=false oder widersprüchlichen Istwerten.",
        "Behandle Fixkosten mit paid=true ebenfalls als bestätigt eingezogen und erledigt. Führe sie weder als fehlend noch als Unklarheit auf.",
        "Dokumentiere bei Fixkosten nur offene Einträge mit paid=false und unter unclearExpenses nur noch nicht eindeutig klassifizierte Ausgaben.",
        "Du darfst keine Buchungen ändern, keine Überweisungen empfehlen und keine Entscheidungen treffen.",
        "Die folgenden Daten enthalten nur aggregierte Monatswerte und Kategorien:",
        JSON.stringify(payload),
      ].join("\n");
      const completion = await completeJsonWithAi(prompt, {
        timeoutMs: 600_000,
        validate: (value) => typeof value?.summary === "string" && Array.isArray(value?.findings) && Array.isArray(value?.nextSteps),
      });
      const structured = cleanAiAnalysisResult(completion.data);
      response.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      const emit = (message) => response.write(`${JSON.stringify(message)}\n`);
      emit({ structured, model: completion.model, provider: completion.provider, period: payload.period });
      emit({ done: true, model: completion.model, provider: completion.provider, period: payload.period });
      response.end();
    } catch (error) {
      if (response.headersSent) {
        response.write(`${JSON.stringify({ error: error.message || "Die KI-Analyse ist fehlgeschlagen." })}\n`);
        response.end();
      } else {
        sendJson(response, error.statusCode || 502, { error: error.message || "Die KI-Analyse ist fehlgeschlagen." });
      }
    }
    return;
  }

  if (pathname === "/api/data" && request.method === "PUT") {
    const payload = await readRequestJson(request);
    if (!validateDashboardData(payload)) {
      sendJson(response, 422, { error: "Die Daten haben nicht das erwartete Haushaltsplan-Format." });
      return;
    }
    payload.updatedAt = new Date().toISOString();
    const saved = await database.write(payload);
    void 0;
    sendJson(response, 200, {
      saved: true,
      savedAt: payload.updatedAt,
      storage: "postgresql",
      cleanedFixedCostDuplicates: saved.cleaned,
      ...(saved.cleaned ? { data: saved.data } : {}),
    });
    return;
  }

  if (pathname === "/api/gmail/status" && request.method === "GET") {
    sendJson(response, 200, gmailImporter.status());
    return;
  }

  if (pathname === "/api/banking/status" && request.method === "GET") {
    sendJson(response, 200, { ...enableBanking.status(), ...(await database.bankingOverview()) });
    return;
  }

  if (pathname === "/api/banking/n26-budget" && request.method === "GET") {
    sendJson(response, 200, await database.n26BudgetBalance({
      year: url.searchParams.get("year"),
      month: url.searchParams.get("month"),
    }));
    return;
  }

  if (pathname === "/api/banking/test" && request.method === "POST") {
    sendJson(response, 200, await enableBanking.testConnection());
    return;
  }

  if (pathname === "/api/banking/providers" && request.method === "GET") {
    sendJson(response, 200, { providers: await enableBanking.providers(url.searchParams.get("country") || undefined) });
    return;
  }

  if (pathname === "/api/banking/authorize" && request.method === "POST") {
    const payload = await readRequestJson(request);
    sendJson(response, 200, await enableBanking.startAuthorization({
      providerName: String(payload.providerName || "").trim(),
      providerCountry: String(payload.providerCountry || enableBanking.status().country).trim().toUpperCase(),
    }));
    return;
  }

  if (pathname === "/api/banking/sync" && request.method === "POST") {
    sendJson(response, 200, await enableBanking.syncAll());
    return;
  }

  if (pathname === "/api/banking/import-n26-expenses" && request.method === "POST") {
    const payload = await readRequestJson(request);
    if (payload.confirmReplace !== true) {
      sendJson(response, 422, { error: "Das Ersetzen der vorhandenen Monatsausgaben wurde nicht bestätigt." });
      return;
    }
    const year = Number(payload.year);
    const month = Number(payload.month);
    if (!Number.isInteger(year) || year < 2020 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
      sendJson(response, 422, { error: "Bitte einen gültigen Monat auswählen." });
      return;
    }
    const sync = await enableBanking.syncAll();
    if (sync.running) {
      sendJson(response, 409, { error: "Eine Banksynchronisierung läuft bereits. Bitte gleich noch einmal versuchen." });
      return;
    }
    const n26Result = (sync.results || []).find((result) => /^n26(?:\s|$)/i.test(String(result.providerName || "")));
    const rateLimited = Boolean(n26Result?.rateLimited)
      || (!n26Result?.ok && /too many requests|rate.?limit|http\s*429/i.test(String(n26Result?.error || "")));
    if (!n26Result?.ok && !rateLimited) {
      sendJson(response, 502, { error: n26Result?.error || "N26 konnte nicht aktualisiert werden. Die vorhandenen Ausgaben wurden nicht gelöscht.", sync });
      return;
    }
    const imported = await database.replaceMonthExpensesFromN26({ year, month });
    const classification = await autoClassifyN26Expenses();
    void 0;
    sendJson(response, 200, {
      sync,
      ...imported,
      classification,
      cachedBankData: Boolean(n26Result?.cached) || rateLimited,
      warning: rateLimited
        ? "Enable Banking begrenzt gerade neue Abrufe. Für diesen Import wurden die bereits in PostgreSQL gespeicherten N26-Umsätze verwendet."
        : n26Result?.skipped ? "Die sechs-stündige Abrufsperre ist aktiv. Die gespeicherten N26-Umsätze wurden verwendet." : "",
    });
    return;
  }

  const bankingAccountRoute = pathname.match(/^\/api\/banking\/accounts\/([^/]+)$/);
  if (bankingAccountRoute && request.method === "PATCH") {
    const payload = await readRequestJson(request);
    const customName = String(payload.customName || "").trim().slice(0, 120);
    const account = await database.updateBankingAccountName(decodeURIComponent(bankingAccountRoute[1]), customName);
    const accounts = account ? await database.syncPlanningAccountsFromBanking() : null;
    if (accounts?.changed) void 0;
    sendJson(response, account ? 200 : 404, account ? { account, accounts } : { error: "Bankkonto nicht gefunden." });
    return;
  }

  const bankingSessionRoute = pathname.match(/^\/api\/banking\/sessions\/([^/]+)$/);
  if (bankingSessionRoute && request.method === "DELETE") {
    const removed = await enableBanking.removeSession(decodeURIComponent(bankingSessionRoute[1]));
    sendJson(response, removed ? 200 : 404, removed ? { removed: true } : { error: "Bankverbindung nicht gefunden." });
    return;
  }

  if (pathname === "/api/gmail/sync" && request.method === "POST") {
    sendJson(response, 200, await gmailImporter.sync());
    return;
  }

  if (pathname === "/api/gmail/test" && request.method === "POST") {
    sendJson(response, 200, await gmailImporter.testConnection());
    return;
  }

  if (pathname === "/api/invoices" && request.method === "GET") {
    sendJson(response, 200, {
      invoices: await database.listInvoices({ status: url.searchParams.get("status") || "pending" }),
      gmail: gmailImporter.status(),
    });
    return;
  }

  const invoiceRoute = pathname.match(/^\/api\/invoices\/(\d+)(?:\/(import|reject))?$/);
  if (invoiceRoute && request.method === "PATCH" && !invoiceRoute[2]) {
    const payload = await readRequestJson(request);
    const updated = await database.updateInvoice(invoiceRoute[1], payload);
    if (!updated) sendJson(response, 404, { error: "Rechnung nicht gefunden." });
    else {
      void 0;
      sendJson(response, 200, updated);
    }
    return;
  }

  if (invoiceRoute && request.method === "POST" && invoiceRoute[2] === "reject") {
    const updated = await database.updateInvoice(invoiceRoute[1], { status: "rejected" });
    if (!updated) sendJson(response, 404, { error: "Rechnung nicht gefunden." });
    else {
      void 0;
      sendJson(response, 200, updated);
    }
    return;
  }

  if (invoiceRoute && request.method === "POST" && invoiceRoute[2] === "import") {
    const payload = await readRequestJson(request);
    const invoice = await database.getInvoice(invoiceRoute[1]);
    if (!invoice) {
      sendJson(response, 404, { error: "Rechnung nicht gefunden." });
      return;
    }
    if (invoice.status === "imported") {
      sendJson(response, 409, { error: "Diese Rechnung wurde bereits übernommen." });
      return;
    }
    const date = String(payload.invoiceDate || invoice.invoice_date || "");
    const match = /^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(date);
    const amount = Number(payload.amount ?? invoice.amount);
    if (!match || !Number.isFinite(amount) || amount <= 0) {
      sendJson(response, 422, { error: "Bitte prüfe Rechnungsdatum und Betrag." });
      return;
    }
    const merchant = String(payload.merchant ?? invoice.merchant ?? "").trim().slice(0, 120);
    const category = String(payload.category ?? invoice.category ?? "Sonstiges").trim().slice(0, 80) || "Sonstiges";
    const invoiceNumber = String(payload.invoiceNumber ?? invoice.invoice_number ?? "").trim().slice(0, 80);
    const expenseId = `invoice-${randomUUID()}`;
    const household = await database.read();
    const key = `${match[1]}-${match[2]}`;
    household.months ||= {};
    household.months[key] ||= { actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} }, manualIncome: [], manualExpenses: [], notes: "" };
    household.months[key].manualExpenses ||= [];
    household.months[key].manualExpenses.push({
      id: expenseId,
      date,
      name: merchant || invoice.subject || "Rechnung",
      category,
      amount,
      actual: null,
      status: "Offen",
      note: [invoiceNumber ? `Rechnungsnummer: ${invoiceNumber}` : "", invoice.sender ? `Absender: ${invoice.sender}` : ""].filter(Boolean).join(" · "),
    });
    household.categories ||= [];
    if (!household.categories.includes(category)) household.categories.push(category);
    household.updatedAt = new Date().toISOString();
    await database.write(household);
    await database.updateInvoice(invoice.id, {
      merchant, invoiceDate: date, amount, invoiceNumber, category,
      status: "imported", importedExpenseId: expenseId,
    });
    void 0;
    sendJson(response, 200, { imported: true, expenseId, month: key });
    return;
  }

  if (pathname === "/api/receipt/scan" && request.method === "POST") {
    const contentType = request.headers["content-type"] || "";
    const image = await readRequestBuffer(request, MAX_RECEIPT_BYTES);
    const receipt = await scanReceiptImage(image, contentType);
    if (receipt.amount === null && receipt.date === null && receipt.merchant === null) {
      sendJson(response, 200, { ...receipt, warning: "Händler, Datum und Betrag konnten nicht sicher erkannt werden. Bitte ergänze die Felder manuell." });
      return;
    }
    const missing = [receipt.merchant === null ? "Händler" : null, receipt.date === null ? "Datum" : null, receipt.amount === null ? "Betrag" : null].filter(Boolean);
    sendJson(response, 200, missing.length ? { ...receipt, warning: `${missing.join(" und ")} bitte prüfen und ergänzen.` } : receipt);
    return;
  }

  if (pathname === "/api/reset" && request.method === "POST") {
    const result = await database.reset();
    void 0;
    sendJson(response, 200, result);
    return;
  }

  if (pathname === "/api/database/status" && request.method === "GET") {
    sendJson(response, 200, await database.status());
    return;
  }

  if (pathname === "/api/export" && request.method === "GET") {
    const payload = Buffer.from(`${JSON.stringify(await database.read(), null, 2)}\n`);
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="haushaltsplan-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      "Content-Length": payload.length,
      "Cache-Control": "no-store",
    });
    response.end(payload);
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { error: "Methode nicht erlaubt." });
    return;
  }

  let file;
  if (pathname === "/" || pathname === "/index.html" || pathname === "/dashboard" || pathname === "/dashboard/") {
    file = path.join(PUBLIC_ROOT, "index.html");
  } else if (pathname === "/privacy") {
    file = path.join(PUBLIC_ROOT, "privacy.html");
  } else if (pathname === "/terms") {
    file = path.join(PUBLIC_ROOT, "terms.html");
  } else if (pathname.startsWith("/dashboard/")) {
    const relative = pathname.slice("/dashboard/".length);
    file = path.resolve(PUBLIC_ROOT, relative);
    if (file !== PUBLIC_ROOT && !file.startsWith(`${PUBLIC_ROOT}${path.sep}`)) {
      sendJson(response, 403, { error: "Zugriff verweigert." });
      return;
    }
  }

  if (file) {
    try {
      if (request.method === "HEAD") {
        const details = await stat(file);
        response.writeHead(200, {
          "Content-Type": MIME_TYPES.get(path.extname(file).toLowerCase()) || "application/octet-stream",
          "Content-Length": details.size,
          "Cache-Control": "no-store, max-age=0",
        });
        response.end();
        return;
      }
      if (await serveFile(response, file)) return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  sendJson(response, 404, { error: "Nicht gefunden." });
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error(error);
    if (!response.headersSent) {
      sendJson(response, error.statusCode || 500, { error: error.message || "Interner Serverfehler." });
    } else {
      response.destroy();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Haushaltsplan läuft auf http://${HOST}:${PORT}`);
  console.log(`PostgreSQL-Datenbank: ${process.env.PGDATABASE || "über DATABASE_URL"}`);
  console.log(`SQLite-Rückfallsicherung: ${SQLITE_DATABASE_FILE}`);
  if (!AUTH_ENABLED) console.log("Hinweis: HTTP-Anmeldung ist nicht aktiviert.");
  gmailImporter.start();
  enableBanking.start();
  if (enableBanking.status().configured) {
    const initialAutomation = setTimeout(() => enableBanking.syncAll().catch((error) => {
      console.error("Initiale KI-/Banking-Automatik fehlgeschlagen:", error);
    }), 5_000);
    initialAutomation.unref?.();
  }
  const firstClassification = setTimeout(() => runBackgroundAutomation("startup").catch((error) => {
    console.error("Initiale KI-Automatik fehlgeschlagen:", error);
  }), 15_000);
  firstClassification.unref?.();
  const classificationTimer = setInterval(() => runBackgroundAutomation("scheduled").catch((error) => {
    console.error("Regelmäßige KI-Automatik fehlgeschlagen:", error);
  }), AI_AUTOMATION_MINUTES * 60_000);
  classificationTimer.unref?.();
  if (gmailImporter.status().enabled) console.log(`Gmail-Rechnungsimport aktiv: ${gmailImporter.status().sourceLabel}`);
});

function shutdown(signal) {
  console.log(`${signal} empfangen, Server wird beendet.`);
  gmailImporter.stop();
  enableBanking.stop();
  server.close(async () => {
    await database.close().catch((error) => console.error("PostgreSQL-Verbindung konnte nicht sauber geschlossen werden:", error));
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
