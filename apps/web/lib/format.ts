import type { BuiltInCategory, Category, CustomCategoryId } from "@eei/core";
import type { OwnCategory } from "./api";

const CATEGORY_NAMES: Record<BuiltInCategory, string> = {
  customer_request: "Customer request",
  sales: "Sales",
  billing: "Billing",
  scheduling: "Scheduling",
  legal: "Legal",
  recruiting: "Recruiting",
  internal: "Internal",
  notification: "Notification",
  newsletter: "Newsletter",
  personal: "Personal",
  other: "Other",
};
/** All there is to choose from: the built-in ones, then the org's own. */
export const categoryList = (own: readonly OwnCategory[]): [Category, string][] => [
  ...(Object.entries(CATEGORY_NAMES) as [Category, string][]),
  ...own.map(({ id, name }): [Category, string] => [id, name]),
];
/** Older mail can have a category that was removed since; then its ID has to do. */
export function categoryName(id: Category, own: readonly OwnCategory[]): string {
  const known = categoryList(own).find(([key]) => key === id)?.[1];
  const words = id.replace(/^x_/, "").replaceAll("_", " ");
  return known ?? words.charAt(0).toUpperCase() + words.slice(1);
}
export function newCategoryId(name: string, taken: readonly string[]): CustomCategoryId {
  const slug = name.normalize("NFD").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replaceAll(" ", "_").slice(0, 40) || "category";
  for (let n = 1; ; n++) {
    const id: CustomCategoryId = `x_${slug}${n === 1 ? "" : `_${n}`}`;
    if (!taken.includes(id)) return id;
  }
}
export const PRIORITY_NAMES = { 1: "Today", 2: "This week", 3: "Can wait", 4: "For information" } as const;

export function when(iso: string): string {
  const date = new Date(iso);
  const isToday = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, isToday ? { timeStyle: "short" } : { day: "numeric", month: "short", year: "numeric" });
}
export const fullTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "full" });
export const usd = (value: number | null) => (value === null ? "No price set" : `$${value.toFixed(value < 1 ? 4 : 2)}`);
