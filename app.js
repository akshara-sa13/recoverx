/**
 * RecoverX — failed payment recovery agent (fully in-browser).
 *
 * Loop: detect → classify root cause → decide (gated) → execute → measure.
 * Money actions never happen unless a written policy allows them.
 */

const MAX_CHARGE_RETRIES = 3;
const START = new Date("2026-08-25T11:00:00+05:30");

const CAUSES = {
  INSUFFICIENT_FUNDS: {
    label: "Insufficient funds",
    charge: true,
    waitHours: 24,
    success: [0.42, 0.28, 0.12],
  },
  BANK_DOWN: {
    label: "Bank / UPI downtime",
    charge: true,
    waitHours: 1,
    success: [0.72, 0.55, 0.35],
  },
  GATEWAY_TIMEOUT: {
    label: "Gateway timeout",
    charge: true,
    waitHours: 0,
    success: [0.8, 0.5, 0.2],
  },
  USER_DROPPED: {
    label: "Checkout abandoned",
    charge: false,
    waitHours: 0,
    success: [0.31],
  },
  MANDATE_EXPIRED: {
    label: "Mandate expired",
    charge: false,
    waitHours: 0,
    success: [0],
  },
  DUPLICATE: {
    label: "Duplicate request",
    charge: false,
    waitHours: 0,
    success: [0],
  },
  CARD_EXPIRED: {
    label: "Card expired",
    charge: false,
    waitHours: 0,
    success: [0.18],
  },
  ACCOUNT_BLOCKED: {
    label: "Account blocked",
    charge: false,
    waitHours: 0,
    success: [0],
  },
};

const CODE_TO_CAUSE = {
  PAYMENT_DECLINED_INSUFFICIENT_FUNDS: "INSUFFICIENT_FUNDS",
  BANK_UNAVAILABLE: "BANK_DOWN",
  UPI_COLLECT_EXPIRED: "BANK_DOWN",
  GATEWAY_TIMEOUT: "GATEWAY_TIMEOUT",
  USER_DROPPED_CHECKOUT: "USER_DROPPED",
  MANDATE_EXPIRED: "MANDATE_EXPIRED",
  DUPLICATE_REQUEST: "DUPLICATE",
  CARD_EXPIRED: "CARD_EXPIRED",
  ACCOUNT_BLOCKED: "ACCOUNT_BLOCKED",
};

const CUSTOMERS = [
  ["Aarav Mehta", "UPI"],
  ["Priya Sharma", "CARD"],
  ["Kabir Singh", "NACH"],
  ["Ananya Iyer", "UPI"],
  ["Rohan Gupta", "CARD"],
  ["Ishita Rao", "UPI"],
  ["Vikram Nair", "NACH"],
  ["Sana Khan", "UPI"],
  ["Aditya Joshi", "CARD"],
  ["Meera Patel", "UPI"],
  ["Neel Kapoor", "CARD"],
  ["Tara Bose", "NACH"],
];

const MIX = [
  ["PAYMENT_DECLINED_INSUFFICIENT_FUNDS", 12],
  ["BANK_UNAVAILABLE", 8],
  ["UPI_COLLECT_EXPIRED", 4],
  ["GATEWAY_TIMEOUT", 8],
  ["USER_DROPPED_CHECKOUT", 8],
  ["MANDATE_EXPIRED", 6],
  ["DUPLICATE_REQUEST", 4],
  ["CARD_EXPIRED", 4],
  ["ACCOUNT_BLOCKED", 2],
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function inr(paise) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(paise / 100);
}

function hourIST(date) {
  const h = Number(
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      hourCycle: "h23",
      timeZone: "Asia/Kolkata",
    }).format(date)
  );
  return h;
}

function fmtClock(date) {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function classify(code) {
  return CODE_TO_CAUSE[code] || "GATEWAY_TIMEOUT";
}

function messagingAllowed(payment, now) {
  if (payment.dnd) return false;
  const h = hourIST(now);
  return h >= 9 && h < 21;
}

function decide(payment, now) {
  const cause = payment.cause;
  const spec = CAUSES[cause];

  if (payment.status === "recovered") {
    return { action: "NOOP", reason: "Already recovered. No further action." };
  }
  if (payment.status === "stopped" || payment.status === "escalated") {
    return { action: "NOOP", reason: "Terminal state. Agent will not touch this payment." };
  }
  if (payment.scheduledFor && now < payment.scheduledFor) {
    return {
      action: "WAIT",
      reason: `Next attempt is gated until ${fmtClock(payment.scheduledFor)}.`,
    };
  }

  if (cause === "DUPLICATE") {
    return {
      action: "STOP",
      reason: "Duplicate request. Charging again would double-debit. Fail closed.",
    };
  }
  if (cause === "ACCOUNT_BLOCKED") {
    return {
      action: "ESCALATE",
      reason: "Issuer blocked the account. A retry cannot succeed. Route to human + customer support.",
    };
  }
  if (cause === "MANDATE_EXPIRED") {
    return {
      action: "ESCALATE",
      reason: "NACH/e-mandate is expired. Auto-charge is not allowed. Send re-authorisation, do not debit.",
    };
  }
  if (cause === "USER_DROPPED") {
    if (payment.messagesSent >= 1) {
      return {
        action: "STOP",
        reason: "Checkout was abandoned. One recovery link already sent. Stop to avoid spam.",
      };
    }
    if (payment.dnd) {
      return {
        action: "STOP",
        reason: "DND on file. Abandoned checkout cannot be charged and cannot be messaged. Stop.",
      };
    }
    if (!messagingAllowed(payment, now)) {
      return {
        action: "SCHEDULE_MESSAGE",
        reason: "Quiet hours (21:00–09:00 IST). Queue one recovery link for 09:00. Do not debit.",
      };
    }
    return {
      action: "SEND_LINK",
      reason: "User dropped before completion. Do not fire a charge. Send one payment link.",
    };
  }
  if (cause === "CARD_EXPIRED") {
    if (payment.messagesSent >= 1) {
      return { action: "ESCALATE", reason: "Card update already requested. Escalate remaining cases." };
    }
    if (payment.dnd) {
      return {
        action: "ESCALATE",
        reason: "DND on file. Cannot ask for a new card by message. Route to account manager.",
      };
    }
    if (!messagingAllowed(payment, now)) {
      return { action: "SCHEDULE_MESSAGE", reason: "Quiet hours. Schedule card-update message for 09:00 IST." };
    }
    return {
      action: "ASK_NEW_CARD",
      reason: "Token is expired. Charging the old card is invalid. Ask the customer to update the instrument.",
    };
  }

  if (spec.charge && payment.chargeRetries >= MAX_CHARGE_RETRIES) {
    return {
      action: "STOP",
      reason: `Hit max ${MAX_CHARGE_RETRIES} charge retries. Stopping to protect the customer and the merchant’s decline rate.`,
    };
  }

  if (cause === "INSUFFICIENT_FUNDS" && payment.chargeRetries === 0 && !payment.scheduledFor) {
    return {
      action: "SCHEDULE_FIRST_FUNDS_WAIT",
      reason: "Insufficient funds. Do not debit immediately. Wait 24h, then retry once.",
    };
  }

  if (cause === "INSUFFICIENT_FUNDS" && payment.chargeRetries >= 2 && payment.messagesSent === 0) {
    if (!messagingAllowed(payment, now)) {
      return { action: "SCHEDULE_MESSAGE", reason: "Retries exhausted funds-wise. Reminder gated by quiet hours." };
    }
    return {
      action: "SEND_REMINDER",
      reason: "Two delayed retries failed. Last step is a reminder, not a third surprise debit today.",
    };
  }

  if (spec.charge) {
    return {
      action: "RETRY_CHARGE",
      reason: `${spec.label}. Policy allows a bounded auto-retry (used ${payment.chargeRetries}/${MAX_CHARGE_RETRIES}).`,
    };
  }

  return { action: "STOP", reason: "No safe action remains." };
}

function nextMorning(now) {
  const d = new Date(now);
  d.setHours(9, 0, 0, 0);
  if (hourIST(now) >= 9) d.setDate(d.getDate() + 1);
  return d;
}

function execute(payment, decision, now, rng) {
  const log = (text) => {
    payment.audit.push({ at: new Date(now).toISOString(), text });
  };

  payment.lastDecision = decision.action;
  payment.lastReason = decision.reason;

  if (decision.action === "NOOP" || decision.action === "WAIT") {
    return;
  }

  if (decision.action === "STOP") {
    payment.status = "stopped";
    log("STOP · " + decision.reason);
    return;
  }

  if (decision.action === "ESCALATE") {
    payment.status = "escalated";
    log("ESCALATE · " + decision.reason);
    return;
  }

  if (decision.action === "SCHEDULE_MESSAGE") {
    payment.scheduledFor = nextMorning(now);
    payment.status = "scheduled";
    log("GATE · message delayed to " + fmtClock(payment.scheduledFor) + ". " + decision.reason);
    return;
  }

  if (decision.action === "SCHEDULE_FIRST_FUNDS_WAIT") {
    payment.scheduledFor = new Date(now.getTime() + 24 * 3600 * 1000);
    payment.status = "scheduled";
    log("GATE · insufficient funds. First debit delayed to " + fmtClock(payment.scheduledFor) + ".");
    return;
  }

  if (decision.action === "SEND_LINK" || decision.action === "SEND_REMINDER" || decision.action === "ASK_NEW_CARD") {
    payment.messagesSent += 1;
    payment.scheduledFor = null;
    const spec = CAUSES[payment.cause];
    const p = spec.success[0] || 0;
    const recovered = rng() < p;
    if (recovered) {
      payment.status = "recovered";
      payment.recoveredPaise = payment.amountPaise;
      log(
        `MESSAGE · ${decision.action}. Customer completed payment. Recovered ${inr(payment.amountPaise)}.`
      );
    } else {
      payment.status = decision.action === "ASK_NEW_CARD" ? "escalated" : "stopped";
      log(`MESSAGE · ${decision.action}. No completion in this window. ${payment.status.toUpperCase()}.`);
    }
    return;
  }

  if (decision.action === "RETRY_CHARGE") {
    const spec = CAUSES[payment.cause];
    const idx = Math.min(payment.chargeRetries, spec.success.length - 1);
    const p = spec.success[idx];
    log(`CHARGE_RETRY · attempt ${payment.chargeRetries + 1} · estimated P(success)=${Math.round(p * 100)}%.`);
    const ok = rng() < p;
    payment.chargeRetries += 1;
    if (ok) {
      payment.status = "recovered";
      payment.recoveredPaise = payment.amountPaise;
      payment.scheduledFor = null;
      log(`SUCCESS · captured ${inr(payment.amountPaise)}.`);
    } else if (payment.chargeRetries >= MAX_CHARGE_RETRIES) {
      payment.status = "stopped";
      payment.scheduledFor = null;
      log("FAIL_CLOSED · max retries reached. No further debit.");
    } else {
      const wait = spec.waitHours || 0;
      payment.scheduledFor = new Date(now.getTime() + wait * 3600 * 1000);
      payment.status = "scheduled";
      log(`FAIL · schedule next attempt at ${fmtClock(payment.scheduledFor)} (${wait}h backoff).`);
    }
  }
}

function seedPayments() {
  const rng = mulberry32(20260825);
  const codes = [];
  for (const [code, n] of MIX) {
    for (let i = 0; i < n; i++) codes.push(code);
  }
  const payments = codes.map((code, i) => {
    const [name, method] = CUSTOMERS[i % CUSTOMERS.length];
    const amountPaise = [19900, 49900, 79900, 129900, 249900, 49900, 99900][i % 7];
    const cause = classify(code);
    return {
      id: "pay_" + String(1000 + i),
      customer: name,
      method,
      amountPaise,
      failureCode: code,
      cause,
      dnd: rng() < 0.08,
      status: "failed",
      chargeRetries: 0,
      messagesSent: 0,
      recoveredPaise: 0,
      scheduledFor: null,
      lastDecision: "—",
      lastReason: "Waiting for first recovery pass.",
      audit: [
        {
          at: START.toISOString(),
          text: `INGEST · ${code} on ${method}. Amount ${inr(amountPaise)}.`,
        },
      ],
    };
  });
  return payments;
}

const state = {
  now: new Date(START),
  payments: seedPayments(),
  filter: "ALL",
  selectedId: null,
  rng: mulberry32(99),
};

function metrics() {
  const ps = state.payments;
  const atRisk = ps.reduce((s, p) => s + p.amountPaise, 0);
  const recovered = ps.reduce((s, p) => s + p.recoveredPaise, 0);
  const count = (st) => ps.filter((p) => p.status === st).length;
  return {
    atRisk,
    recovered,
    rate: atRisk ? recovered / atRisk : 0,
    recoveredN: count("recovered"),
    scheduled: count("scheduled"),
    escalated: count("escalated"),
    stopped: count("stopped"),
    failed: count("failed"),
  };
}

function runPass() {
  for (const p of state.payments) {
    const decision = decide(p, state.now);
    execute(p, decision, state.now, state.rng);
  }
  render();
}

function advanceDay() {
  state.now = new Date(state.now.getTime() + 24 * 3600 * 1000);
  render();
}

function resetDemo() {
  state.now = new Date(START);
  state.payments = seedPayments();
  state.rng = mulberry32(99);
  state.selectedId = null;
  render();
}

function renderMetrics() {
  const m = metrics();
  document.getElementById("metrics").innerHTML = [
    ["At risk", inr(m.atRisk)],
    ["Recovered", inr(m.recovered)],
    ["Recovery rate", `${Math.round(m.rate * 100)}%`],
    ["Escalated", String(m.escalated)],
    ["Stopped / gated", String(m.stopped)],
  ]
    .map(
      ([k, v]) => `<article class="metric"><span>${k}</span><strong>${v}</strong></article>`
    )
    .join("");
}

function renderFilters() {
  const m = metrics();
  const items = [
    ["ALL", `All ${state.payments.length}`],
    ["failed", `Open ${m.failed}`],
    ["scheduled", `Scheduled ${m.scheduled}`],
    ["recovered", `Recovered ${m.recoveredN}`],
    ["escalated", `Escalated ${m.escalated}`],
    ["stopped", `Stopped ${m.stopped}`],
  ];
  document.getElementById("filters").innerHTML = items
    .map(
      ([id, label]) =>
        `<button data-filter="${id}" class="${state.filter === id ? "active" : ""}">${label}</button>`
    )
    .join("");
  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.onclick = () => {
      state.filter = btn.dataset.filter;
      render();
    };
  });
}

function renderRows() {
  const rows = state.payments.filter((p) => state.filter === "ALL" || p.status === state.filter);
  document.getElementById("rows").innerHTML = rows
    .map((p) => {
      const selected = p.id === state.selectedId ? "selected" : "";
      return `<tr class="${selected}" data-id="${p.id}">
        <td>${p.id}</td>
        <td>${p.customer}${p.dnd ? " · DND" : ""}</td>
        <td>${p.method}</td>
        <td>${inr(p.amountPaise)}</td>
        <td>${CAUSES[p.cause].label}</td>
        <td>${p.lastDecision}</td>
        <td><span class="pill st-${p.status}">${p.status}</span></td>
      </tr>`;
    })
    .join("");
  document.querySelectorAll("tbody tr").forEach((tr) => {
    tr.onclick = () => {
      state.selectedId = tr.dataset.id;
      render();
    };
  });
}

function renderDetail() {
  const el = document.getElementById("detail");
  const p = state.payments.find((x) => x.id === state.selectedId);
  if (!p) {
    el.innerHTML = "<h2>Select a payment</h2><p class='reason'>The agent’s reasoning, gates, and actions appear here.</p>";
    return;
  }
  const upcoming = decide(p, state.now);
  el.innerHTML = `
    <h2>${p.id} · ${p.customer}</h2>
    <p class="reason"><strong>${inr(p.amountPaise)}</strong> · ${p.method} · ${p.failureCode}</p>
    <p class="reason">${p.lastReason}</p>
    <p class="reason">If run now: <strong>${upcoming.action}</strong> — ${upcoming.reason}</p>
    <p class="muted">Charge retries ${p.chargeRetries}/${MAX_CHARGE_RETRIES} · messages ${p.messagesSent} · DND ${p.dnd}</p>
    <ul class="audit">${p.audit
      .map((a) => `<li><time>${fmtClock(new Date(a.at))}</time>${a.text}</li>`)
      .join("")}</ul>
  `;
}

function render() {
  document.getElementById("clock").textContent = fmtClock(state.now) + " IST";
  renderMetrics();
  renderFilters();
  renderRows();
  renderDetail();
}

document.getElementById("btn-run").onclick = runPass;
document.getElementById("btn-advance").onclick = advanceDay;
document.getElementById("btn-reset").onclick = resetDemo;
render();
