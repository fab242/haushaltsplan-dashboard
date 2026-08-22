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
const APP_VERSION = "1.3.5";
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
