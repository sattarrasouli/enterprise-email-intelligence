import type { OrgSettings } from "@eei/core";
import { type Db, getOrgSettings, withOrg } from "@eei/db";
import type { CategoryHint, ResolvedModel } from "@eei/llm";
import { checkGenerated } from "@eei/pii";

export interface StageModels {
  analyze?: ResolvedModel;
  /** Writes replies and the opening of the digest. */
  draft?: ResolvedModel;
  /** What an org may use instead. */
  choices?: readonly ResolvedModel[];
}

/** What one org wants its mail read with. */
export interface OrgChoices {
  analyze?: ResolvedModel | undefined;
  draft?: ResolvedModel | undefined;
  categories: CategoryHint[];
}

export function applyChoices(settings: OrgSettings, models: StageModels, country: string): OrgChoices {
  // A choice that the server no longer offers falls back to the server's own model.
  const pick = (id: string | null) => models.choices?.find((model) => model.id === id);
  return {
    analyze: pick(settings.models.analyze) ?? models.analyze,
    draft: pick(settings.models.draft) ?? models.draft,
    // Written by an admin, but they go into prompts for cloud models like everything else.
    categories: settings.categories.map(({ id, name, description }) => ({
      id, name: checkGenerated(name, country), description: checkGenerated(description, country),
    })),
  };
}

/** Read for every job, so that a change applies at once. */
export async function readChoices(db: Db, orgId: string, models: StageModels, country: string): Promise<OrgChoices> {
  return applyChoices(await withOrg(db, orgId, getOrgSettings), models, country);
}
