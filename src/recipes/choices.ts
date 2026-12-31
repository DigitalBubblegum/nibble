import type { ElementKey, PageElement } from "../contracts.ts";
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

  /**
   * Identity of one named radio group in one frame. A radio with no group is
   * never merged with another click. `nth` separates two named groups that
   * share an outer fieldset legend.
   */
  radioGroupId(target: ElementKey): string | undefined {
    const group = target.group?.trim() ?? "";
    if (group === "") return undefined;
    return JSON.stringify(["radio", group, target.nth, target.frames]);
  }

  addParam(target: ElementKey, params: Record<string, string>, taken: Set<string>): string {
    const label = this.fieldLabel(target);
    const param = this.names.uniqueParam(this.names.paramFromLabel(label), taken);
    taken.add(param);
    params[param] = label;
    return param;
  }

  /**
   * A snapshot radio group is one element whose label is the question and whose
   * options are the answers. The recorded key has a blank label, so the group is
   * found by role, group, nth and frames.
   */
  groupedRadio(target: ElementKey, elements: readonly PageElement[]): PageElement | undefined {
    if (target.role !== "radio") return undefined;
    const matches = elements.filter((element) => this.sameRadioGroup(target, element));
    if (matches.length === 0) return undefined;
    if (matches.length > 1) {
      throw new Error("several elements match the target. Record the recipe again.");
    }
    return matches[0];
  }

  /** Exact option text. The group's own label is not an answer. */
  optionOf(group: PageElement, value: string): string {
    if (value === group.key.label) {
      throw new Error("the group label is not an answer. Choose one of the listed options.");
    }
    const options = group.options ?? [];
    const matches = options.filter((option) => option === value);
    if (matches.length !== 1) {
      throw new Error("no exact option match. Choose one of the listed options and replay again.");
    }
    const option = matches[0];
    if (option === undefined) {
      throw new Error("no exact option match. Choose one of the listed options and replay again.");
    }
    return option;
  }

  private sameRadioGroup(target: ElementKey, element: PageElement): boolean {
    if (element.key.role !== "radio") return false;
    if ((element.options?.length ?? 0) === 0) return false;
    if (element.key.nth !== target.nth) return false;
    if ((element.key.group ?? "") !== (target.group ?? "")) return false;
    if (JSON.stringify(element.key.frames) !== JSON.stringify(target.frames)) return false;
    if (target.label !== "" && element.key.label !== target.label) return false;
    return true;
  }
}
