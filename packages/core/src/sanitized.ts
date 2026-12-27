declare const sanitizedBrand: unique symbol;

/** Text that has passed through the PII sanitizer. Only `@eei/core/internal` can mint it. */
export type SanitizedText = string & { readonly [sanitizedBrand]: true };

/**
 * Builds text for a model out of fixed wording and values that are safe already. A plain string is not
 * accepted, so nothing unsanitized can slip into a prompt: sanitized`From: ${email.from.display}`.
 */
export function sanitized(
  strings: TemplateStringsArray,
  ...values: readonly (SanitizedText | number | boolean)[]
): SanitizedText {
  return strings.reduce((out, part, i) => out + String(values[i - 1]) + part) as SanitizedText;
}

export function joinSanitized(parts: readonly SanitizedText[], separator: "" | " " | "\n" | "\n\n"): SanitizedText {
  return parts.join(separator) as SanitizedText;
}

export function truncateSanitized(text: SanitizedText, maxLength: number): SanitizedText {
  if (text.length <= maxLength) return text;
  // A cut through a [TYPE_N] token would leave a piece that means nothing.
  const cut = text.slice(0, maxLength).replace(/\[[A-Z_]*\d*$/, "");
  return `${cut}…` as SanitizedText;
}
