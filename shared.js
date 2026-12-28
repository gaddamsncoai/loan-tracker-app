/* Loan & Investment Tracker - shared logic for the PC and phone versions.
 * Section definitions (insurance, deposits, taxes, mutual funds, bonds, follow-ups),
 * their calculations, and the reminder list. No network access, no storage here.
 */
"use strict";
(function (root) {
  // ------------------------------------------------------------ helpers
  const FM = { "Monthly": 1, "Every 2 months": 2, "Quarterly": 3, "Half-yearly": 6, "Yearly": 12 };
  function parse(s) { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return { y, m, d }; }
  function iso(y, m, d) { return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`; }
  function addMonths(s, n) {
    const p = parse(s), t = p.m - 1 + n;
    const y = p.y + Math.floor(t / 12), m = ((t % 12) + 12) % 12 + 1;
    return iso(y, m, Math.min(p.d, new Date(Date.UTC(y, m, 0)).getUTCDate()));
  }
  function addDays(s, n) { const p = parse(s); return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10); }
  function days(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }
  function inr(n) { n = Number(n || 0); return (n < 0 ? "-" : "") + "₹ " + Math.round(Math.abs(n)).toLocaleString("en-IN"); }
  function dt(s) { if (!s) return "-"; const [y, m, d] = s.slice(0, 10).split("-"); return `${d}-${m}-${y}`; }
  const num = v => { const n = Number(String(v == null ? "" : v).replace(/[,₹\s]/g, "")); return isFinite(n) ? n : 0; };
  const sum = (arr, f) => arr.reduce((a, x) => a + (f(x) || 0), 0);
  /** first date on the schedule start + k*months (k>=1) that is on/after 'from' (and not after 'until') */
  function nextOnSchedule(start, months, from, until) {
    if (!start || !months) return null;
    let k = 1, d = addMonths(start, months);
    while (d < from) { k++; d = addMonths(start, k * months); if (k > 5000) return null; }
    if (until && d > until) return null;
    return d;
  }
  const MODES = ["Cash", "Cheque", "NEFT", "RTGS", "IMPS", "UPI", "ECS / Auto-debit", "Online", "Card", "Adjustment"];

  // ------------------------------------------------------------ section definitions
  // Field types: text, number, date, select, textarea, check, party
  const M = {};

  M.insurance = {
    label: "Insurance", single: "policy", add: "Add policy",
    fields: [
      { name: "party_id", label: "Policy holder (member) *", type: "party", full: true, required: true },
      { name: "category", label: "Category *", type: "select", required: true,
        options: ["Term", "Life", "Health", "Motor – Two wheeler", "Motor – Car / vehicle", "General – Other"] },
      { name: "company", label: "Insurance company *", required: true, placeholder: "LIC, Star Health…" },
      { name: "policy_no", label: "Policy number *", required: true },
      { name: "plan", label: "Plan name / Table & term", placeholder: "e.g. Jeevan Anand 915 / 21 yrs" },
      { name: "policy_date", label: "Policy date (start) *", type: "date", required: true },
      { name: "end_date", label: "Maturity / expiry date", type: "date", hint: "For health and motor policies: the renewal (expiry) date" },
      { name: "sum_assured", label: "Sum assured / cover (₹)", type: "number" },
      { name: "premium", label: "Premium amount (₹)", type: "number" },
      { name: "frequency", label: "Premium payable", type: "select", options: ["Yearly", "Half-yearly", "Quarterly", "Monthly", "Single"], default: "Yearly" },
      { name: "next_due", label: "Next premium due date", type: "date", hint: "Moves forward automatically when you record a premium" },
      { name: "pay_mode", label: "Mode of payment", type: "select", options: MODES },
      { name: "vehicle_no", label: "Vehicle number", showIf: d => /Motor|General/.test(d.category || "") },
      { name: "nominee", label: "Nominee" },
      { name: "agent", label: "Agent / advisor" },
      { name: "agent_phone", label: "Agent phone number", type: "tel" },
      { name: "status", label: "Status", type: "select", options: ["Active", "Lapsed", "Surrendered", "Matured", "Claimed", "Closed"], default: "Active", blank: false },
      { name: "remarks", label: "Remarks", type: "textarea", full: true },
    ],
    entry: { label: "Premium paid", button: "+ Premium paid", advance: r => r.frequency !== "Single" && FM[r.frequency],
      fields: r => [
        { name: "date", label: "Date paid *", type: "date", required: true },
        { name: "amount", label: "Amount (₹) *", type: "number", required: true, default: r.premium },
        { name: "mode", label: "Mode", type: "select", options: MODES, default: r.pay_mode },
        { name: "ref", label: "Receipt / transaction no" },
        { name: "remarks", label: "Remarks", full: true },
      ] },
    compute(r, c) {
      const f = FM[r.frequency] || 0;
      const active = r.status === "Active" && (!r.end_date || r.end_date >= c.today);
      const annual = r.frequency === "Single" ? 0 : num(r.premium) * (f ? 12 / f : 1);
      const dues = [];
      if (active && r.next_due && r.frequency !== "Single" && (!r.end_date || r.next_due <= r.end_date))
        dues.push({ kind: "premium", date: r.next_due, window: c.otherDays, title: "Premium due",
          text: `${r.category} policy ${r.policy_no} (${r.company}): premium ${inr(r.premium)} due on ${dt(r.next_due)}.` });
      if (r.status === "Active" && r.end_date && r.next_due !== r.end_date)
        dues.push({ kind: "end", date: r.end_date, window: c.maturityDays, weekly: true,
          title: /Health|Motor|General/.test(r.category) ? "Policy renewal" : "Policy maturity",
          text: `${r.category} policy ${r.policy_no} (${r.company}) ${/Health|Motor|General/.test(r.category) ? "expires" : "matures"} on ${dt(r.end_date)}.` });
      return {
        active, annual, title: `${r.category} · ${r.company}`, sub: `Policy ${r.policy_no}${r.plan ? " · " + r.plan : ""}${r.vehicle_no ? " · " + r.vehicle_no : ""}`,
        pill: active ? ["Active", "ok"] : [r.status === "Active" ? "Ended" : r.status, "grey"],
        lines: [["Sum assured", inr(r.sum_assured)], ["Premium", `${inr(r.premium)} ${r.frequency || ""}`], ["Next premium due", dt(r.next_due)],
          ...(r.agent || r.agent_phone ? [["Agent", [r.agent, r.agent_phone].filter(Boolean).join(" · ")]] : []),
          ["Policy date", dt(r.policy_date)], ["Maturity / expiry", dt(r.end_date)], ["Premiums recorded", `${(r.entries || []).length} · ${inr(sum(r.entries || [], e => num(e.amount)))}`]],
        dues,
      };
    },
  };

  M.deposits = {
    label: "Deposits", single: "deposit", add: "Add deposit",
    fields: [
      { name: "type", label: "Type *", type: "select", required: true, options: ["FD", "RD", "Monthly Income Scheme", "Other deposit"], default: "FD" },
      { name: "party_id", label: "Depositor (party / member) *", type: "party", required: true },
      { name: "bank", label: "Bank / post office *", required: true },
      { name: "branch", label: "Branch" },
      { name: "cert_no", label: "Certificate / receipt no" },
      { name: "account_no", label: "Account no" },
      { name: "deposit_date", label: "Date of deposit *", type: "date", required: true },
      { name: "maturity_date", label: "Date of maturity", type: "date" },
      { name: "renewal_date", label: "Renewal date", type: "date", hint: "Date by which the deposit has to be renewed (reminder given)" },
      { name: "amount", label: "Amount (₹) * (RD: monthly instalment)", type: "number", required: true },
      { name: "rate", label: "Interest rate % per year", type: "number" },
      { name: "payout", label: "Interest period", type: "select", options: ["Cumulative (on maturity)", "Monthly", "Quarterly", "Half-yearly", "Yearly"], default: "Cumulative (on maturity)" },
      { name: "maturity_amount", label: "Maturity amount (₹)", type: "number", hint: "As per bank receipt. If left blank, FD maturity is estimated (quarterly compounding)." },
      { name: "next_due", label: "Next instalment date", type: "date", showIf: d => d.type === "RD", hint: "Moves forward by a month when you record an instalment" },
      { name: "opening_paid", label: "Amount already paid before this entry (₹)", type: "number", showIf: d => d.type === "RD", hint: "For an RD that started earlier; later instalments are added as entries" },
      { name: "joint_holder", label: "Joint holder" },
      { name: "nominee", label: "Nominee" },
      { name: "status", label: "Status", type: "select", options: ["Active", "Matured", "Renewed", "Closed"], default: "Active", blank: false },
      { name: "renewal_details", label: "Renewal details", type: "textarea", full: true },
      { name: "remarks", label: "Remarks", type: "textarea", full: true },
    ],
    entry: { label: "Instalment / interest / maturity", button: "+ Entry", advance: r => r.type === "RD" && r.next_due ? 1 : 0,
      fields: r => [
        { name: "kind", label: "Type *", type: "select", required: true, blank: false,
          options: r.type === "RD" ? ["Instalment paid", "Interest received", "Maturity received", "Other"] : ["Interest received", "Maturity received", "Other"] },
        { name: "date", label: "Date *", type: "date", required: true },
        { name: "amount", label: "Amount (₹) *", type: "number", required: true, default: r.type === "RD" ? r.amount : "" },
        { name: "tds", label: "TDS deducted (₹)", type: "number" },
        { name: "remarks", label: "Remarks", full: true },
      ] },
    compute(r, c) {
      const active = r.status === "Active";
      const E = r.entries || [];
      const principal = r.type === "RD" ? num(r.opening_paid) + sum(E.filter(e => e.kind === "Instalment paid"), e => num(e.amount)) : num(r.amount);
      let mat = num(r.maturity_amount), est = false;
      if (!mat && r.type === "FD" && /Cumulative/.test(r.payout || "") && r.rate && r.maturity_date) {
        mat = num(r.amount) * Math.pow(1 + num(r.rate) / 400, 4 * days(r.deposit_date, r.maturity_date) / 365); est = true;
      } else if (!mat && r.type === "RD" && r.rate && r.maturity_date) {
        const n = Math.round(days(r.deposit_date, r.maturity_date) / 30.4375);
        for (let k = 1; k <= n; k++) mat += num(r.amount) * Math.pow(1 + num(r.rate) / 400, 4 * k / 12);
        est = true;
      } else if (!mat && r.type !== "RD" && !/Cumulative/.test(r.payout || "")) mat = num(r.amount);
      const pf = FM[r.payout] || 0;
      const nextInt = active && pf ? nextOnSchedule(r.deposit_date, pf, c.today, r.maturity_date) : null;
      const dues = [];
      if (active && r.maturity_date)
        dues.push({ kind: "maturity", date: r.maturity_date, window: c.maturityDays, weekly: true, title: "Deposit maturity",
          text: `${r.type}${r.cert_no || r.account_no ? " " + (r.cert_no || r.account_no) : ""} at ${r.bank} ${r.maturity_date < c.today ? "matured on" : "matures on"} ${dt(r.maturity_date)}${mat ? ", about " + inr(mat) : ""}. Renew or close.` });
      if (active && r.renewal_date && r.renewal_date !== r.maturity_date)
        dues.push({ kind: "renewal", date: r.renewal_date, window: c.maturityDays, weekly: true, title: "Deposit renewal",
          text: `${r.type} at ${r.bank} to be renewed by ${dt(r.renewal_date)}.` });
      if (active && r.type === "RD" && r.next_due)
        dues.push({ kind: "instalment", date: r.next_due, window: c.otherDays, title: "RD instalment",
          text: `RD${r.account_no || r.cert_no ? " " + (r.account_no || r.cert_no) : ""} at ${r.bank}: instalment ${inr(r.amount)} due on ${dt(r.next_due)}.` });
      return {
        active, principal, maturity: mat, title: `${r.type} · ${r.bank}`, sub: [r.cert_no && "Cert " + r.cert_no, r.account_no && "A/c " + r.account_no].filter(Boolean).join(" · "),
        pill: active ? (r.maturity_date && r.maturity_date < c.today ? ["Matured – act", "bad"] : ["Active", "ok"]) : [r.status, "grey"],
        lines: [[r.type === "RD" ? "Instalment" : "Amount", inr(r.amount)], ...(r.type === "RD" ? [["Paid so far", inr(principal)]] : []),
          ["Rate", r.rate ? r.rate + "%" : "-"], ["Interest", r.payout || "-"], ["Deposit date", dt(r.deposit_date)], ["Maturity date", dt(r.maturity_date)],
          ["Maturity amount", mat ? inr(mat) + (est ? " (est.)" : "") : "-"], ...(nextInt ? [["Next interest", dt(nextInt)]] : []),
          ...(r.type === "RD" ? [["Next instalment", dt(r.next_due)]] : []), ...(r.renewal_date ? [["Renewal date", dt(r.renewal_date)]] : []),
          ["Interest received", inr(sum(E.filter(e => e.kind === "Interest received"), e => num(e.amount) + num(e.tds)))]],
        dues,
      };
    },
  };

  M.taxes = {
    label: "Taxes", single: "tax", add: "Add tax",
    fields: [
      { name: "tax_type", label: "Tax type *", type: "select", required: true, options: ["Property tax", "Water tax", "Sewerage tax", "Professional tax", "Other"] },
      { name: "party_id", label: "Party / owner *", type: "party", required: true },
      { name: "pt_no", label: "PT number (enrolment / registration)", showIf: d => d.tax_type === "Professional tax" },
      { name: "assessment_no", label: "Assessment / account no", showIf: d => d.tax_type !== "Professional tax" },
      { name: "authority", label: "Municipality / authority" },
      { name: "ward_no", label: "Ward no" },
      { name: "address", label: "Address of property", type: "textarea", full: true },
      { name: "amount", label: "Usual amount (₹)", type: "number" },
      { name: "period", label: "Payable", type: "select", options: ["Yearly", "Half-yearly", "Quarterly", "Monthly"], default: "Yearly" },
      { name: "next_due", label: "Next due date *", type: "date", required: true },
      { name: "pay_mode", label: "Usual mode of payment", type: "select", options: MODES },
      { name: "status", label: "Status", type: "select", options: ["Active", "Closed"], default: "Active", blank: false },
      { name: "remarks", label: "Remarks", type: "textarea", full: true },
    ],
    entry: { label: "Payment", button: "+ Payment", advance: r => FM[r.period] || 12,
      fields: r => [
        { name: "date", label: "Date of payment *", type: "date", required: true },
        { name: "amount", label: "Amount (₹) *", type: "number", required: true, default: r.amount },
        { name: "mode", label: "Mode of payment", type: "select", options: MODES, default: r.pay_mode },
        { name: "ref", label: "Receipt / challan no" },
        { name: "for_period", label: "For period", placeholder: "e.g. 2026-27 first half" },
      ] },
    compute(r, c) {
      const active = r.status !== "Closed";
      const E = (r.entries || []).slice().sort((a, b) => a.date.localeCompare(b.date));
      const last = E[E.length - 1];
      const dues = active && r.next_due ? [{ kind: "due", date: r.next_due, window: c.otherDays, title: r.tax_type + " due",
        text: `${r.tax_type}${r.pt_no ? " (PT no " + r.pt_no + ")" : r.assessment_no ? " (assessment " + r.assessment_no + ")" : ""}: ${inr(r.amount)} due on ${dt(r.next_due)}.` }] : [];
      return {
        active, title: r.tax_type, sub: [r.pt_no && "PT no " + r.pt_no, r.assessment_no && "Assessment " + r.assessment_no, r.ward_no && "Ward " + r.ward_no, r.authority].filter(Boolean).join(" · "),
        pill: !active ? ["Closed", "grey"] : r.next_due && r.next_due < c.today ? ["Overdue", "bad"] : ["Active", "ok"],
        lines: [["Amount", `${inr(r.amount)} ${r.period || ""}`], ["Next due", dt(r.next_due)], ["Last paid", last ? `${dt(last.date)} · ${inr(last.amount)}` : "-"],
          ["Property", r.address || "-"]],
        dues,
      };
    },
  };

  M.mutualfunds = {
    label: "Mutual funds", single: "fund", add: "Add fund / folio",
    fields: [
      { name: "party_id", label: "Investor *", type: "party", required: true },
      { name: "amc", label: "Fund house / company *", required: true },
      { name: "scheme", label: "Scheme name *", required: true, full: true },
      { name: "folio_no", label: "Folio no" },
      { name: "isin", label: "ISIN" },
      { name: "ucc_no", label: "UCC no" },
      { name: "kyc", label: "KYC", type: "select", options: ["Done", "Pending", "On hold"], default: "Done" },
      { name: "plan_type", label: "Investment type", type: "select", options: ["Lumpsum", "SIP"], default: "SIP", blank: false },
      { name: "sip_amount", label: "SIP amount (₹)", type: "number" },
      { name: "sip_day", label: "SIP date (day of month, 1-28)", type: "number" },
      { name: "sip_start", label: "SIP start date", type: "date" },
      { name: "sip_end", label: "SIP end date", type: "date" },
      { name: "nominee", label: "Nominee" },
      { name: "status", label: "Status", type: "select", options: ["Active", "SIP stopped", "Redeemed"], default: "Active", blank: false },
      { name: "remarks", label: "Remarks", type: "textarea", full: true },
    ],
    entry: { label: "Transaction", button: "+ Transaction", advance: () => 0,
      fields: r => [
        { name: "kind", label: "Type *", type: "select", required: true, blank: false, options: ["SIP instalment", "Lumpsum purchase", "Redemption", "Dividend / IDCW"],
          default: r.plan_type === "SIP" ? "SIP instalment" : "Lumpsum purchase" },
        { name: "date", label: "Date *", type: "date", required: true },
        { name: "amount", label: "Amount (₹) *", type: "number", required: true, default: r.plan_type === "SIP" ? r.sip_amount : "" },
        { name: "nav", label: "NAV (₹)", type: "number" },
        { name: "units", label: "Units", type: "number", hint: "Left blank, worked out as amount ÷ NAV" },
        { name: "remarks", label: "Remarks", full: true },
      ] },
    compute(r, c) {
      const E = r.entries || [];
      const buy = E.filter(e => /SIP|Lumpsum/.test(e.kind)), red = E.filter(e => e.kind === "Redemption");
      const units = sum(buy, e => num(e.units)) - sum(red, e => num(e.units));
      const invested = sum(buy, e => num(e.amount)) - sum(red, e => num(e.amount));
      const value = null;
      const active = r.status !== "Redeemed";
      const dues = [];
      let nextSip = null;
      if (r.status === "Active" && r.plan_type === "SIP" && r.sip_day) {
        const day = Math.min(28, Math.max(1, Math.round(num(r.sip_day))));
        const p = parse(c.today);
        nextSip = iso(p.y, p.m, day);
        if (nextSip < c.today) nextSip = addMonths(nextSip, 1);
        if (r.sip_start && nextSip < r.sip_start) nextSip = r.sip_start;
        if (r.sip_end && nextSip > r.sip_end) nextSip = null;
        if (nextSip) dues.push({ kind: "sip", date: nextSip, window: Math.min(3, c.otherDays), title: "SIP debit",
          text: `SIP ${inr(r.sip_amount)} in ${r.scheme} on ${dt(nextSip)}. Keep bank balance ready.` });
        if (r.sip_end) dues.push({ kind: "sipend", date: r.sip_end, window: c.maturityDays, weekly: true, title: "SIP ending",
          text: `SIP in ${r.scheme} ends on ${dt(r.sip_end)}. Renew if needed.` });
      }
      if (active && r.kyc && r.kyc !== "Done")
        dues.push({ kind: "kyc", date: c.today, window: 0, weekly: true, title: "KYC " + r.kyc.toLowerCase(), text: `KYC is ${r.kyc} for ${r.folio_no ? "folio " + r.folio_no : r.scheme} (${r.amc}).` });
      return {
        active, units, invested, value, title: r.scheme, sub: [r.amc, r.folio_no && "Folio " + r.folio_no, r.plan_type].filter(Boolean).join(" · "),
        pill: r.status === "Active" ? [r.plan_type === "SIP" ? "SIP" : "Lumpsum", "ok"] : [r.status, "grey"],
        lines: [["Invested (net)", inr(invested)], ["Units", units ? units.toFixed(3) : "-"],
          ...(r.plan_type === "SIP" ? [["SIP", `${inr(r.sip_amount)} on day ${r.sip_day || "-"}`], ["Next SIP", dt(nextSip)]] : []),
          ["KYC", r.kyc || "-"], ["ISIN / UCC", [r.isin, r.ucc_no].filter(Boolean).join(" / ") || "-"]],
        dues,
      };
    },
  };

  M.bonds = {
    label: "Bonds", single: "bond", add: "Add bond",
    fields: [
      { name: "party_id", label: "Holder *", type: "party", required: true },
      { name: "bond_name", label: "Name of bond / issuer *", required: true, full: true },
      { name: "cert_no", label: "Certificate no" },
      { name: "isin", label: "ISIN" },
      { name: "issue_date", label: "Issue date *", type: "date", required: true },
      { name: "maturity_date", label: "Date of maturity", type: "date" },
      { name: "units", label: "Units", type: "number" },
      { name: "amount", label: "Amount invested / face value (₹) *", type: "number", required: true },
      { name: "rate", label: "Rate of interest % per year", type: "number" },
      { name: "int_freq", label: "Interest payable", type: "select", options: ["Yearly", "Half-yearly", "Quarterly", "Monthly", "Cumulative (on maturity)"], default: "Yearly" },
      { name: "holding", label: "Held in", type: "select", options: ["Demat", "Physical certificate"] },
      { name: "status", label: "Status", type: "select", options: ["Active", "Matured", "Sold"], default: "Active", blank: false },
      { name: "remarks", label: "Remarks", type: "textarea", full: true },
    ],
    entry: { label: "Interest / maturity received", button: "+ Received", advance: () => 0,
      fields: r => [
        { name: "kind", label: "Type *", type: "select", required: true, blank: false, options: ["Interest received", "Maturity received", "Other"] },
        { name: "date", label: "Date *", type: "date", required: true },
        { name: "amount", label: "Amount received (₹) *", type: "number", required: true },
        { name: "tds", label: "TDS deducted (₹)", type: "number" },
        { name: "remarks", label: "Remarks", full: true },
      ] },
    compute(r, c) {
      const active = r.status === "Active";
      const f = FM[r.int_freq] || 0;
      const per = f ? num(r.amount) * num(r.rate) / 100 * f / 12 : 0;
      const nextInt = active && f ? nextOnSchedule(r.issue_date, f, c.today, r.maturity_date) : null;
      const E = r.entries || [];
      const dues = [];
      if (nextInt) dues.push({ kind: "interest", date: nextInt, window: c.otherDays, title: "Bond interest",
        text: `${r.bond_name}: interest about ${inr(per)} due on ${dt(nextInt)}. Check it is credited.` });
      if (active && r.maturity_date) dues.push({ kind: "maturity", date: r.maturity_date, window: c.maturityDays, weekly: true, title: "Bond maturity",
        text: `${r.bond_name} ${r.maturity_date < c.today ? "matured on" : "matures on"} ${dt(r.maturity_date)}: ${inr(r.amount)}.` });
      return {
        active, title: r.bond_name, sub: [r.cert_no && "Cert " + r.cert_no, r.isin, r.holding].filter(Boolean).join(" · "),
        pill: active ? ["Active", "ok"] : [r.status, "grey"],
        lines: [["Amount", inr(r.amount)], ["Units", r.units || "-"], ["Rate", r.rate ? r.rate + "% " + (r.int_freq || "") : "-"],
          ["Interest per period", per ? inr(per) : "-"], ["Next interest", dt(nextInt)], ["Issue date", dt(r.issue_date)], ["Maturity", dt(r.maturity_date)],
          ["Interest received", inr(sum(E.filter(e => e.kind === "Interest received"), e => num(e.amount) + num(e.tds)))]],
        dues,
      };
    },
  };

  M.followups = {
    label: "Follow-ups", single: "follow-up", add: "Add follow-up",
    fields: [
      { name: "title", label: "What to follow up *", required: true, full: true, placeholder: "e.g. Electricity bill – house" },
      { name: "category", label: "Category", type: "select", options: ["Electricity", "Water", "Gas", "Phone / internet", "Rent", "Licence / registration renewal", "Vehicle (PUC, permit)", "Other"] },
      { name: "party_id", label: "Name of (party / member)", type: "party" },
      { name: "ref_no", label: "Consumer / service / account no" },
      { name: "next_due", label: "Due date *", type: "date", required: true },
      { name: "repeat", label: "Repeats", type: "select", options: ["Once", "Monthly", "Every 2 months", "Quarterly", "Half-yearly", "Yearly"], default: "Monthly", blank: false },
      { name: "amount", label: "Usual amount (₹)", type: "number" },
      { name: "status", label: "Status", type: "select", options: ["Active", "Done"], default: "Active", blank: false },
      { name: "remarks", label: "Remarks", type: "textarea", full: true },
    ],
    entry: { label: "Paid / done", button: "+ Paid / done", advance: r => FM[r.repeat] || 0,
      fields: r => [
        { name: "date", label: "Date *", type: "date", required: true },
        { name: "amount", label: "Amount (₹)", type: "number", default: r.amount },
        { name: "mode", label: "Mode", type: "select", options: MODES },
        { name: "ref", label: "Receipt / ref no" },
      ] },
    compute(r, c) {
      const active = r.status !== "Done";
      const dues = active && r.next_due ? [{ kind: "due", date: r.next_due, window: c.otherDays, title: r.category || "Follow-up",
        text: `${r.title}${r.ref_no ? " (" + r.ref_no + ")" : ""}${r.amount ? ", " + inr(r.amount) : ""}: due on ${dt(r.next_due)}.` }] : [];
      return {
        active, title: r.title, sub: [r.category, r.ref_no].filter(Boolean).join(" · "),
        pill: !active ? ["Done", "grey"] : r.next_due < c.today ? ["Overdue", "bad"] : ["Active", "ok"],
        lines: [["Due date", dt(r.next_due)], ["Repeats", r.repeat || "-"], ["Amount", r.amount ? inr(r.amount) : "-"],
          ["Last done", (r.entries || []).length ? dt((r.entries || []).map(e => e.date).sort().slice(-1)[0]) : "-"]],
        dues,
      };
    },
  };

  // ------------------------------------------------------------ compute all sections
  function context(D) {
    return { today: D.dashboard.as_on, otherDays: num(D.settings.other_alert_days || 7), maturityDays: num(D.settings.maturity_alert_days || 30) };
  }
  function computeModules(D) {
    const c = context(D), pmap = {};
    (D.parties || []).forEach(p => pmap[p.id] = p);
    const out = {};
    for (const k of Object.keys(M)) out[k] = [];
    for (const r of D.records || []) {
      if (!M[r.module]) continue;
      let x;
      try { x = M[r.module].compute(r, c); } catch (e) { x = { active: false, title: "?", sub: String(e), pill: ["Error", "bad"], lines: [], dues: [] }; }
      x.rec = r; x.party = pmap[Number(r.party_id)] || null; x.party_name = x.party ? x.party.name : "";
      out[r.module].push(x);
    }
    return out;
  }

  // ------------------------------------------------------------ reminders (loans + all sections)
  function buildReminders(D, mods) {
    const t = D.dashboard.as_on;
    let sn = {}; try { sn = JSON.parse(D.settings.snoozes || "{}"); } catch (e) {}
    const due = num(D.settings.due_alert_days || 7);
    const out = [];
    for (const l of D.loans || []) {
      if (l.closed) continue;
      const taken = l.direction === "taken";
      if (!taken && ["Renew pro-note", "Time-barred", "Pro-note date missing"].includes(l.pronote_status)) {
        const key = `pn:${l.id}:${l.limitation_expiry || "none"}`;
        const text = l.pronote_status === "Pro-note date missing" ? `Pro-note date not entered for ${l.code}. Enter it so expiry can be tracked.`
          : l.days_left < 0 ? `Pro-note of ${l.code} expired on ${dt(l.limitation_expiry)} (${-l.days_left} days ago). Consult before taking a fresh note or acknowledgement.`
          : `Pro-note of ${l.code} expires on ${dt(l.limitation_expiry)}: ${l.days_left} days left. Get a renewal or signed acknowledgement.`;
        out.push({ key, kind: "pronote", bad: l.days_left == null || l.days_left < 15, loan: l, who: l.party_name, title: "Pro-note renewal", text, date: l.limitation_expiry || t,
                   snoozeTo: addDays(t, 7), snoozeLabel: "Remind next week" });
      }
      if (l.interest_status === "Overdue") {
        out.push({ key: `io:${l.id}`, kind: "overdue", bad: true, loan: l, who: l.party_name, title: taken ? "Interest payable overdue" : "Interest overdue", date: l.last_due || t,
                   text: `${inr(l.interest_overdue)} interest ${taken ? "payable to creditor" : "overdue"} on ${l.code} (due up to ${dt(l.last_due)}).`,
                   snoozeTo: addDays(t, 7), snoozeLabel: "Remind next week" });
      }
      if (l.next_due && days(t, l.next_due) <= due) {
        const est = l.principal_os * l.rate / 100 * (FM[l.frequency] || 1) / 12, dd = days(t, l.next_due);
        out.push({ key: `id:${l.id}:${l.next_due}`, kind: "due", bad: false, loan: l, who: l.party_name, date: l.next_due,
                   title: (taken ? "Interest payable " : "Interest due ") + (dd === 0 ? "today" : "soon"),
                   text: `Interest on ${l.code} ${taken ? "payable" : "due"} ${dd === 0 ? "today" : "on " + dt(l.next_due) + " (in " + dd + " days)"}, about ${inr(est)}.`,
                   snoozeTo: dd > 0 ? l.next_due : addDays(t, 1), snoozeLabel: dd > 0 ? "Remind on due date" : "Remind tomorrow" });
      }
    }
    for (const k of Object.keys(mods || {})) for (const x of mods[k]) for (const d of x.dues || []) {
      const dd = days(t, d.date);
      if (dd > d.window) continue;
      const overdue = dd < 0;
      const weekly = overdue || d.weekly;
      out.push({ key: `${k}:${x.rec.id}:${d.kind}:${d.date}`, kind: k, bad: overdue, rec: x.rec, module: k, who: x.party_name, date: d.date,
                 title: overdue ? d.title + " – overdue" : d.title, text: d.text,
                 snoozeTo: weekly ? addDays(t, 7) : dd > 0 ? d.date : addDays(t, 1),
                 snoozeLabel: weekly ? "Remind next week" : dd > 0 ? "Remind on due date" : "Remind tomorrow" });
    }
    out.forEach(r => r.hidden = sn[r.key] > t);
    out.sort((a, b) => (b.bad - a.bad) || a.date.localeCompare(b.date));
    return out;
  }

  /** Everything falling due between today and today+n days (for the dashboard table and calendar file). */
  function upcoming(D, mods, n) {
    const t = D.dashboard.as_on, end = addDays(t, n), list = [];
    for (const l of D.loans || []) if (!l.closed && l.next_due && l.next_due <= end)
      list.push({ date: l.next_due, section: l.direction === "taken" ? "Loan creditors" : "Loan debtors", who: l.party_name, what: `Interest ${l.direction === "taken" ? "payable" : "due"} – ${l.code}` });
    for (const k of Object.keys(mods)) for (const x of mods[k]) for (const d of x.dues || [])
      if (d.date >= t && d.date <= end && d.kind !== "kyc") list.push({ date: d.date, section: M[k].label, who: x.party_name, what: d.title + " – " + x.title });
    return list.sort((a, b) => a.date.localeCompare(b.date));
  }


  // ------------------------------------------------------------ merge two data files (PC ⇄ phone)
  /** Natural keys used when an item has no lasting id yet (entered before ids existed, or typed on both devices). */
  const norm = v => String(v == null ? "" : v).trim().toLowerCase().replace(/\s+/g, " ");
  const REC_KEYS = {
    insurance: r => [r.company, r.policy_no],
    deposits: r => [r.type, r.bank, r.cert_no, r.account_no, r.deposit_date],
    taxes: r => [r.tax_type, r.pt_no, r.assessment_no],
    mutualfunds: r => [r.amc, r.scheme, r.folio_no],
    bonds: r => [r.bond_name, r.cert_no, r.issue_date],
    followups: r => [r.title, r.ref_no],
  };
  /**
   * Adds the incoming file's items to this device's data without removing anything.
   * - An item already here (same lasting id, or same natural key) is not duplicated.
   *   If the file's copy was changed more recently, its details are taken; otherwise this device's are kept.
   * - New items get new numbers here, and their links (party, loan) are re-pointed.
   * - Payment / premium / instalment entries of policies, deposits etc. are combined.
   * Returns { data, report }.
   */
  function mergeData(local, inc) {
    const D = JSON.parse(JSON.stringify(local)), I = JSON.parse(JSON.stringify(inc));
    ["parties", "loans", "receipts", "records"].forEach(k => { D[k] = D[k] || []; I[k] = I[k] || []; });
    const rep = { added: { parties: 0, loans: 0, receipts: 0, records: 0, entries: 0 }, updated: 0, same: 0 };
    const newer = (a, b) => (a.updated_at || "") > (b.updated_at || "");
    const maxId = arr => arr.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
    const freeCode = (arr, code, prefix) => {
      if (!arr.some(x => x.code === code)) return code;
      const nums = arr.map(x => x.code).filter(c => c && c.startsWith(prefix) && /^\d+$/.test(c.slice(prefix.length))).map(c => Number(c.slice(prefix.length)));
      return prefix + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, "0");
    };
    // Each item on this device can be matched only once, so two genuinely identical entries
    // (e.g. two equal receipts on the same day) are both kept. Items added by this merge are never matched again.
    const used = new Set();
    const find = (arr, x, keyFn) => {
      let m = arr.find(y => x.uid && y.uid === x.uid && !used.has(y));
      if (!m) { const k = keyFn(x); m = arr.find(y => !used.has(y) && keyFn(y) === k); }
      if (m) { used.add(m); if (!m.uid && x.uid) m.uid = x.uid; }   // from now on both devices know it by the same id
      return m;
    };
    const fresh = x => { used.add(x); return x; };
    // a newer change is copied only for the very same item (same lasting id); an item that merely looks
    // the same (e.g. a party typed separately on both devices) keeps this device's details
    const same = (x, m) => x.uid && m.uid === x.uid;
    const copyInto = (dst, src, keep) => { for (const k of Object.keys(src)) if (!keep.includes(k)) dst[k] = src[k]; };

    // parties: same lasting id, or same name
    const pmap = {}; let pid = maxId(D.parties);
    for (const p of I.parties) {
      const m = find(D.parties, p, y => norm(y.name));
      if (m) {
        pmap[p.id] = m.id;
        if (same(p, m) && newer(p, m)) { copyInto(m, p, ["id", "code"]); rep.updated++; } else rep.same++;
      } else {
        const n = Object.assign({}, p, { id: ++pid, code: freeCode(D.parties, p.code, "P") });
        D.parties.push(fresh(n)); pmap[p.id] = n.id; rep.added.parties++;
      }
    }
    // loans: same lasting id, or same party + type + date + amount
    const lkey = l => [l.party_id, l.direction || "given", l.date_given, Number(l.amount)].join("|");
    const lmap = {}; let lid = maxId(D.loans);
    for (const l0 of I.loans) {
      const l = Object.assign({}, l0, { party_id: pmap[l0.party_id] });
      const m = find(D.loans, l, lkey);
      if (m) {
        lmap[l0.id] = m.id;
        if (same(l, m) && newer(l, m)) { copyInto(m, l, ["id", "code"]); rep.updated++; } else rep.same++;
      } else {
        const n = Object.assign({}, l, { id: ++lid, code: freeCode(D.loans, l.code, l.direction === "taken" ? "B" : "L") });
        D.loans.push(fresh(n)); lmap[l0.id] = n.id; rep.added.loans++;
      }
    }
    // receipts / payments: same lasting id, or same loan + date + amount + nature + ref
    const rkey = r => [r.loan_id, r.date, Number(r.amount), Number(r.tds || 0), r.nature, norm(r.ref)].join("|");
    let rid = maxId(D.receipts);
    for (const r0 of I.receipts) {
      const r = Object.assign({}, r0, { loan_id: lmap[r0.loan_id] });
      const m = find(D.receipts, r, rkey);
      if (m) { if (same(r, m) && newer(r, m)) { copyInto(m, r, ["id"]); rep.updated++; } else rep.same++; }
      else { D.receipts.push(fresh(Object.assign({}, r, { id: ++rid }))); rep.added.receipts++; }
    }
    // insurance, deposits, taxes, funds, bonds, follow-ups
    const ekey = e => [e.date, Number(e.amount || 0), e.kind || ""].join("|");
    let cid = maxId(D.records);
    for (const x0 of I.records) {
      const x = Object.assign({}, x0, x0.party_id ? { party_id: pmap[x0.party_id] } : {});
      const kf = REC_KEYS[x.module] || (() => [x.id]);
      const key = r => r.module + "|" + (r.party_id || "") + "|" + kf(r).map(norm).join("|");
      const m = find(D.records.filter(y => y.module === x.module), x, key);
      if (!m) { D.records.push(fresh(Object.assign({}, x, { id: ++cid }))); rep.added.records++; continue; }
      const mine = (m.entries || []).slice(), theirs = x.entries || [];
      const taken = new Set();   // same entry id, else same date + amount + kind, each matched once
      const add = theirs.filter(e => {
        const f = mine.find(f => !taken.has(f) && e.id != null && f.id === e.id) || mine.find(f => !taken.has(f) && ekey(f) === ekey(e));
        if (f) { taken.add(f); return false; } return true;
      });
      if (same(x, m) && newer(x, m)) { copyInto(m, x, ["id", "module", "entries"]); rep.updated++; }
      else {
        rep.same++;
        // entries came from the other device: carry forward its later due dates too
        if (add.length) for (const k of ["next_due", "end_date"]) if (x[k] && (!m[k] || x[k] > m[k])) m[k] = x[k];
      }
      m.entries = mine.concat(add); rep.added.entries += add.length;
    }
    // reminders set aside on either device stay set aside
    try {
      const a = JSON.parse((D.settings || {}).snoozes || "{}"), b = JSON.parse((I.settings || {}).snoozes || "{}");
      for (const k of Object.keys(b)) if (!(a[k] >= b[k])) a[k] = b[k];
      D.settings = Object.assign({}, D.settings, { snoozes: JSON.stringify(a) });
    } catch (e) {}
    D.format = "loan-tracker"; D.version = 1;
    return { data: D, report: rep };
  }

  root.LTS = { mergeData, MODULES: M, FM, MODES, computeModules, buildReminders, upcoming, addMonths, addDays, days, num, inr, dt };
})(typeof window !== "undefined" ? window : self);
