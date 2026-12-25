import { z } from "zod";
import type { SanitizedText } from "./sanitized.js";

export const AddressSchema = z.object({
  name: z.string().optional(),
  email: z.string(),
});
export type Address = z.infer<typeof AddressSchema>;

export const RawEmailSchema = z.object({
  mailboxId: z.string(),
  messageId: z.string(),
  threadId: z.string(),
  from: AddressSchema,
  to: z.array(AddressSchema),
  cc: z.array(AddressSchema),
  subject: z.string(),
  text: z.string(),
  receivedAt: z.iso.datetime({ offset: true }),
  labels: z.array(z.string()),
});
export type RawEmail = z.infer<typeof RawEmailSchema>;

export type SanitizedAddress = {
  display: SanitizedText;
  domain: string;
  internal: boolean;
};

export type SanitizedEmail = {
  mailboxId: string;
  messageId: string;
  threadId: string;
  from: SanitizedAddress;
  to: SanitizedAddress[];
  cc: SanitizedAddress[];
  subject: SanitizedText;
  text: SanitizedText;
  receivedAt: string;
  labels: string[];
};
