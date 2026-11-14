import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { createEnableBankingJwt, EnableBankingConnector, normalizeEnableBankingTransaction, overlapStartDate, sessionRetryAt } from "./enable-banking.mjs";

test("inkrementeller Abruf beginnt zwei Tage vor der letzten Buchung", () => {
  assert.equal(overlapStartDate("2026-08-20", 2), "2026-08-18");
  assert.equal(overlapStartDate("2026-03-01", 2), "2026-02-27");
});

test("Erstabruf fordert den vollständigen verfügbaren Verlauf an", async () => {
  let url = "";
  const connector = new EnableBankingConnector({}, () => {});
  connector.request = async (pathname) => { url = pathname; return { transactions: [] }; };
  await connector.fetchTransactions("account-1");
  assert.match(url, /date_from=2000-01-01/);
});

test("sechs-stündige Banksperre wird aus letztem Erfolg oder Backoff berechnet", () => {
  const now = Date.parse("2026-08-21T12:00:00Z");
  assert.equal(sessionRetryAt({ last_sync_at: "2026-08-21T08:00:00Z" }, now, 6), "2026-08-21T14:00:00.000Z");
  assert.equal(sessionRetryAt({ next_sync_at: "2026-08-22T00:00:00Z" }, now, 6), "2026-08-22T00:00:00.000Z");
  assert.equal(sessionRetryAt({ last_sync_at: "2026-08-21T05:00:00Z" }, now, 6), null);
});

test("Folgesync nutzt gespeicherte Kontodetails und lädt Umsätze inkrementell", async () => {
  const calls = [];
  const syncResults = [];
  const database = {
    listBankingAccountsForSession: async () => [{
      account_uid: "account-1", raw: { uid: "account-1", name: "Hauptkonto", currency: "EUR" },
    }],
    latestBankingTransactionDate: async () => "2026-08-20",
    upsertBankingAccount: async () => {},
    upsertBankingTransaction: async () => false,
    upsertBankingSession: async () => {},
    setBankingSessionSyncResult: async (_id, value) => syncResults.push(value),
  };
  const connector = new EnableBankingConnector(database, () => {}, { now: () => Date.parse("2026-08-21T12:00:00Z") });
  connector.request = async (url) => {
    calls.push(url);
    if (url.includes("/balances")) return { balances: [] };
    if (url.includes("/transactions")) return { transactions: [] };
    throw new Error(`Unerwarteter Abruf: ${url}`);
  };
  await connector.syncSession("session-1", {
    session_id: "session-1", provider_name: "N26", provider_country: "DE",
    last_account_refresh_at: "2026-08-21T10:00:00Z",
    raw: { session_id: "session-1", aspsp: { name: "N26", country: "DE" }, accounts: ["account-1"] },
  });
  assert.equal(calls.some((url) => url.includes("/details")), false);
  assert.match(calls.find((url) => url.includes("/transactions")), /date_from=2026-08-18/);
  assert.equal(syncResults[0].nextSyncAt, "2026-08-21T18:00:00.000Z");
});

test("Abrufsperre verwendet gespeicherte Daten und führt den lokalen Abgleich weiter aus", async () => {
  let remoteCalls = 0;
  let localReconciliations = 0;
  const connector = new EnableBankingConnector({
    listBankingSessions: async () => [{
      session_id: "session-1", provider_name: "N26", next_sync_at: "2026-08-21T18:00:00Z",
    }],
  }, () => {}, {
    now: () => Date.parse("2026-08-21T12:00:00Z"),
    afterSync: async () => { localReconciliations += 1; return { matched: 0, matches: [] }; },
  });
  connector.syncSession = async () => { remoteCalls += 1; return {}; };
  const result = await connector.syncAll();
  assert.equal(remoteCalls, 0);
  assert.equal(localReconciliations, 1);
  assert.equal(result.results[0].cached, true);
  assert.equal(result.results[0].skipped, true);
});

test("HTTP 429 setzt automatischen Backoff und bleibt als Cache-Erfolg nutzbar", async () => {
  const saved = [];
  const database = {
    listBankingSessions: async () => [{
      session_id: "session-1", provider_name: "N26", consecutive_failures: 1,
      raw: { session_id: "session-1", aspsp: { name: "N26" }, accounts: ["account-1"] },
    }],
    listBankingAccountsForSession: async () => [{ account_uid: "account-1", raw: { uid: "account-1" } }],
    latestBankingTransactionDate: async () => "2026-08-20",
    upsertBankingAccount: async () => {},
    setBankingSessionSyncResult: async (_id, value) => saved.push(value),
  };
  const connector = new EnableBankingConnector(database, () => {}, { now: () => Date.parse("2026-08-21T12:00:00Z") });
  connector.request = async (url) => {
    if (url.includes("/balances")) return { balances: [] };
    const error = new Error("Too many requests");
    error.statusCode = 429;
    throw error;
  };
  const result = await connector.syncAll();
  assert.equal(result.results[0].ok, true);
  assert.equal(result.results[0].rateLimited, true);
  assert.equal(saved[0].successful, false);
  assert.equal(saved[0].nextSyncAt, "2026-08-22T00:00:00.000Z");
});

test("Enable-Banking-JWT ist RS256-signiert und enthält die vorgeschriebenen Claims", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwt = createEnableBankingJwt("11111111-2222-3333-4444-555555555555", privateKey.export({ type: "pkcs8", format: "pem" }), 1_700_000_000_000);
  const [headerPart, bodyPart, signaturePart] = jwt.split(".");
  const header = JSON.parse(Buffer.from(headerPart, "base64url"));
  const body = JSON.parse(Buffer.from(bodyPart, "base64url"));
  assert.deepEqual(header, { typ: "JWT", alg: "RS256", kid: "11111111-2222-3333-4444-555555555555" });
  assert.equal(body.iss, "enablebanking.com");
  assert.equal(body.aud, "api.enablebanking.com");
  assert.equal(body.exp - body.iat, 300);
  assert.equal(verify("RSA-SHA256", Buffer.from(`${headerPart}.${bodyPart}`), publicKey, Buffer.from(signaturePart, "base64url")), true);
});

test("Umsätze werden stabil normalisiert und ohne Kontodaten im Klartext gehasht", () => {
  const raw = {
    transaction_id: "tx-1",
    entry_reference: "entry-1",
    booking_date: "2026-08-20",
    value_date: "2026-08-19",
    transaction_amount: { amount: "-42.50", currency: "EUR" },
    creditor: { name: "Musterladen" },
    remittance_information: ["Kartenzahlung"],
    reference_number: "MANDATE-123",
    reference_number_schema: "SDDM",
    status: "BOOK",
  };
  const first = normalizeEnableBankingTransaction("account-1", raw);
  const second = normalizeEnableBankingTransaction("account-1", structuredClone(raw));
  assert.equal(first.externalId, second.externalId);
  assert.equal(first.amount, -42.5);
  assert.equal(first.counterparty, "Musterladen");
  assert.equal(first.remittance, "Kartenzahlung");
  assert.equal(first.mandateReference, "MANDATE-123");
  assert.equal(first.bookingDate, "2026-08-20");
});

test("Soll/Haben-Kennzeichen bestimmt das korrekte Vorzeichen", () => {
  const debit = normalizeEnableBankingTransaction("account-1", {
    transaction_id: "debit",
    transaction_amount: { amount: "42.50", currency: "EUR" },
    credit_debit_indicator: "DBIT",
  });
  const credit = normalizeEnableBankingTransaction("account-1", {
    transaction_id: "credit",
    transaction_amount: { amount: "42.50", currency: "EUR" },
    credit_debit_indicator: "CRDT",
  });
  assert.equal(debit.amount, -42.5);
  assert.equal(credit.amount, 42.5);
});

test("Autorisierung speichert CSRF-State und fordert nur AIS-Lesezugriff an", async () => {
  const previous = {
    enabled: process.env.ENABLE_BANKING_ENABLED,
    applicationId: process.env.ENABLE_BANKING_APPLICATION_ID,
    redirectUrl: process.env.ENABLE_BANKING_REDIRECT_URL,
  };
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = privateKey.export({ type: "pkcs8", format: "pem" });
  const states = [];
  const database = { createBankingAuthState: async (state) => states.push(state) };
  const requests = [];
  try {
    process.env.ENABLE_BANKING_ENABLED = "true";
    process.env.ENABLE_BANKING_APPLICATION_ID = "11111111-2222-3333-4444-555555555555";
    process.env.ENABLE_BANKING_REDIRECT_URL = "https://example.test/api/banking/callback";
    const connector = new EnableBankingConnector(database, () => {}, {
      fetch: async (url, options) => {
        requests.push({ url, options });
        if (String(url).includes("/aspsps?")) {
          return new Response(JSON.stringify({ aspsps: [{ name: "Testbank", country: "DE", maximum_consent_validity: 7_776_000 }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ url: "https://auth.enablebanking.com/start", authorization_id: "auth-1" }), { status: 200 });
      },
    });
    connector.configured = () => true;
    connector.privateKey = () => key;
    const result = await connector.startAuthorization({ providerName: "Testbank", providerCountry: "DE" });
    assert.equal(result.url, "https://auth.enablebanking.com/start");
    assert.equal(states.length, 1);
    const body = JSON.parse(requests[1].options.body);
    assert.deepEqual(body.aspsp, { name: "Testbank", country: "DE" });
    assert.equal(body.psu_type, "personal");
    assert.equal(body.access.balances, true);
    assert.equal(body.access.transactions, true);
    const requestedDays = (new Date(body.access.valid_until).getTime() - Date.now()) / 86_400_000;
    assert.ok(requestedDays > 89.9 && requestedDays <= 90);
    assert.equal("payments" in body, false);
  } finally {
    for (const [name, value] of [
      ["ENABLE_BANKING_ENABLED", previous.enabled],
      ["ENABLE_BANKING_APPLICATION_ID", previous.applicationId],
      ["ENABLE_BANKING_REDIRECT_URL", previous.redirectUrl],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("PayPal-LU-Anbieter werden über dieselbe AIS-Schnittstelle geladen", async () => {
  let requestedUrl = "";
  const connector = new EnableBankingConnector({}, () => {}, {
    fetch: async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ aspsps: [{ name: "PayPal", country: "LU" }] }), { status: 200 });
    },
  });
  connector.configured = () => true;
  connector.privateKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  connector.applicationId = "11111111-2222-3333-4444-555555555555";
  const providers = await connector.providers("LU");
  assert.equal(providers[0].name, "PayPal");
  assert.match(requestedUrl, /country=LU/);
  assert.match(requestedUrl, /psu_type=personal/);
  assert.match(requestedUrl, /service=AIS/);
});
