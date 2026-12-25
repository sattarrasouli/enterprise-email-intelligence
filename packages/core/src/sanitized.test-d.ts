import { expectTypeOf, it } from "vitest";
import type { SanitizedText } from "./sanitized.js";
import { markSanitized } from "./internal.js";

it("SanitizedText is not assignable from plain string", () => {
  // @ts-expect-error plain string is not SanitizedText
  const s: SanitizedText = "hello";
  void s;
  expectTypeOf(markSanitized("x")).toEqualTypeOf<SanitizedText>();
  expectTypeOf<SanitizedText>().toExtend<string>();
});
