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
  };
}
