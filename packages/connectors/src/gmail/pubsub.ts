import { z } from "zod";

/** Few are ever waiting: Gmail sends at most one notification per second and mailbox. */
const MAX_MESSAGES = 10;
/** How long closing waits for notifications that are still being handled. */
const CLOSE_TIMEOUT_SECONDS = 20;

const NotificationSchema = z.object({
  emailAddress: z.string().min(1),
  historyId: z.union([z.string().regex(/^\d+$/), z.int().nonnegative().transform(String)]),
});

/** Null if this is not a Gmail notification. The address is personal data and must not be logged. */
export function parseNotification(data: Buffer): { emailAddress: string; historyId: string } | null {
  let json: unknown;
  try {
    json = JSON.parse(data.toString("utf8"));
  } catch {
    return null;
  }
  return NotificationSchema.safeParse(json).data ?? null;
}

export interface PullMessage {
  data: Buffer;
  ack(): void;
  /** Asks Pub/Sub to deliver the message again. */
  nack(): void;
}

/** The part of a Pub/Sub subscription that is used. Messages arrive once there is a "message" listener. */
export interface PullSubscription {
  on(event: "message", listener: (message: PullMessage) => void): unknown;
  /** Without a listener an error crashes the process. */
  on(event: "error", listener: (error: unknown) => void): unknown;
  /** Also emitted when the library gives up, after which no more messages arrive. */
  on(event: "close", listener: () => void): unknown;
  /** Stops delivery at once, then waits a limited time for messages neither acked nor nacked yet. */
  close(): Promise<void>;
}

/** Takes the full name, `projects/<project>/subscriptions/<name>`. Signs in with application default credentials. */
export async function openSubscription(name: string): Promise<PullSubscription> {
  // Loaded here, so that a worker that only polls never loads it.
  const { Duration, PubSub } = await import("@google-cloud/pubsub");
  // Without a project ID the library looks for one in the credentials, which a user's own do not have.
  const projectId = /^projects\/([^/]+)\//.exec(name)?.[1];
  const pubsub = new PubSub(projectId ? { projectId } : {});
  const subscription = pubsub.subscription(name, {
    flowControl: { maxMessages: MAX_MESSAGES, allowExcessMessages: false },
    closeOptions: {
      behavior: "WAIT",
      timeout: Duration.from({ seconds: CLOSE_TIMEOUT_SECONDS }),
    },
  });
  return {
    on: (event: string, listener: (...args: never[]) => void) =>
      subscription.on(event as "message", listener as (...args: unknown[]) => void),
    async close() {
      try {
        await subscription.close();
      } finally {
        await pubsub.close();
      }
    },
  };
}

export type SubscriptionErrorCode = "not_found" | "permission_denied" | "unauthenticated" | "pubsub_failed";

const GRPC_CODES = new Map<unknown, SubscriptionErrorCode>([
  [5, "not_found"],
  [7, "permission_denied"],
  [16, "unauthenticated"],
]);

/** Keeps nothing else of the error, which may name accounts. */
export function subscriptionErrorCode(error: unknown): SubscriptionErrorCode {
  const status = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return GRPC_CODES.get(status) ?? "pubsub_failed";
}
