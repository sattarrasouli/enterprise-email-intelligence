import { templateSlots } from "./generate.js";
import type { EmailTemplate } from "./schema.js";

const key = (t: EmailTemplate): string => templateSlots(t).sort().join(",");

/** True when both templates use exactly the same `{{SLOT}}` markers, counting repeats, in any order. */
export function sameSlotMultiset(a: EmailTemplate, b: EmailTemplate): boolean {
  return key(a) === key(b);
}

/** A rewrite is acceptable only if it keeps the slots, is not a copy, and has no stray braces. */
export function acceptRewrite(original: EmailTemplate, rewrite: EmailTemplate): boolean {
  const stripped = `${rewrite.subject}\n${rewrite.body}`.replace(/\{\{[A-Z_]+\}\}/g, "");
  if (/[{}]/.test(stripped)) return false;
  if (rewrite.subject === original.subject && rewrite.body === original.body) return false;
  return sameSlotMultiset(original, rewrite);
}

/** Renders accepted variants as TypeScript source for a human to review and paste. */
export function formatVariants(name: string, variants: readonly EmailTemplate[]): string {
  const items = variants.map((v) => {
    const lines = v.body.split("\n").map((l) => JSON.stringify(l)).join(", ");
    return `  tpl(${JSON.stringify(v.subject)},\n    ${lines}),`;
  });
  return `export const ${name}: EmailTemplate[] = [\n${items.join("\n")}\n];`;
}
