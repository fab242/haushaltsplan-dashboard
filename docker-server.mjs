import http from "node:http";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDashboardData } from "./database.mjs";
import { PostgresDashboardDatabase } from "./postgres-database.mjs";
import { scanReceiptImage } from "./receipt-ocr.mjs";
import { GmailInvoiceImporter } from "./gmail-invoices.mjs";
import { createHomeAssistantSummary } from "./home-assistant-summary.mjs";
import { HomeAssistantEventHub } from "./home-assistant-events.mjs";
import { EnableBankingConnector } from "./enable-banking.mjs";

const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.join(APP_ROOT, "public", "dashboard");
const SEED_FILE = path.join(PUBLIC_ROOT, "seed.json");
const SQLITE_DATABASE_FILE = path.resolve(process.env.SQLITE_DATABASE_FILE || process.env.DATABASE_FILE || path.join(APP_ROOT, "data", "household.sqlite"));
const LEGACY_JSON_FILE = path.resolve(process.env.LEGACY_JSON_FILE || path.join(APP_ROOT, "data", "household.json"));
const PORT = Number(process.env.PORT) || 7777;
const HOST = process.env.HOST || "0.0.0.0";
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 30 * 1024 * 1024;
const AUTH_USER = process.env.DASHBOARD_USER || "";
const AUTH_PASSWORD = process.env.DASHBOARD_PASSWORD || "";
const AUTH_ENABLED = Boolean(AUTH_USER && AUTH_PASSWORD);
const APP_VERSION = "1.3.0";
const HOME_ASSISTANT_ORIGIN = (() => {
  try {
    const candidate = new URL(process.env.HOME_ASSISTANT_ORIGIN || "http://192.168.0.127:8123");
    return ["http:", "https:"].includes(candidate.protocol) ? candidate.origin : "";
  } catch {
    return "";
  }
})();

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
]);

await mkdir(path.dirname(SQLITE_DATABASE_FILE), { recursive: true });

const database = await PostgresDashboardDatabase.connect({
  sqliteFile: SQLITE_DATABASE_FILE,
  seedFile: SEED_FILE,
  legacyJsonFile: LEGACY_JSON_FILE,
});
const homeAssistantEvents = new HomeAssistantEventHub();
const gmailImporter = new GmailInvoiceImporter(database, (reason) => homeAssistantEvents.notify(reason));
const enableBanking = new EnableBankingConnector(database, (reason) => homeAssistantEvents.notify(reason), {
  afterSync: async () => {
    const accounts = await database.syncPlanningAccountsFromBanking();
    const result = await database.reconcileN26FixedCosts();
    if (result.matched || accounts.changed) homeAssistantEvents.notify("data");
    return { ...result, accountsSynced: accounts.synced, accountsChanged: accounts.changed };
  },
});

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
  response.setHeader("Content-Security-Policy", `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'${HOME_ASSISTANT_ORIGIN ? ` ${HOME_ASSISTANT_ORIGIN}` : ""}`);
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
}

function authorized(request) {
  if (!AUTH_ENABLED) return true;
  const header = request.headers.authorization || "";
  if (!header.startsWith("Basic ")) return false;
  try {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    return separator >= 0
      && decoded.slice(0, separator) === AUTH_USER
      && decoded.slice(separator + 1) === AUTH_PASSWORD;
  } catch {
    return false;
  }
}

function requireAuthorization(response) {
  response.writeHead(401, {
    "WWW-Authenticate": 'Basic realm="Haushaltsplan", charset="UTF-8"',
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end("Anmeldung erforderlich");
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

  if (!authorized(request)) {
    requireAuthorization(response);
    return;
  }

  if (pathname === "/api/data" && request.method === "GET") {
    sendJson(response, 200, await database.read());
    return;
  }

  if (pathname === "/api/home-assistant/summary" && request.method === "GET") {
    const current = new Date();
    const year = Number(url.searchParams.get("year") || current.getFullYear());
    const month = Number(url.searchParams.get("month") || current.getMonth() + 1);
    const [household, invoices] = await Promise.all([
      database.read(),
      database.listInvoices({ status: "pending", limit: 250 }),
    ]);
    sendJson(response, 200, createHomeAssistantSummary(household, {
      year, month, invoices, gmail: gmailImporter.status(), version: APP_VERSION,
    }));
    return;
  }

  if (pathname === "/api/home-assistant/events" && request.method === "GET") {
    homeAssistantEvents.subscribe(request, response);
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
    homeAssistantEvents.notify("data");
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
      year: requestUrl.searchParams.get("year"),
      month: requestUrl.searchParams.get("month"),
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
    homeAssistantEvents.notify("data");
    sendJson(response, 200, {
      sync,
      ...imported,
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
    if (accounts?.changed) homeAssistantEvents.notify("data");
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
      homeAssistantEvents.notify("invoices");
      sendJson(response, 200, updated);
    }
    return;
  }

  if (invoiceRoute && request.method === "POST" && invoiceRoute[2] === "reject") {
    const updated = await database.updateInvoice(invoiceRoute[1], { status: "rejected" });
    if (!updated) sendJson(response, 404, { error: "Rechnung nicht gefunden." });
    else {
      homeAssistantEvents.notify("invoices");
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
    homeAssistantEvents.notify("data");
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
    homeAssistantEvents.notify("data");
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
  if (gmailImporter.status().enabled) console.log(`Gmail-Rechnungsimport aktiv: ${gmailImporter.status().sourceLabel}`);
});

function shutdown(signal) {
  console.log(`${signal} empfangen, Server wird beendet.`);
  gmailImporter.stop();
  enableBanking.stop();
  homeAssistantEvents.close();
  server.close(async () => {
    await database.close().catch((error) => console.error("PostgreSQL-Verbindung konnte nicht sauber geschlossen werden:", error));
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
