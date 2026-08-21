import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const TOTAL_WORDS = /(?:GESAMT|SUMME|TOTAL|ENDSUMME|ZU\s*ZAHLEN|ZAHLBETRAG|KARTENZAHLUNG|BETRAG)/i;
const KNOWN_MERCHANTS = [
  [/\bKAUFLAND\b/i, "Kaufland"],
  [/\bEDEKA\b/i, "EDEKA"],
  [/\bREWE\b/i, "REWE"],
  [/\bLIDL\b/i, "Lidl"],
  [/\bALDI(?:\s+(?:NORD|S[ÜU]D))?\b/i, "ALDI"],
  [/\bNETTO(?:\s+MARKEN[- ]DISCOUNT)?\b/i, "Netto"],
  [/\bPENNY\b/i, "Penny"],
  [/\bNORMA\b/i, "Norma"],
  [/\bDM(?:[- ]DROGERIE\s+MARKT)?\b/i, "dm"],
  [/\bROSSMANN\b/i, "Rossmann"],
  [/\bGLOBUS\b/i, "Globus"],
  [/\bMARKTKAUF\b/i, "Marktkauf"],
  [/\bM[ÜU]LLER\b/i, "Müller"],
  [/\bIKEA\b/i, "IKEA"],
];
const MERCHANT_SKIP_WORDS = /(?:WWW\.|HTTPS?:|@|STRASSE|STRA[ßS]E|\bSTR\.|WEG\b|PLATZ\b|TELEFON|\bTEL\.|UST|STEUER|FILIALE|KASSE|BON\b|BELEG|DATUM|SUMME|GESAMT|TOTAL|EUR|KARTENZAHLUNG)/i;
const IMAGE_TYPES = new Map([
  ["image/jpeg", { extension: ".jpg", heic: false }],
  ["image/jpg", { extension: ".jpg", heic: false }],
  ["image/png", { extension: ".png", heic: false }],
  ["image/webp", { extension: ".webp", heic: false }],
  ["image/heic", { extension: ".heic", heic: true }],
  ["image/heif", { extension: ".heif", heic: true }],
  ["image/heic-sequence", { extension: ".heic", heic: true }],
  ["image/heif-sequence", { extension: ".heif", heic: true }],
]);
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

export function detectReceiptImageType(buffer, contentType) {
  const declared = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (IMAGE_TYPES.has(declared)) return IMAGE_TYPES.get(declared);
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return IMAGE_TYPES.get("image/jpeg");
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return IMAGE_TYPES.get("image/png");
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return IMAGE_TYPES.get("image/webp");
  if (buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp" && HEIF_BRANDS.has(buffer.toString("ascii", 8, 12))) return IMAGE_TYPES.get("image/heic");
  return null;
}

function normalizeDate(day, month, year) {
  const fullYear = Number(year) < 100 ? 2000 + Number(year) : Number(year);
  const candidate = new Date(Date.UTC(fullYear, Number(month) - 1, Number(day)));
  if (candidate.getUTCFullYear() !== fullYear || candidate.getUTCMonth() !== Number(month) - 1 || candidate.getUTCDate() !== Number(day)) return null;
  return `${fullYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function extractDate(text) {
  const iso = text.match(/\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/);
  if (iso) return normalizeDate(iso[3], iso[2], iso[1]);
  const german = text.match(/\b(0?[1-9]|[12]\d|3[01])[.\-/](0?[1-9]|1[0-2])[.\-/](20\d{2}|\d{2})\b/);
  return german ? normalizeDate(german[1], german[2], german[3]) : null;
}

function parseAmountToken(token) {
  const compact = token.replace(/\s/g, "");
  const decimalSeparator = Math.max(compact.lastIndexOf(","), compact.lastIndexOf("."));
  if (decimalSeparator < 0) return null;
  const integer = compact.slice(0, decimalSeparator).replace(/[.,]/g, "");
  const decimals = compact.slice(decimalSeparator + 1).replace(/\D/g, "");
  if (!integer || decimals.length !== 2) return null;
  const amount = Number(`${integer}.${decimals}`);
  return Number.isFinite(amount) && amount > 0 && amount < 1_000_000 ? amount : null;
}

function amountsInLine(line) {
  const matches = line.match(/(?:\d{1,3}(?:[.,\s]\d{3})+|\d+)[,.]\d{2}/g) || [];
  return matches.map(parseAmountToken).filter((value) => value !== null);
}

function extractMerchant(lines) {
  const heading = lines.slice(0, 12).join("\n");
  for (const [pattern, merchant] of KNOWN_MERCHANTS) {
    if (pattern.test(heading)) return merchant;
  }
  for (const line of lines.slice(0, 8)) {
    const cleaned = line.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}&+.' -]+$/gu, "").replace(/\s+/g, " ").trim();
    const letters = (cleaned.match(/\p{L}/gu) || []).length;
    if (cleaned.length >= 3 && cleaned.length <= 50 && letters >= 3 && !MERCHANT_SKIP_WORDS.test(cleaned) && !amountsInLine(cleaned).length && !extractDate(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

export function parseReceiptText(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const preferred = lines.filter((line) => TOTAL_WORDS.test(line)).flatMap(amountsInLine);
  const all = lines.flatMap(amountsInLine);
  const candidates = preferred.length ? preferred : all;
  return {
    merchant: extractMerchant(lines),
    date: extractDate(lines.join("\n")),
    amount: candidates.length ? Math.max(...candidates) : null,
  };
}

function extractInvoiceNumber(text) {
  const match = String(text || "").match(/(?:RECHNUNGS(?:NUMMER|NR\.?|NO\.?)|INVOICE\s*(?:NUMBER|NO\.?)|BELEG(?:NUMMER|NR\.?))\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/]{2,30})/i);
  return match?.[1]?.trim() || null;
}

function extractDueDate(text) {
  const line = String(text || "").split(/\r?\n/).find((value) => /(?:F[ÄA]LLIG|ZAHLBAR\s+BIS|DUE\s+DATE)/i.test(value));
  return line ? extractDate(line) : null;
}

export function parseInvoiceText(text) {
  const receipt = parseReceiptText(text);
  return {
    merchant: receipt.merchant,
    invoiceDate: receipt.date,
    dueDate: extractDueDate(text),
    amount: receipt.amount,
    invoiceNumber: extractInvoiceNumber(text),
  };
}

async function ocrPreparedImage(sourceFile, temporaryDirectory) {
  const preparedFile = path.join(temporaryDirectory, "document-ocr.png");
  await execFileAsync("convert", [sourceFile, "-auto-orient", "-resize", "2200x2200>", "-colorspace", "Gray", preparedFile], {
    encoding: "utf8", maxBuffer: 2 * 1024 * 1024, timeout: 45_000,
  });
  const { stdout } = await execFileAsync("tesseract", [preparedFile, "stdout", "-l", "deu+eng", "--psm", "6"], {
    encoding: "utf8", maxBuffer: 6 * 1024 * 1024, timeout: 60_000,
  });
  return stdout;
}

export async function scanInvoiceDocument(buffer, contentType, filename = "") {
  const declared = String(contentType || "").split(";")[0].trim().toLowerCase();
  const isPdf = declared === "application/pdf" || String(filename).toLowerCase().endsWith(".pdf")
    || (Buffer.isBuffer(buffer) && buffer.subarray(0, 5).toString("ascii") === "%PDF-");
  if (!isPdf) {
    const result = await scanReceiptImage(buffer, contentType);
    return { merchant: result.merchant, invoiceDate: result.date, dueDate: null, amount: result.amount, invoiceNumber: null };
  }

  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "haushaltsplan-invoice-"));
  const inputFile = path.join(temporaryDirectory, "invoice.pdf");
  try {
    await writeFile(inputFile, buffer);
    let text = "";
    try {
      const result = await execFileAsync("pdftotext", ["-layout", "-f", "1", "-l", "3", inputFile, "-"], {
        encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 45_000,
      });
      text = result.stdout || "";
    } catch {}
    if (text.replace(/\s/g, "").length < 30) {
      const pagePrefix = path.join(temporaryDirectory, "invoice-page");
      await execFileAsync("pdftoppm", ["-f", "1", "-singlefile", "-r", "200", "-png", inputFile, pagePrefix], {
        encoding: "utf8", maxBuffer: 2 * 1024 * 1024, timeout: 60_000,
      });
      text = await ocrPreparedImage(`${pagePrefix}.png`, temporaryDirectory);
    }
    return parseInvoiceText(text);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function scanReceiptImage(buffer, contentType) {
  const imageType = detectReceiptImageType(buffer, contentType);
  if (!imageType) {
    const error = new Error("Bitte verwende ein JPG-, PNG-, WebP-, HEIC- oder HEIF-Bild.");
    error.statusCode = 415;
    throw error;
  }

  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "haushaltsplan-receipt-"));
  const inputFile = path.join(temporaryDirectory, `receipt${imageType.extension}`);
  const convertedFile = path.join(temporaryDirectory, "receipt-converted.png");
  const preparedFile = path.join(temporaryDirectory, "receipt-ocr.png");
  try {
    await writeFile(inputFile, buffer);
    let sourceFile = inputFile;
    if (imageType.heic) {
      await execFileAsync("heif-convert", [inputFile, convertedFile], {
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 45_000,
      });
      sourceFile = convertedFile;
    }
    await execFileAsync("convert", [sourceFile, "-auto-orient", "-resize", "2200x2200>", "-colorspace", "Gray", preparedFile], {
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
      timeout: 45_000,
    });
    const { stdout } = await execFileAsync("tesseract", [preparedFile, "stdout", "-l", "deu+eng", "--psm", "6"], {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 45_000,
    });
    return parseReceiptText(stdout);
  } catch (error) {
    if (error.code === "ENOENT") {
      const unavailable = new Error("Die lokale Bildaufbereitung oder Belegerkennung ist im Container nicht verfügbar.");
      unavailable.statusCode = 503;
      throw unavailable;
    }
    if (error.killed || error.signal) {
      const timeout = new Error("Die Belegerkennung hat zu lange gedauert. Bitte versuche ein schärferes Foto.");
      timeout.statusCode = 504;
      throw timeout;
    }
    throw error;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
