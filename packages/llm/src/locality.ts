import type { LanguageModel } from "ai";

declare const localBrand: unique symbol;

export type Locality = "local" | "cloud";

export interface ResolvedModel {
  id: string;
  locality: Locality;
  model: LanguageModel;
}

/** A model proven local by the registry. Only `resolveLocal` and `asLocal` mint it. */
export type LocalModel = ResolvedModel & { locality: "local"; readonly [localBrand]: true };

/** Null for a cloud model. `locality` comes from the registry, which is the only place that decides it. */
export const asLocal = (model: ResolvedModel): LocalModel | null =>
  model.locality === "local" ? (model as LocalModel) : null;

export class LocalityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalityError";
  }
}
