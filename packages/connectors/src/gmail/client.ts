import { gmail } from "@googleapis/gmail";
import { z } from "zod";
import { ConnectorError } from "../errors.js";
import { type GmailMessage, GmailMessageSchema } from "../parse.js";
import { type NotFoundCode, toApiError, toTokenError } from "./errors.js";
import { createAuthClient, type OAuthClientOptions } from "./oauth.js";

/** Every failure is a `ConnectorError`. Nothing is retried here. */
export interface GmailClient {
  getProfile(): Promise<{ email: string; historyId: string }>;
  /** IDs of the messages matching a Gmail search query, fetched page by page. */
  listMessageIds(query: string): AsyncIterable<string>;
  /**
   * Messages added since `startHistoryId`, and the ID to start from next time. Rejects with
   * `history_expired` when Gmail no longer keeps history that old.
   */
  listHistory(startHistoryId: string): Promise<{ addedIds: string[]; historyId: string }>;
  getMessage(id: string): Promise<GmailMessage>;
  /** Asks Gmail to announce changes anywhere in the mailbox on a Pub/Sub topic. */
  watch(topic: string): Promise<{ expiresAt: Date }>;

  // The rest needs GMAIL_MODIFY_SCOPE. There is no method that sends mail, on purpose.
  /** The label IDs of these names, in the same order. Creates the labels that do not exist. */
  ensureLabels(names: readonly string[]): Promise<string[]>;
  addLabels(messageId: string, labelIds: readonly string[]): Promise<void>;
  getReplyHeaders(messageId: string): Promise<ReplyHeaders>;
  /** `raw` as made by `composeMessage`. */
  createDraft(threadId: string, raw: string): Promise<{ draftId: string }>;
  /** Puts a message straight into the mailbox, without sending anything. */
  insertMessage(raw: string, labelIds: readonly string[]): Promise<{ messageId: string }>;
}

/** Header values of a stored message as they are, undefined where the message has none. */
export interface ReplyHeaders {
  from?: string;
  replyTo?: string;
  subject?: string;
  messageId?: string;
  references?: string;
  /** Sent by a program or to a list, so nobody waits for an answer. */
  isAutomatic: boolean;
}

export interface GmailClientOptions extends OAuthClientOptions {
  refreshToken: string;
  /** Replaces the Gmail API host, for tests. */
  rootUrl?: string;
}

const PAGE_SIZE = 500;

/** Kept as text: history IDs are 64-bit, beyond what a number holds exactly. */
const HistoryIdSchema = z.string().regex(/^\d+$/);
const PageTokenSchema = z.string().optional();
const MessageRefSchema = z.object({ id: z.string() });

const ProfileSchema = z.object({ emailAddress: z.string().min(1), historyId: HistoryIdSchema });
const MessageListSchema = z.object({
  messages: z.array(MessageRefSchema).default([]),
  nextPageToken: PageTokenSchema,
});
const HistoryListSchema = z.object({
  history: z
    .array(
      z.object({ messagesAdded: z.array(z.object({ message: MessageRefSchema })).default([]) }),
    )
    .default([]),
  historyId: HistoryIdSchema,
  nextPageToken: PageTokenSchema,
});
const MessageSchema = GmailMessageSchema.extend({ labelIds: z.array(z.string()).default([]) });
const WatchSchema = z.object({
  /** Milliseconds since the epoch. */
  expiration: z
    .string()
    .regex(/^\d+$/)
    .transform((ms) => new Date(Number(ms)))
    .pipe(z.date()),
});

const LabelSchema = z.object({ id: z.string(), name: z.string() });
const LabelListSchema = z.object({ labels: z.array(LabelSchema).default([]) });
const HeadersSchema = z.object({
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).default([]) }),
});
const DraftSchema = z.object({ id: z.string() });
const REPLY_HEADERS = [
  "From", "Reply-To", "Subject", "Message-ID", "References", "Auto-Submitted", "List-Unsubscribe", "List-Id", "Precedence",
];

function toReplyHeaders(headers: { name: string; value: string }[]): ReplyHeaders {
  const get = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value || undefined;
  const from = get("from");
  const automatic =
    (get("auto-submitted") ?? "no").toLowerCase() !== "no" ||
    get("list-unsubscribe") !== undefined ||
    get("list-id") !== undefined ||
    /^(bulk|list|junk)$/i.test(get("precedence")?.trim() ?? "") ||
    /\b(no|do.?not).?reply\b|mailer-daemon/i.test(from ?? "");
  const values = {
    from,
    replyTo: get("reply-to"),
    subject: get("subject"),
    messageId: get("message-id"),
    references: get("references"),
  };
  return { ...Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)), isAutomatic: automatic };
}

export function createGmailClient(o: GmailClientOptions): GmailClient {
  const auth = createAuthClient(o);
  auth.setCredentials({ refresh_token: o.refreshToken });
  const { users } = gmail({ version: "v1", auth, ...(o.rootUrl ? { rootUrl: o.rootUrl } : {}) });

  async function call<T>(
    schema: z.ZodType<T>,
    request: () => Promise<{ data: unknown }>,
    notFound: NotFoundCode = "fetch_failed",
  ): Promise<T> {
    // Refreshing first keeps a token endpoint failure from being read as a Gmail one.
    await auth.getAccessToken().catch((e: unknown) => {
      throw toTokenError(e);
    });
    const { data } = await request().catch((e: unknown) => {
      throw toApiError(e, notFound);
    });
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new ConnectorError("fetch_failed");
    return parsed.data;
  }

  return {
    async getProfile() {
      const profile = await call(ProfileSchema, () => users.getProfile({ userId: "me" }));
      return { email: profile.emailAddress, historyId: profile.historyId };
    },

    async *listMessageIds(query) {
      let pageToken: string | undefined;
      do {
        const page = await call(MessageListSchema, () =>
          users.messages.list({
            userId: "me",
            q: query,
            maxResults: PAGE_SIZE,
            ...(pageToken ? { pageToken } : {}),
          }),
        );
        for (const { id } of page.messages) yield id;
        pageToken = page.nextPageToken;
      } while (pageToken);
    },

    async listHistory(startHistoryId) {
      const addedIds = new Set<string>();
      let pageToken: string | undefined;
      let historyId: string;
      do {
        const page = await call(
          HistoryListSchema,
          () =>
            users.history.list({
              userId: "me",
              startHistoryId,
              historyTypes: ["messageAdded"],
              maxResults: PAGE_SIZE,
              ...(pageToken ? { pageToken } : {}),
            }),
          "history_expired",
        );
        for (const { messagesAdded } of page.history) {
          for (const { message } of messagesAdded) addedIds.add(message.id);
        }
        historyId = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
      return { addedIds: [...addedIds], historyId };
    },

    getMessage(id) {
      return call(
        MessageSchema,
        () => users.messages.get({ userId: "me", id, format: "raw" }),
        "not_found",
      );
    },

    async watch(topic) {
      const { expiration } = await call(WatchSchema, () =>
        users.watch({ userId: "me", requestBody: { topicName: topic } }),
      );
      return { expiresAt: expiration };
    },

    async ensureLabels(names) {
      const { labels } = await call(LabelListSchema, () => users.labels.list({ userId: "me" }));
      // Gmail refuses a second label that differs only in case.
      const ids = new Map(labels.map((label) => [label.name.toLowerCase(), label.id]));
      const found: string[] = [];
      for (const name of names) {
        let id = ids.get(name.toLowerCase());
        if (id === undefined) {
          ({ id } = await call(LabelSchema, () =>
            users.labels.create({
              userId: "me",
              requestBody: { name, labelListVisibility: "labelShow", messageListVisibility: "show" },
            }),
          ));
          ids.set(name.toLowerCase(), id);
        }
        found.push(id);
      }
      return found;
    },

    async addLabels(messageId, labelIds) {
      await call(
        MessageRefSchema,
        () => users.messages.modify({ userId: "me", id: messageId, requestBody: { addLabelIds: [...labelIds] } }),
        "not_found",
      );
    },

    async getReplyHeaders(messageId) {
      const { payload } = await call(
        HeadersSchema,
        () =>
          users.messages.get({ userId: "me", id: messageId, format: "metadata", metadataHeaders: REPLY_HEADERS }),
        "not_found",
      );
      return toReplyHeaders(payload.headers);
    },

    async createDraft(threadId, raw) {
      const { id } = await call(DraftSchema, () =>
        users.drafts.create({ userId: "me", requestBody: { message: { threadId, raw } } }),
      );
      return { draftId: id };
    },

    async insertMessage(raw, labelIds) {
      const { id } = await call(MessageRefSchema, () =>
        users.messages.insert({
          userId: "me",
          internalDateSource: "receivedTime",
          requestBody: { raw, labelIds: [...labelIds] },
        }),
      );
      return { messageId: id };
    },
  };
}
