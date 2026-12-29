import { expect, it } from "vitest";
import { categoryName, newCategoryId } from "./format";

it("names categories, also removed ones", () => {
  const own = [{ id: "x_visits" as const, name: "Site visits" }];
  expect(categoryName("customer_request", own)).toBe("Customer request");
  expect(categoryName("x_visits", own)).toBe("Site visits");
  expect(categoryName("x_old_tenders", own)).toBe("Old tenders");
});

it("makes a valid ID from any name", () => {
  expect(newCategoryId("Site visits!", [])).toBe("x_site_visits");
  expect(newCategoryId("Site visits", ["x_site_visits"])).toBe("x_site_visits_2");
  expect(newCategoryId("見積", [])).toBe("x_category");
});
