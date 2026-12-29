import { describe, expect, it } from "vitest";
import { checkGenerated } from "./generated.js";

describe("checkGenerated", () => {
  it("keeps tokens and removes invented contact data", () => {
    expect(checkGenerated("Call [PERSON_1] at +39 02 1234 5678 or a@b.example.", "IT")).toBe(
      "Call [PERSON_1] at [removed] or [removed].",
    );
    expect(checkGenerated("Pay [ACCOUNT_1] by Friday.\0", "IT")).toBe("Pay [ACCOUNT_1] by Friday.");
  });
});
