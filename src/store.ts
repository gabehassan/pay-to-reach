import fs from "node:fs";
import path from "node:path";

export type Status = "held" | "delivered" | "refunding" | "replied" | "expired" | "free";

export interface Entry {
  token: string;
  threadId: string;
  messageId: string;
  lastSenderMessageId: string;
  from: string;
  email: string;
  subject: string;
  text: string;
  status: Status;
  createdAt: number;
  sessionIds: string[];
  paymentIntentId?: string;
  paidAt?: number;
  deadline?: number;
  closedAt?: number;
  refundId?: string;
  forwardThreadId?: string;
  forwardMessageId?: string;
  replies: { at: number; text: string }[];
}

interface Db {
  entries: Entry[];
  contacts: string[];
  seen: string[];
}

const file = path.join(process.cwd(), "data", "db.json");

function load(): Db {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { entries: [], contacts: [], seen: [] };
  }
}

export const db = load();

export function save() {
  db.seen = db.seen.slice(-2000);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 2));
}

export const byToken = (token: string) => db.entries.find((e) => e.token === token);
export const byThread = (threadId: string) => db.entries.find((e) => e.threadId === threadId);
export const byForwardThread = (threadId: string) => db.entries.find((e) => e.forwardThreadId === threadId);

export function addContact(email: string) {
  if (!db.contacts.includes(email)) db.contacts.push(email);
}
