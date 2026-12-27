import { expect, it } from "vitest";
import { countHidden } from "./pilot.js";

it("counts what the sanitizer hid and no other brackets", () => {
  expect(countHidden("[PERSON_1] [PERSON_1] [DATE_OF_BIRTH_2], [AGE: 40-49] [CITY in Italy] [HEALTH_INFO] [see below] [...] [1]")).toEqual({
    direct: 3, other: 3,
  });
});
