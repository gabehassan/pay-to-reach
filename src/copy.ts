import { cfg } from "./config.ts";

export const price = () => `$${(cfg.priceCents / 100).toFixed(2).replace(/\.00$/, "")}`;

export function duration(sec: number) {
  const units: [number, string][] = [
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
    [1, "second"],
  ];
  const [size, name] = units.find(([s]) => sec >= s && sec % s === 0) ?? [1, "second"];
  const n = sec / size;
  return `${n} ${name}${n === 1 ? "" : "s"}`;
}

export const when = (ms: number) =>
  new Date(ms)
    .toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    })
    .toLowerCase();

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function mail(lines: string[], link?: { href: string; label: string }) {
  const text = lines.join("\n\n") + (link ? `\n\n${link.label}: ${link.href}` : "");
  const html =
    lines.map((l) => `<p>${esc(l)}</p>`).join("") +
    (link
      ? `<p><a href="${esc(link.href)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:4px">${esc(link.label)}</a></p>`
      : "");
  return { text, html };
}

export function gate(link: string) {
  const o = cfg.ownerName;
  return mail(
    [
      `hi, this is ${o}'s email agent. to reach ${o}, put down a ${price()} deposit.`,
      `you get it back when ${o} replies, or automatically after ${duration(cfg.replyWindowSec)} if ${o} doesn't. ${o} never gets the money. it just keeps spam out.`,
      `your email is saved and goes to ${o} as soon as the deposit goes through.`,
    ],
    { href: link, label: `pay ${price()} deposit` },
  );
}

export function delivered(deadline: number) {
  const o = cfg.ownerName;
  return mail([
    `delivered. ${o} has your message.`,
    `your ${price()} comes back when ${o} replies, or on ${when(deadline)} at the latest.`,
  ]);
}

export function forwardNote(from: string, deadline: number) {
  return mail([
    `${from} put down a ${price()} deposit to reach you. reply to this email to answer them.`,
    `their deposit is refunded when you reply, or automatically on ${when(deadline)}. you never receive the money.`,
  ]);
}

export const refundFooter = () => `\n\n--\nyour ${price()} deposit was refunded.`;

export function expired() {
  return mail([
    `${cfg.ownerName} didn't reply within ${duration(cfg.replyWindowSec)}, so your ${price()} deposit was refunded.`,
  ]);
}

export function page(title: string, body: string) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.5 Helvetica,Arial,sans-serif;max-width:460px;margin:18vh auto;padding:0 24px;color:#111}h1{font-size:15px;font-weight:700;margin:0 0 12px}p{margin:0 0 10px;color:#444}</style>
<h1>${esc(title)}</h1>${body
    .split("\n")
    .map((l) => `<p>${esc(l)}</p>`)
    .join("")}`;
}
