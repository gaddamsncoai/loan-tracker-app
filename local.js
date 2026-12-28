/* Loan Tracker - phone version backend.
 * Everything runs inside this browser. Data is kept in IndexedDB on this device only.
 * This file makes NO network requests (the page's Content-Security-Policy also blocks them).
 * Calculations match server.py of the PC version.
 */
"use strict";
(function () {
  const FREQ_MONTHS = { "Monthly": 1, "Quarterly": 3, "Half-yearly": 6, "Yearly": 12 };
  const NATURES = ["Interest", "Principal", "Penal Interest", "Charges / Other"];
  const MODES = ["Cash", "Cheque", "NEFT", "RTGS", "IMPS", "UPI", "Adjustment"];
  const DEFAULT_SETTINGS = { business_name: "Finance Business", as_on_date: "", day_basis: "365", due_alert_days: "7",
                             pronote_warn_days: "30", other_alert_days: "7",
                             maturity_alert_days: "30", last_backup_at: "", snoozes: "{}" };
  const MODULES = ["insurance", "deposits", "taxes", "mutualfunds", "bonds", "followups"];
  const EDIT_SETTINGS = ["business_name", "as_on_date", "day_basis", "due_alert_days", "pronote_warn_days", "other_alert_days", "maturity_alert_days"];
  const EXPORT_SETTINGS = EDIT_SETTINGS.concat(["snoozes"]);

  // ------------------------------------------------------------ storage (IndexedDB, one record)
  let DB = null;
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open("loan-tracker", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function loadDB() {
    if (DB) return DB;
    const db = await idb();
    DB = await new Promise((res, rej) => {
      const q = db.transaction("kv").objectStore("kv").get("data");
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    if (!DB) DB = { settings: Object.assign({}, DEFAULT_SETTINGS), parties: [], loans: [], receipts: [], seq: { party: 0, loan: 0, receipt: 0 } };
    DB.records = DB.records || [];
    DB.seq.record = DB.seq.record || 0;
    DB.settings = Object.assign({}, DEFAULT_SETTINGS, DB.settings);
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    return DB;
  }
  async function saveDB(next) {
    const db = await idb();
    await new Promise((res, rej) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(next, "data");
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    DB = next;
  }
  const clone = o => JSON.parse(JSON.stringify(o));

  // ------------------------------------------------------------ errors
  function bad(msg, status) { const e = new Error(msg); e.status = status || 400; return e; }

  // ------------------------------------------------------------ dates (whole days, no time zones)
  function parse(s) { if (!s) return null; const [y, m, d] = s.slice(0, 10).split("-").map(Number); return { y, m, d }; }
  function dn(s) { const p = typeof s === "string" ? parse(s) : s; return p ? Date.UTC(p.y, p.m - 1, p.d) / 864e5 : null; }
  function iso(p) { return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`; }
  function addMonths(s, months) {
    const p = parse(s);
    const t = p.m - 1 + months;
    const y = p.y + Math.floor(t / 12), m = ((t % 12) + 12) % 12 + 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return iso({ y, m, d: Math.min(p.d, last) });
  }
  function fullMonths(start, end) {
    if (end < start) return 0;
    const a = parse(start), b = parse(end);
    let months = (b.y - a.y) * 12 + (b.m - a.m);
    if (addMonths(start, months) > end) months -= 1;
    return Math.max(0, months);
  }
  function today() { const d = new Date(); return iso({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }); }
  function fyStart(s) { const p = parse(s); return iso({ y: p.m >= 4 ? p.y : p.y - 1, m: 4, d: 1 }); }
  function validDate(v, field, required) {
    v = (v || "").trim();
    if (!v) { if (required !== false) throw bad(field + " is required"); return null; }
    if (!/^\d{4}-\d{2}-\d{2}/.test(v)) throw bad(field + " is not a valid date");
    const p = parse(v);
    if (iso(p) !== addMonths(iso(p), 0) || p.m < 1 || p.m > 12) throw bad(field + " is not a valid date");
    return v.slice(0, 10);
  }
  function num(v, field, required) {
    if (v === null || v === undefined || v === "") { if (required !== false) throw bad(field + " is required"); return 0; }
    const n = Number(String(v).replace(/[,₹\s]/g, ""));
    if (!isFinite(n)) throw bad(field + " must be a number");
    if (n < 0) throw bad(field + " cannot be negative");
    return n;
  }
  const txt = v => { v = v == null ? "" : String(v).trim(); return v || null; };
  const r2 = n => Math.round(n * 100) / 100;

  // ------------------------------------------------------------ calculation (same as server.py)
  function accrued(loan, prinRs, upto, basis) {
    if (!upto || upto <= loan.date_given) return 0;
    const g = dn(loan.date_given), u = dn(upto);
    let rd = loan.amount * (u - g);
    for (const r of prinRs) if (r.date <= upto) rd -= r.amount * (u - Math.max(dn(r.date), g));
    return Math.max(0, rd * loan.rate / 100 / basis);
  }

  function compute(src) {
    const s = Object.assign({}, DEFAULT_SETTINGS, src.settings);
    const asOn = s.as_on_date || today();
    const basis = Number(s.day_basis || 365), dueAlert = Number(s.due_alert_days || 7), warn = Number(s.pronote_warn_days || 90);
    const fys = fyStart(asOn), fye = `${parse(fys).y + 1}-03-31`;
    const parties = clone(src.parties).sort((a, b) => a.code.localeCompare(b.code));
    const pmap = Object.fromEntries(parties.map(p => [p.id, p]));
    const loans = clone(src.loans).sort((a, b) => a.date_given.localeCompare(b.date_given) || a.code.localeCompare(b.code));
    const lmap = Object.fromEntries(loans.map(l => [l.id, l]));
    const receipts = clone(src.receipts).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

    const byLoan = {};
    for (const r of receipts) {
      (byLoan[r.loan_id] = byLoan[r.loan_id] || []).push(r);
      const l = lmap[r.loan_id];
      r.loan_code = l ? l.code : "?";
      r.party_id = l ? l.party_id : null;
      r.party_name = l && pmap[l.party_id] ? pmap[l.party_id].name : "?";
      r.direction = l ? (l.direction || "given") : "given";
      r.flags = [];
      if (r.mode === "Cash" && r.nature === "Principal" && r.amount >= 20000) r.flags.push("Cash repayment of loan >= Rs 20,000: check Sec 269T");
      if (r.mode === "Cash" && r.amount >= 200000 && r.direction === "given") r.flags.push("Cash receipt >= Rs 2 lakh: check Sec 269ST");
    }

    for (const l of loans) {
      const all = byLoan[l.id] || [];
      const rs = all.filter(r => r.date <= asOn);
      const prinRs = rs.filter(r => r.nature === "Principal");
      const party = pmap[l.party_id] || {};
      l.party_code = party.code || "?";
      l.party_name = party.name || "?";
      const sum = (arr, f) => arr.reduce((a, r) => a + f(r), 0);
      const prinRecd = sum(prinRs, r => r.amount);
      const intRecd = sum(rs.filter(r => r.nature === "Interest"), r => r.amount + (r.tds || 0));
      const tds = sum(rs.filter(r => r.nature === "Interest"), r => r.tds || 0);
      const other = sum(rs.filter(r => r.nature !== "Interest" && r.nature !== "Principal"), r => r.amount + (r.tds || 0));
      const acc = accrued(l, prinRs, asOn, basis);

      const f = FREQ_MONTHS[l.frequency] || 1;
      let n = asOn >= l.date_given ? Math.floor(fullMonths(l.date_given, asOn) / f) : 0;
      let lastDue = addMonths(l.date_given, n * f);
      let nextDue = addMonths(l.date_given, (n + 1) * f);
      if (n > 0 && lastDue === asOn) { n -= 1; nextDue = lastDue; lastDue = addMonths(l.date_given, n * f); }
      const dueTillLast = accrued(l, prinRs, lastDue, basis);
      const overdue = Math.max(0, dueTillLast - intRecd);

      const prinOs = l.amount - prinRecd, intOs = acc - intRecd;
      const closed = prinOs <= 0.5 && intOs <= 0.5;
      const dToNext = dn(nextDue) - dn(asOn);
      const istatus = closed ? "Closed" : overdue > 0.5 ? "Overdue" : dToNext <= dueAlert ? "Due soon" : "OK";

      const cand = [l.pronote_date, l.ack_date].filter(Boolean).concat(all.filter(r => r.ack && r.date <= asOn).map(r => r.date));
      let limBase = null, limExp = null, daysLeft = null, pstatus;
      if (!cand.length) pstatus = closed ? "Closed" : "Pro-note date missing";
      else {
        limBase = cand.sort().slice(-1)[0];
        limExp = addMonths(limBase, Math.round(12 * Number(l.pronote_years || 3)));
        daysLeft = dn(limExp) - dn(asOn);
        pstatus = closed ? "Closed" : daysLeft < 0 ? "Time-barred" : daysLeft <= warn ? "Renew pro-note" : "OK";
      }

      const fyTo = asOn < fye ? asOn : fye;
      const prinAll = all.filter(r => r.nature === "Principal");
      const accFy = accrued(l, prinAll, fyTo, basis) - accrued(l, prinAll, fys, basis);
      const fyRs = all.filter(r => r.date >= fys && r.date <= asOn);

      Object.assign(l, {
        principal_received: r2(prinRecd), principal_os: r2(prinOs), interest_accrued: r2(acc), interest_received: r2(intRecd),
        tds_total: r2(tds), other_received: r2(other), interest_os: r2(intOs), total_due: r2(prinOs + intOs),
        last_due: n > 0 ? lastDue : null, next_due: closed ? null : nextDue, interest_due_till_last: r2(dueTillLast),
        interest_overdue: closed ? 0 : r2(overdue), interest_status: istatus, limitation_base: limBase, limitation_expiry: limExp,
        days_left: daysLeft, pronote_status: pstatus, closed,
        fy_interest_accrued: r2(Math.max(0, accFy)),
        fy_interest_received: r2(sum(fyRs.filter(r => r.nature === "Interest"), r => r.amount + (r.tds || 0))),
        fy_tds: r2(sum(fyRs.filter(r => r.nature === "Interest"), r => r.tds || 0)),
        fy_other_received: r2(sum(fyRs.filter(r => r.nature !== "Interest" && r.nature !== "Principal"), r => r.amount + (r.tds || 0))),
        direction: l.direction || "given",
        flags: l.mode === "Cash" && l.amount >= 20000 ? [((l.direction || "given") === "given" ? "Loan given" : "Loan taken") + " in cash >= Rs 20,000: check Sec 269SS"] : [],
      });
    }

    const keys = ["amount", "principal_received", "principal_os", "interest_accrued", "interest_received", "interest_os",
                  "interest_overdue", "total_due", "other_received", "tds_total"];
    for (const p of parties) {
      const pl = loans.filter(l => l.party_id === p.id && l.direction === "given");
      const bl = loans.filter(l => l.party_id === p.id && l.direction === "taken");
      for (const k of keys) p[k] = r2(pl.reduce((a, l) => a + l[k], 0));
      p.borrowed_os = r2(bl.filter(l => !l.closed).reduce((a, l) => a + l.total_due, 0));
      p.borrowings = bl.length;
      p.loan_count = pl.length;
      p.active_loans = pl.filter(l => !l.closed).length;
      p.alerts = pl.filter(l => l.interest_status === "Overdue" || ["Renew pro-note", "Time-barred"].includes(l.pronote_status)).length;
    }
    const given = loans.filter(l => l.direction === "given"), taken = loans.filter(l => l.direction === "taken");
    const active = given.filter(l => !l.closed), tactive = taken.filter(l => !l.closed);
    const tot = (arr, k) => r2(arr.reduce((a, l) => a + l[k], 0));
    const fy = parse(fys).y;
    const dashboard = {
      as_on: asOn, fy_label: `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`, fy_start: fys,
      parties: parties.length, active_loans: active.length, total_lent_active: tot(active, "amount"),
      principal_os: tot(active, "principal_os"), interest_os: tot(active, "interest_os"), interest_overdue: tot(active, "interest_overdue"),
      total_due: tot(active, "total_due"),
      overdue_count: active.filter(l => l.interest_status === "Overdue").length,
      due_soon_count: active.filter(l => l.interest_status === "Due soon").length,
      renew_count: active.filter(l => l.pronote_status === "Renew pro-note").length,
      barred_count: active.filter(l => l.pronote_status === "Time-barred").length,
      fy_interest_accrued: tot(given, "fy_interest_accrued"), fy_interest_received: tot(given, "fy_interest_received"),
      fy_tds: tot(given, "fy_tds"), fy_other_received: tot(given, "fy_other_received"),
      borrow_active: tactive.length, borrow_principal_os: tot(tactive, "principal_os"), borrow_interest_os: tot(tactive, "interest_os"),
      borrow_interest_overdue: tot(tactive, "interest_overdue"), borrow_total_due: tot(tactive, "total_due"),
      fy_interest_expense: tot(taken, "fy_interest_accrued"),
      compliance_flags: loans.reduce((a, l) => a + l.flags.length, 0) + receipts.reduce((a, r) => a + r.flags.length, 0),
    };
    const settings = Object.assign({}, s); delete settings.password_hash;
    const records = clone(src.records || []);
    return { records, settings, parties, loans, receipts, dashboard, lists: { frequencies: Object.keys(FREQ_MONTHS), natures: NATURES, modes: MODES } };
  }

  // ------------------------------------------------------------ password (app lock)
  async function hashPw(pw, saltHex) {
    const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 200000, hash: "SHA-256" }, base, 256);
    const hex = b => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, "0")).join("");
    return hex(salt) + "$" + hex(bits);
  }
  async function checkPw(pw, stored) { return !!stored && (await hashPw(pw, stored.split("$")[0])) === stored; }
  const loggedIn = () => sessionStorage.getItem("lt_unlocked") === "1";

  // ------------------------------------------------------------ saving
  function nextCode(list, prefix) {
    const nums = list.map(x => x.code).filter(c => c && c.startsWith(prefix) && /^\d+$/.test(c.slice(prefix.length))).map(c => Number(c.slice(prefix.length)));
    return prefix + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, "0");
  }
  function genUid() { const b = crypto.getRandomValues(new Uint8Array(12)); return Array.from(b, x => x.toString(16).padStart(2, "0")).join(""); }
  function upsert(list, row, kind, D) {
    row.updated_at = new Date().toISOString().slice(0, 19);
    if (row.id) {
      const i = list.findIndex(x => x.id === Number(row.id));
      if (i < 0) throw bad("Entry not found");
      row.id = Number(row.id); row.uid = row.uid || list[i].uid || genUid(); list[i] = row;
    } else {
      D.seq[kind] = Math.max(D.seq[kind] || 0, ...list.map(x => x.id), 0) + 1;
      row.id = D.seq[kind]; row.uid = row.uid || genUid(); list.push(row);
    }
  }
  function saveParty(D, b) {
    if (b.id) { const old = D.parties.find(p => p.id === Number(b.id)); if (old) b = Object.assign({}, old, b); }
    const name = txt(b.name);
    if (!name) throw bad("Party name is required");
    const code = (txt(b.code) || nextCode(D.parties, "P")).toUpperCase();
    if (D.parties.some(p => p.code === code && p.id !== Number(b.id))) throw bad(`Party ID ${code} already exists`);
    upsert(D.parties, { id: b.id, code, name, guardian: txt(b.guardian), address: txt(b.address), mobile: txt(b.mobile),
      pan: (txt(b.pan) || "").toUpperCase() || null, guarantor: txt(b.guarantor), remarks: txt(b.remarks), category: txt(b.category) }, "party", D);
  }
  function saveLoan(D, b) {
    const party_id = Number(b.party_id || 0);
    if (!D.parties.some(p => p.id === party_id)) throw bad("Select a party");
    if (!FREQ_MONTHS[b.frequency]) throw bad("Select interest frequency");
    const direction = b.direction === "taken" ? "taken" : "given";
    const code = (txt(b.code) || nextCode(D.loans, direction === "taken" ? "B" : "L")).toUpperCase();
    if (D.loans.some(l => l.code === code && l.id !== Number(b.id))) throw bad(`Loan ID ${code} already exists`);
    const row = { id: b.id, code, direction, party_id, date_given: validDate(b.date_given, "Date given"), amount: num(b.amount, "Amount"),
      mode: txt(b.mode), rate: num(b.rate, "Interest rate"), frequency: b.frequency,
      pronote_date: validDate(b.pronote_date, "Pro-note date", false), ack_date: validDate(b.ack_date, "Acknowledgement date", false),
      remarks: txt(b.remarks), pronote_years: num(b.pronote_years || 3, "Pro-note period") };
    if (row.amount <= 0) throw bad("Amount must be more than zero");
    upsert(D.loans, row, "loan", D);
  }
  function saveReceipt(D, b) {
    const loan_id = Number(b.loan_id || 0);
    if (!D.loans.some(l => l.id === loan_id)) throw bad("Select a loan");
    if (!NATURES.includes(b.nature)) throw bad("Select nature of payment");
    const row = { id: b.id, date: validDate(b.date, "Receipt date"), loan_id, amount: num(b.amount, "Amount"), tds: num(b.tds, "TDS", false),
      nature: b.nature, mode: txt(b.mode), ref: txt(b.ref), ack: [true, 1, "1", "Y", "yes", "on"].includes(b.ack) ? 1 : 0, remarks: txt(b.remarks) };
    if (row.amount <= 0 && row.tds <= 0) throw bad("Amount must be more than zero");
    upsert(D.receipts, row, "receipt", D);
  }
  function saveRecord(D, b) {
    if (!MODULES.includes(b.module)) throw bad("Unknown section");
    if (!b.data || typeof b.data !== "object") throw bad("Bad data");
    const row = clone(b.data); delete row.module;
    row.id = b.id; row.module = b.module;
    upsert(D.records, row, "record", D);
  }
  function del(D, kind, id) {
    id = Number(id);
    if (kind === "record") { D.records = D.records.filter(r => r.id !== id); return; }
    if (kind === "party") {
      if (D.loans.some(l => l.party_id === id)) throw bad("This party has loans. Delete the loans first.");
      if (D.records.some(r => Number(r.party_id) === id)) throw bad("This party is used in insurance / deposits / other sections. Change or delete those first.");
      D.parties = D.parties.filter(p => p.id !== id);
    } else if (kind === "loan") {
      if (D.receipts.some(r => r.loan_id === id)) throw bad("This loan has receipts. Delete the receipts first.");
      D.loans = D.loans.filter(l => l.id !== id);
    } else if (kind === "receipt") {
      D.receipts = D.receipts.filter(r => r.id !== id);
    } else throw bad("Unknown item");
  }
  function exportAll(D) {
    const settings = {};
    EXPORT_SETTINGS.forEach(k => settings[k] = D.settings[k] || "");
    return { format: "loan-tracker", version: 1, exported_at: new Date().toISOString().slice(0, 19), source: "phone", settings,
             parties: clone(D.parties), loans: clone(D.loans), receipts: clone(D.receipts), records: clone(D.records) };
  }
  function importAll(D, b) {
    if (!b || b.format !== "loan-tracker") throw bad("This is not a Loan Tracker data file");
    const parties = (b.parties || []).map(p => ({ id: Number(p.id), code: p.code, name: p.name, guardian: p.guardian || null, address: p.address || null,
      mobile: p.mobile || null, pan: p.pan || null, guarantor: p.guarantor || null, remarks: p.remarks || null, category: p.category || null,
      uid: p.uid || genUid(), updated_at: p.updated_at || null }));
    const pids = new Set(parties.map(p => p.id));
    const loans = (b.loans || []).map(l => ({ id: Number(l.id), code: l.code, direction: l.direction === "taken" ? "taken" : "given", party_id: Number(l.party_id), date_given: validDate(l.date_given, "Date given"),
      amount: Number(l.amount), mode: l.mode || null, rate: Number(l.rate), frequency: l.frequency,
      pronote_date: validDate(l.pronote_date, "Pro-note date", false), ack_date: validDate(l.ack_date, "Ack date", false), remarks: l.remarks || null,
      pronote_years: Number(l.pronote_years || 3), uid: l.uid || genUid(), updated_at: l.updated_at || null }));
    const lids = new Set(loans.map(l => l.id));
    loans.forEach(l => { if (!pids.has(l.party_id)) throw bad(`File is inconsistent: loan ${l.code} has no party`); });
    const receipts = (b.receipts || []).map(r => ({ id: Number(r.id), date: validDate(r.date, "Receipt date"), loan_id: Number(r.loan_id),
      amount: Number(r.amount), tds: Number(r.tds || 0), nature: r.nature, mode: r.mode || null, ref: r.ref || null, ack: r.ack ? 1 : 0, remarks: r.remarks || null,
      uid: r.uid || genUid(), updated_at: r.updated_at || null }));
    receipts.forEach(r => { if (!lids.has(r.loan_id)) throw bad("File is inconsistent: a receipt has no loan"); });
    const records = (b.records || []).filter(r => MODULES.includes(r.module)).map(r => Object.assign({}, r, { id: Number(r.id), uid: r.uid || genUid() }));
    D.parties = parties; D.loans = loans; D.receipts = receipts; D.records = records;
    D.seq = { record: Math.max(0, ...records.map(r => r.id)), party: Math.max(0, ...parties.map(p => p.id)), loan: Math.max(0, ...loans.map(l => l.id)), receipt: Math.max(0, ...receipts.map(r => r.id)) };
    for (const k of EXPORT_SETTINGS) if (b.settings && k in b.settings) D.settings[k] = String(b.settings[k] || "");
  }

  // ------------------------------------------------------------ router (same paths as the PC server)
  async function call(path, body) {
    const D0 = await loadDB();
    if (path === "/api/status") return { setup_needed: !D0.settings.password_hash, logged_in: loggedIn() && !!D0.settings.password_hash };
    if (path === "/api/setup") {
      if (D0.settings.password_hash) throw bad("Password already set");
      if ((body.password || "").length < 6) throw bad("Password must be at least 6 characters");
      const D = clone(D0); D.settings.password_hash = await hashPw(body.password); await saveDB(D);
      sessionStorage.setItem("lt_unlocked", "1"); return { ok: true };
    }
    if (path === "/api/login") {
      if (await checkPw(body.password || "", D0.settings.password_hash)) { sessionStorage.setItem("lt_unlocked", "1"); return { ok: true }; }
      await new Promise(r => setTimeout(r, 800));
      throw bad("Wrong password");
    }
    if (path === "/api/logout") { sessionStorage.removeItem("lt_unlocked"); return { ok: true }; }
    if (!loggedIn()) throw bad("Please log in", 401);

    if (path === "/api/data") return compute(D0);
    if (path === "/api/export-all") return exportAll(D0);

    const D = clone(D0);
    if (path === "/api/change-password") {
      if (!(await checkPw(body.old || "", D.settings.password_hash))) throw bad("Current password is wrong");
      if ((body.new || "").length < 6) throw bad("New password must be at least 6 characters");
      D.settings.password_hash = await hashPw(body.new);
    } else if (path === "/api/party") saveParty(D, body);
    else if (path === "/api/loan") saveLoan(D, body);
    else if (path === "/api/receipt") saveReceipt(D, body);
    else if (path === "/api/delete") del(D, body.kind, body.id);
    else if (path === "/api/import") importAll(D, body);
    else if (path === "/api/record") saveRecord(D, body);
    else if (path === "/api/snooze") {
      if (!body.key) throw bad("Missing reminder");
      const until = validDate(body.until, "Remind date");
      let sn = {}; try { sn = JSON.parse(D.settings.snoozes || "{}"); } catch (e) {}
      const t = today();
      for (const k of Object.keys(sn)) if (!(sn[k] > t)) delete sn[k];
      sn[body.key] = until;
      D.settings.snoozes = JSON.stringify(sn);
    }
    else if (path === "/api/backup-done") D.settings.last_backup_at = new Date().toISOString().slice(0, 19);
    else if (path === "/api/settings") {
      for (const k of EDIT_SETTINGS) if (k in body) {
        let v = txt(body[k]) || "";
        if (k === "as_on_date" && v) v = validDate(v, "As-on date");
        if (["day_basis", "due_alert_days", "pronote_warn_days"].includes(k) && v) v = String(Math.trunc(num(v, k)));
        D.settings[k] = v;
      }
    } else throw bad("Not found", 404);
    await saveDB(D);
    return { ok: true };
  }

  window.LocalBackend = { call, _compute: compute, _load: loadDB };
})();
