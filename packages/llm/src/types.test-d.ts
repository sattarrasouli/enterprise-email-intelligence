import { it } from "vitest";
import { z } from "zod";
import { markSanitized } from "@eei/core/internal";
import { generateSafe, generateLocal } from "./structured.js";
import type { LocalModel, ResolvedModel } from "./locality.js";

declare const resolved: ResolvedModel;
declare const local: LocalModel;
const schema = z.object({ n: z.number() });

it("type-level privacy boundaries", () => {
  // @ts-expect-error raw string not allowed for cloud-safe generation
  void generateSafe(resolved, schema, "sys", "raw text");
  void generateSafe(resolved, schema, "sys", markSanitized("ok"));
  void generateSafe(local, schema, "sys", markSanitized("ok"));
  // @ts-expect-error a possibly-cloud ResolvedModel is not a LocalModel
  void generateLocal(resolved, schema, "sys", "raw");
  void generateLocal(local, schema, "sys", "raw");
});
