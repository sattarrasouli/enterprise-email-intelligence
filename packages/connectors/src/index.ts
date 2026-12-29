export * from "./compose.js";
export * from "./errors.js";
export { createGmailClient, type GmailClient, type GmailClientOptions, type ReplyHeaders } from "./gmail/client.js";
export { GMAIL_MODIFY_SCOPE, GMAIL_SCOPE, OAuthError, type OAuthErrorCode, type GmailScope, runOAuthFlow } from "./gmail/oauth.js";
export {
  openSubscription,
  parseNotification,
  type PullMessage,
  type PullSubscription,
  subscriptionErrorCode,
  type SubscriptionErrorCode,
} from "./gmail/pubsub.js";
export * from "./parse.js";
export * from "./text.js";
export {
  type Consent,
  type ConsentRequest,
  createGoogleWebAuth,
  type GoogleIdentity,
  type GoogleWebAuth,
} from "./gmail/oauth-web.js";
