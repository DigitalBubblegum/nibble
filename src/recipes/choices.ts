import type { ElementKey } from "../contracts.ts";
import { RecipeNames } from "./names.ts";

/** Roles whose click label is the chosen answer, so the recipe stores a parameter instead. */
const ANSWER_ROLES = new Set(["option", "radio", "checkbox", "switch", "menuitemradio", "menuitemcheckbox"]);

export class RecipeChoices {
  private readonly names = new RecipeNames();

  isAnswer(role: string): boolean {
    return ANSWER_ROLES.has(role);
  }

  /** Drops the chosen label so the recipe file does not keep the answer. */
  blank(target: ElementKey): ElementKey {
    return { ...target, label: "" };
  }

  /** Field name used for the parameter: the group when present, otherwise the role. */
  fieldLabel(target: ElementKey): string {
    const group = target.group?.trim() ?? "";
    return group === "" ? target.role : group;
  }

  /** Same radio group, ignoring the chosen label. */
  radioGroupId(target: ElementKey): string {
    return JSON.stringify(["radio", target.group ?? "", target.frames]);
  }

  addParam(target: ElementKey, params: Record<string, string>, taken: Set<string>): string {
    const label = this.fieldLabel(target);
    const param = this.names.uniqueParam(this.names.paramFromLabel(label), taken);
    taken.add(param);
    params[param] = label;
    return param;
  }
}
