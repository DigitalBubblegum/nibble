import type { Action, ActionClass, PageElement, PageState } from "../contracts.ts";

const IRREVERSIBLE_LABEL =
  /\b(submit(?:ting)?|apply(?:ing)?|pay(?:ing)?|buy(?:ing)?|send(?:ing)?|publish(?:ing)?|delet(?:e|ing)|confirm(?:ing)?)\b/i;
const SAFE_SUBMIT = /^(next|continue|search|filter|back)$/i;

export class Classifier {
  element(state: PageState, ref: string): PageElement | undefined {
    return state.elements.find((item) => item.ref === ref);
  }

  classOf(action: Action, state: PageState): ActionClass | "missing" {
    switch (action.kind) {
      case "goto":
        return "navigate";
      case "fill": {
        const target = this.element(state, action.ref);
        if (target === undefined) return "missing";
        return target.inputType === "password" ? "password" : "input";
      }
      case "select":
      case "check":
        return this.element(state, action.ref) === undefined ? "missing" : "input";
      case "upload":
        return this.element(state, action.ref) === undefined ? "missing" : "upload";
      case "click": {
        const target = this.element(state, action.ref);
        if (target === undefined) return "missing";
        return this.clickClass(target);
      }
      case "press": {
        const target = this.element(state, action.ref);
        if (target === undefined) return "missing";
        return this.pressClass(target, action.key);
      }
    }
  }

  clickClass(target: PageElement): ActionClass {
    const label = target.key.label.trim();
    if (IRREVERSIBLE_LABEL.test(label)) return "irreversible";
    if (this.isButton(target) && label === "") return "irreversible";
    if (this.isSubmit(target) && !SAFE_SUBMIT.test(label)) return "irreversible";
    return "click";
  }

  pressClass(target: PageElement, key: string): ActionClass {
    const pressed = this.normalizeKey(key);
    if (this.isButton(target) && (pressed === "enter" || pressed === "space")) {
      return this.clickClass(target);
    }
    if (pressed !== "enter") return "input";
    if (this.isSearch(target) || this.isMultiline(target) || this.isCombobox(target)) {
      return "input";
    }
    return "irreversible";
  }

  normalizeKey(key: string): string {
    if (key === " " || key.endsWith("+ ")) return "space";
    const parts = key.split("+");
    const last = parts[parts.length - 1] ?? "";
    const base = last === " " ? "space" : last.trim().toLowerCase();
    if (base === "enter" || base === "numpadenter" || base === "return") return "enter";
    if (base === "space" || base === "spacebar") return "space";
    return base;
  }

  isButton(target: PageElement): boolean {
    const role = target.key.role.toLowerCase();
    const type = target.inputType?.toLowerCase();
    return (
      role === "button" || type === "submit" || type === "button" || type === "reset" || type === "image"
    );
  }

  isSubmit(target: PageElement): boolean {
    const type = target.inputType?.toLowerCase();
    if (type === "submit" || type === "image") return true;
    if (type === "button" || type === "reset") return false;
    return target.key.role.toLowerCase() === "button";
  }

  isSearch(target: PageElement): boolean {
    return target.key.role.toLowerCase() === "searchbox" || target.inputType?.toLowerCase() === "search";
  }

  isMultiline(target: PageElement): boolean {
    return target.inputType?.toLowerCase() === "textarea";
  }

  isCombobox(target: PageElement): boolean {
    return target.key.role.toLowerCase() === "combobox";
  }
}
