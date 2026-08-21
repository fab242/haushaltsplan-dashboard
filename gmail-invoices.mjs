import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { scanInvoiceDocument } from "./receipt-ocr.mjs";

const SUPPORTED_TYPES = new Set([
  "application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif",
]);

export class GmailInvoiceImporter {
  constructor(database, onChange = () => {}) {
    this.database = database;
    this.onChange = onChange;
    this.enabled = String(process.env.GMAIL_ENABLED || "false").toLowerCase() === "true";
    this.user = String(process.env.GMAIL_USER || "").trim();
    this.password = String(process.env.GMAIL_APP_PASSWORD || "").replace(/\s/g, "");
    this.sourceLabel = String(process.env.GMAIL_INVOICE_LABEL || "Haushaltsplan/Rechnungen").trim();
    this.processedLabel = String(process.env.GMAIL_PROCESSED_LABEL || "Haushaltsplan/Verarbeitet").trim();
    this.pollMinutes = Math.max(1, Number(process.env.GMAIL_POLL_MINUTES) || 5);
    this.running = false;
    this.lastRun = null;
    this.lastError = "";
    this.lastImported = 0;
    this.timer = null;
  }

  status() {
    return {
      enabled: this.enabled,
      configured: Boolean(this.user && this.password),
      account: this.user,
      sourceLabel: this.sourceLabel,
      processedLabel: this.processedLabel,
      pollMinutes: this.pollMinutes,
      running: this.running,
      lastRun: this.lastRun,
      lastError: this.lastError,
      lastImported: this.lastImported,
    };
  }

  start() {
    if (!this.enabled || !this.user || !this.password || this.timer) return;
    setTimeout(() => this.sync().catch(() => {}), 5_000).unref();
    this.timer = setInterval(() => this.sync().catch(() => {}), this.pollMinutes * 60_000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async ensureMailbox(client, path) {
    const exists = (await client.list()).some((mailbox) => mailbox.path === path);
    if (!exists) await client.mailboxCreate(path);
  }

  createClient() {
    return new ImapFlow({
      host: "imap.gmail.com", port: 993, secure: true,
      auth: { user: this.user, pass: this.password }, logger: false,
    });
  }

  async testConnection() {
    if (!this.enabled) throw Object.assign(new Error("Gmail-Import ist nicht aktiviert."), { statusCode: 409 });
    if (!this.user || !this.password) throw Object.assign(new Error("Gmail-Zugang ist nicht vollständig konfiguriert."), { statusCode: 409 });
    const client = this.createClient();
    const startedAt = Date.now();
    try {
      await client.connect();
      await this.ensureMailbox(client, this.sourceLabel);
      await this.ensureMailbox(client, this.processedLabel);
      const mailbox = await client.mailboxOpen(this.sourceLabel, { readOnly: true });
      this.lastError = "";
      this.onChange("gmail");
      return {
        ok: true,
        account: this.user,
        label: this.sourceLabel,
        messages: Number(mailbox.exists || 0),
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      this.lastError = error.message || "Gmail-Verbindung fehlgeschlagen";
      this.onChange("gmail");
      throw Object.assign(new Error(`Gmail-Verbindung fehlgeschlagen: ${this.lastError}`), { statusCode: 502 });
    } finally {
      await client.logout().catch(() => {});
    }
  }

  async sync() {
    if (!this.enabled) throw Object.assign(new Error("Gmail-Import ist nicht aktiviert."), { statusCode: 409 });
    if (!this.user || !this.password) throw Object.assign(new Error("Gmail-Zugang ist nicht vollständig konfiguriert."), { statusCode: 409 });
    if (this.running) return { imported: 0, skipped: 0, running: true };
    this.running = true;
    this.lastError = "";
    const client = this.createClient();
    let imported = 0;
    let skipped = 0;
    try {
      await client.connect();
      await this.ensureMailbox(client, this.sourceLabel);
      await this.ensureMailbox(client, this.processedLabel);
      const lock = await client.getMailboxLock(this.sourceLabel);
      try {
        const uids = await client.search({ all: true }, { uid: true });
        if (!uids.length) {
          this.lastImported = 0;
          this.lastRun = new Date().toISOString();
          return { imported: 0, skipped: 0, running: false };
        }
        for await (const message of client.fetch(uids, { uid: true, source: true }, { uid: true })) {
          const mail = await simpleParser(message.source);
          let handled = false;
          for (const attachment of mail.attachments || []) {
            const contentType = String(attachment.contentType || "").toLowerCase();
            const filename = String(attachment.filename || "");
            if (!SUPPORTED_TYPES.has(contentType) && !/\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(filename)) continue;
            if (!attachment.content?.length || attachment.content.length > 30 * 1024 * 1024) continue;
            const hash = createHash("sha256").update(attachment.content).digest("hex");
            try {
              const parsed = await scanInvoiceDocument(attachment.content, contentType, filename);
              const row = await this.database.insertInvoice({
                gmailMessageId: mail.messageId || String(message.uid), attachmentHash: hash,
                sender: mail.from?.text || "", subject: mail.subject || "", filename,
                merchant: parsed.merchant || "", invoiceDate: parsed.invoiceDate,
                dueDate: parsed.dueDate, amount: parsed.amount, invoiceNumber: parsed.invoiceNumber,
                category: "Sonstiges", status: "pending",
              });
              row ? imported++ : skipped++;
              handled = true;
            } catch (error) {
              await this.database.insertInvoice({
                gmailMessageId: mail.messageId || String(message.uid), attachmentHash: hash,
                sender: mail.from?.text || "", subject: mail.subject || "", filename,
                category: "Sonstiges", status: "error", error: error.message || "Erkennung fehlgeschlagen",
              });
              handled = true;
            }
          }
          if (handled) await client.messageMove(message.uid, this.processedLabel, { uid: true });
        }
      } finally {
        lock.release();
      }
      this.lastImported = imported;
      this.lastRun = new Date().toISOString();
      return { imported, skipped, running: false };
    } catch (error) {
      this.lastError = error.message || "Gmail-Abruf fehlgeschlagen";
      this.lastRun = new Date().toISOString();
      throw error;
    } finally {
      this.running = false;
      await client.logout().catch(() => {});
      this.onChange("gmail");
    }
  }
}
