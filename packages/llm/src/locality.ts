import type { LanguageModel } from "ai";

declare const localBrand: unique symbol;

export type Locality = "local" | "cloud";

export interface ResolvedModel {
  id: string;
  locality: Locality;
  model: LanguageModel;
}

/** A model proven local by the registry. Only `resolveLocal` mints it. */
export type LocalModel = ResolvedModel & { locality: "local"; readonly [localBrand]: true };

export class LocalityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalityError";
  }
}
