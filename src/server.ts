import crypto from "node:crypto";
import path from "node:path";
import express from "express";
import Stripe from "stripe";
import { AgentMailClient, type AgentMail } from "agentmail";
import { cfg } from "./config.ts";
import * as copy from "./copy.ts";
import { db, save, byToken, byThread, byForwardThread, type Entry, type Status } from "./store.ts";

const am = new AgentMailClient({ apiKey: cfg.agentmailKey });
const stripe = new Stripe(cfg.stripeKey);

const SYSTEM = "pw-system";
const statusLabel = (s: Status) => `pw-${s}`;

let inboxId = "";
let strangerId = "";
let recipientInboxId = "";

const stripFooter = (t: string) => t.replace(/\n*-*\s*Sent via AgentMail.*$/is, "").trim();
const emailOf = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
const bodyOf = (m: AgentMail.Message) => stripFooter(m.extractedText ?? m.text ?? m.preview ?? "");
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function ensureInbox(username: string, displayName: string) {
  const id = `${username}@agentmail.to`;
  try {
    return (await am.inboxes.get(id)).inboxId;
  } catch (e: any) {
    if (e?.statusCode !== 404) throw e;
  }
  const inbox = await am.inboxes.create({ username, displayName, clientId: `pay-to-reach-${username}` });
  log("created inbox", inbox.inboxId);
  return inbox.inboxId;
}

async function relabel(e: Entry, to: Status) {
  const from = e.status;
  e.status = to;
  save();
  await am.inboxes.messages
    .update(inboxId, e.messageId, { addLabels: [statusLabel(to)], removeLabels: [statusLabel(from)] })
    .catch((err: any) => log("label failed", err?.message));
}

async function notify(e: Entry, body: { text: string; html: string }) {
  await am.inboxes.messages.reply(inboxId, e.messageId, {
    ...body,
    labels: [SYSTEM],
    headers: { "Auto-Submitted": "auto-replied" },
  });
}

function isBulk(m: AgentMail.Message) {
  const h = Object.fromEntries(Object.entries(m.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return (
    /^(no-?reply|mailer-daemon|postmaster)@/i.test(emailOf(m.from)) ||
    (h["auto-submitted"] && h["auto-submitted"] !== "no") ||
    /bulk|list|junk/i.test(h["precedence"] ?? "") ||
    // not list-unsubscribe: agentmail adds it to every message, so agent senders would all look like newsletters
    "list-id" in h
  );
}

const inFlight = new Set<string>();

async function onReceived(m: AgentMail.Message) {
  if (db.seen.includes(m.messageId) || inFlight.has(m.messageId)) return;
  if (m.labels.some((l) => l.startsWith("pw-"))) return;
  inFlight.add(m.messageId);
  try {
    await handle(m);
    db.seen.push(m.messageId);
    save();
  } finally {
    inFlight.delete(m.messageId);
  }
}

async function handle(m: AgentMail.Message) {
  const email = emailOf(m.from);
  const label = (l: string) => am.inboxes.messages.update(inboxId, m.messageId, { addLabels: [l] });

  if (email === cfg.recipientEmail) {
    const e = byForwardThread(m.threadId);
    if (!e) return label("pw-ignored");
    await relayReply(e, m);
    return label("pw-relayed");
  }
  if (byThread(m.threadId)) return label("pw-followup");
  if (isBulk(m)) {
    log("ignored bulk/auto mail from", email);
    return label("pw-bulk");
  }

  const entry: Entry = {
    token: crypto.randomBytes(9).toString("base64url"),
    threadId: m.threadId,
    messageId: m.messageId,
    lastSenderMessageId: m.messageId,
    from: m.from,
    email,
    subject: m.subject ?? "(no subject)",
    text: bodyOf(m).slice(0, 8000),
    status: "held",
    createdAt: Date.now(),
    sessionIds: [],
    replies: [],
  };
  db.entries.push(entry);
  save();
  await notify(entry, copy.gate(`${cfg.baseUrl}/pay/${entry.token}`));
  await label(statusLabel("held"));
  log("sent pay link to", email, `"${entry.subject}"`);
}

async function markPaid(e: Entry, session: Stripe.Checkout.Session) {
  if (session.metadata?.token !== e.token || session.payment_status !== "paid") return false;
  if (e.status !== "held") return true;
  const pi = session.payment_intent;
  e.paymentIntentId = typeof pi === "string" ? pi : pi?.id;
  e.paidAt = Date.now();
  e.deadline = e.paidAt + cfg.replyWindowSec * 1000;
  await relabel(e, "delivered");
  const note = copy.forwardNote(e.from, e.deadline);
  const fwd = await am.inboxes.messages.forward(inboxId, e.messageId, {
    to: cfg.recipientEmail,
    text: `${note.text}\n\n---\nfrom: ${e.from}\nsubject: ${e.subject}\n\n${e.text}`,
    labels: [SYSTEM],
  });
  e.forwardThreadId = fwd.threadId;
  e.forwardMessageId = fwd.messageId;
  save();
  log("paid, forwarded to", cfg.recipientEmail, `"${e.subject}"`);
  await notify(e, copy.delivered(e.deadline)).catch((err: any) => log("notify failed", err?.message));
  return true;
}

async function refund(e: Entry, reason: "replied" | "expired") {
  if (e.status !== "delivered") return false;
  e.status = "refunding";
  try {
    const r = await stripe.refunds.create({ payment_intent: e.paymentIntentId! }, { idempotencyKey: `refund-${e.token}` });
    e.refundId = r.id;
  } catch (err: any) {
    e.status = "delivered";
    log("refund failed", err?.message);
    return false;
  }
  e.status = "delivered";
  e.closedAt = Date.now();
  await relabel(e, reason);
  log("refunded", copy.price(), "to", e.email, `(${reason})`);
  return true;
}

async function relayReply(e: Entry, m: AgentMail.Message) {
  const text = bodyOf(m);
  e.replies.push({ at: Date.now(), text });
  save();
  const refunded = await refund(e, "replied");
  await am.inboxes.messages.reply(inboxId, e.lastSenderMessageId, {
    text: text + (refunded ? copy.refundFooter() : ""),
    labels: [SYSTEM],
  });
  log("relayed reply to", e.email);
}

async function catchUp() {
  const res = await am.inboxes.messages.list(inboxId, { labels: ["received"], limit: 25 });
  for (const item of res.messages) {
    if (item.labels.some((l) => l.startsWith("pw-")) || db.seen.includes(item.messageId)) continue;
    await onReceived(await am.inboxes.messages.get(inboxId, item.messageId)).catch((err) =>
      log("catch-up failed", err?.message),
    );
  }
}

const seenEvents = new Set<string>();

async function listen() {
  const socket = await am.websockets.connect();
  const subscribe = () => {
    socket.sendSubscribe({ type: "subscribe", inboxIds: [inboxId], eventTypes: ["message.received"] });
    catchUp().catch((err) => log("catch-up failed", err?.message));
  };
  // agentmail 0.5.54: the first open fires before socket.on("open") can attach, so subscribe after
  // waitForOpen and on the raw socket's later opens (reconnects drop the subscription).
  socket.socket.addEventListener("open", subscribe);
  socket.socket.addEventListener("close", (ev) => log("socket closed", ev.code, "(reconnecting)"));
  socket.on("message", (ev) => {
    if (ev.type === "subscribed") return log("listening on", inboxId);
    if (ev.type !== "event" || !("eventId" in ev) || seenEvents.has(ev.eventId)) return;
    seenEvents.add(ev.eventId);
    if (ev.eventType === "message.received")
      onReceived((ev as AgentMail.MessageReceivedEvent).message).catch((err) =>
        log("handler failed:", err?.message ?? err),
      );
  });
  socket.on("error", (err) => log("socket error", err.message));
  await socket.waitForOpen();
  subscribe();
  setInterval(() => catchUp().catch((err) => log("catch-up failed", err?.message)), 20_000);
}

let sweeping = false;
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const now = Date.now();
    for (const e of db.entries) {
      if (e.status === "held" && e.sessionIds.length && now - e.createdAt < 86400_000) {
        for (const id of e.sessionIds) {
          const s = await stripe.checkout.sessions.retrieve(id).catch(() => null);
          if (s && (await markPaid(e, s).catch(() => false))) break;
        }
      } else if (e.status === "delivered" && e.deadline && now > e.deadline) {
        if (await refund(e, "expired")) await notify(e, copy.expired()).catch(() => {});
      }
    }
  } finally {
    sweeping = false;
  }
}

const cache = new Map<string, AgentMail.Message>();
const views = new Map<string, { at: number; messages: unknown[] }>();

async function inboxView(id: string) {
  if (!id) return [];
  const v = views.get(id);
  if (v && Date.now() - v.at < 2500) return v.messages;
  const res = await am.inboxes.messages.list(id, { limit: 12 });
  const messages = [];
  for (const item of res.messages) {
    let m = cache.get(item.messageId);
    if (!m) {
      m = await am.inboxes.messages.get(id, item.messageId);
      cache.set(item.messageId, m);
    }
    messages.push({
      id: m.messageId,
      sent: m.labels.includes("sent"),
      from: m.from,
      subject: m.subject,
      text: stripFooter(m.text ?? ""),
      at: m.timestamp,
    });
  }
  views.set(id, { at: Date.now(), messages });
  return messages;
}

const app = express();
app.use(express.json());

app.get("/pay/:token", async (req, res) => {
  const e = byToken(String(req.params.token));
  if (!e) return res.status(404).send(copy.page("link not found", "this payment link doesn't exist."));
  if (e.status !== "held")
    return res.send(copy.page("already delivered", `your message to ${cfg.ownerName} already went through.`));

  const last = e.sessionIds.at(-1);
  if (last) {
    const s = await stripe.checkout.sessions.retrieve(last);
    if (s.status === "open" && s.url) return res.redirect(303, s.url);
  }
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    allowed_payment_method_types: ["card"],
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: cfg.priceCents,
          product_data: {
            name: `deposit to reach ${cfg.ownerName}`,
            description: `"${e.subject.slice(0, 80)}". refunded when ${cfg.ownerName} replies, or automatically after ${copy.duration(cfg.replyWindowSec)}.`,
          },
        },
      },
    ],
    customer_email: e.email.includes("@") ? e.email : undefined,
    metadata: { token: e.token },
    success_url: `${cfg.baseUrl}/paid/${e.token}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${cfg.baseUrl}/cancelled`,
  });
  e.sessionIds.push(session.id);
  save();
  res.redirect(303, session.url!);
});

app.get("/paid/:token", async (req, res) => {
  const e = byToken(String(req.params.token));
  const sid = String(req.query.session_id ?? "");
  if (!e || !sid) return res.status(404).send(copy.page("not found", "no payment here."));
  if (!e.sessionIds.includes(sid)) e.sessionIds.push(sid);
  const ok = e.status !== "held" || (await markPaid(e, await stripe.checkout.sessions.retrieve(sid)));
  if (!ok) return res.send(copy.page("still processing", "refresh in a few seconds."));
  res.send(
    copy.page(
      "delivered",
      `${cfg.ownerName} has your message.\nyour ${copy.price()} comes back when ${cfg.ownerName} replies, or on ${copy.when(e.deadline!)} at the latest.`,
    ),
  );
});

app.get("/cancelled", (_req, res) => {
  res.send(copy.page("not sent", "no charge. the link in the email still works whenever you're ready."));
});

const guard: express.RequestHandler = (req, res, next) => {
  if (!cfg.dashboardKey) return next();
  const cookie = req.headers.cookie?.match(/ptr_key=([^;]+)/)?.[1];
  if (req.query.key === cfg.dashboardKey) {
    res.setHeader("Set-Cookie", `ptr_key=${cfg.dashboardKey}; Path=/; HttpOnly; SameSite=Lax`);
    return next();
  }
  if (cookie === cfg.dashboardKey) return next();
  res.status(401).send("add ?key=... to open the dashboard");
};

app.get("/", guard, (_req, res) => res.sendFile(path.join(process.cwd(), "public", "index.html")));

app.get("/api/state", guard, async (_req, res) => {
  const count = (...s: Status[]) => db.entries.filter((e) => s.includes(e.status)).length * cfg.priceCents;
  res.json({
    agent: inboxId,
    stranger: strangerId || null,
    recipient: cfg.recipientEmail,
    recipientInbox: recipientInboxId || null,
    owner: cfg.ownerName,
    price: copy.price(),
    window: copy.duration(cfg.replyWindowSec),
    totals: { escrow: count("delivered", "refunding"), refunded: count("replied", "expired") },
    entries: [...db.entries].reverse().map((e) => ({
      token: e.token,
      from: e.from,
      subject: e.subject,
      text: e.text,
      status: e.status,
      deadline: e.deadline,
    })),
    strangerMessages: await inboxView(strangerId).catch(() => []),
    recipientMessages: await inboxView(recipientInboxId).catch(() => []),
    now: Date.now(),
  });
});

app.post("/api/send", guard, async (req, res) => {
  if (!strangerId) return res.status(400).json({ error: "no stranger inbox configured" });
  const subject = String(req.body?.subject ?? "").trim() || "quick question";
  const text = String(req.body?.text ?? "").trim() || "hi! do you have 10 minutes this week?";
  await am.inboxes.messages.send(strangerId, { to: inboxId, subject, text });
  views.delete(strangerId);
  res.json({ ok: true });
});

app.post("/api/reply", guard, async (req, res) => {
  const messageId = String(req.body?.messageId ?? "");
  const text = String(req.body?.text ?? "").trim();
  if (!recipientInboxId || !messageId || !text) return res.status(400).json({ error: "missing message or text" });
  await am.inboxes.messages.reply(recipientInboxId, messageId, { text });
  views.delete(recipientInboxId);
  res.json({ ok: true });
});

app.use(((err, _req, res, _next) => {
  log("request failed:", err?.message ?? err);
  res.status(500).json({ error: err?.message ?? "error" });
}) as express.ErrorRequestHandler);

inboxId = await ensureInbox(cfg.inboxUsername, `${cfg.ownerName}'s email agent`);
if (cfg.strangerUsername) strangerId = await ensureInbox(cfg.strangerUsername, "a stranger");
if (cfg.recipientEmail.endsWith("@agentmail.to"))
  recipientInboxId = await ensureInbox(cfg.recipientEmail.split("@")[0], cfg.ownerName);
await listen();
setInterval(sweep, 4000);
app.listen(cfg.port, () => {
  log(`agent      ${inboxId}`);
  log(`recipient  ${cfg.recipientEmail}`);
  if (strangerId) log(`stranger   ${strangerId}`);
  log(`dashboard  http://localhost:${cfg.port}${cfg.dashboardKey ? `/?key=${cfg.dashboardKey}` : ""}`);
});
