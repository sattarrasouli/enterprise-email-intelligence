import type { Category } from "@eei/core";

export const CATEGORY_NAMES: Record<Category, string> = {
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
export const PRIORITY_NAMES = { 1: "Today", 2: "This week", 3: "Can wait", 4: "For information" } as const;

export function when(iso: string): string {
  const date = new Date(iso);
  const isToday = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, isToday ? { timeStyle: "short" } : { day: "numeric", month: "short", year: "numeric" });
}
export const fullTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "full" });
export const usd = (value: number | null) => (value === null ? "No price set" : `$${value.toFixed(value < 1 ? 4 : 2)}`);
