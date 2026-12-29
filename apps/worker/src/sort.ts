import type { RawEmail, SortOutput } from "@eei/core";
import { SENT_LABEL } from "@eei/db";
import { asLocal, sortRawEmail } from "@eei/llm";
import { readChoices, type StageModels } from "./choices.js";
import { type ModelTaskDeps, runModelTask } from "./model-task.js";

export interface SorterDeps extends ModelTaskDeps {
  models: StageModels;
  defaultPhoneCountry: string;
}

export type Sorted = { model: string; output: SortOutput };
/** Null when there is no local model for the org, or it gave no answer. Never rejects. */
export type Sorter = (orgId: string, email: RawEmail) => Promise<Sorted | null>;

/** For mail that could not be sanitized: if the org's mail is read by a local model anyway, that one may sort it. */
export function createSorter(deps: SorterDeps): Sorter {
  return async (orgId, email) => {
    if (email.labels.includes(SENT_LABEL)) return null;
    try {
      const { analyze, categories } = await readChoices(deps.db, orgId, deps.models, deps.defaultPhoneCountry);
      const model = analyze && asLocal(analyze);
      if (!model) return null;
      const output = await runModelTask(deps, { orgId, mailboxId: email.mailboxId, task: "analyze" }, model, (options) =>
        sortRawEmail(model, email, { ...options, categories }),
      );
      return { model: model.id, output };
    } catch {
      // The message is stored for review without it, as it would be with a cloud model.
      return null;
    }
  };
}
