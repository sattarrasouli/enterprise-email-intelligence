declare const sanitizedBrand: unique symbol;

/** Text that has passed through the PII sanitizer. Only `@eei/core/internal` can mint it. */
export type SanitizedText = string & { readonly [sanitizedBrand]: true };
