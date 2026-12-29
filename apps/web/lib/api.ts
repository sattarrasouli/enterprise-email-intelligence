import type { Category, CustomCategory, MailboxSettings, OrgSettings } from "@eei/core";

export type Role = "owner" | "admin" | "member";
export type OwnCategory = Pick<CustomCategory, "id" | "name">;
export type Me = { userId: string; email: string; role: Role; categories: OwnCategory[] };
export type Mailbox = {
  mailboxId: string;
  email: string;
  status: "active" | "needs_reauth";
  canModify: boolean;
  settings: MailboxSettings;
  lastSyncedAt: string | null;
  isOwner: boolean;
};
export type Message = {
  id: string;
  mailboxId: string;
  threadId: string | null;
  status: "sanitized" | "needs_review";
  from: { display: string; domain: string; internal: boolean } | null;
  subject: string | null;
  at: string;
  category: Category | null;
  priority: 1 | 2 | 3 | 4 | null;
  summary: string | null;
  needsReply: boolean | null;
  draftStatus: "none" | "creating" | "created" | "given_up" | null;
};
export type MessageDetail = Message & {
  text: string | null;
  actionItems: string[] | null;
  deadlines: { what: string; when: string }[] | null;
  model: string | null;
};
export type Revealed = Pick<MessageDetail, "subject" | "text" | "summary" | "actionItems" | "deadlines"> & {
  from: string | null;
  complete: boolean;
};
export type DigestSummary = { id: string; mailboxId: string; day: string; items: number; delivered: boolean };
export type Digest = {
  id: string;
  day: string;
  overview: string | null;
  items: { messageId: string; priority: 1 | 2 | 3 | 4; category: string; summary: string; needsReply: boolean }[];
};
export type Person = { userId: string; email: string; role: Role; signedIn: boolean; mailboxes: number };
export type Org = {
  settings: OrgSettings;
  /** What the server is set to, and what may be chosen instead. */
  models: { analyze: string | null; draft: string | null; choices: string[] };
  people: Person[];
  mailboxes: {
    mailboxId: string;
    email: string;
    ownerEmail: string | null;
    status: Mailbox["status"];
    lastSyncedAt: string | null;
    messages: number;
    needsReview: number;
    pending: number;
  }[];
};
export type Usage = {
  day: string;
  task: "analyze" | "draft" | "digest";
  model: string;
  runs: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  averageMs: number;
};
export type AuditEntry = {
  id: string;
  action: string;
  subjectId: string;
  actorId: string | null;
  actorEmail: string | null;
  createdAt: string;
};

export class ApiFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
  } catch {
    throw new ApiFailure("offline");
  }
  const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !answer) throw new ApiFailure(answer?.error ?? "offline");
  return answer;
}

const EXPLANATIONS: Record<string, string> = {
  offline: "The server cannot be reached. Check that it is running, then try again.",
  signed_out: "Your session has ended. Reload the page to sign in again.",
  not_invited: "This Google account has no access yet. Ask an admin to invite exactly this address.",
  sign_in_expired: "That sign-in took too long or was started in another window. Start again.",
  access_denied: "Google access was not granted, so nothing was connected.",
  scope_not_granted: "Gmail access was left unticked on Google’s page. Connect again and allow it.",
  no_refresh_token: "Google did not grant lasting access. Connect again.",
  exchange_failed: "Google did not confirm the sign-in. Start again.",
  google_failed: "Google could not complete the request. Try again in a few minutes.",
  mailbox_taken: "A colleague has already connected this mailbox. Ask them to share it with you.",
  address_taken: "Somebody already has access with this address.",
  last_owner: "This is the only owner. Make somebody else an owner first.",
  not_confirmed: "The address does not match yours. Type it exactly as shown.",
  invalid_input: "Some of what you entered is not valid. Check the fields and save again.",
  not_found: "Nobody or nothing matches. It may have been removed, or the person has not been invited yet.",
  forbidden: "Your role does not allow this.",
  expired: "The real values have been deleted, as the retention setting asks.",
};
export const explain = (code: string): string =>
  EXPLANATIONS[code] ?? "The server failed to do this. Try again; if it keeps failing, look at the server log.";
