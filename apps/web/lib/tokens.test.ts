import { expect, it } from "vitest";
import { pair, split } from "./tokens";

it("splits text at its tokens and leaves other brackets", () => {
  expect(split("Hi [PERSON_1], [a health condition] [GOV_ID_2]")).toEqual([
    { text: "Hi " }, { token: "[PERSON_1]", label: "person 1" }, { text: ", [a health condition] " },
    { token: "[GOV_ID_2]", label: "ID number 2" },
  ]);
});

it("pairs each token with its value, and leaves tokens without one", () => {
  expect(pair("Hi [PERSON_1], call [PHONE_1]", "Hi Marco Rossi, call [PHONE_1]")).toEqual([
    { text: "Hi " }, { token: "[PERSON_1]", label: "person 1", value: "Marco Rossi" }, { text: ", call " },
    { token: "[PHONE_1]", label: "phone 1" },
  ]);
});

it("shows the revealed text as it is when the two do not line up", () => {
  expect(pair("[PERSON_1][PERSON_2]", "AdaBruno")).toEqual([{ text: "AdaBruno" }]);
  expect(pair("a [PERSON_1] b", "x")).toEqual([{ text: "x" }]);
});
