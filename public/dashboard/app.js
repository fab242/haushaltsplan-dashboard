(() => {
  "use strict";

  const root = document.getElementById("dashboard-root");
  if (!root || root.dataset.ready === "true") return;
  root.dataset.ready = "true";

  const MONTHS = [
    "Januar", "Februar", "März", "April", "Mai", "Juni",
    "Juli", "August", "September", "Oktober", "November", "Dezember",
  ];
  const MONTHS_SHORT = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const STORAGE_KEY = "haushaltsplan-dashboard-data-v1";
  const MASTER_SECTION_STATE_KEY = "haushaltsplan-master-section-state-v1";
  const THEME_KEY = "haushaltsplan-dashboard-theme-v1";
  const DASHBOARD_VERSION = document.querySelector('meta[name="haushaltsplan-version"]')?.content || "unbekannt";
  const DELETE_MANUAL_VALUE = "__delete_manual__";
  const STATUS_OPTIONS = {
    income: ["Offen", "Erhalten"],
    expense: ["Offen", "Bezahlt"],
  };
  const MONTH_TILE_IDS = ["income", "fixed", "loans", "other", "categories", "notes"];
  const MOVABLE_MONTH_TILE_IDS = MONTH_TILE_IDS.filter((id) => !["income", "fixed", "notes"].includes(id));
  const mobileMonthQuery = window.matchMedia?.("(max-width: 900px)") || null;

  let data;
  let storageMode = "server";
  let saveTimer;
  let toastTimer;
  let pendingLegacyMigrationCount = 0;
  let pendingCategoryMigration = false;
  let pendingIncomeTimingMigration = false;
  let pendingBudgetAccountCleanup = false;
  let pendingFixedScheduleMigration = false;
  let pendingLoanBankMatchMigration = false;
  let pendingIncomeBankMatchMigration = false;
  let pendingCarryoverBaselineMigration = false;
  const today = new Date();
  function loadTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === "dark" || saved === "light" ? saved : "light";
  }
  function loadMasterSectionState() {
    try {
      const stored = JSON.parse(localStorage.getItem(MASTER_SECTION_STATE_KEY) || "{}");
      return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    } catch {
      return {};
    }
  }
  const ui = {
    theme: loadTheme(),
    view: "month",
    month: today.getMonth(),
    pendingDelete: null,
    receiptDraft: null,
    invoiceInbox: null,
    invoiceGmail: null,
    gmailTestResult: null,
    banking: null,
    n26Budget: null,
    bankingProviders: null,
    bankingSelectedProvider: "",
    bankingProviderCountry: "",
    bankingTestResult: null,
    bankingTransactionYear: "",
    bankingTransactionMonth: "",
    draggedTile: null,
    bulkSelections: {},
    masterSectionState: loadMasterSectionState(),
    unassignedN26Transactions: null,
    ollamaAnalysis: null,
    ollamaAnalysisEditing: false,
    closedAiAnalysisPeriod: "",
    admin: null,
    adminTests: {},
  };

  const escapeHtml = (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

  function renderAiMarkdown(value) {
    const lines = String(value || "")
      .replace(/\\([#*_`-])/g, "$1")
      .split(/\r?\n/);
    const inline = (line) => escapeHtml(line)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
    const output = [];
    let inList = false;
    const closeList = () => {
      if (inList) output.push("</ul>");
      inList = false;
    };
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        closeList();
        continue;
      }
      const heading = /^(#{1,3})\s+(.+)$/.exec(line);
      if (heading) {
        closeList();
        const level = Math.min(4, heading[1].length + 1);
        output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
        continue;
      }
      const listItem = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
      if (listItem) {
        if (!inList) output.push("<ul>");
        inList = true;
        output.push(`<li>${inline(listItem[1])}</li>`);
        continue;
      }
      closeList();
      output.push(`<p>${inline(line)}</p>`);
    }
    closeList();
    return output.join("");
  }

  function normalizeAiAnalysis(entry = {}) {
    const legacyText = String(entry.analysis || entry.error || "").trim();
    return {
      ...entry,
      summary: String(entry.summary || legacyText || "Keine Analyse verfügbar.").trim(),
      findings: (Array.isArray(entry.findings) ? entry.findings : []).map((finding, index) => ({
        id: String(finding?.id || `finding-${index + 1}`),
        title: String(finding?.title || "Auffälligkeit"),
        detail: String(finding?.detail || ""),
        reference: String(finding?.reference || ""),
        status: ["open", "resolved", "ignored"].includes(String(finding?.status)) ? String(finding.status) : "open",
      })),
      nextSteps: (Array.isArray(entry.nextSteps) ? entry.nextSteps : []).map(String).filter(Boolean),
    };
  }

  function renderStructuredAiAnalysis(entry) {
    const analysis = normalizeAiAnalysis(entry);
    const statusLabel = { open: "Offen", resolved: "Erledigt", ignored: "Ignoriert" };
    const findings = analysis.findings.length
      ? analysis.findings.map((finding) => `<article class="ai-finding"><div class="ai-finding-head"><h4>${escapeHtml(finding.title)}</h4><span class="ai-finding-status is-${escapeHtml(finding.status)}">${statusLabel[finding.status]}</span></div>${finding.reference ? `<p class="ai-finding-reference">${escapeHtml(finding.reference)}</p>` : ""}${finding.detail ? `<p>${escapeHtml(finding.detail)}</p>` : ""}</article>`).join("")
      : '<p class="muted">Keine einzelnen Auffälligkeiten gefunden.</p>';
    const nextSteps = analysis.nextSteps.length ? `<ul>${analysis.nextSteps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ul>` : '<p class="muted">Keine weiteren Prüfschritte vorgeschlagen.</p>';
    return `<div class="ai-analysis-sections"><section><h3>Kurzfazit</h3><p>${escapeHtml(analysis.summary)}</p></section><section><h3>Auffälligkeiten</h3><div class="ai-findings">${findings}</div></section><section><h3>Nächste Schritte</h3>${nextSteps}</section></div>`;
  }

  function renderStructuredAiEditor(entry) {
    const analysis = normalizeAiAnalysis(entry);
    const findings = analysis.findings.map((finding, index) => `<article class="ai-finding-editor" data-ai-finding-index="${index}"><label><span>Titel</span><input class="field-input" data-ai-finding-field="title" value="${escapeHtml(finding.title)}"></label><label><span>Buchungsbezug</span><input class="field-input" data-ai-finding-field="reference" value="${escapeHtml(finding.reference)}"></label><label><span>Beschreibung</span><textarea class="field-textarea" data-ai-finding-field="detail">${escapeHtml(finding.detail)}</textarea></label><div class="ai-finding-editor-actions"><label><span>Status</span><select class="field-select" data-ai-finding-field="status"><option value="open"${finding.status === "open" ? " selected" : ""}>Offen</option><option value="resolved"${finding.status === "resolved" ? " selected" : ""}>Erledigt</option><option value="ignored"${finding.status === "ignored" ? " selected" : ""}>Ignoriert</option></select></label><button class="button button-soft" data-action="delete-ai-finding" data-index="${index}">Entfernen</button></div></article>`).join("");
    return `<div class="ai-analysis-form"><label><span>Kurzfazit</span><textarea class="field-textarea ai-summary-editor" data-ai-summary>${escapeHtml(analysis.summary)}</textarea></label><div class="ai-analysis-form-head"><h3>Auffälligkeiten</h3><button class="button button-soft" data-action="add-ai-finding">+ Auffälligkeit</button></div><div class="ai-findings">${findings || '<p class="muted">Noch keine Auffälligkeit eingetragen.</p>'}</div><label><span>Nächste Schritte (eine Zeile je Eintrag)</span><textarea class="field-textarea" data-ai-next-steps>${escapeHtml(analysis.nextSteps.join("\n"))}</textarea></label></div>`;
  }

  const num = (value) => {
    if (value === "" || value === null || value === undefined) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const sum = (values) => values.reduce((total, value) => total + (num(value) ?? 0), 0);
  const pad = (value) => String(value).padStart(2, "0");
  const makeId = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  function selection(scope) {
    ui.bulkSelections[scope] ||= new Set();
    return ui.bulkSelections[scope];
  }

  function clearSelections(prefix = "") {
    for (const scope of Object.keys(ui.bulkSelections)) {
      if (!prefix || scope.startsWith(prefix)) delete ui.bulkSelections[scope];
    }
  }

  function emptyMonthData() {
    return {
      actuals: { income: {}, fixed: {}, loans: {}, oneOffExpenses: {} },
      manualIncome: [],
      manualExpenses: [],
      notes: "",
    };
  }

  function ensureCandidateMonth(candidate, key) {
    candidate.months[key] ||= emptyMonthData();
    const month = candidate.months[key];
    month.actuals ||= {};
    for (const section of ["income", "fixed", "loans", "oneOffExpenses"]) month.actuals[section] ||= {};
    month.manualIncome = Array.isArray(month.manualIncome) ? month.manualIncome : [];
    month.manualExpenses = Array.isArray(month.manualExpenses) ? month.manualExpenses : [];
    month.notes ||= "";
    return month;
  }

  function migrateLegacyOneOffs(candidate) {
    const planYear = Number(candidate.settings.planYear);
    const fallbackKey = `${planYear}-01`;
    const legacyCount = candidate.oneOffIncome.length + candidate.oneOffExpenses.length;
    const targetFor = (date) => {
      const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(date || "");
      return match && Number(match[1]) === planYear && Number(match[2]) >= 1 && Number(match[2]) <= 12
        ? `${match[1]}-${match[2]}`
        : fallbackKey;
    };

    for (const item of candidate.oneOffIncome) {
      const month = ensureCandidateMonth(candidate, targetFor(item.date));
      if (!month.manualIncome.some((entry) => entry.id === item.id)) {
        const actual = month.actuals.income[item.id] || {};
        month.manualIncome.push({
          id: item.id,
          type: "Einmalig",
          name: item.name,
          account: item.account || "Privatkonto",
          date: item.date || "",
          amount: item.amount,
          actual: num(actual.actual),
          status: actual.status || item.status || "Offen",
          note: item.note || "",
          includeInPlan: false,
        });
      }
      delete month.actuals.income[item.id];
    }

    for (const item of candidate.oneOffExpenses) {
      const month = ensureCandidateMonth(candidate, targetFor(item.date));
      if (!month.manualExpenses.some((entry) => entry.id === item.id)) {
        const actual = month.actuals.oneOffExpenses[item.id] || {};
        month.manualExpenses.push({
          id: item.id,
          date: item.date || "",
          name: item.name,
          category: item.category || "Sonstiges",
          amount: item.amount,
          actual: num(actual.actual),
          status: actual.status || item.status || "Offen",
          note: item.note || "",
          excludeFromPlan: !item.date,
        });
      }
      delete month.actuals.oneOffExpenses[item.id];
    }

    candidate.oneOffIncome = [];
    candidate.oneOffExpenses = [];
    return legacyCount;
  }

  function takeLegacyMigrationCount() {
    const count = pendingLegacyMigrationCount;
    pendingLegacyMigrationCount = 0;
    return count;
  }

  function money(value, empty = "–") {
    if (value === null || value === undefined || value === "") return empty;
    return new Intl.NumberFormat(data?.settings?.locale || "de-DE", {
      style: "currency",
      currency: data?.settings?.currency || "EUR",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number(value) || 0);
  }

  function monthKey(monthIndex) {
    return `${data.settings.planYear}-${pad(monthIndex + 1)}`;
  }

  function shiftExistingIncomeActualsToFollowingMonth(candidate, incomeIds) {
    if (!incomeIds.size) return;
    const moves = [];
    for (const [sourceKey, month] of Object.entries(candidate.months || {})) {
      const match = /^(\d{4})-(\d{2})$/.exec(sourceKey);
      if (!match) continue;
      for (const id of incomeIds) {
        const record = month.actuals?.income?.[id];
        if (!record) continue;
        const target = periodAtOffset(Number(match[1]), Number(match[2]) - 1, 1);
        moves.push({ sourceKey, targetKey: target.key, id, record: { ...record } });
      }
    }
    for (const move of moves) delete candidate.months[move.sourceKey]?.actuals?.income?.[move.id];
    for (const move of moves) ensureCandidateMonth(candidate, move.targetKey).actuals.income[move.id] = move.record;
  }

  function ensureDataShape(candidate) {
    const collections = ["accounts", "recurringIncome", "fixedCosts", "loans", "oneOffExpenses", "oneOffIncome"];
    candidate.settings ||= {};
    candidate.settings.planYear = Number(candidate.settings.planYear) || 2026;
    candidate.settings.currency ||= "EUR";
    candidate.settings.locale ||= "de-DE";
    candidate.settings.quarterMonths ||= [3, 6, 9, 12];
    candidate.settings.serverAddress ||= window.location.hostname;
    candidate.settings.serverPort ||= 7777;
    candidate.settings.n26CategoryRules = candidate.settings.n26CategoryRules && typeof candidate.settings.n26CategoryRules === "object" && !Array.isArray(candidate.settings.n26CategoryRules) ? candidate.settings.n26CategoryRules : {};
    candidate.aiAnalyses = candidate.aiAnalyses && typeof candidate.aiAnalyses === "object" && !Array.isArray(candidate.aiAnalyses) ? candidate.aiAnalyses : {};
    const carryoverBaseline = candidate.settings.carryoverBaseline;
    if (!carryoverBaseline
      || !/^(20\\d{2})-(0[1-9]|1[0-2])$/.test(String(carryoverBaseline.period || ""))
      || num(carryoverBaseline.amount) === null) {
      candidate.settings.carryoverBaseline = { period: "2026-08", amount: -249.50 };
      pendingCarryoverBaselineMigration = true;
    } else {
      candidate.settings.carryoverBaseline = { period: carryoverBaseline.period, amount: num(carryoverBaseline.amount) };
    }
    const storedTileOrder = Array.isArray(candidate.settings.monthTileOrder) ? candidate.settings.monthTileOrder : [];
    candidate.settings.monthTileOrder = [
      ...new Set(storedTileOrder.filter((id) => MOVABLE_MONTH_TILE_IDS.includes(id))),
      ...MOVABLE_MONTH_TILE_IDS.filter((id) => !storedTileOrder.includes(id)),
    ];
    for (const name of collections) candidate[name] = Array.isArray(candidate[name]) ? candidate[name] : [];
    const fixedFrequencies = new Set(["monthly", "quarterly", "semiannual", "yearly"]);
    for (const item of candidate.fixedCosts) {
      if (!fixedFrequencies.has(String(item.frequency))) {
        const legacyAnnual = /\(p\.?\s*a\.?(?:\)|\s|$)/i.test(String(item.name || ""))
          || /jahresbeitrag\s+als\s+monatsr(?:ü|u)cklage/i.test(String(item.note || ""));
        if (legacyAnnual) {
          const oldMonthlyAmount = num(item.amount);
          item.frequency = "yearly";
          item.firstDue = "";
          item.monthlyReserve = oldMonthlyAmount;
          if (oldMonthlyAmount !== null) item.amount = Math.round(oldMonthlyAmount * 1200) / 100;
        } else {
          item.frequency = "monthly";
          item.firstDue = "";
          item.monthlyReserve = num(item.monthlyReserve);
        }
        pendingFixedScheduleMigration = true;
      }
      if (typeof item.firstDue !== "string") {
        item.firstDue = "";
        pendingFixedScheduleMigration = true;
      }
      if (item.monthlyReserve === undefined) {
        item.monthlyReserve = null;
        pendingFixedScheduleMigration = true;
      }
      if (typeof item.bankMatch !== "string") {
        item.bankMatch = "";
        pendingFixedScheduleMigration = true;
      }
    }
    for (const item of candidate.loans) {
      if (typeof item.mandateReference !== "string") item.mandateReference = "";
      if (typeof item.bankMatch !== "string") {
        item.bankMatch = "";
        pendingLoanBankMatchMigration = true;
      }
      const previousNote = String(item.note || "").trim();
      if (!item.bankMatch.trim() && previousNote) {
        item.bankMatch = previousNote;
        item.note = "";
        pendingLoanBankMatchMigration = true;
      }
    }
    const shiftedIncomeIds = new Set();
    for (const item of candidate.recurringIncome) {
      if (typeof item.bankMatch !== "string") {
        item.bankMatch = "";
        pendingIncomeBankMatchMigration = true;
      }
      if (item.availabilityOffset !== 0 && item.availabilityOffset !== 1) {
        item.availabilityOffset = 1;
        shiftedIncomeIds.add(item.id);
        pendingIncomeTimingMigration = true;
      }
      if (!Array.isArray(item.amountSchedule)) {
        item.amountSchedule = [];
        pendingIncomeTimingMigration = true;
      }
      item.amountSchedule = item.amountSchedule
        .map((entry) => ({ from: String(entry?.from || ""), amount: num(entry?.amount) }))
        .filter((entry) => /^\d{4}-(0[1-9]|1[0-2])$/.test(entry.from) && entry.amount !== null)
        .sort((left, right) => left.from.localeCompare(right.from));
    }
    candidate.months = candidate.months && typeof candidate.months === "object" ? candidate.months : {};
    pendingLegacyMigrationCount += migrateLegacyOneOffs(candidate);
    for (const key of Object.keys(candidate.months)) {
      const month = ensureCandidateMonth(candidate, key);
      if (Object.hasOwn(month, "budgetAccounts")) {
        delete month.budgetAccounts;
        pendingBudgetAccountCleanup = true;
      }
    }
    shiftExistingIncomeActualsToFollowingMonth(candidate, shiftedIncomeIds);
    alignActualsToBudgetMonth(candidate);
    if (!Array.isArray(candidate.categories)) pendingCategoryMigration = true;
    const storedCategories = Array.isArray(candidate.categories)
      ? candidate.categories.map((item) => typeof item === "string" ? item : item?.name)
      : [];
    const usedCategories = [
      ...candidate.fixedCosts.map((item) => item.category),
      ...candidate.oneOffExpenses.map((item) => item.category),
      ...Object.values(candidate.months).flatMap((month) => month.manualExpenses.map((item) => item.category)),
    ];
    candidate.categories = [...new Set([...storedCategories, ...usedCategories]
      .map((name) => String(name || "").trim())
      .filter(Boolean))]
      .sort((left, right) => left.localeCompare(right, "de"));
    if (!candidate.categories.includes("Sonstiges")) candidate.categories.push("Sonstiges");
    return candidate;
  }

  function ensureMonth(monthIndex) {
    const key = monthKey(monthIndex);
    return ensureCandidateMonth(data, key);
  }


  function alignActualsToBudgetMonth(candidate) {
    const expenseSections = ["fixed", "loans", "oneOffExpenses"];
    const incomeById = new Map(candidate.recurringIncome.map((item) => [item.id, item]));
    for (const [sourceKey, month] of Object.entries(candidate.months || {})) {
      for (const [id, record] of Object.entries(month.actuals?.income || {})) {
        const paymentMonth = /^(\d{4}-(?:0[1-9]|1[0-2]))/.exec(String(record.paymentDate || ""))?.[1];
        if (!paymentMonth) continue;
        const item = incomeById.get(id);
        const availabilityOffset = item?.availabilityOffset === 0 ? 0 : 1;
        const [year, monthNumber] = paymentMonth.split("-").map(Number);
        const targetKey = periodAtOffset(year, monthNumber - 1, availabilityOffset).key;
        if (targetKey === sourceKey) continue;
        const target = ensureCandidateMonth(candidate, targetKey);
        target.actuals.income[id] ||= { ...record };
        delete month.actuals.income[id];
      }
      for (const section of expenseSections) {
        for (const [id, record] of Object.entries(month.actuals?.[section] || {})) {
          const paymentMonth = /^(\d{4}-(?:0[1-9]|1[0-2]))/.exec(String(record.paymentDate || ""))?.[1];
          if (!paymentMonth || paymentMonth === sourceKey) continue;
          const target = ensureCandidateMonth(candidate, paymentMonth);
          target.actuals[section][id] ||= { ...record };
          delete month.actuals[section][id];
        }
      }
    }
  }

  function setPlanYear(value) {
    const year = Math.trunc(Number(value));
    if (!Number.isFinite(year) || year < 2020 || year > 2100) {
      renderShell();
      showToast("Bitte gib ein Jahr zwischen 2020 und 2100 ein.");
      return;
    }
    if (year === Number(data.settings.planYear)) return;
    data.settings.planYear = year;
    clearSelections("month-");
    ui.pendingDelete = null;
    ensureMonth(ui.month);
    queueSave();
    renderShell();
    ui.n26Budget = null;
    loadN26Budget().then(() => {
      if (ui.view === "month") renderShell();
    });
    showToast(`Planjahr ${year} ist geöffnet.`);
  }

  function saveMonthTileOrder(order) {
    data.settings.monthTileOrder = order;
    queueSave();
    renderShell();
  }

  function moveMonthTile(id, direction) {
    const order = [...data.settings.monthTileOrder];
    const index = order.indexOf(id);
    const targetIndex = Math.max(0, Math.min(order.length - 1, index + Number(direction)));
    if (index < 0 || index === targetIndex) return;
    [order[index], order[targetIndex]] = [order[targetIndex], order[index]];
    saveMonthTileOrder(order);
  }

  function placeMonthTileBefore(id, targetId) {
    if (!id || !targetId || id === targetId) return;
    const order = data.settings.monthTileOrder.filter((tileId) => tileId !== id);
    const targetIndex = order.indexOf(targetId);
    if (targetIndex < 0) return;
    order.splice(targetIndex, 0, id);
    saveMonthTileOrder(order);
  }

  function actualRecord(month, section, id, defaultStatus, expectedPeriod = "") {
    const stored = month.actuals?.[section]?.[id] || {};
    const paymentDate = String(stored.paymentDate || "");
    if (expectedPeriod && paymentDate && !paymentDate.startsWith(expectedPeriod)) {
      return { actual: null, status: defaultStatus, paymentDate: "", bankingProvider: "", bankingTransactionId: "", bankingAccount: "", bankingCounterparty: "" };
    }
    if (expectedPeriod && !paymentDate && (stored.status !== "Erhalten" || num(stored.actual) === null)) {
      return { actual: null, status: defaultStatus, paymentDate: "", bankingProvider: "", bankingTransactionId: "", bankingAccount: "", bankingCounterparty: "" };
    }
    return {
      actual: num(stored.actual),
      status: stored.status || defaultStatus,
      paymentDate,
      bankingProvider: stored.bankingProvider || "",
      bankingTransactionId: stored.bankingTransactionId || "",
      bankingAccount: stored.bankingAccount || "",
      bankingCounterparty: stored.bankingCounterparty || "",
    };
  }

  function shortDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
    return match ? `${match[3]}.${match[2]}.${match[1]}` : String(value || "");
  }

  function newestExpensesFirst(items) {
    return items
      .map((item, index) => ({ item, index }))
      .sort((left, right) => {
        const byDate = String(right.item.date || "").localeCompare(String(left.item.date || ""));
        return byDate || right.index - left.index;
      })
      .map(({ item }) => item);
  }

  function periodAtOffset(year, monthIndex, offset) {
    const serial = Number(year) * 12 + Number(monthIndex) + Number(offset);
    const periodYear = Math.floor(serial / 12);
    const periodMonth = ((serial % 12) + 12) % 12;
    return { year: periodYear, month: periodMonth, key: `${periodYear}-${pad(periodMonth + 1)}` };
  }

  function fixedCostIntervalMonths(frequency) {
    return { monthly: 1, quarterly: 3, semiannual: 6, yearly: 12 }[frequency] || 1;
  }

  function fixedCostDueInMonth(item, year, monthIndex) {
    const frequency = ["monthly", "quarterly", "semiannual", "yearly"].includes(item.frequency) ? item.frequency : "monthly";
    const firstDue = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(String(item.firstDue || ""));
    if (!firstDue) return frequency === "monthly";
    const startSerial = Number(firstDue[1]) * 12 + Number(firstDue[2]) - 1;
    const targetSerial = Number(year) * 12 + Number(monthIndex);
    const difference = targetSerial - startSerial;
    return difference >= 0 && difference % fixedCostIntervalMonths(frequency) === 0;
  }

  function averageMonthlyFixedCost(item) {
    const configuredReserve = num(item.monthlyReserve);
    if (configuredReserve !== null) return configuredReserve;
    return (num(item.amount) ?? 0) / fixedCostIntervalMonths(item.frequency);
  }

  function recurringAmountForBudgetMonth(item, budgetKey) {
    let amount = num(item.amount) ?? 0;
    for (const change of item.amountSchedule || []) {
      if (change.from > budgetKey) break;
      amount = num(change.amount) ?? amount;
    }
    return amount;
  }

  function monthModel(monthIndex, year = Number(data.settings.planYear)) {
    const budgetPeriod = periodAtOffset(year, monthIndex, 0);
    const month = ensureCandidateMonth(data, budgetPeriod.key);
    const income = data.recurringIncome
      .map((item) => {
        const availabilityOffset = item.availabilityOffset === 0 ? 0 : 1;
        const paymentPeriod = periodAtOffset(budgetPeriod.year, budgetPeriod.month, -availabilityOffset);
        if (item.frequency === "quarterly" && !data.settings.quarterMonths.includes(paymentPeriod.month + 1)) return null;
        return {
          id: item.id,
          kind: "income",
          type: item.type || "Regelmäßig",
          name: item.name,
          account: item.account,
          date: availabilityOffset ? `aus ${MONTHS_SHORT[paymentPeriod.month]} ${paymentPeriod.year}` : "",
          plan: recurringAmountForBudgetMonth(item, budgetPeriod.key),
          ...actualRecord(month, "income", item.id, "Offen", paymentPeriod.key),
        };
      })
      .filter(Boolean);
    income.push(...month.manualIncome.map((item) => {
      const isCash = item.type === "Bargeld";
      const isTransfer = item.type === "Umbuchung" || Boolean(item.excludeFromActual);
      const includeInPlan = !isCash && !isTransfer && item.includeInPlan === true;
      return {
        ...item,
        kind: "manualIncome",
        plan: num(item.amount) ?? 0,
        actual: num(item.actual),
        paymentDate: item.paymentDate || (item.status === "Erhalten" ? item.date || "" : ""),
        includeInPlan,
        excludeFromPlan: !includeInPlan,
        excludeFromActual: isCash || isTransfer,
      };
    }));

    const fixed = data.fixedCosts
      .filter((item) => fixedCostDueInMonth(item, budgetPeriod.year, budgetPeriod.month))
      .map((item) => ({
        ...item,
        plan: num(item.amount) ?? 0,
        ...actualRecord(month, "fixed", item.id, "Offen", budgetPeriod.key),
      }));
    const loans = data.loans.map((item) => ({
      ...item,
      plan: num(item.amount) ?? 0,
      ...actualRecord(month, "loans", item.id, "Offen", budgetPeriod.key),
    }));
    const other = newestExpensesFirst(month.manualExpenses)
      .map((item) => ({
        ...item,
        kind: "manualExpense",
        plan: num(item.amount) ?? 0,
        actual: num(item.actual),
        // Jede einem Monat zugeordnete weitere Ausgabe gehört in dessen Budgetplan.
        // Das hebt auch alte Importkennzeichen auf, die N26-Istwerte fälschlich aus dem Plan ausgeschlossen haben.
        excludeFromPlan: !item.date,
      }));

    const actualValues = [
      ...income.filter((item) => !item.excludeFromActual).map((item) => item.actual),
      ...fixed.map((item) => item.actual),
      ...loans.map((item) => item.actual),
      ...other.map((item) => item.actual),
    ];
    const hasActual = actualValues.some((value) => value !== null && value !== undefined);
    const recurringIncomePlan = sum(income.filter((item) => item.kind !== "manualIncome").map((item) => item.plan));
    const oneOffIncomePlan = sum(income.filter((item) => item.kind === "manualIncome" && !item.excludeFromPlan).map((item) => item.plan));
    const incomePlan = sum(income.filter((item) => !item.excludeFromPlan).map((item) => item.plan));
    const fixedPlan = sum(fixed.map((item) => item.plan));
    const fixedReservePlan = sum(data.fixedCosts.map((item) => item.monthlyReserve));
    const loanPlan = sum(loans.map((item) => item.plan));
    const otherPlan = sum(other.filter((item) => !item.excludeFromPlan).map((item) => item.plan));
    const expensePlan = fixedPlan + loanPlan + otherPlan;
    const recurringIncomeActual = sum(income.filter((item) => item.kind !== "manualIncome").map((item) => item.actual));
    const oneOffIncomeActual = sum(income.filter((item) => item.kind === "manualIncome" && !item.excludeFromActual).map((item) => item.actual));
    const incomeActual = sum(income.filter((item) => !item.excludeFromActual).map((item) => item.actual));
    const fixedActual = sum(fixed.map((item) => item.actual));
    const loanActual = sum(loans.map((item) => item.actual));
    const otherActual = sum(other.map((item) => item.actual));
    const expenseActual = fixedActual + loanActual + otherActual;
    return {
      month,
      income,
      fixed,
      loans,
      other,
      summary: {
        incomePlan,
        recurringIncomePlan,
        oneOffIncomePlan,
        fixedPlan,
        fixedReservePlan,
        loanPlan,
        otherPlan,
        expensePlan,
        balancePlan: incomePlan - expensePlan,
        incomeActual,
        recurringIncomeActual,
        oneOffIncomeActual,
        fixedActual,
        loanActual,
        otherActual,
        expenseActual,
        balanceActual: hasActual ? incomeActual - expenseActual : null,
        hasActual,
      },
    };
  }

  function annualModel() {
    const months = MONTHS.map((_, index) => monthModel(index).summary);
    return {
      months,
      incomePlan: sum(months.map((item) => item.incomePlan)),
      expensePlan: sum(months.map((item) => item.expensePlan)),
      balancePlan: sum(months.map((item) => item.balancePlan)),
      fixedPlan: sum(months.map((item) => item.fixedPlan)),
      loanPlan: sum(months.map((item) => item.loanPlan)),
      otherPlan: sum(months.map((item) => item.otherPlan)),
      incomeActual: months.some((item) => item.hasActual) ? sum(months.map((item) => item.incomeActual)) : null,
      expenseActual: months.some((item) => item.hasActual) ? sum(months.map((item) => item.expenseActual)) : null,
    };
  }

  function forecastForMonth(monthIndex) {
    const currentModel = monthModel(monthIndex);
    const current = currentModel.summary;
    const categorizedOtherActual = (model) => sum(model.other.map((item) => item.actual));
    const completedMonths = Array.from({ length: monthIndex }, (_, index) => monthModel(index))
      .filter((model) => model.summary.hasActual);
    const averageOtherActual = completedMonths.length
      ? sum(completedMonths.map((model) => categorizedOtherActual(model))) / completedMonths.length
      : null;
    const classifiedOtherActual = categorizedOtherActual(currentModel);
    const period = periodAtOffset(Number(data.settings.planYear), monthIndex, 0);
    const currentSerial = today.getFullYear() * 12 + today.getMonth();
    const periodSerial = period.year * 12 + period.month;
    const daysInMonth = new Date(period.year, period.month + 1, 0).getDate();
    const remainingDays = periodSerial === currentSerial ? Math.max(0, daysInMonth - today.getDate()) : periodSerial > currentSerial ? daysInMonth : 0;
    const remainingMonthShare = daysInMonth ? remainingDays / daysInMonth : 0;
    const openOtherPlan = sum(currentModel.other.filter((item) => item.status !== "Bezahlt").map((item) => item.plan));
    let remainingOther;
    if (periodSerial < currentSerial) remainingOther = 0;
    else if (periodSerial > currentSerial) remainingOther = Math.max(current.otherPlan, averageOtherActual ?? 0);
    else {
      const expectedMonthlyOther = Math.max(current.otherPlan, averageOtherActual ?? 0);
      const historicalRemainder = Math.max(0, expectedMonthlyOther - classifiedOtherActual) * remainingMonthShare;
      remainingOther = Math.max(openOtherPlan, historicalRemainder);
    }
    const estimatedOther = classifiedOtherActual + remainingOther;
    const income = current.incomePlan;
    const expenses = current.fixedPlan + current.loanPlan + estimatedOther;
    return {
      comparisonMonthCount: completedMonths.length,
      averageOtherActual,
      classifiedOtherActual,
      estimatedOther,
      remainingDays,
      remainingMonthShare,
      timeAdjusted: periodSerial === currentSerial,
      income,
      expenses,
      balance: income - expenses,
      remainingOther,
    };
  }

  function carryoverForMonth(year, monthIndex) {
    const baseline = data.settings.carryoverBaseline;
    const [baselineYearText, baselineMonthText] = String(baseline?.period || "").split("-");
    const baselineYear = Number(baselineYearText);
    const baselineMonth = Number(baselineMonthText) - 1;
    const amount = num(baseline?.amount);
    if (!Number.isInteger(baselineYear) || !Number.isInteger(baselineMonth) || amount === null) return null;
    // Nur ein explizit gepflegter Startsaldo ist belastbar. Monatliche Ist-Summen
    // sind kein bestätigter Kontostand und dürfen nicht als Übertrag weiterlaufen.
    return year === baselineYear && monthIndex === baselineMonth ? amount : null;
  }

  async function fetchSeed() {
    const response = await fetch("/dashboard/seed.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Startdaten konnten nicht geladen werden.");
    return response.json();
  }

  async function loadData() {
    try {
      const response = await fetch("/api/data", { cache: "no-store" });
      if (!response.ok) throw new Error("API nicht verfügbar");
      storageMode = "server";
      return ensureDataShape(await response.json());
    } catch {
      storageMode = "local";
      const cached = localStorage.getItem(STORAGE_KEY);
      if (cached) {
        try {
          return ensureDataShape(JSON.parse(cached));
        } catch {
          localStorage.removeItem(STORAGE_KEY);
        }
      }
      return ensureDataShape(await fetchSeed());
    }
  }

  function setSaveState(state, label) {
    const dot = root.querySelector("[data-save-dot]");
    const text = root.querySelector("[data-save-label]");
    if (!dot || !text) return;
    dot.className = `state-dot${state === "saving" ? " is-saving" : state === "local" ? " is-local" : ""}`;
    text.textContent = label;
  }

  async function saveNow() {
    data.updatedAt = new Date().toISOString();
    setSaveState("saving", "Speichert …");
    if (storageMode === "server") {
      try {
        const response = await fetch("/api/data", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(data),
        });
        if (!response.ok) throw new Error("Speichern fehlgeschlagen");
        const result = await response.json();
        if (result.cleanedFixedCostDuplicates && result.data) {
          data = ensureDataShape(result.data);
          renderShell();
          showToast(`${result.cleanedFixedCostDuplicates} N26-Fixkostenduplikat(e) automatisch bereinigt.`);
        }
        setSaveState("saved", "In PostgreSQL gespeichert");
        return;
      } catch {
        storageMode = "local";
        showToast("Datenbank kurz nicht erreichbar – Änderungen wurden lokal gesichert.");
      }
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    setSaveState("local", "Nur auf diesem Gerät gespeichert");
  }

  function queueSave() {
    clearTimeout(saveTimer);
    setSaveState("saving", "Speichert …");
    saveTimer = setTimeout(saveNow, 420);
  }

  async function saveN26Assignments() {
    clearTimeout(saveTimer);
    data.updatedAt = new Date().toISOString();
    setSaveState("saving", "Übernahme wird gespeichert …");
    const response = await fetch("/api/data", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.saved !== true) {
      throw new Error(result.error || "Die Übernahme konnte nicht in PostgreSQL gespeichert werden.");
    }
    setSaveState("saved", "In PostgreSQL gespeichert");
  }

  function showToast(message) {
    let toast = document.querySelector(".toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "toast";
      document.body.append(toast);
    }
    toast.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast?.remove(), 3200);
  }

  function kpi(label, value, note, state = "") {
    return `<article class="kpi-card ${state}">
      <div class="kpi-label">${escapeHtml(label)}</div>
      <div class="kpi-value">${escapeHtml(value)}</div>
      <div class="kpi-note">${escapeHtml(note)}</div>
    </article>`;
  }

  function budgetSummaryCard({ tone = "", eyebrow, title, copy, rows = [], totalLabel, totalValue, totalNote = "" }) {
    return `<article class="budget-summary-card ${tone}">
      <header class="budget-summary-header"><span>${escapeHtml(eyebrow)}</span><h2>${escapeHtml(title)}</h2><p>${escapeHtml(copy)}</p></header>
      <div class="budget-summary-rows">${rows.map((row) => `<div class="budget-summary-row"><div><strong>${escapeHtml(row.label)}</strong>${row.note ? `<span>${escapeHtml(row.note)}</span>` : ""}${row.action ? `<button class="button ${row.actionTone === "alert" ? "button-danger" : row.actionTone === "success" ? "button-cash" : "button-soft"} summary-action" data-action="${escapeHtml(row.action)}">${escapeHtml(row.actionLabel || "Anzeigen")}</button>` : ""}</div><b>${escapeHtml(row.value)}</b></div>`).join("")}</div>
      <div class="budget-summary-total"><div><span>${escapeHtml(totalLabel)}</span>${totalNote ? `<small>${escapeHtml(totalNote)}</small>` : ""}</div><strong>${escapeHtml(totalValue)}</strong></div>
    </article>`;
  }

  function statusSelect(value, attrs, kind = "expense", allowDelete = false) {
    const options = STATUS_OPTIONS[kind];
    return `<select class="status-select" data-status="${escapeHtml(value)}" ${allowDelete ? 'data-delete-manual="true"' : ""} ${attrs} aria-label="Status">
      ${options.map((option) => `<option value="${escapeHtml(option)}"${option === value ? " selected" : ""}>${option}</option>`).join("")}
      ${allowDelete ? `<option disabled>──────────</option><option value="${DELETE_MANUAL_VALUE}">× Eintrag löschen …</option>` : ""}
    </select>`;
  }

  function actualInput(value, attrs) {
    return `<input class="cell-input" type="number" step="0.01" inputmode="decimal" value="${value ?? ""}" placeholder="0,00" ${attrs} aria-label="Ist-Betrag" />`;
  }

  function categorySelect(value, attrs) {
    const selected = value || "Sonstiges";
    const options = data.categories.includes(selected) ? data.categories : [selected, ...data.categories];
    return `<select class="cell-input is-plan category-select" ${attrs} aria-label="Kategorie">${options.map((category) => `<option value="${escapeHtml(category)}"${category === selected ? " selected" : ""}>${escapeHtml(category)}</option>`).join("")}</select>`;
  }

  function masterInput(collection, item, field, type = "text", extraClass = "") {
    const value = item[field] ?? "";
    const step = type === "number" ? ' step="0.01" inputmode="decimal"' : "";
    return `<input class="cell-input is-plan ${extraClass}" type="${type}"${step} value="${escapeHtml(value)}" data-master-collection="${collection}" data-master-id="${escapeHtml(item.id)}" data-field="${field}" data-type="${type}" />`;
  }

  function deleteButton(collection, id) {
    return `<button class="icon-button" data-action="delete-master" data-collection="${collection}" data-id="${escapeHtml(id)}" title="Zeile löschen" aria-label="Zeile löschen">×</button>`;
  }

  function bulkCheckbox(scope, id, label) {
    return `<input class="bulk-checkbox" type="checkbox" data-bulk-check="${escapeHtml(scope)}" data-bulk-id="${escapeHtml(id)}" aria-label="${escapeHtml(label)} auswählen"${selection(scope).has(id) ? " checked" : ""} />`;
  }

  function bulkHeader(scope, itemCount) {
    const selectedCount = selection(scope).size;
    return `<input class="bulk-checkbox" type="checkbox" data-bulk-select-all="${escapeHtml(scope)}" aria-label="Alle Zeilen auswählen"${itemCount > 0 && selectedCount === itemCount ? " checked" : ""}${selectedCount > 0 && selectedCount < itemCount ? ' data-indeterminate="true"' : ""} />`;
  }

  function monthBulkToolbar(scope, kind) {
    const count = selection(scope).size;
    if (!count) return "";
    const statuses = STATUS_OPTIONS[kind];
    return `<div class="bulk-toolbar" role="region" aria-label="Mehrfachbearbeitung">
      <strong>${count} ausgewählt</strong>
      <select class="bulk-select" data-bulk-month-status="${escapeHtml(scope)}" aria-label="Status für Auswahl setzen">
        <option value="" selected disabled>Status setzen …</option>
        ${statuses.map((status) => `<option value="${status}">${status}</option>`).join("")}
      </select>
      <button class="button" data-action="bulk-plan-to-actual" data-scope="${escapeHtml(scope)}">Plan als Ist übernehmen</button>
      <button class="button button-soft" data-action="clear-bulk" data-scope="${escapeHtml(scope)}">Auswahl aufheben</button>
    </div>`;
  }

  function masterBulkToolbar(collection) {
    const scope = `master-${collection}`;
    const count = selection(scope).size;
    if (!count) return "";
    const accountCollections = new Set(["recurringIncome", "fixedCosts", "loans"]);
    const accountSelect = accountCollections.has(collection)
      ? `<select class="bulk-select" data-bulk-master-field="account" data-collection="${collection}" aria-label="Konto für Auswahl setzen"><option value="" selected disabled>Konto setzen …</option>${data.accounts.map((account) => `<option value="${escapeHtml(account.name)}">${escapeHtml(account.name)}</option>`).join("")}</select>`
      : "";
    const frequencySelect = collection === "recurringIncome"
      ? `<select class="bulk-select" data-bulk-master-field="frequency" data-collection="${collection}" aria-label="Rhythmus für Auswahl setzen"><option value="" selected disabled>Rhythmus setzen …</option><option value="monthly">Monatlich</option><option value="quarterly">Quartalsweise</option></select>`
      : collection === "fixedCosts"
        ? `<select class="bulk-select" data-bulk-master-field="frequency" data-collection="${collection}" aria-label="Abbuchungsrhythmus für Auswahl setzen"><option value="" selected disabled>Intervall setzen …</option><option value="monthly">Monatlich</option><option value="quarterly">Quartalsweise</option><option value="semiannual">Halbjährlich</option><option value="yearly">Jährlich</option></select>`
        : "";
    return `<div class="bulk-toolbar" role="region" aria-label="Mehrfachbearbeitung">
      <strong>${count} ausgewählt</strong>
      ${accountSelect}${frequencySelect}
      <button class="button button-soft" data-action="clear-bulk" data-scope="${scope}">Auswahl aufheben</button>
      <button class="button button-danger" data-action="delete-master-bulk" data-collection="${collection}">Ausgewählte löschen</button>
    </div>`;
  }

  function chartMarkup(rows) {
    const width = 980;
    const height = 300;
    const left = 62;
    const right = 20;
    const top = 24;
    const bottom = 46;
    const series = [
      { key: "incomePlan", color: "#3a8d64", label: "Einnahmen" },
      { key: "expensePlan", color: "#2f75b5", label: "Ausgaben" },
      { key: "balancePlan", color: "#ed7d31", label: "Planüberschuss" },
    ];
    const allValues = series.flatMap((item) => rows.map((row) => row[item.key]));
    const maxValue = Math.max(1, ...allValues) * 1.08;
    const minValue = Math.min(0, ...allValues);
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const x = (index) => left + (plotWidth * index) / 11;
    const y = (value) => top + plotHeight - ((value - minValue) / (maxValue - minValue)) * plotHeight;
    const grid = Array.from({ length: 5 }, (_, index) => {
      const value = minValue + ((maxValue - minValue) * index) / 4;
      const py = y(value);
      return `<line class="chart-grid-line" x1="${left}" x2="${width - right}" y1="${py}" y2="${py}" />
        <text class="chart-axis-label" x="${left - 10}" y="${py + 4}" text-anchor="end">${Math.round(value / 100) * 100}</text>`;
    }).join("");
    const paths = series.map((item) => {
      const points = rows.map((row, index) => `${x(index)},${y(row[item.key])}`).join(" ");
      const circles = rows.map((row, index) => `<circle class="chart-point" cx="${x(index)}" cy="${y(row[item.key])}" r="4" fill="${item.color}" />`).join("");
      return `<polyline class="chart-line" points="${points}" stroke="${item.color}" />${circles}`;
    }).join("");
    const labels = MONTHS_SHORT.map((month, index) => `<text class="chart-axis-label" x="${x(index)}" y="${height - 18}" text-anchor="middle">${month}</text>`).join("");
    return `<div class="chart-wrap"><svg class="plan-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Planverlauf über zwölf Monate">${grid}${paths}${labels}</svg></div>
      <div class="chart-legend">${series.map((item) => `<span class="legend-item"><span class="legend-swatch" style="background:${item.color}"></span>${item.label}</span>`).join("")}</div>`;
  }

  function pageHeader(eyebrow, title, subtitle, actions = "") {
    return `<header class="page-header"><div><p class="eyebrow">${escapeHtml(eyebrow)}</p><h1 class="page-title">${escapeHtml(title)}</h1><p class="page-subtitle">${escapeHtml(subtitle)}</p></div><div class="page-actions">${actions}</div></header>`;
  }

  function renderOverview() {
    const annual = annualModel();
    const tightestIndex = annual.months.reduce((best, item, index, array) => item.balancePlan < array[best].balancePlan ? index : best, 0);
    const overviewBudgetKey = periodAtOffset(data.settings.planYear, ui.month, 0).key;
    const regularMonthlyIncome = sum(data.recurringIncome
      .filter((item) => item.frequency !== "quarterly")
      .map((item) => recurringAmountForBudgetMonth(item, overviewBudgetKey)));
    const averageFixedCosts = sum(data.fixedCosts.map(averageMonthlyFixedCost));
    const baseFree = regularMonthlyIncome - averageFixedCosts - sum(data.loans.map((item) => item.amount));
    const yearPrefix = `${data.settings.planYear}-`;
    const undated = Object.entries(data.months).filter(([key]) => key.startsWith(yearPrefix)).reduce((count, [, month]) => count
      + [...(month.manualIncome || []), ...(month.manualExpenses || [])].filter((item) => !item.date).length, 0);
    const tableRows = annual.months.map((item, index) => `<tr data-action="open-month" data-month="${index}" tabindex="0">
      <td><strong>${MONTHS[index]}</strong></td>
      <td class="number-cell">${money(item.incomePlan)}</td>
      <td class="number-cell">${money(item.expensePlan)}</td>
      <td class="number-cell">${money(item.balancePlan)}</td>
      <td class="number-cell">${item.hasActual ? money(item.incomeActual) : "–"}</td>
      <td class="number-cell">${item.hasActual ? money(item.expenseActual) : "–"}</td>
      <td class="number-cell">${item.hasActual ? money(item.incomeActual - item.expenseActual) : "–"}</td>
    </tr>`).join("");

    return `${pageHeader(
      `Jahresübersicht ${data.settings.planYear}`,
      "Dein Haushalt auf einen Blick",
      "Plan, Ist und Restbudget werden aus den Stammdaten und deinen Monatseinträgen live berechnet.",
      '<button class="button button-soft" data-action="import-backup">Backup importieren</button><button class="button button-primary" data-view="master">Stammdaten bearbeiten</button>',
    )}
    <section class="kpi-grid">
      ${kpi("Einnahmen · Plan", money(annual.incomePlan), "inklusive Quartalsbonus", "is-positive")}
      ${kpi("Ausgaben · Plan", money(annual.expensePlan), `${money(annual.fixedPlan)} Fixkosten`)}
      ${kpi("Planüberschuss", money(annual.balancePlan), `${money(annual.balancePlan / 12)} im Monatsmittel`, annual.balancePlan >= 0 ? "is-positive" : "is-alert")}
      ${kpi("Basis-Spielraum", money(baseFree), "Monat ohne Bonus und Sonderposten", baseFree >= 0 ? "is-positive" : "is-alert")}
    </section>
    <section class="dashboard-grid">
      <article class="panel">
        <div class="panel-header"><div><h2 class="panel-title">Planverlauf</h2><p class="panel-copy">Einnahmen, Gesamtausgaben und verbleibendes Budget pro Monat.</p></div></div>
        ${chartMarkup(annual.months)}
      </article>
      <aside class="panel">
        <div class="panel-header"><div><h2 class="panel-title">Wichtige Hinweise</h2><p class="panel-copy">Was im aktuellen Plan besonders auffällt.</p></div></div>
        <div class="insight-list">
          <div class="insight"><strong>${MONTHS[tightestIndex]} ist am knappsten</strong><span>${money(annual.months[tightestIndex].balancePlan)} Planüberschuss.</span></div>
          <div class="insight"><strong>${money(annual.loanPlan)} Kreditraten</strong><span>Über das gesamte Planjahr gerechnet.</span></div>
          <div class="insight"><strong>${undated} Monatspositionen ohne Datum</strong><span>Sie werden erst nach einer Datumszuordnung in den Summen berücksichtigt.</span></div>
          ${undated ? '<div class="notice is-warning">Prüfe die undatierten Einmalposten in den Monatsansichten.</div>' : '<div class="notice">Alle Einmalposten haben ein Datum.</div>'}
        </div>
      </aside>
    </section>
    <section class="panel">
      <div class="panel-header"><div><h2 class="panel-title">Monatsübersicht</h2><p class="panel-copy">Klicke auf einen Monat, um Ist-Werte, Status und Notizen zu pflegen.</p></div></div>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>Monat</th><th>Einnahmen Plan</th><th>Ausgaben Plan</th><th>Planüberschuss</th><th>Einnahmen Ist</th><th>Ausgaben Ist</th><th>Monatsergebnis</th></tr></thead><tbody>${tableRows}</tbody><tfoot><tr class="total-row"><td>Gesamt</td><td class="number-cell">${money(annual.incomePlan)}</td><td class="number-cell">${money(annual.expensePlan)}</td><td class="number-cell">${money(annual.balancePlan)}</td><td class="number-cell">${money(annual.incomeActual)}</td><td class="number-cell">${money(annual.expenseActual)}</td><td class="number-cell">${annual.incomeActual === null ? "–" : money(annual.incomeActual - annual.expenseActual)}</td></tr></tfoot></table></div>
    </section>`;
  }

  function incomeRows(model) {
    if (!model.income.length) return '<tr class="empty-row"><td colspan="7"><div class="empty-state"><strong>Keine Einnahmen geplant.</strong></div></td></tr>';
    return model.income.map((item) => {
      const manual = item.kind === "manualIncome";
      const attrs = manual
        ? `data-manual-kind="manualIncome" data-manual-id="${escapeHtml(item.id)}"`
        : `data-month-section="income" data-month-id="${escapeHtml(item.id)}"`;
      const isCash = manual && item.type === "Bargeld";
      const isTransfer = manual && item.type === "Umbuchung";
      const rowState = isCash
        ? ' class="is-cash-income" title="Bargeld – wird nicht in den Summen berücksichtigt"'
        : isTransfer
          ? ' class="is-transfer-income" title="Interne Umbuchung – wird nicht in den Summen berücksichtigt"'
          : item.excludeFromPlan ? ' class="is-excluded" title="Einmalige Einnahme – nur im Ist berücksichtigt"' : "";
      return `<tr${rowState}>
        <td data-label="Typ">${manual ? `<select class="cell-select${isCash ? " is-cash" : ""}" ${attrs} data-field="type"><option value="Einmalig"${!isCash && !isTransfer ? " selected" : ""}>Einmalig</option><option value="Bargeld"${isCash ? " selected" : ""}>Bargeld</option><option value="Umbuchung"${isTransfer ? " selected" : ""}>Umbuchung</option></select>` : escapeHtml(item.type || "Regelmäßig")}</td>
        <td data-label="Beschreibung">${manual ? `<input class="cell-input is-plan" value="${escapeHtml(item.name)}" ${attrs} data-field="name" />` : escapeHtml(item.name)}</td>
        <td data-label="Konto">${manual ? `<input class="cell-input is-plan" value="${escapeHtml(item.account || "")}" ${attrs} data-field="account" />` : `<span class="muted-cell">${escapeHtml(item.account || "")}</span>`}</td>
        <td data-label="Eingang"><span class="muted-cell">${manual ? "–" : escapeHtml(item.date || "")}</span></td>
        <td class="number-cell" data-label="Plan">${manual ? `<div class="manual-income-plan"><input class="cell-input is-plan" type="number" step="0.01" value="${item.plan}" ${attrs} data-field="amount" data-type="number" /><label class="plan-toggle"><input type="checkbox" ${attrs} data-field="includeInPlan" data-type="boolean"${item.includeInPlan ? " checked" : ""}${isCash || isTransfer ? " disabled" : ""} /><span>Zum Plan addieren</span></label></div>` : money(item.plan)}</td>
        <td data-label="Ist">${manual ? actualInput(item.actual, `${attrs} data-field="actual" data-type="number"`) : `<span class="number-cell">${item.paymentDate ? money(item.actual) : "–"}</span>`}</td>
        <td data-label="Zahlung">${manual ? `<div class="manual-income-payment ${item.paymentDate ? "is-paid" : "is-open"}">${statusSelect(item.status || "Offen", `${attrs} data-field="status"`, "income", true)}${item.paymentDate ? `<span class="manual-income-payment-date">${escapeHtml(shortDate(item.paymentDate))}</span>` : ""}</div>` : `<div class="loan-payment-status ${item.paymentDate ? "is-paid" : "is-open"}"><strong>${item.paymentDate ? "Erhalten" : "Noch offen"}</strong>${item.paymentDate ? `<span>${escapeHtml(shortDate(item.paymentDate))}</span>` : ""}</div>`}</td>
      </tr>`;
    }).join("");
  }

  function fixedRows(model) {
    const scope = "month-fixed";
    return model.fixed.map((item) => `<tr>
      <td class="select-cell">${bulkCheckbox(scope, item.id, item.name)}</td>
      <td data-label="Kategorie">${escapeHtml(item.category)}</td><td data-label="Posten">${escapeHtml(item.name)}</td><td class="muted-cell" data-label="Konto">${escapeHtml(item.account)}</td><td class="muted-cell" data-label="Fälligkeit">${escapeHtml(item.due)}</td>
      <td class="number-cell" data-label="Plan">${money(item.plan)}</td><td data-label="Ist">${actualInput(item.actual, `data-month-section="fixed" data-month-id="${escapeHtml(item.id)}" data-field="actual" data-type="number"`)}</td>
      <td data-label="Status"><div class="fixed-payment-status ${item.paymentDate ? "is-paid" : "is-open"}"${item.bankingTransactionId ? ' title="Automatisch mit einem N26-Umsatz abgeglichen"' : ""}>${statusSelect(item.status, `data-month-section="fixed" data-month-id="${escapeHtml(item.id)}" data-field="status"`)}${item.paymentDate ? `<span class="fixed-payment-date">${escapeHtml(shortDate(item.paymentDate))}</span>` : ""}</div></td>
    </tr>`).join("");
  }

  function loanRows(model) {
    return model.loans.map((item) => `<tr>
      <td data-label="Kredit">${escapeHtml(item.name)}</td><td class="muted-cell" data-label="Abbuchung">${escapeHtml(item.due)}</td><td class="number-cell" data-label="Plan">${money(item.plan)}</td>
      <td class="number-cell" data-label="Ist">${item.paymentDate ? money(item.actual) : "–"}</td>
      <td data-label="Zahlung"><div class="loan-payment-status ${item.paymentDate ? "is-paid" : "is-open"}"><strong>${item.paymentDate ? "Bezahlt" : "Noch offen"}</strong>${item.paymentDate ? `<span>${escapeHtml(shortDate(item.paymentDate))}</span>` : ""}</div></td>
    </tr>`).join("");
  }

  function otherRows(model) {
    const scope = "month-other";
    if (!model.other.length) return '<tr class="empty-row"><td colspan="7"><div class="empty-state"><strong>Noch keine weiteren Ausgaben.</strong><span>Lege bei Bedarf eine freie Zeile an.</span></div></td></tr>';
    return model.other.map((item) => {
      const manual = item.kind === "manualExpense";
      const attrs = manual
        ? `data-manual-kind="manualExpenses" data-manual-id="${escapeHtml(item.id)}"`
        : `data-month-section="oneOffExpenses" data-month-id="${escapeHtml(item.id)}"`;
      return `<tr${item.excludeFromPlan ? ' class="is-excluded" title="Ohne Datum: noch nicht in Summen enthalten"' : ""}>
        <td class="select-cell">${bulkCheckbox(scope, item.id, item.name)}</td>
        <td data-label="Datum">${manual ? `<input class="cell-input is-plan" type="date" value="${escapeHtml(item.date || "")}" ${attrs} data-field="date" />` : escapeHtml(item.date || "")}</td>
        <td data-label="Beschreibung">${manual ? `<input class="cell-input is-plan" value="${escapeHtml(item.name)}" ${attrs} data-field="name" />` : escapeHtml(item.name)}</td>
        <td data-label="Kategorie">${manual ? categorySelect(item.category, `${attrs} data-field="category"`) : escapeHtml(item.category)}</td>
        <td class="number-cell" data-label="Plan">${manual ? `<input class="cell-input is-plan" type="number" step="0.01" value="${item.plan}" ${attrs} data-field="amount" data-type="number" />` : money(item.plan)}</td>
        <td data-label="Ist">${actualInput(item.actual, `${attrs} data-field="actual" data-type="number"`)}</td>
        <td data-label="Status">${statusSelect(item.status || "Offen", `${attrs} data-field="status"`, "expense", manual)}</td>
      </tr>`;
    }).join("");
  }

  function categoryBars(items) {
    const grouped = new Map();
    for (const item of items) grouped.set(item.category || "Sonstiges", (grouped.get(item.category || "Sonstiges") || 0) + item.plan);
    const rows = [...grouped.entries()]
      .filter(([, amount]) => Math.abs(amount) >= 0.005)
      .sort((a, b) => b[1] - a[1]);
    if (!rows.length) return '<div class="empty-state"><strong>Keine geplanten Ausgaben in diesem Monat.</strong></div>';
    const max = Math.max(1, ...rows.map((item) => item[1]));
    return rows.map(([name, amount]) => `<div class="category-bar-row"><span>${escapeHtml(name)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, amount / max * 100)}%"></div></div><span class="category-amount">${money(amount)}</span></div>`).join("");
  }

  function assignedN26TransactionIds() {
    const ids = new Set();
    for (const month of Object.values(data.months || {})) {
      for (const section of Object.values(month?.actuals || {})) {
        for (const record of Object.values(section || {})) {
          if (record?.bankingTransactionId) ids.add(String(record.bankingTransactionId));
        }
      }
      for (const item of [...(month?.manualIncome || []), ...(month?.manualExpenses || [])]) {
        if (item?.bankingTransactionId) ids.add(String(item.bankingTransactionId));
      }
    }
    return ids;
  }

  function n26MerchantKey(transaction) {
    return String(transaction?.counterparty || transaction?.name || transaction?.remittance || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/\b(gmbh|ag|se|sarl|ltd|inc|deutschland|niederlassung)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ").trim();
  }

  function n26CategoryFor(transaction) {
    return data.settings.n26CategoryRules?.[n26MerchantKey(transaction)] || "Sonstiges";
  }

  function assignUnassignedN26Transaction(transaction, { name, category }) {
    const month = ensureMonth(ui.month);
    const externalId = String(transaction.external_id || "");
    if (!externalId || month.manualExpenses.some((item) => String(item.bankingTransactionId || "") === externalId)) return false;
    const resolvedCategory = category || "Sonstiges";
    month.manualExpenses.push({
      id: `n26-expense-${externalId}`,
      date: String(transaction.booking_date || transaction.value_date || ""),
      name: name || transaction.counterparty || transaction.remittance || "N26-Buchung",
      category: resolvedCategory,
      amount: Math.abs(Number(transaction.amount || 0)),
      actual: Math.abs(Number(transaction.amount || 0)),
      status: "Bezahlt",
      note: String(transaction.remittance || "").trim().slice(0, 500),
      bankingProvider: "N26",
      bankingTransactionId: externalId,
      bankingAccount: String(transaction.account_name || ""),
    });
    if (!data.categories.includes(resolvedCategory)) data.categories.push(resolvedCategory);
    const merchant = n26MerchantKey(transaction);
    if (merchant) data.settings.n26CategoryRules[merchant] = resolvedCategory;
    return true;
  }

  function isInternalN26Transfer(transaction) {
    const value = `${String(transaction.counterparty || "")} ${String(transaction.remittance || "")}`;
    return /\b(?:\d+\s*x\s*)?aufrundungsregel\b|\beinkommensverteiler\b|\bvon\s+.+\s+nach\s+.+\b/i.test(value);
  }

  function alreadyCategorizedN26Expense(transaction, period) {
    const date = String(transaction.booking_date || transaction.value_date || "");
    const amount = Math.abs(Number(transaction.amount || 0));
    const merchant = n26MerchantKey(transaction);
    const samePayment = (name, value, paymentDate) => {
      const candidate = n26MerchantKey({ counterparty: name });
      const sameMerchant = merchant && candidate && (merchant === candidate || merchant.includes(candidate) || candidate.includes(merchant));
      return sameMerchant && String(paymentDate || "").slice(0, 10) === date.slice(0, 10)
        && Math.abs(Math.abs(Number(value || 0)) - amount) < 0.005;
    };
    const month = data.months?.[period];
    if (!month) return false;
    if ((month.manualExpenses || []).some((item) => samePayment(item.name, item.actual ?? item.amount, item.paymentDate || item.date))) return true;
    for (const item of data.fixedCosts || []) {
      const record = month.actuals?.fixed?.[item.id];
      if (record?.status === "Bezahlt" && samePayment(item.name, record.actual, record.paymentDate)) return true;
    }
    for (const item of data.loans || []) {
      const record = month.actuals?.loans?.[item.id];
      if (record?.status === "Bezahlt" && samePayment(item.name, record.actual, record.paymentDate)) return true;
    }
    return false;
  }

  function unassignedN26TransactionsForMonth({ includeKnownCategories = true } = {}) {
    const period = `${data.settings.planYear}-${pad(ui.month + 1)}`;
    const assigned = assignedN26TransactionIds();
    return (ui.banking?.transactions || []).filter((transaction) => {
      const date = String(transaction.booking_date || transaction.value_date || "");
      return /^n26(?:\s|$)/i.test(String(transaction.provider_name || ""))
        && Number(transaction.amount) < 0
        && date.startsWith(period)
        && !/PEND|PDNG|INFO|CANC|RJCT|REJECT|REVOK/i.test(String(transaction.status || ""))
        && !isInternalN26Transfer(transaction)
        && !assigned.has(String(transaction.external_id || ""))
        && !alreadyCategorizedN26Expense(transaction, period)
        // Bekannte Händler werden beim Laden automatisch übernommen. Sie dürfen
        // in der Zwischenzeit weder als offen angezeigt noch in die Prognose
        // eingerechnet werden.
        && (includeKnownCategories || n26CategoryFor(transaction) === "Sonstiges");
    });
  }

  async function adoptKnownN26Transactions() {
    const candidates = unassignedN26TransactionsForMonth({ includeKnownCategories: true })
      .filter((transaction) => n26CategoryFor(transaction) !== "Sonstiges");
    if (!candidates.length) return 0;
    const snapshot = structuredClone(data);
    let adopted = 0;
    for (const transaction of candidates) {
      if (assignUnassignedN26Transaction(transaction, {
        name: transaction.counterparty || transaction.remittance || "N26-Buchung",
        category: n26CategoryFor(transaction),
      })) adopted += 1;
    }
    if (!adopted) return 0;
    try {
      await saveN26Assignments();
      return adopted;
    } catch (error) {
      data = snapshot;
      throw error;
    }
  }

  function unassignedN26Panel(transactions) {
    if (transactions === null) return "";
    const rows = transactions.map((transaction) => {
      const externalId = String(transaction.external_id || "");
      const date = String(transaction.booking_date || transaction.value_date || "");
      const description = transaction.counterparty || transaction.remittance || "N26-Buchung";
      return `<tr data-unassigned-n26-row="${escapeHtml(externalId)}"><td>${escapeHtml(shortDate(date))}</td><td><input class="cell-input" value="${escapeHtml(description)}" data-unassigned-n26-field="name" aria-label="Beschreibung" /></td><td><select class="cell-input is-plan category-select" data-unassigned-n26-field="category" aria-label="Kategorie">${data.categories.map((category) => `<option value="${escapeHtml(category)}"${category === n26CategoryFor(transaction) ? " selected" : ""}>${escapeHtml(category)}</option>`).join("")}</select></td><td class="number-cell">− ${money(Math.abs(Number(transaction.amount || 0)))}</td><td><button class="button button-soft" data-action="assign-unassigned-n26" data-transaction-id="${escapeHtml(externalId)}">Übernehmen</button></td></tr>`;
    }).join("") || `<tr class="empty-row"><td colspan="5"><div class="empty-state"><strong>Keine offenen N26-Ausgaben gefunden.</strong></div></td></tr>`;
    return `<section class="panel unassigned-n26-panel"><div class="panel-header"><div><h2 class="panel-title">Noch nicht zugeordnete N26-Buchungen</h2><p class="panel-copy">Kategorie auswählen; sie wird für denselben Händler künftig automatisch übernommen.</p></div><div class="button-row">${transactions.length ? `<button class="button" data-action="assign-all-unassigned-n26">Alle übernehmen</button>` : ""}<button class="button button-soft" data-action="close-unassigned-n26">Schließen</button></div></div><div class="table-scroll"><table class="data-table"><thead><tr><th>Datum</th><th>Beschreibung</th><th>Kategorie</th><th>Betrag</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  function reconciledN26MovementForCalendarMonth(periodKey) {
    let movement = 0;
    const isN26Record = (record) => /^n26$/i.test(String(record?.bankingProvider || ""))
      && String(record?.paymentDate || record?.date || "").startsWith(periodKey);
    for (const month of Object.values(data.months || {})) {
      for (const record of Object.values(month?.actuals?.income || {})) {
        if (isN26Record(record)) movement += Number(record.actual || 0);
      }
      for (const section of ["fixed", "loans", "oneOffExpenses"]) {
        for (const record of Object.values(month?.actuals?.[section] || {})) {
          if (isN26Record(record)) movement -= Math.abs(Number(record.actual || 0));
        }
      }
      for (const item of month?.manualIncome || []) {
        if (isN26Record(item)) movement += Number(item.actual ?? item.amount ?? 0);
      }
      for (const item of month?.manualExpenses || []) {
        if (isN26Record(item)) movement -= Math.abs(Number(item.actual ?? item.amount ?? 0));
      }
    }
    return Math.round(movement * 100) / 100;
  }

  function ollamaAnalysisPayload(monthIndex) {
    const model = monthModel(monthIndex);
    const summary = model.summary;
    const categoryTotals = new Map();
    for (const item of [...model.fixed, ...model.other.filter((entry) => !entry.excludeFromPlan)]) {
      const category = String(item.category || "Sonstiges");
      const current = categoryTotals.get(category) || { category, plan: 0, actual: 0 };
      current.plan += Number(item.plan || 0);
      current.actual += Number(item.actual || 0);
      categoryTotals.set(category, current);
    }
    const forecast = forecastForMonth(monthIndex);
    return {
      period: monthKey(monthIndex),
      totals: {
        incomePlan: summary.incomePlan, incomeActual: summary.incomeActual,
        fixedPlan: summary.fixedPlan, fixedActual: summary.fixedActual,
        loansPlan: summary.loanPlan, loansActual: summary.loanActual,
        otherPlan: summary.otherPlan, otherActual: summary.otherActual,
      },
      forecast: { income: forecast.income, expenses: forecast.expenses, balance: forecast.balance },
      categories: [...categoryTotals.values()].sort((left, right) => right.plan - left.plan),
      loans: model.loans.map((item) => ({
        name: item.name,
        plan: Number(item.plan || 0),
        actual: Number(item.actual || 0),
        paid: Boolean(item.paymentDate) || item.status === "Bezahlt",
        paymentDate: item.paymentDate || "",
      })),
      fixedCosts: model.fixed.map((item) => ({
        name: item.name,
        plan: Number(item.plan || 0),
        actual: Number(item.actual || 0),
        paid: Boolean(item.paymentDate) || item.status === "Bezahlt",
        paymentDate: item.paymentDate || "",
      })),
      unclearExpenses: model.other.filter((item) => item.categorySource === "pending-ai"
        || (!item.categorySource && String(item.category || "Sonstiges") === "Sonstiges")).map((item) => ({
        date: item.date || "",
        name: item.name,
        amount: Number(item.actual ?? item.amount ?? 0),
      })),
    };
  }

  function renderMonth() {
    const model = monthModel(ui.month);
    const summary = model.summary;
    const n26Budget = ui.n26Budget;
    const n26PeriodAvailable = Boolean(n26Budget?.periodAvailable);
    const bankOpeningBalance = n26PeriodAvailable ? Number(n26Budget.openingBalance) : null;
    const n26Balance = n26PeriodAvailable
      ? Number(n26Budget.closingBalance)
      : n26Budget?.available ? Number(n26Budget.balance) : null;
    const selectedPeriod = periodAtOffset(Number(data.settings.planYear), ui.month, 0);
    const previousPeriod = periodAtOffset(Number(data.settings.planYear), ui.month, -1);
    const carryover = carryoverForMonth(selectedPeriod.year, selectedPeriod.month);
    const plannedClosingBalance = carryover === null ? summary.balancePlan : carryover + summary.balancePlan;
    const openN26Transactions = ui.banking
      ? unassignedN26TransactionsForMonth({ includeKnownCategories: false })
      : null;
    const n26Accounts = Array.isArray(n26Budget?.accounts)
      ? n26Budget.accounts.filter((account) => Math.abs(Number(account.balance || 0)) >= 0.005)
      : [];
    const previousPeriodLabel = `${MONTHS[previousPeriod.month]} ${previousPeriod.year}`;
    const baselinePeriod = String(data.settings.carryoverBaseline?.period || "");
    const isBaselineMonth = selectedPeriod.key === baselinePeriod;
    const carryoverLabel = isBaselineMonth ? "Einmaliger Startsaldo" : `Tatsächlicher Übertrag aus ${previousPeriodLabel}`;
    const carryoverNote = isBaselineMonth
      ? `Nur für ${MONTHS[selectedPeriod.month]} ${selectedPeriod.year} gesetzt`
      : "Nur gebuchte Ist-Werte; Gehalt vom Monatsende wird im folgenden Budgetmonat gezählt.";
    const forecast = forecastForMonth(ui.month);
    const hasOpenN26Transactions = Array.isArray(openN26Transactions) && openN26Transactions.length > 0;
    const remainingForecastIncome = Math.max(0, Number(forecast.income || 0) - Number(summary.incomeActual || 0));
    const remainingFixedExpenses = sum(model.fixed.filter((item) => !item.paymentDate).map((item) => item.plan));
    const remainingLoanExpenses = sum(model.loans.filter((item) => !item.paymentDate).map((item) => item.plan));
    const remainingOtherExpenses = Math.max(0, Number(forecast.remainingOther || 0));
    const remainingForecastExpenses = Math.round((remainingFixedExpenses + remainingLoanExpenses + remainingOtherExpenses) * 100) / 100;
    const forecastClosingBalance = n26Balance === null
      ? (carryover === null ? forecast.balance : carryover + forecast.balance)
      : Math.round((n26Balance + remainingForecastIncome - remainingForecastExpenses) * 100) / 100;
    const n26AccountLabel = n26Budget === null
      ? "N26-Salden werden geladen …"
      : n26Budget?.available
        ? `Summe aus ${n26Budget.accountCount} ${n26Budget.accountCount === 1 ? "N26-Konto" : "N26-Konten"} inkl. Unterkonten`
        : "Keine N26-Salden verfügbar";
    const prev = (ui.month + 11) % 12;
    const next = (ui.month + 1) % 12;
    const actions = `<div class="month-switcher"><button class="button button-soft" data-action="analyze-month-ai">✨ KI-Analyse</button><button class="button" data-action="open-month" data-month="${prev}" aria-label="Vorheriger Monat">←</button><button class="button button-soft" data-view="overview">Jahr</button><button class="button" data-action="open-month" data-month="${next}" aria-label="Nächster Monat">→</button></div>`;
    const tileHeader = (id, title, copy, tileActions = "", movable = true) => `<div class="panel-header">
      <div class="tile-heading">
        ${movable ? `<div class="tile-controls" aria-label="Kachel verschieben">
          <button class="tile-handle" draggable="true" data-drag-tile="${id}" title="Kachel ziehen" aria-label="${escapeHtml(title)} ziehen">⠿</button>
          <button class="tile-move" data-action="move-month-tile" data-tile-id="${id}" data-direction="-1" title="Nach oben" aria-label="${escapeHtml(title)} nach oben verschieben">↑</button>
          <button class="tile-move" data-action="move-month-tile" data-tile-id="${id}" data-direction="1" title="Nach unten" aria-label="${escapeHtml(title)} nach unten verschieben">↓</button>
        </div>` : ""}
        <div><h2 class="panel-title">${escapeHtml(title)}</h2><p class="panel-copy">${escapeHtml(copy)}</p></div>
      </div>${tileActions}
    </div>`;
    const tiles = {
      income: `<article class="panel month-table-panel month-tile" data-month-tile="income">
        ${tileHeader("income", "Einnahmen", "Regelmäßige Einnahmen bilden den Plan. Einmalige Einnahmen zählen standardmäßig nur im Ist.", '<div class="button-row"><button class="button button-soft" data-action="sync-n26-fixed">↻ N26 abgleichen</button><button class="button button-soft" data-action="add-manual-income">+ Einnahme</button><button class="button button-cash" data-action="add-cash-income">+ Bargeld</button></div>', false)}
        <div class="table-scroll month-table-scroll"><table class="data-table month-table"><thead><tr><th>Typ</th><th>Beschreibung</th><th>Konto</th><th>Eingang</th><th>Plan</th><th>Ist</th><th>Zahlung</th></tr></thead><tbody>${incomeRows(model)}</tbody><tfoot><tr class="total-row"><td colspan="5">Gesamt</td><td class="number-cell" data-label="Plan">${money(summary.incomePlan)}</td><td class="number-cell" data-label="Ist">${summary.hasActual ? money(summary.incomeActual) : "–"}</td></tr></tfoot></table></div>
      </article>`,
      fixed: `<article class="panel month-table-panel month-tile" data-month-tile="fixed">
        ${tileHeader("fixed", "Laufende Fixkosten", "Nur tatsächlich in diesem Monat fällige Abbuchungen.", '<button class="button button-soft" data-action="sync-n26-fixed">↻ N26 abgleichen</button>', false)}
        ${summary.fixedReservePlan > 0 ? `<div class="fixed-reserve-summary"><span>Monatliche Rücklagen – nicht als Ausgabe gerechnet</span><strong>${money(summary.fixedReservePlan)}</strong></div>` : ""}
        ${monthBulkToolbar("month-fixed", "expense")}
        <div class="table-scroll month-table-scroll"><table class="data-table month-table"><thead><tr><th class="select-cell">${bulkHeader("month-fixed", model.fixed.length)}</th><th>Kategorie</th><th>Posten</th><th>Konto</th><th>Fälligkeit</th><th>Plan</th><th>Ist</th><th>Status</th></tr></thead><tbody>${fixedRows(model)}</tbody><tfoot><tr class="total-row"><td colspan="7">Gesamt</td><td class="number-cell" data-label="Plan">${money(summary.fixedPlan)}</td></tr></tfoot></table></div>
      </article>`,
      loans: `<article class="panel month-table-panel month-tile" data-month-tile="loans">
        ${tileHeader("loans", "Kreditraten", "Automatisch mit den N26-Buchungen abgeglichene Monatsraten.", '<button class="button button-soft" data-action="sync-n26-fixed">↻ N26 abgleichen</button>')}
        <div class="table-scroll month-table-scroll"><table class="data-table month-table"><thead><tr><th>Kredit</th><th>Abbuchung</th><th>Plan</th><th>Ist</th><th>Zahlung</th></tr></thead><tbody>${loanRows(model)}</tbody><tfoot><tr class="total-row"><td colspan="4">Gesamt</td><td class="number-cell" data-label="Plan">${money(summary.loanPlan)}</td></tr></tfoot></table></div>
      </article>`,
      other: `<article class="panel month-table-panel month-tile" data-month-tile="other">
        ${tileHeader("other", "Weitere Ausgaben", "Neueste Ausgaben zuerst, weitere per Scrollen.", '<div class="expense-actions"><button class="button" data-action="scan-receipt">📷 Quittung</button><button class="button button-soft" data-action="add-manual-expense">+ Ausgabe</button><button class="button button-soft n26-expense-import" data-action="import-n26-expenses">↻ Durch N26 ersetzen</button></div>')}
        ${monthBulkToolbar("month-other", "expense")}
        <div class="table-scroll month-table-scroll" tabindex="0" aria-label="Weitere Ausgaben, vertikal scrollbar"><table class="data-table month-table"><thead><tr><th class="select-cell">${bulkHeader("month-other", model.other.length)}</th><th>Datum</th><th>Beschreibung</th><th>Kategorie</th><th>Plan</th><th>Ist</th><th>Status</th></tr></thead><tbody>${otherRows(model)}</tbody><tfoot><tr class="total-row"><td colspan="4">Gesamt</td><td class="number-cell" data-label="Plan">${money(summary.otherPlan)}</td><td class="number-cell" data-label="Ist">${money(summary.otherActual)}</td><td aria-label="Status"></td></tr></tfoot></table></div>
      </article>`,
      categories: `<article class="panel month-tile" data-month-tile="categories">
        ${tileHeader("categories", "Kosten nach Kategorie", "Geplante Fixkosten und weitere Ausgaben dieses Monats.")}
        <div class="panel-body"><div class="category-bar-list">${categoryBars([...model.fixed, ...model.other.filter((item) => !item.excludeFromPlan)])}</div></div>
      </article>`,
      notes: `<article class="panel month-tile" data-month-tile="notes">
        ${tileHeader("notes", "Monatsnotizen", "Offene Punkte, Änderungen oder Erinnerungen.", "", false)}
        <div class="panel-body"><textarea class="notes-area" data-month-notes placeholder="Notizen für ${MONTHS[ui.month]} …">${escapeHtml(model.month.notes)}</textarea></div>
      </article>`,
    };
    const storedOrder = data.settings.monthTileOrder;
    const mobileIds = ["other", "income", "fixed", "notes", ...storedOrder.filter((id) => id !== "other")];
    const rightIds = storedOrder;
    const tileMarkup = mobileMonthQuery?.matches
      ? `<div class="month-mobile-layout">${mobileIds.map((id) => tiles[id]).join("")}</div>`
      : `<div class="month-primary">${tiles.income}${tiles.fixed}${tiles.notes}</div><div class="month-side-stack">${rightIds.map((id) => tiles[id]).join("")}</div>`;
    return `${pageHeader(
      `Monatsplan ${data.settings.planYear}`,
      `${MONTHS[ui.month]} ${data.settings.planYear}`,
      "Planwerte kommen aus den Stammdaten. Ist-Werte, Status und Monatsnotizen kannst du direkt hier pflegen.",
      actions,
    )}
    <section class="budget-summary-grid">
      ${budgetSummaryCard({
        tone: plannedClosingBalance >= 0 ? "is-positive" : "is-alert",
        eyebrow: "BUDGETPLAN",
        title: `Budgetplan ${MONTHS[ui.month]}`,
        copy: "Reine Planrechnung. Sie zeigt nicht, wie viel Geld aktuell auf N26 verfügbar ist.",
        rows: [
          ...(carryover === null ? [] : [{ label: carryoverLabel, value: money(carryover), note: carryoverNote }]),
          { label: "Einnahmen geplant", value: money(summary.incomePlan), note: `Regelmäßig ${money(summary.recurringIncomePlan)} · Einmalig ${money(summary.oneOffIncomePlan)}` },
          { label: "Ausgaben geplant", value: `− ${money(summary.expensePlan)}`, note: `Fix ${money(summary.fixedPlan)} · Kredite ${money(summary.loanPlan)} · Weitere ${money(summary.otherPlan)}` },
        ],
        totalLabel: carryover === null ? "Geplante Monatsveränderung" : "Geplanter Monatsendstand",
        totalValue: money(plannedClosingBalance),
        totalNote: "Nur der Plan: Ein positiver Wert bedeutet nicht, dass das N26-Konto bereits im Plus ist.",
      })}
      ${budgetSummaryCard({
        tone: forecastClosingBalance >= 0 ? "is-positive" : "is-alert",
        eyebrow: "PROGNOSE",
        title: `Prognose N26-Monatsende – ${MONTHS[ui.month]}`,
        copy: n26Balance === null ? "Schätzt den Monatsendstand aus Planwerten." : "Rechnet vom aktuellen N26-Stand nur noch die offenen Planposten bis Monatsende weiter.",
        rows: [
          ...(carryover === null ? [] : [{ label: carryoverLabel, value: money(carryover), note: carryoverNote }]),
          { label: "Einnahmen prognostiziert", value: money(forecast.income), note: `Plan ${money(summary.incomePlan)} · bereits erfasst ${money(summary.incomeActual)}` },
          { label: "Weitere Ausgaben geschätzt", value: `− ${money(forecast.estimatedOther)}`, note: forecast.timeAdjusted ? `Bereits gebucht plus zeitanteiliger Rest für ${forecast.remainingDays} verbleibende Tage; Fixkosten und Kredite ausgeschlossen` : forecast.comparisonMonthCount ? `Ø aus ${forecast.comparisonMonthCount} Vormonaten; Fixkosten und Kredite ausgeschlossen` : "Planwert; Fixkosten und Kredite werden getrennt gerechnet" },
          { label: "Gesamtausgaben prognostiziert", value: `− ${money(forecast.expenses)}`, note: `Fix ${money(summary.fixedPlan)} · Kredite ${money(summary.loanPlan)} · Weitere ${money(forecast.estimatedOther)}` },
          ...(remainingFixedExpenses > 0 ? [{ label: "Noch offene Fixkosten", value: `− ${money(remainingFixedExpenses)}`, note: "Bis Monatsende noch nicht als bezahlt erfasst." }] : []),
          ...(remainingLoanExpenses > 0 ? [{ label: "Noch offene Kreditraten", value: `− ${money(remainingLoanExpenses)}`, note: "Bis Monatsende noch nicht als bezahlt erfasst." }] : []),
          ...(remainingOtherExpenses > 0 ? [{ label: "Noch erwartete weitere Ausgaben", value: `− ${money(remainingOtherExpenses)}`, note: forecast.timeAdjusted ? `Zeitanteilige Restschätzung für ${forecast.remainingDays} verbleibende Tage; offene Planposten werden vollständig berücksichtigt.` : "Schätzung abzüglich bereits erfasster weiterer Ausgaben." }] : []),
          ...(hasOpenN26Transactions ? [{
            label: "N26-Abgleich offen",
            value: `${openN26Transactions.length} ${openN26Transactions.length === 1 ? "Buchung" : "Buchungen"}`,
            note: "Diese Buchungen kannst du hier direkt kategorisieren und übernehmen.",
            action: "show-unassigned-n26",
            actionLabel: "Buchungen anzeigen",
            actionTone: "alert",
          }] : [{
            label: "N26-Abgleich",
            value: "Erledigt",
            note: "Keine offenen N26-Buchungen in diesem Monat.",
            action: "show-unassigned-n26",
            actionLabel: "Buchungen anzeigen",
            actionTone: "success",
          }]),
        ],
        totalLabel: "Voraussichtlicher N26-Stand",
        totalValue: money(forecastClosingBalance),
        totalNote: n26Balance === null
          ? "Planrechnung mangels N26-Kontostand."
          : `Aktueller N26-Stand ${money(n26Balance)} + noch erwartete Einnahmen ${money(remainingForecastIncome)} − noch erwartete Ausgaben ${money(remainingForecastExpenses)}.`, 
      })}
      ${budgetSummaryCard({
        tone: n26Balance === null ? "" : n26Balance >= 0 ? "is-positive" : "is-alert",
        eyebrow: "BANKSTAND",
        title: n26PeriodAvailable ? `N26-Bankstand ${MONTHS[ui.month]}` : "Heutiger N26-Bankstand",
        copy: n26PeriodAvailable ? "Aus dem Anfangssaldo und allen gespeicherten N26-Buchungen dieses Monats rekonstruiert." : "Dieser Wert kommt direkt aus den verbundenen Konten.",
        rows: [
          { label: "Berücksichtigte Konten", value: String(n26Budget?.accountCount || 0), note: n26AccountLabel },
          ...n26Accounts.map((account) => ({ label: account.name || "N26-Konto", value: money(account.balance), note: "Kontostand" })),
          ...(n26PeriodAvailable ? [
            { label: "Bank-Startsaldo", value: money(bankOpeningBalance), note: `Rekonstruierter N26-Stand am 01.${pad(ui.month + 1)}.` },
            { label: "Bankbewegungen", value: money(Number(n26Budget.monthMovement || 0)), note: `${n26Budget.monthTransactionCount || 0} gespeicherte N26-Buchungen` },
          ] : []),
          { label: "Letzter Abgleich", value: n26Budget?.lastSyncAt ? bankingDate(n26Budget.lastSyncAt) : "Noch nicht verfügbar" },
        ],
        totalLabel: n26PeriodAvailable ? `N26-Stand ${MONTHS[ui.month]}` : "Aktueller Kontostand",
        totalValue: n26Balance === null ? "Nicht verfügbar" : money(n26Balance),
        totalNote: n26PeriodAvailable ? "Inklusive aller N26-Unterkonten" : "N26 inklusive Unterkonten",
      })}
    </section>
    ${(() => {
      const savedAnalysis = data.aiAnalyses?.[selectedPeriod.key];
      const analysis = ui.ollamaAnalysis?.period === selectedPeriod.key ? ui.ollamaAnalysis : savedAnalysis;
      if (!analysis || (ui.closedAiAnalysisPeriod === selectedPeriod.key && ui.ollamaAnalysis?.period !== selectedPeriod.key)) return "";
      const actions = analysis.loading ? "" : ui.ollamaAnalysisEditing
        ? '<div class="button-row"><button class="button" data-action="save-ollama-analysis">Änderungen speichern</button><button class="button button-soft" data-action="cancel-edit-ollama-analysis">Abbrechen</button></div>'
        : '<div class="button-row"><button class="button button-soft" data-action="edit-ollama-analysis">Fazit & Auffälligkeiten bearbeiten</button><button class="button button-soft" data-action="close-ollama-analysis">Schließen</button></div>';
      const content = analysis.loading
        ? '<p class="ai-analysis-loading">Analyse wird lokal erstellt …</p>'
        : ui.ollamaAnalysisEditing
          ? renderStructuredAiEditor(analysis)
          : `<div class="ai-analysis-result">${renderStructuredAiAnalysis(analysis)}</div>`;
      return `<section class="panel local-ai-analysis" aria-live="polite"><div class="panel-header"><div><h2 class="panel-title">KI-Analyse</h2><p class="panel-copy">Erstellt von ${escapeHtml(analysis.model || "KI")} aus geprüften Monatswerten. Bestätigte Zahlungen gelten als erledigt; nur Unklarheiten werden hervorgehoben.</p></div>${actions}</div><div class="panel-body">${content}</div></section>`;
    })()}
    ${unassignedN26Panel(ui.unassignedN26Transactions)}
    <section class="month-grid-layout">${tileMarkup}</section>`;
  }

  function masterSelect(collection, item, field, options) {
    const numeric = options.some((option) => typeof option.value === "number");
    return `<select class="field-select" data-master-collection="${collection}" data-master-id="${escapeHtml(item.id)}" data-field="${field}"${numeric ? ' data-type="number"' : ""}>${options.map((option) => `<option value="${escapeHtml(option.value)}"${option.value === item[field] ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}</select>`;
  }

  function incomeScheduleEditor(item) {
    const changes = (item.amountSchedule || []).map((change, index) => `<div class="income-rate-row">
      <label><span>Ab Budgetmonat</span><input class="cell-input is-plan" type="month" min="2020-01" max="2100-12" value="${escapeHtml(change.from)}" data-income-rate-id="${escapeHtml(item.id)}" data-income-rate-index="${index}" data-income-rate-field="from" /></label>
      <label><span>Betrag</span><input class="cell-input is-plan" type="number" step="0.01" inputmode="decimal" value="${escapeHtml(change.amount)}" data-income-rate-id="${escapeHtml(item.id)}" data-income-rate-index="${index}" data-income-rate-field="amount" data-type="number" /></label>
      <button class="icon-button" data-action="delete-income-rate" data-id="${escapeHtml(item.id)}" data-rate-index="${index}" title="Betragsänderung löschen" aria-label="Betragsänderung löschen">×</button>
    </div>`).join("");
    return `<tr class="income-schedule-table-row"><td></td><td colspan="9"><div class="income-schedule-editor">
      <div><strong>Betragsentwicklung</strong><span>Der Grundbetrag gilt bis zur ersten Änderung. Änderungen beziehen sich auf den Budgetmonat.</span></div>
      <div class="income-rate-list">${changes || '<span class="muted-cell">Noch keine spätere Betragsänderung.</span>'}</div>
      <button class="button button-soft" data-action="add-income-rate" data-id="${escapeHtml(item.id)}">+ Betrag ab Monat</button>
    </div></td></tr>`;
  }

  function renderMaster() {
    const missingFixedDueCount = data.fixedCosts.filter((item) => item.frequency !== "monthly" && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(String(item.firstDue || ""))).length;
    const recurringRows = data.recurringIncome.map((item) => `<tr><td class="select-cell">${bulkCheckbox("master-recurringIncome", item.id, item.name)}</td><td>${masterInput("recurringIncome", item, "type")}</td><td>${masterInput("recurringIncome", item, "name", "text", "wide-input")}</td><td>${masterInput("recurringIncome", item, "account")}</td><td>${masterSelect("recurringIncome", item, "frequency", [{ value: "monthly", label: "Monatlich" }, { value: "quarterly", label: "Quartalsweise" }])}</td><td>${masterSelect("recurringIncome", item, "availabilityOffset", [{ value: 1, label: "Folgemonat" }, { value: 0, label: "Derselbe Monat" }])}</td><td>${masterInput("recurringIncome", item, "amount", "number")}</td><td>${masterInput("recurringIncome", item, "bankMatch", "text", "wide-input")}</td><td>${masterInput("recurringIncome", item, "note", "text", "wide-input")}</td><td>${deleteButton("recurringIncome", item.id)}</td></tr>${incomeScheduleEditor(item)}`).join("");
    const fixedFrequencyOptions = [
      { value: "monthly", label: "Monatlich" },
      { value: "quarterly", label: "Quartalsweise" },
      { value: "semiannual", label: "Halbjährlich" },
      { value: "yearly", label: "Jährlich" },
    ];
    const fixedRowsHtml = data.fixedCosts.map((item) => `<tr><td class="select-cell">${bulkCheckbox("master-fixedCosts", item.id, item.name)}</td><td>${categorySelect(item.category, `data-master-collection="fixedCosts" data-master-id="${escapeHtml(item.id)}" data-field="category"`)}</td><td>${masterInput("fixedCosts", item, "name", "text", "wide-input")}</td><td>${masterInput("fixedCosts", item, "account")}</td><td>${masterSelect("fixedCosts", item, "frequency", fixedFrequencyOptions)}</td><td>${masterInput("fixedCosts", item, "firstDue", "month")}</td><td>${masterInput("fixedCosts", item, "amount", "number")}</td><td>${masterInput("fixedCosts", item, "bankMatch", "text", "wide-input")}</td><td>${masterInput("fixedCosts", item, "note", "text", "wide-input")}</td><td>${deleteButton("fixedCosts", item.id)}</td></tr>`).join("");
    const loanRowsHtml = data.loans.map((item) => `<tr><td class="select-cell">${bulkCheckbox("master-loans", item.id, item.name)}</td><td>${masterInput("loans", item, "name", "text", "wide-input")}</td><td>${masterInput("loans", item, "account")}</td><td>${masterInput("loans", item, "due")}</td><td>${masterInput("loans", item, "amount", "number")}</td><td>${masterInput("loans", item, "balance", "number")}</td><td>${masterInput("loans", item, "mandateReference", "text", "wide-input")}</td><td>${masterInput("loans", item, "bankMatch", "text", "wide-input")}</td><td>${masterInput("loans", item, "note", "text", "wide-input")}</td><td>${deleteButton("loans", item.id)}</td></tr>`).join("");
    const accountRows = data.accounts.map((item) => `<tr><td class="select-cell">${bulkCheckbox("master-accounts", item.id, item.name)}</td><td>${masterInput("accounts", item, "name")}</td><td>${escapeHtml(item.bankingProvider || "Manuell")}</td><td><span class="muted-cell">${escapeHtml(item.bankingDisplayName || "–")}</span></td><td>${masterInput("accounts", item, "iban", "text", "wide-input")}</td><td><span class="muted-cell">${escapeHtml(item.bankingType || "–")}</span></td><td class="number-cell">${item.bankingBalance === null || item.bankingBalance === undefined ? "–" : money(item.bankingBalance)}</td><td>${masterInput("accounts", item, "usage", "text", "wide-input")}</td><td>${deleteButton("accounts", item.id)}</td></tr>`).join("");
    const categoryRows = data.categories.map((category, index) => `<tr><td><input class="cell-input is-plan wide-input" value="${escapeHtml(category)}" data-category-index="${index}" aria-label="Kategorie ${escapeHtml(category)}" /></td><td><button class="icon-button" data-action="delete-category" data-category-index="${index}" title="Kategorie löschen" aria-label="Kategorie ${escapeHtml(category)} löschen">×</button></td></tr>`).join("");

    const sectionOpen = (id) => ui.masterSectionState[id] !== false ? " open" : "";
    const section = (title, collection, headers, rows, addLabel, itemCount) => `<details class="master-section" data-master-section="${collection}"${sectionOpen(collection)}><summary>${title}<span>${rows ? "" : "Leer"}</span></summary><div class="master-section-body">${masterBulkToolbar(collection)}<div class="table-scroll"><table class="data-table master-table"><thead><tr><th class="select-cell">${bulkHeader(`master-${collection}`, itemCount)}</th>${headers.map((header) => `<th>${header}</th>`).join("")}<th></th></tr></thead><tbody>${rows}</tbody></table></div><div class="button-row" style="margin-top:14px"><button class="button button-soft" data-action="add-master" data-collection="${collection}">+ ${addLabel}</button></div></div></details>`;

    return `${pageHeader(
      "Zentrale Planung",
      "Stammdaten bearbeiten",
      "Regelmäßige Grundlagen wirken sofort auf alle Monate. Einmalige Ein- und Ausgaben pflegst du direkt im jeweiligen Monat.",
      '<button class="button" data-action="reset-data">Startdaten wiederherstellen</button><button class="button button-primary" data-view="overview">Zur Übersicht</button>',
    )}
    <div class="master-stack">
      <section class="panel"><div class="panel-header"><div><h2 class="panel-title">Grundeinstellungen</h2><p class="panel-copy">Planjahr und Konten für diesen Haushalt.</p></div></div><div class="panel-body"><div class="field-grid">
        <label class="field-label">Planjahr<input class="field-input" type="number" min="2020" max="2100" value="${data.settings.planYear}" data-plan-year /></label>
        <label class="field-label">Server-Adresse<input class="field-input" value="${escapeHtml(data.settings.serverAddress)}" data-setting="serverAddress" /></label>
        <label class="field-label">Dashboard-Port<input class="field-input" type="number" value="${data.settings.serverPort}" data-setting="serverPort" data-type="number" /></label>
        <label class="field-label">Startmonat Übertrag<input class="field-input" type="month" min="2020-01" max="2100-12" value="${escapeHtml(data.settings.carryoverBaseline.period)}" data-carryover-field="period" /></label>
        <label class="field-label">Startübertrag<input class="field-input" type="number" step="0.01" inputmode="decimal" value="${escapeHtml(data.settings.carryoverBaseline.amount)}" data-carryover-field="amount" data-type="number" /></label>
      </div><div class="notice" style="margin-top:14px">Tipp: Aktiviere die Auswahlkästchen in einer Tabelle, um mehrere Zeilen gemeinsam zu bearbeiten.</div></div></section>
      <details class="master-section" data-master-section="categories"${sectionOpen("categories")}><summary>Kategorien<span>${data.categories.length}</span></summary><div class="master-section-body"><p class="panel-copy" style="margin:0 0 14px">Diese Kategorien stehen in den Monatsausgaben als Dropdown zur Verfügung.</p><div class="table-scroll"><table class="data-table master-table category-master-table"><thead><tr><th>Kategorie</th><th></th></tr></thead><tbody>${categoryRows}</tbody></table></div><div class="button-row" style="margin-top:14px"><button class="button button-soft" data-action="add-category">+ Kategorie</button></div></div></details>
      ${section("Konten", "accounts", ["Konto", "Anbieter", "Bankbezeichnung", "IBAN", "Kontotyp", "Saldo", "Verwendung"], accountRows, "Konto", data.accounts.length)}
      ${section("Regelmäßige Einnahmen", "recurringIncome", ["Typ", "Beschreibung", "Konto", "Rhythmus", "Verfügbar", "Grundbetrag", "N26-Buchungstext", "Hinweis"], recurringRows, "Einnahme", data.recurringIncome.length)}
      ${missingFixedDueCount ? `<div class="notice is-warning"><strong>${missingFixedDueCount} nicht-monatliche Fixkosten ohne erste Abbuchung.</strong> Bitte den tatsächlichen Fälligkeitsmonat ergänzen; bis dahin werden diese Posten in keiner Monatsausgabe berücksichtigt.</div>` : ""}
      ${section("Laufende Fixkosten", "fixedCosts", ["Kategorie", "Posten", "Konto", "Intervall", "Erste Abbuchung", "Betrag je Abbuchung", "N26-Buchungstext", "Hinweis"], fixedRowsHtml, "Fixkostenposten", data.fixedCosts.length)}
      ${section("Monatliche Kreditraten", "loans", ["Kredit", "Konto", "Abbuchung", "Planrate", "Gesamtbetrag", "SEPA-Mandatsreferenz", "N26-Buchungstext", "Hinweis"], loanRowsHtml, "Kreditrate", data.loans.length)}
    </div>`;
  }

  function deleteDialogMarkup() {
    if (!ui.pendingDelete) return "";
    const bulk = ui.pendingDelete.kind === "master-bulk";
    return `<div class="confirm-backdrop">
      <section class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-dialog-title" aria-describedby="delete-dialog-copy">
        <div class="confirm-icon" aria-hidden="true">×</div>
        <div>
          <p class="eyebrow">${bulk ? "Mehrfachauswahl löschen" : "Eintrag löschen"}</p>
          <h2 class="confirm-title" id="delete-dialog-title">Wirklich löschen?</h2>
          <p class="confirm-copy" id="delete-dialog-copy">${bulk
            ? `Möchtest du <strong>${ui.pendingDelete.ids.length} ausgewählte Einträge</strong> wirklich löschen? Diese Änderung kann nur über ein Backup rückgängig gemacht werden.`
            : `Möchtest du <strong>${escapeHtml(ui.pendingDelete.label)}</strong> wirklich löschen? Der Eintrag und seine Ist-Werte werden dauerhaft entfernt.`}</p>
        </div>
        <div class="confirm-actions">
          <button class="button" data-action="cancel-manual-delete">Abbrechen</button>
          <button class="button button-danger" data-action="confirm-manual-delete">${bulk ? "Einträge löschen" : "Eintrag löschen"}</button>
        </div>
      </section>
    </div>`;
  }

  function receiptDialogMarkup() {
    if (!ui.receiptDraft) return "";
    return `<div class="confirm-backdrop">
      <section class="confirm-dialog receipt-dialog" role="dialog" aria-modal="true" aria-labelledby="receipt-dialog-title">
        <div class="receipt-icon" aria-hidden="true">📷</div>
        <div>
          <p class="eyebrow">Quittung erkannt</p>
          <h2 class="confirm-title" id="receipt-dialog-title">Händler, Datum und Betrag prüfen</h2>
          <p class="confirm-copy">${escapeHtml(ui.receiptDraft.warning || "Das Foto wird nicht gespeichert. Übernommen werden nur Händler, Datum und Betrag.")}</p>
        </div>
        <div class="receipt-fields">
          <label class="field-label receipt-merchant">Händler<input class="field-input" type="text" maxlength="80" value="${escapeHtml(ui.receiptDraft.merchant || "")}" placeholder="z. B. Kaufland" data-receipt-field="merchant" /></label>
          <label class="field-label">Datum<input class="field-input" type="date" value="${escapeHtml(ui.receiptDraft.date || "")}" data-receipt-field="date" /></label>
          <label class="field-label">Betrag<input class="field-input" type="number" min="0.01" step="0.01" inputmode="decimal" value="${escapeHtml(ui.receiptDraft.amount ?? "")}" data-receipt-field="amount" /></label>
        </div>
        <div class="confirm-actions">
          <button class="button" data-action="cancel-receipt">Abbrechen</button>
          <button class="button button-primary" data-action="confirm-receipt">Als Ausgabe übernehmen</button>
        </div>
      </section>
    </div>`;
  }

  async function loadInvoiceInbox(sync = false) {
    try {
      if (sync) {
        const syncResponse = await fetch("/api/gmail/sync", { method: "POST" });
        const syncResult = await syncResponse.json();
        if (!syncResponse.ok) throw new Error(syncResult.error || "Gmail-Abruf fehlgeschlagen.");
        showToast(`${syncResult.imported || 0} neue Rechnung(en) erkannt.`);
      }
      const response = await fetch("/api/invoices?status=pending", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Rechnungseingang konnte nicht geladen werden.");
      ui.invoiceInbox = result.invoices || [];
      ui.invoiceGmail = result.gmail || null;
    } catch (error) {
      ui.invoiceInbox = [];
      showToast(error.message || "Rechnungseingang konnte nicht geladen werden.");
    }
  }

  async function loadBanking({ providers = false } = {}) {
    try {
      const response = await fetch("/api/banking/status", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Bankdaten konnten nicht geladen werden.");
      ui.banking = result;
      if (providers && result.configured) {
        ui.bankingProviderCountry ||= result.country || "DE";
        const providerResponse = await fetch(`/api/banking/providers?country=${encodeURIComponent(ui.bankingProviderCountry)}`, { cache: "no-store" });
        const providerResult = await providerResponse.json();
        if (!providerResponse.ok) throw new Error(providerResult.error || "Bankenliste konnte nicht geladen werden.");
        ui.bankingProviders = providerResult.providers || [];
        if (!ui.bankingSelectedProvider && ui.bankingProviders.length) ui.bankingSelectedProvider = ui.bankingProviders[0].name;
      }
    } catch (error) {
      ui.banking ||= { configured: false, accounts: [], transactions: [], sessions: [] };
      showToast(error.message || "Bankdaten konnten nicht geladen werden.");
    }
  }

  async function loadN26Budget() {
    try {
      const query = new URLSearchParams({
        year: String(data.settings.planYear),
        month: String(ui.month + 1),
      });
      const response = await fetch(`/api/banking/n26-budget?${query}`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "N26-Budget konnte nicht geladen werden.");
      ui.n26Budget = result;
    } catch {
      try {
        const fallbackResponse = await fetch("/api/banking/n26-budget", { cache: "no-store" });
        const fallback = await fallbackResponse.json();
        if (!fallbackResponse.ok) throw new Error("N26-Salden nicht verfügbar");
        ui.n26Budget = fallback;
      } catch {
        ui.n26Budget = { available: false, balance: null, accountCount: 0, lastSyncAt: null };
      }
    }
  }

  function bankingDate(value) {
    if (!value) return "–";
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? escapeHtml(value) : parsed.toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
  }

  function bankingTransactionPeriod(transaction) {
    const match = /^(20\d{2})-(0[1-9]|1[0-2])/.exec(String(transaction.booking_date || transaction.value_date || ""));
    return match ? { year: match[1], month: match[2] } : null;
  }

  function bankingPeriods(transactions) {
    const byYear = new Map();
    for (const transaction of transactions) {
      const period = bankingTransactionPeriod(transaction);
      if (!period) continue;
      if (!byYear.has(period.year)) byYear.set(period.year, new Set());
      byYear.get(period.year).add(period.month);
    }
    const years = [...byYear.keys()].sort((left, right) => Number(right) - Number(left));
    const currentYear = String(today.getFullYear());
    if (!years.includes(ui.bankingTransactionYear)) {
      ui.bankingTransactionYear = years.includes(currentYear) ? currentYear : years[0] || "";
    }
    const months = [...(byYear.get(ui.bankingTransactionYear) || [])].sort((left, right) => Number(right) - Number(left));
    const currentMonth = pad(today.getMonth() + 1);
    if (!months.includes(ui.bankingTransactionMonth)) {
      ui.bankingTransactionMonth = ui.bankingTransactionYear === currentYear && months.includes(currentMonth)
        ? currentMonth
        : months[0] || "";
    }
    return { years, months };
  }

  function renderBanking() {
    const banking = ui.banking;
    if (!banking) return `${pageHeader("Open Banking", "Bankkonten", "Enable-Banking-Status wird geladen …")}<section class="panel"><div class="empty-state"><strong>Verbindung wird geprüft …</strong></div></section>`;
    const accounts = banking.accounts || [];
    const sessions = banking.sessions || [];
    const transactions = banking.transactions || [];
    const periods = bankingPeriods(transactions);
    const filteredTransactions = transactions.filter((transaction) => {
      const period = bankingTransactionPeriod(transaction);
      return period?.year === ui.bankingTransactionYear && period?.month === ui.bankingTransactionMonth;
    });
    const configured = banking.configured;
    const providerCountry = ui.bankingProviderCountry || banking.country || "DE";
    const providerCountryOptions = [
      ["DE", "Deutschland (inkl. PayPal)"],
      ["LU", "Luxemburg / PayPal"],
    ].map(([value, label]) => `<option value="${value}"${providerCountry === value ? " selected" : ""}>${label}</option>`).join("");
    const providerOptions = (ui.bankingProviders || []).map((provider) => `<option value="${escapeHtml(provider.name)}"${provider.name === ui.bankingSelectedProvider ? " selected" : ""}>${escapeHtml(provider.name)}${provider.beta ? " (Beta)" : ""}</option>`).join("");
    const sessionCards = sessions.map((session) => `<div class="bank-session-card">
      <div><strong>${escapeHtml(session.provider_name)}</strong><span>${session.status === "AUTHORIZED" ? "Verbunden" : escapeHtml(session.status)} · gültig bis ${bankingDate(session.valid_until)}</span>${session.next_sync_at ? `<small>Nächster API-Abruf frühestens: ${bankingDate(session.next_sync_at)}</small>` : ""}${session.last_error ? `<small class="bank-error">${escapeHtml(session.last_error)}</small>` : ""}</div>
      <button class="button" data-action="remove-bank-session" data-session-id="${escapeHtml(session.session_id)}">Trennen</button>
    </div>`).join("") || '<div class="empty-state compact"><strong>Noch keine Bank verbunden.</strong><span>Wähle unten einen Anbieter aus.</span></div>';
    const accountCards = accounts.map((account) => `<article class="bank-account-card" data-bank-account-card="${escapeHtml(account.account_uid)}">
      <span class="bank-provider">${escapeHtml(account.provider_name)}</span>
      <label class="bank-account-name"><span>Eigener Kontoname</span><div><input class="cell-input" maxlength="120" value="${escapeHtml(account.custom_name || account.display_name || "")}" placeholder="${escapeHtml(account.display_name || "Bankkonto")}" data-bank-account-name /><button class="button" data-action="save-bank-account-name" data-account-uid="${escapeHtml(account.account_uid)}">Speichern</button></div></label>
      ${account.custom_name && account.custom_name !== account.display_name ? `<small>Bankbezeichnung: ${escapeHtml(account.display_name || "Bankkonto")}</small>` : ""}
      <strong class="bank-balance">${account.balance === null ? "–" : money(account.balance)}</strong>
      <span>${escapeHtml(account.iban_masked || account.cash_account_type || "Kontoinformation")}</span>
      <small>Stand: ${bankingDate(account.last_sync_at)}</small>
    </article>`).join("") || '<div class="empty-state compact"><strong>Noch keine Konten geladen.</strong></div>';
    const transactionRows = filteredTransactions.map((transaction) => `<tr>
      <td data-label="Datum">${escapeHtml(transaction.booking_date || transaction.value_date || "–")}</td>
      <td data-label="Konto"><strong>${escapeHtml(transaction.account_name || transaction.provider_name)}</strong><span class="table-subline">${escapeHtml(transaction.provider_name)}</span></td>
      <td data-label="Gegenpartei">${escapeHtml(transaction.counterparty || "–")}</td>
      <td data-label="Verwendungszweck">${escapeHtml(transaction.remittance || "–")}</td>
      <td class="number-cell ${Number(transaction.amount) >= 0 ? "positive-value" : ""}" data-label="Betrag">${money(transaction.amount)}</td>
    </tr>`).join("") || '<tr class="empty-row"><td colspan="5"><div class="empty-state compact"><strong>Noch keine Umsätze vorhanden.</strong></div></td></tr>';
    return `${pageHeader(
      "Kostenloses Open Banking",
      "Bankkonten",
      "Kontostände und Umsätze werden ausschließlich lesend über Enable Banking abgerufen.",
      `<div class="button-row"><button class="button" data-action="test-banking"${configured ? "" : " disabled"}>Verbindung testen</button><button class="button button-primary" data-action="sync-banking"${sessions.length ? "" : " disabled"}>Jetzt aktualisieren</button></div>`,
    )}
    <section class="panel"><div class="panel-body"><div class="gmail-status ${configured ? "is-ready" : "is-off"}"><span class="state-dot ${configured ? "" : "is-local"}"></span><div>
      <strong>${configured ? "Enable Banking ist eingerichtet" : "Enable Banking ist noch nicht eingerichtet"}</strong>
      <span>${configured ? `Privater AIS-Zugang · automatischer Abruf alle ${escapeHtml(banking.syncMinutes)} Minuten` : "Folge der beiliegenden Anleitung und ergänze anschließend die .env-Datei."}</span>
    </div></div>${banking.lastError ? `<div class="notice is-warning">${escapeHtml(banking.lastError)}</div>` : ""}${ui.bankingTestResult ? `<div class="notice ${ui.bankingTestResult.ok ? "is-success" : "is-warning"}">${ui.bankingTestResult.ok ? `✓ API-Verbindung funktioniert (${ui.bankingTestResult.durationMs} ms).` : escapeHtml(ui.bankingTestResult.error)}</div>` : ""}</div></section>
    <div class="banking-page-stack">
    <section class="banking-layout">
      <article class="panel"><div class="panel-header"><div><h2 class="panel-title">Verbundene Banken</h2><p class="panel-copy">Einwilligungen können hier lokal getrennt und zusätzlich bei der Bank widerrufen werden.</p></div></div><div class="panel-body bank-session-list">${sessionCards}</div></article>
      <article class="panel"><div class="panel-header"><div><h2 class="panel-title">Bank hinzufügen</h2><p class="panel-copy">Die Anmeldung findet direkt bei deiner Bank statt. PIN und TAN werden nicht im Dashboard gespeichert.</p></div></div><div class="panel-body">
        ${configured ? `<div class="bank-connect-row"><select class="cell-select" data-banking-country aria-label="Land oder Region">${providerCountryOptions}</select><select class="cell-select" data-banking-provider>${providerOptions || '<option value="">Anbieterliste laden …</option>'}</select><button class="button button-primary" data-action="connect-bank"${providerOptions ? "" : " disabled"}>Konto verbinden</button></div><p class="field-help">Für PayPal Deutschland oder Luxemburg wählen. Easybank Deutschland ist derzeit nicht über Enable Banking verfügbar.</p>` : '<div class="notice is-warning">Anwendungs-ID, private Schlüsseldatei und Rückleitungs-URL fehlen noch.</div>'}
      </div></article>
    </section>
    <section><div class="panel-header standalone-heading"><div><h2 class="panel-title">Konten</h2><p class="panel-copy">Aktuelle Salden der verbundenen Konten.</p></div></div><div class="bank-account-grid">${accountCards}</div></section>
    <section class="panel"><div class="panel-header transaction-panel-header"><div><h2 class="panel-title">Neueste Umsätze</h2><p class="panel-copy">${filteredTransactions.length} von ${transactions.length} gespeicherten Buchungen im ausgewählten Zeitraum.</p></div><div class="transaction-period-filter">
      <label><span>Jahr</span><select class="field-select" data-banking-transaction-year${periods.years.length ? "" : " disabled"}>${periods.years.map((year) => `<option value="${year}"${year === ui.bankingTransactionYear ? " selected" : ""}>${year}</option>`).join("") || '<option value="">–</option>'}</select></label>
      <label><span>Monat</span><select class="field-select" data-banking-transaction-month${periods.months.length ? "" : " disabled"}>${periods.months.map((month) => `<option value="${month}"${month === ui.bankingTransactionMonth ? " selected" : ""}>${MONTHS[Number(month) - 1]}</option>`).join("") || '<option value="">–</option>'}</select></label>
    </div></div><div class="table-scroll"><table class="data-table"><thead><tr><th>Datum</th><th>Konto</th><th>Gegenpartei</th><th>Verwendungszweck</th><th>Betrag</th></tr></thead><tbody>${transactionRows}</tbody></table></div></section>
    </div>`;
  }

  function invoiceDateValue(value) {
    return value ? String(value).slice(0, 10) : "";
  }

  function renderInvoices() {
    const gmail = ui.invoiceGmail;
    const configured = gmail?.enabled && gmail?.configured;
    const rows = (ui.invoiceInbox || []).map((invoice) => `<tr data-invoice-row="${invoice.id}">
      <td data-label="Rechnungssteller"><input class="cell-input is-plan wide-input" value="${escapeHtml(invoice.merchant || "")}" data-invoice-field="merchant" /></td>
      <td data-label="Rechnungsdatum"><input class="cell-input is-plan" type="date" value="${escapeHtml(invoiceDateValue(invoice.invoice_date))}" data-invoice-field="invoiceDate" /></td>
      <td data-label="Fällig"><input class="cell-input" type="date" value="${escapeHtml(invoiceDateValue(invoice.due_date))}" data-invoice-field="dueDate" /></td>
      <td data-label="Betrag"><input class="cell-input is-plan" type="number" min="0.01" step="0.01" inputmode="decimal" value="${escapeHtml(invoice.amount ?? "")}" data-invoice-field="amount" /></td>
      <td data-label="Kategorie"><select class="cell-select is-plan" data-invoice-field="category">${data.categories.map((category) => `<option value="${escapeHtml(category)}"${category === invoice.category ? " selected" : ""}>${escapeHtml(category)}</option>`).join("")}</select></td>
      <td data-label="Rechnungsnummer"><input class="cell-input" value="${escapeHtml(invoice.invoice_number || "")}" data-invoice-field="invoiceNumber" /></td>
      <td class="invoice-source" data-label="Quelle"><strong>${escapeHtml(invoice.subject || invoice.filename || "Gmail")}</strong><span>${escapeHtml(invoice.sender || "")}</span></td>
      <td data-label="Aktionen"><div class="invoice-actions"><button class="button button-primary" data-action="import-invoice" data-invoice-id="${invoice.id}">Übernehmen</button><button class="button" data-action="reject-invoice" data-invoice-id="${invoice.id}">Ablehnen</button></div></td>
    </tr>`).join("");
    const content = ui.invoiceInbox === null
      ? '<div class="empty-state"><strong>Rechnungen werden geladen …</strong></div>'
      : rows
        ? `<div class="table-scroll"><table class="data-table invoice-table"><thead><tr><th>Rechnungssteller</th><th>Rechnungsdatum</th><th>Fällig</th><th>Betrag</th><th>Kategorie</th><th>Rechnungsnummer</th><th>Quelle</th><th>Aktionen</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : '<div class="empty-state"><strong>Keine offenen Rechnungen.</strong><span>Neue Anhänge mit dem Gmail-Label erscheinen nach dem nächsten Abruf hier.</span></div>';
    return `${pageHeader(
      "Automatischer Import",
      "Rechnungs-Posteingang",
      "Prüfe die erkannten Werte, bevor eine Rechnung als offene Ausgabe übernommen wird.",
      `<div class="button-row"><button class="button" data-action="test-gmail"${configured ? "" : " disabled"}>Verbindung testen</button><button class="button button-primary" data-action="sync-gmail"${configured ? "" : " disabled"}>Gmail jetzt abrufen</button></div>`,
    )}
    <section class="panel gmail-status-panel"><div class="panel-body"><div class="gmail-status ${configured ? "is-ready" : "is-off"}">
      <span class="state-dot ${configured ? "" : "is-local"}"></span>
      <div><strong>${configured ? `Gmail verbunden: ${escapeHtml(gmail.account)}` : "Gmail-Import noch nicht konfiguriert"}</strong>
      <span>${configured ? `Label „${escapeHtml(gmail.sourceLabel)}“, Abruf alle ${gmail.pollMinutes} Minuten` : "Trage die Gmail-Werte in der .env-Datei ein und starte den Container neu."}</span></div>
    </div>${ui.gmailTestResult ? `<div class="notice ${ui.gmailTestResult.ok ? "is-success" : "is-warning"}">${ui.gmailTestResult.ok
      ? `✓ Verbindung erfolgreich. Label „${escapeHtml(ui.gmailTestResult.label)}“ erreichbar, ${ui.gmailTestResult.messages} Nachricht(en), Testdauer ${ui.gmailTestResult.durationMs} ms.`
      : escapeHtml(ui.gmailTestResult.error || "Gmail-Verbindung fehlgeschlagen.")}</div>` : ""}${gmail?.lastError ? `<div class="notice is-warning">Letzter Gmail-Fehler: ${escapeHtml(gmail.lastError)}</div>` : ""}</div></section>
    <section class="panel invoice-inbox-panel"><div class="panel-header"><div><h2 class="panel-title">Offene Rechnungen</h2><p class="panel-copy">Anhänge werden nach der Erkennung verworfen; gespeichert werden nur diese Buchungsdaten.</p></div><span class="invoice-count">${ui.invoiceInbox?.length || 0}</span></div>${content}</section>`;
  }

  function invoicePayload(row) {
    const payload = {};
    row?.querySelectorAll("[data-invoice-field]").forEach((field) => {
      payload[field.dataset.invoiceField] = field.dataset.invoiceField === "amount" ? num(field.value) : field.value;
    });
    return payload;
  }

  function renderPositionKey() {
    return ui.view === "month" ? `month:${monthKey(ui.month)}` : `${ui.view}:${data.settings.planYear}`;
  }

  function captureRenderPosition(nextKey) {
    if (root.dataset.renderPositionKey !== nextKey) return null;
    return {
      windowX: window.scrollX,
      windowY: window.scrollY,
      scrollers: [...root.querySelectorAll(".table-scroll")].map((scroller) => ({
        left: scroller.scrollLeft,
        top: scroller.scrollTop,
      })),
    };
  }

  function restoreRenderPosition(position) {
    if (!position) return;
    requestAnimationFrame(() => {
      root.querySelectorAll(".table-scroll").forEach((scroller, index) => {
        const stored = position.scrollers[index];
        if (!stored) return;
        scroller.scrollLeft = stored.left;
        scroller.scrollTop = stored.top;
      });
      window.scrollTo(position.windowX, position.windowY);
    });
  }

  function activateCollapsiblePanels() {
    root.querySelectorAll(".panel").forEach((panel) => {
      const header = panel.querySelector(":scope > .panel-header");
      const title = header?.querySelector(".panel-title");
      if (!header || !title || panel.querySelector(":scope > .panel-collapse-button")) return;
      panel.classList.add("is-collapsible");
      const panelKey = `${ui.view}:${title.textContent.trim()}`;
      const collapsed = JSON.parse(localStorage.getItem("haushaltsplan-collapsed-panels") || "[]").includes(panelKey);
      if (collapsed) panel.classList.add("is-collapsed");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "panel-collapse-button";
      button.dataset.action = "toggle-panel";
      button.setAttribute("aria-label", `${title.textContent.trim()} einklappen`);
      button.dataset.panelKey = panelKey;
      button.setAttribute("aria-expanded", String(!collapsed));
      button.textContent = collapsed ? "⌄" : "⌃";
      header.append(button);
    });
  }

  async function loadAdminStatus() {
    const response = await fetch("/api/admin/status", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Administration konnte nicht geladen werden.");
    ui.admin = result;
  }

  function renderAdmin() {
    const status = ui.admin;
    if (!status?.runtimeConfig) return pageHeader("Systemverwaltung", "Administration", status?.error || "Administration wird geladen.", "");
    const row = (label, value) => `<div class="admin-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
    const testResult = (name) => ui.adminTests[name] ? `<p class="panel-copy" style="margin:12px 0 0">${escapeHtml(ui.adminTests[name])}</p>` : "";
    const automationEntries = Array.isArray(status.automation?.entries) ? status.automation.entries : [];
    const automationRuntime = status.automation?.runtime || {};
    const automationStatus = automationRuntime.running ? "Läuft gerade"
      : automationRuntime.lastError ? `Fehler: ${automationRuntime.lastError}`
        : automationRuntime.lastRunAt ? `Letzter Lauf: ${bankingDate(automationRuntime.lastRunAt)}` : "Noch nicht ausgeführt";
    const automationRows = automationEntries.length ? automationEntries.slice(0, 80).map((entry) => {
      const confidence = Number.isFinite(Number(entry.confidence)) ? ` · ${Math.round(Number(entry.confidence) * 100)} % sicher` : "";
      const amount = Number.isFinite(Number(entry.amount)) ? ` · ${money(entry.amount)}` : "";
      return `<div class="ai-change-row"><div><strong>${escapeHtml(entry.title || "Automatische Änderung")}</strong><span>${escapeHtml(entry.month || "Ohne Monat")}${escapeHtml(amount)}${escapeHtml(confidence)}</span></div><p>${escapeHtml(entry.detail || "")}</p><time>${escapeHtml(entry.recordedAt ? bankingDate(entry.recordedAt) : "–")}</time></div>`;
    }).join("") : '<p class="panel-copy">Noch keine automatischen Änderungen protokolliert.</p>';
    const settingInput = (entry) => {
      if (entry.type === "boolean") return `<label class="field-label checkbox-label"><input type="checkbox" data-admin-setting="${escapeHtml(entry.key)}"${String(entry.value) === "true" ? " checked" : ""} /> ${escapeHtml(entry.label)}</label>`;
      if (entry.type === "select") return `<label class="field-label">${escapeHtml(entry.label)}<select class="field-input" data-admin-setting="${escapeHtml(entry.key)}">${entry.options.map((option) => `<option value="${escapeHtml(option)}"${option === entry.value ? " selected" : ""}>${escapeHtml(option)}</option>`).join("")}</select></label>`;
      const inputType = entry.type === "number" ? "number" : entry.type === "date" ? "date" : entry.type === "url" ? "url" : "text";
      return `<label class="field-label">${escapeHtml(entry.label)}<input class="field-input" type="${inputType}" data-admin-setting="${escapeHtml(entry.key)}" value="${escapeHtml(entry.value)}" /></label>`;
    };
    const settingsByGroup = (status.settings || []).reduce((groups, entry) => {
      const group = entry.group || "Weitere";
      (groups[group] ||= []).push(entry);
      return groups;
    }, {});
    const settingsPanels = Object.entries(settingsByGroup).map(([group, entries]) => `<section class="admin-setting-group"><h3>${escapeHtml(group)}</h3><div class="field-grid">${entries.map(settingInput).join("")}</div></section>`).join("");
    const ai = status.runtimeConfig;
    return `${pageHeader("Systemverwaltung", "Administration", "Sensible Werte werden nur als Status angezeigt und nie im Browser übertragen.", "")}
      <section class="admin-grid">
        <article class="panel admin-wide"><div class="panel-header"><div><h2 class="panel-title">KI-Anbieter</h2><p class="panel-copy">ChatGPT und Ollama können gemeinsam betrieben werden. „Automatisch“ nutzt ChatGPT zuerst und fällt bei Bedarf auf Ollama zurück.</p></div></div><div class="panel-body"><div class="field-grid">
          <label class="field-label">Bevorzugter Anbieter<select class="field-input" data-admin-field="aiProvider"><option value="auto"${ai.provider === "auto" ? " selected" : ""}>Automatisch</option><option value="openai"${ai.provider === "openai" ? " selected" : ""}>ChatGPT</option><option value="ollama"${ai.provider === "ollama" ? " selected" : ""}>Ollama lokal</option></select></label>
          <label class="field-label">OpenAI-Modell<input class="field-input" data-admin-field="openaiModel" value="${escapeHtml(ai.openai.model)}" /></label>
          <label class="field-label checkbox-label"><input type="checkbox" data-admin-field="openaiEnabled"${ai.openai.enabled ? " checked" : ""} /> ChatGPT aktivieren</label>
          <label class="field-label">Ollama-Adresse<input class="field-input" data-admin-field="ollamaBaseUrl" value="${escapeHtml(ai.ollama.baseUrl)}" /></label>
          <label class="field-label">Ollama-Modell<input class="field-input" data-admin-field="ollamaModel" value="${escapeHtml(ai.ollama.model)}" /></label>
          <label class="field-label checkbox-label"><input type="checkbox" data-admin-field="ollamaEnabled"${ai.ollama.enabled ? " checked" : ""} /> Ollama aktivieren</label>
        </div><div class="button-row" style="margin-top:14px"><button class="button button-primary" data-action="save-admin-runtime">KI-Konfiguration speichern</button></div></div></article>
        <article class="panel admin-wide"><div class="panel-header"><div><h2 class="panel-title">KI-Automatik – Änderungen je Monat</h2><p class="panel-copy">${escapeHtml(automationStatus)} · Automatische Wiederholung alle ${escapeHtml(status.automationIntervalMinutes || 15)} Minuten.</p></div><button class="button button-soft" data-action="run-admin-automation">Jetzt prüfen</button></div><div class="panel-body ai-change-list">${automationRows}</div></article>
        <article class="panel"><div class="panel-header"><div><h2 class="panel-title">Zugangsdaten ändern</h2><p class="panel-copy">Neue Werte ersetzen die jeweilige Secret-Datei. Der bisherige Wert wird nie angezeigt.</p></div></div><div class="panel-body"><div class="field-grid">
          <label class="field-label">Neues Admin-Passwort<input class="field-input" type="password" autocomplete="new-password" data-admin-secret="dashboardPassword" placeholder="Leer lassen, um es nicht zu ändern" /></label>
          <label class="field-label">OpenAI-API-Schlüssel<input class="field-input" type="password" autocomplete="new-password" data-admin-secret="openaiApiKey" placeholder="sk-… · wird niemals angezeigt" /></label>
          <label class="field-label">PostgreSQL-Passwort<input class="field-input" type="password" autocomplete="new-password" data-admin-secret="pgPassword" placeholder="Nur bei Änderung eintragen" /></label>
          <label class="field-label">Gmail-App-Passwort<input class="field-input" type="password" autocomplete="new-password" data-admin-secret="gmailAppPassword" placeholder="Nur bei Änderung eintragen" /></label>
          <label class="field-label">Enable-Banking-Anwendungs-ID<input class="field-input" type="password" autocomplete="new-password" data-admin-secret="enableBankingApplicationId" placeholder="Nur bei Änderung eintragen" /></label>
        </div><div class="button-row" style="margin-top:14px"><button class="button button-primary" data-action="save-admin-secrets">Geänderte Zugangsdaten speichern</button></div><p class="panel-copy" style="margin-top:12px">OpenAI-Schlüssel und Admin-Passwort gelten sofort. Änderungen an Datenbank, Gmail oder Banking werden nach einem Neustart aktiv. GitHub-Tokens bleiben bewusst außerhalb des Containers.</p></div></article>
        <article class="panel"><div class="panel-header"><div><h2 class="panel-title">Secret-Status</h2><p class="panel-copy">Inhalt bleibt in Secret-Dateien und wird nicht angezeigt.</p></div></div><div class="panel-body admin-list">${status.secrets.map((entry) => row(entry.name, entry.configured ? "Gesetzt" : "Fehlt")).join("")}${row("GitHub-Token", status.github.note)}</div></article>
        <article class="panel"><div class="panel-header"><div><h2 class="panel-title">Verwaltungsbereiche</h2><p class="panel-copy">Diese Unterseiten gehören zur Administration.</p></div></div><div class="panel-body"><div class="button-row"><button class="button button-soft" data-action="open-admin-section" data-section="master">Stammdaten</button><button class="button button-soft" data-action="open-admin-section" data-section="invoices">Rechnungen</button><button class="button button-soft" data-action="open-admin-section" data-section="banking">Bankkonten</button></div></div></article>
        <article class="panel admin-wide"><div class="panel-header"><div><h2 class="panel-title">Alle Systemeinstellungen</h2><p class="panel-copy">Werte werden in config/settings.json gespeichert. System-, Datenbank-, Gmail- und Banking-Änderungen erfordern anschließend einen Container-Neustart.</p></div></div><div class="panel-body">${settingsPanels}<div class="button-row" style="margin-top:16px"><button class="button button-primary" data-action="save-admin-settings">Alle Einstellungen speichern</button></div></div></article>
        <article class="panel"><div class="panel-header"><div><h2 class="panel-title">Datenbank</h2><p class="panel-copy">Aktiver PostgreSQL-Speicher.</p></div></div><div class="panel-body admin-list">${row("Engine", status.database.engine)}${row("Datenbank", status.database.database)}${row("Benutzer", status.database.username)}${row("Letzte Speicherung", status.database.updatedAt ? bankingDate(status.database.updatedAt) : "–")}<div class="button-row" style="margin-top:14px"><button class="button button-soft" data-action="test-admin-service" data-service="database">PostgreSQL testen</button></div>${testResult("database")}</div></article>
        <article class="panel"><div class="panel-header"><div><h2 class="panel-title">Verbindungstests</h2><p class="panel-copy">Prüft die erreichbaren Dienste ohne Daten zu verändern.</p></div></div><div class="panel-body"><div class="button-row"><button class="button button-soft" data-action="test-admin-service" data-service="openai">ChatGPT testen</button><button class="button button-soft" data-action="test-admin-service" data-service="ollama">Ollama testen</button><button class="button button-soft" data-action="test-admin-service" data-service="gmail">Gmail testen</button><button class="button button-soft" data-action="test-admin-service" data-service="banking">Banking testen</button></div>${testResult("openai")}${testResult("ollama")}${testResult("gmail")}${testResult("banking")}</div></article>
      </section>`;
  }

  function renderShell() {
    const positionKey = renderPositionKey();
    const renderPosition = captureRenderPosition(positionKey);
    const page = ui.view === "admin" ? renderAdmin() : ui.view === "master" ? renderMaster() : ui.view === "invoices" ? renderInvoices() : ui.view === "banking" ? renderBanking() : ui.view === "month" ? renderMonth() : renderOverview();
    const viewLabel = ui.view === "admin" ? "Administration" : ui.view === "master" ? "Stammdaten" : ui.view === "invoices" ? "Rechnungs-Posteingang" : ui.view === "banking" ? "Bankkonten" : ui.view === "month" ? `${MONTHS[ui.month]} ${data.settings.planYear}` : `Jahresübersicht ${data.settings.planYear}`;
    root.innerHTML = `<div class="app-shell" data-theme="${ui.theme}">
      <aside class="sidebar">
        <div class="brand"><div class="brand-mark">H</div><div class="brand-copy"><strong>Haushaltsplan</strong><span>Finanzen im Griff</span></div></div>
        <div class="nav-label">Dashboard</div>
        <nav class="nav-stack" aria-label="Hauptnavigation">
          <button class="nav-button ${ui.view === "overview" ? "is-active" : ""}" data-view="overview"><span class="nav-icon">●</span>Übersicht</button>
          <button class="nav-button ${["admin", "master", "invoices", "banking"].includes(ui.view) ? "is-active" : ""}" data-view="admin"><span class="nav-icon">⚙</span>Administration</button>
        </nav>
        <div class="nav-label">Planjahr</div>
        <div class="year-switcher" aria-label="Planjahr auswählen">
          <button class="year-step" data-action="change-plan-year" data-year-delta="-1" aria-label="Vorheriges Jahr">−</button>
          <input class="year-input" type="number" min="2020" max="2100" value="${data.settings.planYear}" data-plan-year aria-label="Planjahr" />
          <button class="year-step" data-action="change-plan-year" data-year-delta="1" aria-label="Nächstes Jahr">+</button>
        </div>
        <div class="nav-label">Monate ${data.settings.planYear}</div>
        <nav class="month-grid" aria-label="Monate">${MONTHS.map((month, index) => {
          const isActive = ui.view === "month" && ui.month === index;
          const calendarToday = new Date();
          const isCurrent = Number(data.settings.planYear) === calendarToday.getFullYear() && index === calendarToday.getMonth();
          return `<button class="month-button${isActive ? " is-active" : ""}${isCurrent ? " is-current" : ""}" data-action="open-month" data-month="${index}"${isCurrent ? ' aria-current="date"' : ""}>${month.slice(0, 3)}</button>`;
        }).join("")}</nav>
        <div class="sidebar-footer"><div class="storage-state"><span class="state-dot ${storageMode === "local" ? "is-local" : ""}" data-save-dot></span><span data-save-label>${storageMode === "server" ? "PostgreSQL-Datenbank aktiv" : "Nur auf diesem Gerät gespeichert"}</span></div><div class="sidebar-address">Version ${escapeHtml(DASHBOARD_VERSION)}</div></div>
      </aside>
      <div class="app-main">
        <header class="topbar"><div class="breadcrumb">Haushaltsplan / <strong>${escapeHtml(viewLabel)}</strong></div><div class="topbar-actions"><button class="button" data-action="toggle-theme" aria-label="Darstellung wechseln">${ui.theme === "dark" ? "☀️ Hell" : "🌙 Dunkel"}</button><button class="button" data-action="print">Drucken</button><button class="button" data-action="import-backup">Import</button><button class="button" data-action="export-backup">Backup</button></div></header>
        <main class="content">${page}</main>
      </div>
    </div><input type="file" accept="application/json,.json" hidden data-backup-input /><input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif" hidden data-receipt-input />${deleteDialogMarkup()}${receiptDialogMarkup()}`;
    activateCollapsiblePanels();
    root.dataset.renderPositionKey = positionKey;
    root.querySelectorAll("[data-indeterminate='true']").forEach((input) => { input.indeterminate = true; });
    restoreRenderPosition(renderPosition);
    if (ui.pendingDelete) requestAnimationFrame(() => root.querySelector('[data-action="cancel-manual-delete"]')?.focus());
    if (ui.receiptDraft) requestAnimationFrame(() => root.querySelector("[data-receipt-field='date']")?.focus());
  }

  function defaultReceiptDate() {
    if (Number(data.settings.planYear) === today.getFullYear() && ui.month === today.getMonth()) {
      return `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    }
    return `${monthKey(ui.month)}-01`;
  }

  function scrollOtherExpensesToStart() {
    requestAnimationFrame(() => {
      const scroller = root.querySelector('[data-month-tile="other"] .month-table-scroll');
      scroller?.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  async function scanReceipt(file) {
    if (!file) return;
    showToast("Quittung wird lokal gelesen …");
    try {
      const response = await fetch("/api/receipt/scan", {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Quittung konnte nicht gelesen werden.");
      ui.receiptDraft = {
        merchant: result.merchant || "",
        date: result.date || defaultReceiptDate(),
        amount: result.amount ?? "",
        warning: result.warning || "",
      };
      renderShell();
    } catch (error) {
      showToast(error.message || "Quittung konnte nicht gelesen werden.");
    }
  }

  async function confirmReceipt() {
    const draft = ui.receiptDraft;
    const merchant = String(draft?.merchant || "").trim().slice(0, 80);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(draft?.date || "");
    const amount = num(draft?.amount);
    if (!match || amount === null || amount <= 0) {
      showToast("Bitte prüfe Datum und Betrag.");
      return;
    }
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    if (year < 2020 || year > 2100 || monthIndex < 0 || monthIndex > 11) {
      showToast("Das erkannte Datum liegt außerhalb des unterstützten Zeitraums.");
      return;
    }
    const targetMonth = ensureCandidateMonth(data, `${match[1]}-${match[2]}`);
    targetMonth.manualExpenses.push({
      id: makeId("receipt-expense"),
      date: draft.date,
      name: merchant ? `Einkauf bei ${merchant}` : "Einkauf (Quittung)",
      category: "Einkauf",
      amount,
      actual: amount,
      status: "Bezahlt",
      note: merchant ? `Händler: ${merchant}` : "",
    });
    if (!data.categories.includes("Einkauf")) data.categories.push("Einkauf");
    data.settings.planYear = year;
    ui.month = monthIndex;
    ui.view = "month";
    ui.receiptDraft = null;
    clearSelections("month-");
    renderShell();
    scrollOtherExpensesToStart();
    clearTimeout(saveTimer);
    await saveNow();
    showToast("Quittung wurde als bezahlte Ausgabe übernommen.");
  }

  function updateMaster(target) {
    const collection = target.dataset.masterCollection;
    const id = target.dataset.masterId;
    const field = target.dataset.field;
    const item = data[collection]?.find((entry) => entry.id === id);
    if (!item) return;
    item[field] = target.dataset.type === "number" ? num(target.value) : target.value;
  }

  function updateIncomeRate(target, sort = false) {
    const item = data.recurringIncome.find((entry) => entry.id === target.dataset.incomeRateId);
    const rate = item?.amountSchedule?.[Number(target.dataset.incomeRateIndex)];
    if (!rate) return false;
    rate[target.dataset.incomeRateField] = target.dataset.type === "number" ? num(target.value) : target.value;
    if (sort) item.amountSchedule.sort((left, right) => left.from.localeCompare(right.from));
    return true;
  }

  function isCompletedStatus(value) {
    return value === "Bezahlt" || value === "Erhalten";
  }

  function planAmountFor(section, id) {
    const model = monthModel(ui.month);
    const items = {
      income: model.income,
      fixed: model.fixed,
      loans: model.loans,
      oneOffExpenses: model.other,
    }[section] || [];
    return items.find((item) => item.id === id)?.plan ?? null;
  }

  function updateMonthActual(target) {
    const month = ensureMonth(ui.month);
    const section = target.dataset.monthSection;
    const id = target.dataset.monthId;
    month.actuals[section][id] ||= {};
    const record = month.actuals[section][id];
    record[target.dataset.field] = target.dataset.type === "number" ? num(target.value) : target.value;
    if (target.dataset.field === "status" && isCompletedStatus(target.value) && record.actual == null) {
      record.actual = planAmountFor(section, id);
    }
    if (section === "fixed" && target.dataset.field === "status") {
      if (target.value === "Bezahlt") record.paymentDate ||= defaultReceiptDate();
      else if (target.value === "Offen") record.paymentDate = "";
    }
  }

  function updateManual(target, moveBetweenMonths = false) {
    const month = ensureMonth(ui.month);
    const collection = target.dataset.manualKind;
    const item = month[collection]?.find((entry) => entry.id === target.dataset.manualId);
    if (!item) return;
    item[target.dataset.field] = target.dataset.type === "number"
      ? num(target.value)
      : target.dataset.type === "boolean" ? target.checked : target.value;
    if (target.dataset.field === "status" && isCompletedStatus(target.value) && item.actual == null) {
      item.actual = num(item.amount) ?? 0;
    }
    if (collection === "manualIncome" && target.dataset.field === "status") {
      if (target.value === "Erhalten") {
        item.paymentDate ||= defaultReceiptDate();
        item.date ||= item.paymentDate;
      } else {
        item.paymentDate = "";
      }
    }
    if (target.dataset.field === "date" && target.value) {
      const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(target.value);
      const targetIndex = match ? Number(match[2]) - 1 : -1;
      if (moveBetweenMonths && Number(match?.[1]) === Number(data.settings.planYear) && targetIndex >= 0 && targetIndex <= 11 && targetIndex !== ui.month) {
        const targetMonth = ensureCandidateMonth(data, `${match[1]}-${match[2]}`);
        month[collection] = month[collection].filter((entry) => entry.id !== item.id);
        targetMonth[collection].push(item);
        selection(collection === "manualIncome" ? "month-income" : "month-other").delete(item.id);
        return targetIndex;
      }
    }
    return null;
  }

  function monthItemsForScope(scope) {
    const model = monthModel(ui.month);
    return {
      "month-income": model.income,
      "month-fixed": model.fixed,
      "month-loans": model.loans,
      "month-other": model.other,
    }[scope] || [];
  }

  function applyMonthBulk(scope, field, value) {
    const month = ensureMonth(ui.month);
    const selected = selection(scope);
    const section = { "month-income": "income", "month-fixed": "fixed", "month-loans": "loans" }[scope];
    for (const item of monthItemsForScope(scope)) {
      if (!selected.has(item.id)) continue;
      if (item.kind === "manualIncome") {
        const stored = month.manualIncome.find((entry) => entry.id === item.id);
        if (stored) {
          stored[field] = value === "plan" ? item.plan : value;
          if (field === "status" && isCompletedStatus(value) && stored.actual == null) stored.actual = item.plan;
          if (field === "status" && value === "Erhalten") {
            stored.paymentDate ||= defaultReceiptDate();
            stored.date ||= stored.paymentDate;
          } else if (field === "status" && value === "Offen") {
            stored.paymentDate = "";
          }
        }
      } else if (item.kind === "manualExpense") {
        const stored = month.manualExpenses.find((entry) => entry.id === item.id);
        if (stored) {
          stored[field] = value === "plan" ? item.plan : value;
          if (field === "status" && isCompletedStatus(value) && stored.actual == null) stored.actual = item.plan;
        }
      } else if (section) {
        month.actuals[section][item.id] ||= {};
        month.actuals[section][item.id][field] = value === "plan" ? item.plan : value;
        if (field === "status" && isCompletedStatus(value) && month.actuals[section][item.id].actual == null) {
          month.actuals[section][item.id].actual = item.plan;
        }
        if (section === "fixed" && field === "status") {
          if (value === "Bezahlt") month.actuals[section][item.id].paymentDate ||= defaultReceiptDate();
          else if (value === "Offen") month.actuals[section][item.id].paymentDate = "";
        }
      }
    }
  }

  function applyMasterBulk(collection, field, value) {
    const selected = selection(`master-${collection}`);
    for (const item of data[collection] || []) {
      if (selected.has(item.id)) item[field] = value;
    }
  }

  function addMaster(collection) {
    const defaults = {
      accounts: { id: makeId("account"), name: "Neues Konto", iban: "", usage: "" },
      recurringIncome: { id: makeId("income"), type: "Regelmäßig", name: "Neue Einnahme", account: "Privatkonto", frequency: "monthly", availabilityOffset: 1, amount: 0, amountSchedule: [], bankMatch: "", note: "" },
      fixedCosts: { id: makeId("fixed"), category: "Sonstiges", name: "Neuer Posten", account: "Haushaltskonto", frequency: "monthly", firstDue: "", due: "", amount: 0, monthlyReserve: null, bankMatch: "", note: "" },
      loans: { id: makeId("loan"), name: "Neuer Kredit", account: "Kreditkonto", due: "", amount: 0, balance: 0, mandateReference: "", bankMatch: "", note: "" },
    };
    if (defaults[collection]) data[collection].push(defaults[collection]);
  }

  function categorizedItems() {
    return [
      ...data.fixedCosts,
      ...data.oneOffExpenses,
      ...Object.values(data.months).flatMap((month) => month.manualExpenses || []),
    ];
  }

  function renameCategory(index, nextValue) {
    const previous = data.categories[index];
    const next = String(nextValue || "").trim();
    if (!previous || !next || data.categories.some((category, categoryIndex) => categoryIndex !== index && category.toLocaleLowerCase("de") === next.toLocaleLowerCase("de"))) {
      showToast(!next ? "Eine Kategorie darf nicht leer sein." : "Diese Kategorie gibt es bereits.");
      renderShell();
      return false;
    }
    data.categories[index] = next;
    for (const item of categorizedItems()) if (item.category === previous) item.category = next;
    return true;
  }

  function addCategory() {
    const base = "Neue Kategorie";
    let name = base;
    let suffix = 2;
    while (data.categories.includes(name)) name = `${base} ${suffix++}`;
    data.categories.push(name);
  }

  function exportBackup() {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `haushaltsplan-${data.settings.planYear}-backup.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("Backup wurde heruntergeladen.");
  }

  async function importBackup(file) {
    try {
      const imported = JSON.parse(await file.text());
      if (!imported || typeof imported !== "object" || !imported.settings) throw new Error("Ungültige Sicherung");
      data = ensureDataShape(imported);
      const migrated = takeLegacyMigrationCount();
      clearSelections();
      queueSave();
      renderShell();
      showToast(migrated ? `Backup geladen und ${migrated} Einmalposten in Monate übernommen.` : "Backup wurde geladen.");
    } catch {
      showToast("Diese Datei ist kein gültiges Haushaltsplan-Backup.");
    }
  }

  async function resetData() {
    if (!window.confirm("Wirklich alle Änderungen verwerfen und die Startdaten wiederherstellen?")) return;
    if (storageMode === "server") {
      try {
        const response = await fetch("/api/reset", { method: "POST" });
        if (response.ok) data = ensureDataShape(await response.json());
        else throw new Error("Reset fehlgeschlagen");
      } catch {
        data = ensureDataShape(await fetchSeed());
        storageMode = "local";
      }
    } else {
      data = ensureDataShape(await fetchSeed());
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    }
    const migrated = takeLegacyMigrationCount();
    clearSelections();
    ui.view = "overview";
    renderShell();
    if (migrated) queueSave();
    showToast(migrated ? `Startdaten wiederhergestellt; ${migrated} Einmalposten wurden in Monate übernommen.` : "Startdaten wurden wiederhergestellt.");
  }

  function toggleCollapsiblePanel(panel) {
    const button = panel?.querySelector(":scope > .panel-header > .panel-collapse-button");
    if (!panel || !button) return;
    const collapsed = panel.classList.toggle("is-collapsed");
    button.textContent = collapsed ? "⌄" : "⌃";
    const stored = new Set(JSON.parse(localStorage.getItem("haushaltsplan-collapsed-panels") || "[]"));
    if (collapsed) stored.add(button.dataset.panelKey); else stored.delete(button.dataset.panelKey);
    localStorage.setItem("haushaltsplan-collapsed-panels", JSON.stringify([...stored]));
    button.setAttribute("aria-expanded", String(!collapsed));
    button.setAttribute("aria-label", `${button.closest(".panel-header")?.querySelector(".panel-title")?.textContent.trim() || "Kachel"} ${collapsed ? "ausklappen" : "einklappen"}`);
  }

  root.addEventListener("click", async (event) => {
    const header = event.target.closest(".panel.is-collapsible > .panel-header");
    const interactive = event.target.closest("button, input, select, textarea, a, label");
    if (header && !interactive) {
      toggleCollapsiblePanel(header.closest(".panel"));
      return;
    }
    const button = event.target.closest("button, tr[data-action]");
    if (!button) return;
    if (button.dataset.view) {
      if (button.dataset.view === "admin") {
        window.location.assign("/api/admin/login");
        return;
      }
      ui.view = button.dataset.view;
      clearSelections();
      renderShell();
      if (ui.view === "invoices") {
        await loadInvoiceInbox();
        renderShell();
      } else if (ui.view === "banking") {
        await loadBanking({ providers: true });
        renderShell();
      } else if (ui.view === "admin") {
        try { await loadAdminStatus(); } catch (error) { ui.admin = { error: error.message }; }
        renderShell();
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const action = button.dataset.action;
    if (action === "open-admin-section") {
      ui.view = button.dataset.section;
      clearSelections();
      renderShell();
      if (ui.view === "invoices") await loadInvoiceInbox();
      if (ui.view === "banking") await loadBanking({ providers: true });
      renderShell();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (action === "save-admin-secrets") {
      const payload = {};
      root.querySelectorAll("[data-admin-secret]").forEach((field) => { if (field.value) payload[field.dataset.adminSecret] = field.value; });
      if (!Object.keys(payload).length) { showToast("Bitte mindestens einen neuen Wert eingeben."); return; }
      const response = await fetch("/api/admin/secrets", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) showToast(result.error || "Zugangsdaten konnten nicht gespeichert werden.");
      else { root.querySelectorAll("[data-admin-secret]").forEach((field) => { field.value = ""; }); await loadAdminStatus(); renderShell(); showToast(result.restartRequired ? "Zugangsdaten gespeichert. Bitte Container neu starten." : "Zugangsdaten gespeichert und sofort aktiviert."); }
    } else if (action === "save-admin-settings") {
      const payload = {};
      root.querySelectorAll("[data-admin-setting]").forEach((field) => { payload[field.dataset.adminSetting] = field.type === "checkbox" ? field.checked : field.value; });
      const response = await fetch("/api/admin/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) showToast(result.error || "Einstellungen konnten nicht gespeichert werden.");
      else { await loadAdminStatus(); renderShell(); showToast("Einstellungen gespeichert. Bitte Container neu starten."); }
    } else if (action === "run-admin-automation") {
      try {
        showToast("KI-Automatik wird ausgeführt …");
        const response = await fetch("/api/admin/automation/run", { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "KI-Automatik fehlgeschlagen.");
        await Promise.all([loadData().then((next) => { data = next; }), loadAdminStatus()]);
        renderShell();
        showToast(`${Number(result.cleanup || 0)} Duplikate verschoben, ${Number(result.classification?.updated || 0)} KI-Änderungen.`);
      } catch (error) { showToast(error.message || "KI-Automatik fehlgeschlagen."); }
    } else if (action === "test-admin-service") {
      const service = button.dataset.service;
      button.disabled = true;
      try {
        const response = await fetch(`/api/admin/test/${encodeURIComponent(service)}`, { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || result.message || "Test fehlgeschlagen.");
        ui.adminTests[service] = result.message || "Verbindung erfolgreich.";
        showToast(ui.adminTests[service]);
      } catch (error) {
        ui.adminTests[service] = error.message || "Test fehlgeschlagen.";
        showToast(ui.adminTests[service]);
      }
      renderShell();
    } else if (action === "save-admin-runtime") {
      const baseUrl = root.querySelector('[data-admin-field="ollamaBaseUrl"]')?.value.trim() || "";
      const payload = {
        aiProvider: root.querySelector('[data-admin-field="aiProvider"]')?.value || "auto",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiModel: root.querySelector('[data-admin-field="openaiModel"]')?.value.trim() || "",
        openaiEnabled: Boolean(root.querySelector('[data-admin-field="openaiEnabled"]')?.checked),
        ollamaBaseUrl: baseUrl,
        ollamaModel: root.querySelector('[data-admin-field="ollamaModel"]')?.value.trim() || "",
        ollamaEnabled: Boolean(root.querySelector('[data-admin-field="ollamaEnabled"]')?.checked),
      };
      const response = await fetch("/api/admin/runtime-config", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) showToast(result.error || "KI-Konfiguration konnte nicht gespeichert werden.");
      else { await loadAdminStatus(); renderShell(); showToast("KI-Konfiguration gespeichert."); }
    } else if (action === "toggle-panel") {
      toggleCollapsiblePanel(button.closest(".panel"));
    } else if (action === "analyze-month-ai") {
      const period = monthKey(ui.month);
      ui.ollamaAnalysisEditing = false;
      ui.closedAiAnalysisPeriod = "";
      ui.ollamaAnalysis = { period, loading: true, summary: "", findings: [], nextSteps: [], model: "KI" };
      renderShell();
      showToast("KI startet die Analyse …");
      try {
        const response = await fetch("/api/ai/analyze", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(ollamaAnalysisPayload(ui.month)),
        });
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          throw new Error(result.error || "KI-Analyse fehlgeschlagen.");
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Die KI hat keine Antwort übertragen.");
        const decoder = new TextDecoder();
        let pending = "";
        let analysis = { summary: "", findings: [], nextSteps: [] };
        let model = "KI";
        let lastRender = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          const lines = pending.split("\n");
          pending = lines.pop() || "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            if (event.error) throw new Error(event.error);
            if (event.structured) analysis = normalizeAiAnalysis(event.structured);
            else if (event.delta) analysis.summary += event.delta;
            if (event.model) model = event.model;
          }
          if (Date.now() - lastRender > 250) {
            ui.ollamaAnalysis = { period, loading: false, ...analysis, model };
            renderShell();
            lastRender = Date.now();
          }
        }
        ui.ollamaAnalysis = { period, loading: false, ...analysis, model };
        data.aiAnalyses[period] = { period, ...analysis, model, updatedAt: new Date().toISOString() };
        queueSave();
        showToast("KI-Analyse ist fertig.");
      } catch (error) {
        ui.ollamaAnalysis = { period, loading: false, error: error.message || "KI-Analyse fehlgeschlagen.", model: "KI" };
        showToast(ui.ollamaAnalysis.error);
      }
      renderShell();
    } else if (action === "edit-ollama-analysis") {
      ui.ollamaAnalysisEditing = true;
      renderShell();
    } else if (action === "cancel-edit-ollama-analysis") {
      ui.ollamaAnalysisEditing = false;
      renderShell();
    } else if (action === "save-ollama-analysis") {
      const period = monthKey(ui.month);
      const summary = String(root.querySelector("[data-ai-summary]")?.value || "").trim();
      if (!summary) {
        showToast("Das Kurzfazit darf nicht leer sein.");
      } else {
        const current = ui.ollamaAnalysis?.period === period ? ui.ollamaAnalysis : data.aiAnalyses?.[period] || {};
        const findings = [...root.querySelectorAll("[data-ai-finding-index]")].map((card, index) => ({
          id: normalizeAiAnalysis(current).findings[index]?.id || makeId("finding"),
          title: String(card.querySelector('[data-ai-finding-field="title"]')?.value || "Auffälligkeit").trim(),
          reference: String(card.querySelector('[data-ai-finding-field="reference"]')?.value || "").trim(),
          detail: String(card.querySelector('[data-ai-finding-field="detail"]')?.value || "").trim(),
          status: card.querySelector('[data-ai-finding-field="status"]')?.value || "open",
        })).filter((finding) => finding.title || finding.detail);
        const nextSteps = String(root.querySelector("[data-ai-next-steps]")?.value || "").split(/\r?\n/).map((step) => step.trim()).filter(Boolean);
        data.aiAnalyses[period] = { period, summary, findings, nextSteps, model: current.model || "KI", updatedAt: new Date().toISOString(), edited: true };
        ui.ollamaAnalysis = { ...data.aiAnalyses[period], loading: false };
        ui.ollamaAnalysisEditing = false;
        queueSave();
        renderShell();
        showToast("Analyse gespeichert.");
      }
    } else if (action === "add-ai-finding") {
      const period = monthKey(ui.month);
      const current = normalizeAiAnalysis(ui.ollamaAnalysis?.period === period ? ui.ollamaAnalysis : data.aiAnalyses?.[period] || {});
      current.findings.push({ id: makeId("finding"), title: "Neue Auffälligkeit", detail: "", reference: "", status: "open" });
      ui.ollamaAnalysis = { ...current, period, loading: false };
      ui.ollamaAnalysisEditing = true;
      renderShell();
    } else if (action === "delete-ai-finding") {
      const period = monthKey(ui.month);
      const current = normalizeAiAnalysis(ui.ollamaAnalysis?.period === period ? ui.ollamaAnalysis : data.aiAnalyses?.[period] || {});
      current.findings.splice(Number(button.dataset.index), 1);
      ui.ollamaAnalysis = { ...current, period, loading: false };
      ui.ollamaAnalysisEditing = true;
      renderShell();
    } else if (action === "close-ollama-analysis") {
      ui.closedAiAnalysisPeriod = monthKey(ui.month);
      ui.ollamaAnalysis = null;
      ui.ollamaAnalysisEditing = false;
      renderShell();
    } else if (action === "scan-receipt") {
      root.querySelector("[data-receipt-input]")?.click();
    } else if (action === "cancel-receipt") {
      ui.receiptDraft = null;
      renderShell();
    } else if (action === "confirm-receipt") {
      await confirmReceipt();
    } else if (action === "test-banking") {
      button.disabled = true;
      ui.bankingTestResult = null;
      try {
        const response = await fetch("/api/banking/test", { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Enable-Banking-Verbindung fehlgeschlagen.");
        ui.bankingTestResult = result;
        showToast("Enable-Banking-Verbindung funktioniert.");
      } catch (error) {
        ui.bankingTestResult = { ok: false, error: error.message || "Enable-Banking-Verbindung fehlgeschlagen." };
      }
      renderShell();
    } else if (action === "connect-bank") {
      if (!ui.bankingSelectedProvider) return;
      button.disabled = true;
      try {
        const response = await fetch("/api/banking/authorize", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ providerName: ui.bankingSelectedProvider, providerCountry: ui.bankingProviderCountry || ui.banking?.country || "DE" }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Bankverknüpfung konnte nicht gestartet werden.");
        window.location.assign(result.url);
      } catch (error) {
        showToast(error.message || "Bankverknüpfung konnte nicht gestartet werden.");
        renderShell();
      }
    } else if (action === "sync-banking") {
      button.disabled = true;
      showToast("Bankkonten werden aktualisiert …");
      try {
        const response = await fetch("/api/banking/sync", { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Bankkonten konnten nicht aktualisiert werden.");
        await loadBanking();
        await loadN26Budget();
        data = ensureDataShape(await loadData());
        const matched = Number(result.reconciliation?.matched || 0);
        const aiFixed = Number(result.reconciliation?.classification?.fixedMatched || 0);
        const categorized = Number(result.reconciliation?.classification?.categorized || 0);
        const automationNote = `${aiFixed ? ` ${aiFixed} weitere Fixkosten durch die lokale KI erkannt.` : ""}${categorized ? ` ${categorized} Ausgaben kategorisiert.` : ""}`;
        const cached = (result.results || []).some((item) => item.cached);
        showToast(cached
          ? `Abrufsperre aktiv – gespeicherte Umsätze wurden weiterverwendet.${matched ? ` ${matched} Einträge automatisch abgeglichen.` : ""}${automationNote}`
          : `${result.inserted || 0} neue Umsätze gespeichert.${matched ? ` ${matched} Einnahmen/Fixkosten/Kreditraten automatisch abgeglichen.` : ""}${automationNote}`);
      } catch (error) { showToast(error.message || "Bankkonten konnten nicht aktualisiert werden."); }
      renderShell();
    } else if (action === "show-unassigned-n26") {
      await loadBanking();
      const adopted = await adoptKnownN26Transactions();
      ui.unassignedN26Transactions = unassignedN26TransactionsForMonth();
      renderShell();
      if (adopted) showToast(`${adopted} bekannte N26-Buchungen wurden automatisch übernommen.`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (action === "close-unassigned-n26") {
      ui.unassignedN26Transactions = null;
      renderShell();
    } else if (action === "assign-unassigned-n26") {
      const transaction = (ui.unassignedN26Transactions || []).find((item) => String(item.external_id || "") === button.dataset.transactionId);
      const row = button.closest("[data-unassigned-n26-row]");
      if (!transaction || !row) return;
      const name = row.querySelector('[data-unassigned-n26-field="name"]')?.value.trim();
      const category = row.querySelector('[data-unassigned-n26-field="category"]')?.value || "Sonstiges";
      const snapshot = structuredClone(data);
      if (!assignUnassignedN26Transaction(transaction, { name, category })) {
        showToast("Diese Buchung ist bereits übernommen.");
        return;
      }
      button.disabled = true;
      try {
        await saveN26Assignments();
        ui.unassignedN26Transactions = unassignedN26TransactionsForMonth();
        renderShell();
        showToast("N26-Buchung wurde dauerhaft als bezahlte Ausgabe übernommen.");
      } catch (error) {
        data = snapshot;
        renderShell();
        showToast(error.message || "Die Buchung wurde nicht gespeichert.");
      }
    } else if (action === "assign-all-unassigned-n26") {
      const snapshot = structuredClone(data);
      let assigned = 0;
      for (const transaction of [...(ui.unassignedN26Transactions || [])]) {
        const row = root.querySelector(`[data-unassigned-n26-row="${CSS.escape(String(transaction.external_id || ""))}"]`);
        const name = row?.querySelector('[data-unassigned-n26-field="name"]')?.value.trim();
        const category = row?.querySelector('[data-unassigned-n26-field="category"]')?.value || n26CategoryFor(transaction);
        if (assignUnassignedN26Transaction(transaction, { name, category })) assigned += 1;
      }
      if (!assigned) {
        showToast("Diese Buchungen sind bereits übernommen.");
        return;
      }
      button.disabled = true;
      try {
        await saveN26Assignments();
        ui.unassignedN26Transactions = unassignedN26TransactionsForMonth();
        renderShell();
        showToast(`${assigned} N26-Buchungen wurden dauerhaft übernommen.`);
      } catch (error) {
        data = snapshot;
        renderShell();
        showToast(error.message || "Die Buchungen wurden nicht gespeichert.");
      }
    } else if (action === "sync-n26-fixed") {
      button.disabled = true;
      showToast(`N26-Umsätze für ${MONTHS[ui.month]} werden abgeglichen …`);
      try {
        const response = await fetch("/api/banking/sync", { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "N26-Abgleich konnte nicht ausgeführt werden.");
        await loadN26Budget();
        data = ensureDataShape(await loadData());
        const currentKey = monthKey(ui.month);
        const matched = (result.reconciliation?.matches || []).filter((match) => match.month === currentKey).length;
        const aiFixed = Number(result.reconciliation?.classification?.fixedMatched || 0);
        const categorized = Number(result.reconciliation?.classification?.categorized || 0);
        showToast(matched || aiFixed || categorized
          ? `${matched + aiFixed} Einnahmen/Fixkosten/Kreditraten für ${MONTHS[ui.month]} wurden automatisch abgeglichen.${categorized ? ` ${categorized} weitere Ausgaben kategorisiert.` : ""}`
          : `N26-Abgleich für ${MONTHS[ui.month]} abgeschlossen – keine neue eindeutige Zuordnung.`);
      } catch (error) {
        showToast(error.message || "N26-Abgleich konnte nicht ausgeführt werden.");
      }
      renderShell();
    } else if (action === "import-n26-expenses") {
      const year = Number(data.settings.planYear);
      const month = ui.month + 1;
      const label = `${MONTHS[ui.month]} ${year}`;
      if (!window.confirm(`Alle bisherigen Einträge in „Weitere Ausgaben“ für ${label} wirklich löschen und durch gebuchte N26-Abgänge ersetzen? Bereits als Fixkosten verwendete Umsätze und interne Umbuchungen zwischen eigenen N26-Konten werden nicht übernommen.`)) return;
      button.disabled = true;
      showToast(`N26 wird aktualisiert und „Weitere Ausgaben“ für ${label} werden ersetzt …`);
      try {
        const response = await fetch("/api/banking/import-n26-expenses", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ year, month, confirmReplace: true }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "N26-Ausgaben konnten nicht übernommen werden.");
        await loadN26Budget();
        data = ensureDataShape(await loadData());
        selection("month-other").clear();
        renderShell();
        showToast(`${result.removed} alte Einträge gelöscht, ${result.imported} N26-Ausgaben übernommen; ${result.excludedFixedCosts} Fixkosten, ${result.excludedLoanPayments || 0} Kreditraten und ${result.excludedInternalTransfers || 0} interne Umbuchungen ausgeschlossen.${result.classification?.fixedMatched ? ` ${result.classification.fixedMatched} weitere Fixkosten durch die lokale KI erkannt.` : ""}${result.classification?.categorized ? ` ${result.classification.categorized} Ausgaben kategorisiert.` : ""}${result.cachedBankData ? " Gespeicherte N26-Daten verwendet, weil der Bankabruf momentan begrenzt ist." : ""}`);
      } catch (error) {
        showToast(error.message || "N26-Ausgaben konnten nicht übernommen werden.");
        renderShell();
      }
    } else if (action === "save-bank-account-name") {
      const card = button.closest("[data-bank-account-card]");
      const customName = card?.querySelector("[data-bank-account-name]")?.value.trim() || "";
      button.disabled = true;
      try {
        const response = await fetch(`/api/banking/accounts/${encodeURIComponent(button.dataset.accountUid)}`, {
          method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ customName }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Kontoname konnte nicht gespeichert werden.");
        await loadBanking();
        await loadN26Budget();
        data = ensureDataShape(await loadData());
        renderShell();
        showToast(customName ? "Kontoname gespeichert." : "Eigener Kontoname entfernt.");
      } catch (error) {
        button.disabled = false;
        showToast(error.message || "Kontoname konnte nicht gespeichert werden.");
      }
    } else if (action === "remove-bank-session") {
      if (!window.confirm("Diese Bankverbindung und alle lokal dazu gespeicherten Umsätze wirklich entfernen?")) return;
      const response = await fetch(`/api/banking/sessions/${encodeURIComponent(button.dataset.sessionId)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) showToast(result.error || "Bankverbindung konnte nicht entfernt werden.");
      else { await loadBanking(); await loadN26Budget(); renderShell(); showToast("Bankverbindung wurde entfernt."); }
    } else if (action === "test-gmail") {
      button.disabled = true;
      ui.gmailTestResult = null;
      showToast("Gmail-Verbindung wird getestet …");
      try {
        const response = await fetch("/api/gmail/test", { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Gmail-Verbindung fehlgeschlagen.");
        ui.gmailTestResult = result;
        showToast("Gmail-Verbindung funktioniert.");
      } catch (error) {
        ui.gmailTestResult = { ok: false, error: error.message || "Gmail-Verbindung fehlgeschlagen." };
        showToast(ui.gmailTestResult.error);
      }
      renderShell();
    } else if (action === "sync-gmail") {
      button.disabled = true;
      showToast("Gmail wird nach Rechnungen durchsucht …");
      await loadInvoiceInbox(true);
      renderShell();
    } else if (action === "import-invoice") {
      const row = button.closest("[data-invoice-row]");
      const response = await fetch(`/api/invoices/${button.dataset.invoiceId}/import`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(invoicePayload(row)),
      });
      const result = await response.json();
      if (!response.ok) showToast(result.error || "Rechnung konnte nicht übernommen werden.");
      else {
        data = await loadData();
        await loadInvoiceInbox();
        renderShell();
        showToast("Rechnung wurde als offene Ausgabe übernommen.");
      }
    } else if (action === "reject-invoice") {
      if (!window.confirm("Diese erkannte Rechnung wirklich ablehnen?")) return;
      const response = await fetch(`/api/invoices/${button.dataset.invoiceId}/reject`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) showToast(result.error || "Rechnung konnte nicht abgelehnt werden.");
      else { await loadInvoiceInbox(); renderShell(); showToast("Rechnung wurde abgelehnt."); }
    } else if (action === "move-month-tile") {
      moveMonthTile(button.dataset.tileId, button.dataset.direction);
    } else if (action === "change-plan-year") {
      setPlanYear(Number(data.settings.planYear) + Number(button.dataset.yearDelta));
    } else if (action === "cancel-manual-delete") {
      ui.pendingDelete = null;
      renderShell();
    } else if (action === "confirm-manual-delete") {
      const pending = ui.pendingDelete;
      if (pending?.kind === "master-bulk" && Array.isArray(data[pending.collection])) {
        const ids = new Set(pending.ids);
        data[pending.collection] = data[pending.collection].filter((item) => !ids.has(item.id));
        selection(`master-${pending.collection}`).clear();
        ui.pendingDelete = null;
        queueSave();
        renderShell();
        showToast(`${ids.size} Einträge wurden gelöscht.`);
      } else {
        const month = ensureMonth(ui.month);
        if (pending && Array.isArray(month[pending.collection])) {
          month[pending.collection] = month[pending.collection].filter((item) => item.id !== pending.id);
          for (const scope of ["month-income", "month-other"]) selection(scope).delete(pending.id);
          ui.pendingDelete = null;
          queueSave();
          renderShell();
          showToast("Eintrag wurde gelöscht.");
        }
      }
    } else if (action === "open-month") {
      clearSelections("month-");
      ui.month = Number(button.dataset.month);
      ui.unassignedN26Transactions = null;
      ui.view = "month";
      renderShell();
      ui.n26Budget = null;
      await Promise.all([loadN26Budget(), loadBanking()]);
      const adopted = await adoptKnownN26Transactions();
      renderShell();
      if (adopted) showToast(`${adopted} bekannte N26-Buchungen wurden automatisch übernommen.`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (action === "add-manual-income") {
      ensureMonth(ui.month).manualIncome.push({ id: makeId("month-income"), type: "Einmalig", name: "Neue Einnahme", account: "Privatkonto", date: defaultReceiptDate(), paymentDate: "", amount: 0, actual: null, status: "Offen", includeInPlan: false });
      queueSave(); renderShell();
    } else if (action === "add-cash-income") {
      ensureMonth(ui.month).manualIncome.push({ id: makeId("month-cash"), type: "Bargeld", name: "Bargeld", account: "Bargeld", date: defaultReceiptDate(), paymentDate: "", amount: 0, actual: null, status: "Offen", includeInPlan: false });
      queueSave(); renderShell();
    } else if (action === "add-manual-expense") {
      ensureMonth(ui.month).manualExpenses.push({ id: makeId("month-expense"), date: defaultReceiptDate(), name: "Neue Ausgabe", category: "Sonstiges", amount: 0, actual: null, status: "Offen" });
      queueSave(); renderShell(); scrollOtherExpensesToStart();
    } else if (action === "add-category") {
      addCategory(); queueSave(); renderShell();
    } else if (action === "delete-category") {
      const index = Number(button.dataset.categoryIndex);
      const category = data.categories[index];
      if (!category) return;
      if (categorizedItems().some((item) => item.category === category)) {
        showToast(`„${category}“ wird noch verwendet und kann nicht gelöscht werden.`);
        return;
      }
      if (window.confirm(`Kategorie „${category}“ wirklich löschen?`)) {
        data.categories.splice(index, 1);
        queueSave(); renderShell();
      }
    } else if (action === "add-master") {
      addMaster(button.dataset.collection); queueSave(); renderShell();
    } else if (action === "add-income-rate") {
      const item = data.recurringIncome.find((entry) => entry.id === button.dataset.id);
      if (!item) return;
      item.amountSchedule ||= [];
      const nextPeriod = periodAtOffset(data.settings.planYear, ui.month, 1);
      item.amountSchedule.push({ from: nextPeriod.key, amount: recurringAmountForBudgetMonth(item, nextPeriod.key) });
      item.amountSchedule.sort((left, right) => left.from.localeCompare(right.from));
      queueSave(); renderShell();
    } else if (action === "delete-income-rate") {
      const item = data.recurringIncome.find((entry) => entry.id === button.dataset.id);
      const index = Number(button.dataset.rateIndex);
      if (!item?.amountSchedule?.[index]) return;
      if (window.confirm("Diese Betragsänderung wirklich löschen?")) {
        item.amountSchedule.splice(index, 1);
        queueSave(); renderShell();
      }
    } else if (action === "clear-bulk") {
      selection(button.dataset.scope).clear();
      renderShell();
    } else if (action === "bulk-plan-to-actual") {
      const count = selection(button.dataset.scope).size;
      applyMonthBulk(button.dataset.scope, "actual", "plan");
      queueSave(); renderShell();
      showToast(`Planwerte für ${count} Einträge als Ist übernommen.`);
    } else if (action === "delete-master-bulk") {
      const collection = button.dataset.collection;
      const ids = [...selection(`master-${collection}`)];
      if (!ids.length) return;
      ui.pendingDelete = { kind: "master-bulk", collection, ids };
      renderShell();
    } else if (action === "delete-master") {
      if (window.confirm("Diesen Eintrag wirklich löschen?")) {
        data[button.dataset.collection] = data[button.dataset.collection].filter((item) => item.id !== button.dataset.id);
        selection(`master-${button.dataset.collection}`).delete(button.dataset.id);
        queueSave(); renderShell();
      }
    } else if (action === "toggle-theme") {
      ui.theme = ui.theme === "dark" ? "light" : "dark";
      localStorage.setItem(THEME_KEY, ui.theme);
      renderShell();
    } else if (action === "export-backup") {
      exportBackup();
    } else if (action === "import-backup") {
      root.querySelector("[data-backup-input]")?.click();
    } else if (action === "reset-data") {
      await resetData();
    } else if (action === "print") {
      window.print();
    }
  });

  root.addEventListener("change", async (event) => {
    const target = event.target;
    if (target.matches("[data-banking-country]")) {
      ui.bankingProviderCountry = target.value;
      ui.bankingSelectedProvider = "";
      ui.bankingProviders = [];
      renderShell();
      try {
        const response = await fetch(`/api/banking/providers?country=${encodeURIComponent(ui.bankingProviderCountry)}`, { cache: "no-store" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Anbieterliste konnte nicht geladen werden.");
        ui.bankingProviders = result.providers || [];
        const preferredPattern = ui.bankingProviderCountry === "LU" ? /paypal/i : null;
        ui.bankingSelectedProvider = (preferredPattern ? ui.bankingProviders.find((provider) => preferredPattern.test(provider.name))?.name : "") || ui.bankingProviders[0]?.name || "";
      } catch (error) {
        showToast(error.message || "Anbieterliste konnte nicht geladen werden.");
      }
      renderShell();
      return;
    }
    if (target.matches("[data-banking-provider]")) {
      ui.bankingSelectedProvider = target.value;
      return;
    }
    if (target.matches("[data-banking-transaction-year]")) {
      ui.bankingTransactionYear = target.value;
      ui.bankingTransactionMonth = "";
      renderShell();
      return;
    }
    if (target.matches("[data-banking-transaction-month]")) {
      ui.bankingTransactionMonth = target.value;
      renderShell();
      return;
    }
    if (target.matches("[data-receipt-input]")) {
      const file = target.files?.[0];
      target.value = "";
      await scanReceipt(file);
      return;
    }
    if (target.matches("[data-plan-year]")) {
      setPlanYear(target.value);
      return;
    }
    if (target.matches("[data-bulk-check]")) {
      const selected = selection(target.dataset.bulkCheck);
      if (target.checked) selected.add(target.dataset.bulkId);
      else selected.delete(target.dataset.bulkId);
      renderShell();
      return;
    }
    if (target.matches("[data-bulk-select-all]")) {
      const scope = target.dataset.bulkSelectAll;
      const selected = selection(scope);
      selected.clear();
      if (target.checked) root.querySelectorAll(`[data-bulk-check="${scope}"]`).forEach((checkbox) => selected.add(checkbox.dataset.bulkId));
      renderShell();
      return;
    }
    if (target.matches("[data-bulk-month-status]")) {
      const scope = target.dataset.bulkMonthStatus;
      const count = selection(scope).size;
      applyMonthBulk(scope, "status", target.value);
      queueSave(); renderShell();
      showToast(`Status für ${count} Einträge aktualisiert.`);
      return;
    }
    if (target.matches("[data-bulk-master-field]")) {
      const collection = target.dataset.collection;
      const count = selection(`master-${collection}`).size;
      applyMasterBulk(collection, target.dataset.bulkMasterField, target.value);
      queueSave(); renderShell();
      showToast(`${count} Stammdateneinträge aktualisiert.`);
      return;
    }
    if (target.matches("[data-delete-manual]") && target.value === DELETE_MANUAL_VALUE) {
      const month = ensureMonth(ui.month);
      const collection = target.dataset.manualKind;
      const id = target.dataset.manualId;
      const item = month[collection]?.find((entry) => entry.id === id);
      if (!item || !Array.isArray(month[collection])) return;
      ui.pendingDelete = {
        collection,
        id,
        label: item.name ? `„${item.name}“` : "diesen Eintrag",
      };
      renderShell();
      return;
    }
    if (target.matches("[data-income-rate-field]")) {
      if (updateIncomeRate(target, true)) queueSave();
      renderShell();
      return;
    }
    if (target.matches("[data-carryover-field]")) {
      data.settings.carryoverBaseline[target.dataset.carryoverField] = target.dataset.type === "number" ? num(target.value) : target.value;
    } else if (target.matches("[data-setting]")) {
      data.settings[target.dataset.setting] = target.dataset.type === "number" ? num(target.value) : target.value;
    } else if (target.matches("[data-category-index]")) {
      if (renameCategory(Number(target.dataset.categoryIndex), target.value)) queueSave();
      renderShell();
      return;
    } else if (target.matches("[data-master-collection]")) {
      updateMaster(target);
    } else if (target.matches("[data-month-section]")) {
      updateMonthActual(target);
    } else if (target.matches("[data-manual-kind]")) {
      const movedTo = updateManual(target, true);
      if (Number.isInteger(movedTo)) showToast(`Eintrag wurde nach ${MONTHS[movedTo]} verschoben.`);
    } else if (target.matches("[data-backup-input]")) {
      if (target.files?.[0]) importBackup(target.files[0]);
      return;
    } else {
      return;
    }
    queueSave();
    renderShell();
  });

  root.addEventListener("toggle", (event) => {
    const section = event.target.closest?.("details[data-master-section]");
    if (!section || event.target !== section) return;
    ui.masterSectionState[section.dataset.masterSection] = section.open;
    localStorage.setItem(MASTER_SECTION_STATE_KEY, JSON.stringify(ui.masterSectionState));
  }, true);

  root.addEventListener("input", (event) => {
    const target = event.target;
    if (target.matches("[data-receipt-field]")) {
      if (ui.receiptDraft) ui.receiptDraft[target.dataset.receiptField] = target.value;
      return;
    }
    if (target.matches("[data-income-rate-field]")) {
      if (updateIncomeRate(target)) queueSave();
      return;
    }
    if (target.matches("[data-month-notes]")) {
      ensureMonth(ui.month).notes = target.value;
    } else if (target.matches("[data-carryover-field]")) {
      data.settings.carryoverBaseline[target.dataset.carryoverField] = target.dataset.type === "number" ? num(target.value) : target.value;
    } else if (target.matches("[data-setting]")) {
      data.settings[target.dataset.setting] = target.dataset.type === "number" ? num(target.value) : target.value;
    } else if (target.matches("[data-master-collection]")) {
      updateMaster(target);
    } else if (target.matches("[data-month-section]")) {
      updateMonthActual(target);
    } else if (target.matches("[data-manual-kind]")) {
      updateManual(target);
    } else {
      return;
    }
    queueSave();
  });

  root.addEventListener("dragstart", (event) => {
    const handle = event.target.closest?.("[data-drag-tile]");
    if (!handle) return;
    ui.draggedTile = handle.dataset.dragTile;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", ui.draggedTile);
    handle.closest("[data-month-tile]")?.classList.add("is-dragging");
  });

  root.addEventListener("dragover", (event) => {
    const tile = event.target.closest?.("[data-month-tile]");
    if (!tile || !MOVABLE_MONTH_TILE_IDS.includes(tile.dataset.monthTile) || !ui.draggedTile || tile.dataset.monthTile === ui.draggedTile) return;
    event.preventDefault();
    root.querySelectorAll(".is-drop-target").forEach((item) => item.classList.remove("is-drop-target"));
    tile.classList.add("is-drop-target");
  });

  root.addEventListener("drop", (event) => {
    const tile = event.target.closest?.("[data-month-tile]");
    if (!tile || !MOVABLE_MONTH_TILE_IDS.includes(tile.dataset.monthTile) || !ui.draggedTile) return;
    event.preventDefault();
    const draggedTile = ui.draggedTile;
    ui.draggedTile = null;
    placeMonthTileBefore(draggedTile, tile.dataset.monthTile);
  });

  root.addEventListener("dragend", () => {
    ui.draggedTile = null;
    root.querySelectorAll(".is-dragging, .is-drop-target").forEach((item) => item.classList.remove("is-dragging", "is-drop-target"));
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && ui.receiptDraft) {
      ui.receiptDraft = null;
      renderShell();
      return;
    }
    if (event.key === "Escape" && ui.pendingDelete) {
      ui.pendingDelete = null;
      renderShell();
      return;
    }
    if (event.key === "Enter" && event.target.matches("tr[data-action='open-month']")) event.target.click();
  });

  document.addEventListener("dragover", (event) => event.preventDefault());
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (file?.name.endsWith(".json")) importBackup(file);
  });

  const handleMonthLayoutChange = () => {
    if (ui.view === "month") renderShell();
  };
  if (mobileMonthQuery?.addEventListener) mobileMonthQuery.addEventListener("change", handleMonthLayoutChange);
  else mobileMonthQuery?.addListener?.(handleMonthLayoutChange);

  loadData()
    .then((loaded) => {
      data = loaded;
      const migrated = takeLegacyMigrationCount();
      const categoriesMigrated = pendingCategoryMigration;
      pendingCategoryMigration = false;
      const incomeTimingMigrated = pendingIncomeTimingMigration;
      pendingIncomeTimingMigration = false;
      const budgetAccountsRemoved = pendingBudgetAccountCleanup;
      pendingBudgetAccountCleanup = false;
      const fixedSchedulesMigrated = pendingFixedScheduleMigration;
      pendingFixedScheduleMigration = false;
      const loanBankMatchesMigrated = pendingLoanBankMatchMigration;
      pendingLoanBankMatchMigration = false;
      const incomeBankMatchesMigrated = pendingIncomeBankMatchMigration;
      pendingIncomeBankMatchMigration = false;
      const carryoverBaselineMigrated = pendingCarryoverBaselineMigration;
      pendingCarryoverBaselineMigration = false;
      const currentYear = today.getFullYear();
      const currentMonthStorageKey = `${currentYear}-${pad(today.getMonth() + 1)}`;
      const needsCurrentPeriodSave = Number(data.settings.planYear) !== currentYear || !data.months[currentMonthStorageKey];
      data.settings.planYear = currentYear;
      ui.month = today.getMonth();
      const query = new URLSearchParams(window.location.search);
      const bankingResult = query.get("banking");
      const adminResult = query.get("admin") === "1";
      ui.view = adminResult ? "admin" : bankingResult ? "banking" : "month";
      ensureMonth(ui.month);
      renderShell();
      if (adminResult) {
        loadAdminStatus().then(() => {
          renderShell();
          history.replaceState({}, "", "/dashboard/");
        }).catch((error) => {
          ui.admin = { error: error.message || "Administration konnte nicht geladen werden." };
          renderShell();
        });
      }
      loadN26Budget().then(() => {
        if (ui.view === "month") renderShell();
      });
      loadBanking().then(async () => {
        const adopted = await adoptKnownN26Transactions();
        if (ui.view === "month") renderShell();
        if (adopted) showToast(`${adopted} bekannte N26-Buchungen wurden automatisch übernommen.`);
      }).catch((error) => {
        if (error?.message) showToast(error.message);
      });
      if (bankingResult) {
        loadBanking({ providers: true }).then(() => {
          renderShell();
          showToast(bankingResult === "connected" ? "Bank wurde erfolgreich verbunden." : query.get("message") || "Bankverbindung wurde abgebrochen.");
          history.replaceState({}, "", "/dashboard/");
        });
      }
      if (migrated || categoriesMigrated || incomeTimingMigrated || budgetAccountsRemoved || fixedSchedulesMigrated || loanBankMatchesMigrated || incomeBankMatchesMigrated || carryoverBaselineMigrated || needsCurrentPeriodSave) {
        queueSave();
        if (carryoverBaselineMigrated) showToast("Startübertrag für August 2026 wurde auf −249,50 € gesetzt.");
        else if (incomeBankMatchesMigrated) showToast("Regelmäßige Einnahmen wurden um ein separates N26-Buchungstextfeld erweitert.");
        else if (loanBankMatchesMigrated) showToast("Kredit-Buchungstexte wurden aus dem bisherigen Hinweisfeld übernommen.");
        else if (fixedSchedulesMigrated) showToast("Fixkostenintervalle wurden ergänzt. Bitte Fälligkeitsmonate der jährlichen Posten prüfen.");
        else if (migrated) showToast(`${migrated} vorhandene Einmalposten wurden in die Monatsansichten übernommen.`);
      }
    })
    .catch((error) => {
      root.innerHTML = `<div class="boot-screen"><div class="boot-mark">!</div><strong>Dashboard konnte nicht geladen werden.</strong><p>${escapeHtml(error.message)}</p></div>`;
    });
})();
