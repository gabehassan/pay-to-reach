function env(key: string, fallback?: string): string {
  const v = process.env[key]?.trim() || fallback;
  if (v === undefined) throw new Error(`missing ${key} in .env (see .env.example)`);
  return v;
}

export const cfg = {
  agentmailKey: env("AGENTMAIL_API_KEY"),
  stripeKey: env("STRIPE_SECRET_KEY"),
  ownerName: env("OWNER_NAME", "gabe"),
  inboxUsername: env("INBOX_USERNAME"),
  recipientEmail: env("RECIPIENT_EMAIL").toLowerCase(),
  strangerUsername: process.env.STRANGER_USERNAME?.trim() || "",
  priceCents: Number(env("PRICE_CENTS", "100")),
  replyWindowSec: Number(env("REPLY_WINDOW_SECONDS", String(30 * 86400))),
  baseUrl: env("BASE_URL", "http://localhost:3040").replace(/\/$/, ""),
  port: Number(env("PORT", "3040")),
  dashboardKey: process.env.DASHBOARD_KEY?.trim() || "",
};

if (!/^(sk|rk)_test_/.test(cfg.stripeKey) && process.env.ALLOW_LIVE_STRIPE !== "1") {
  throw new Error("STRIPE_SECRET_KEY is not a test key; set ALLOW_LIVE_STRIPE=1 if you really mean it");
}
