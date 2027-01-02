import type { Action, ActionClass, PageElement, PageState } from "../contracts.ts";

const IRREVERSIBLE_LABEL =
  /\b(submit(?:ting)?|apply(?:ing)?|pay(?:ing)?|buy(?:ing)?|send(?:ing)?|publish(?:ing)?|delet(?:e|ing)|confirm(?:ing)?)\b/i;
/** Labels that start a purchase: purchase, checkout or check out, and place order. */
const PURCHASE_LABEL =
  /\b(purchas(?:e|ing)|check(?:ing)?[\s-]?out|plac(?:e|ing) (?:your |my |the |an |a )?orders?)\b/i;
const WHITESPACE_RUN = /\s+/g;
/** Invisible format characters (zero-width spaces, joiners, direction marks) that can split a label's words. */
const FORMAT_CHARS = /\p{Cf}/gu;
/** Combining marks, such as accents, joiners and variation selectors. */
const MARKS = /\p{M}/gu;
/** Anything that is not a letter or a digit, used to split a label into words. */
const NON_WORD = /[^\p{L}\p{N}]+/u;
/** Roles and input types where Space types a character rather than activating the element. */
const TEXT_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const TEXT_TYPES = new Set([
  "text",
  "email",
  "search",
  "tel",
  "url",
  "number",
  "textarea",
  "select",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
]);
const SAFE_SUBMIT = /^(next|continue|search|filter|back)$/i;
const MODIFIERS = new Set(["shift", "control", "alt", "meta", "controlormeta"]);
const ENTER_KEYS = new Set(["enter", "numpadenter", "\n", "\r"]);
const SPACE_KEYS = new Set(["space", " "]);
const KNOWN_KEYS = new Set([
  "escape",
  "f1",
  "f2",
  "f3",
  "f4",
  "f5",
  "f6",
  "f7",
  "f8",
  "f9",
  "f10",
  "f11",
  "f12",
  "backquote",
  "`",
  "~",
  "digit1",
  "digit2",
  "digit3",
  "digit4",
  "digit5",
  "digit6",
  "digit7",
  "digit8",
  "digit9",
  "digit0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "0",
  "!",
  "@",
  "#",
  "$",
  "%",
  "^",
  "&",
  "*",
  "(",
  ")",
  "minus",
  "-",
  "_",
  "equal",
  "=",
  "backslash",
  "\\",
  "|",
  "backspace",
  "tab",
  "keyq",
  "keyw",
  "keye",
  "keyr",
  "keyt",
  "keyy",
  "keyu",
  "keyi",
  "keyo",
  "keyp",
  "q",
  "w",
  "e",
  "r",
  "t",
  "y",
  "u",
  "i",
  "o",
  "p",
  "bracketleft",
  "[",
  "{",
  "bracketright",
  "]",
  "}",
  "capslock",
  "keya",
  "keys",
  "keyd",
  "keyf",
  "keyg",
  "keyh",
  "keyj",
  "keyk",
  "keyl",
  "a",
  "s",
  "d",
  "f",
  "g",
  "h",
  "j",
  "k",
  "l",
  "semicolon",
  ";",
  ":",
  "quote",
  "'",
  '"',
  "enter",
  "shiftleft",
  "shiftright",
  "shift",
  "keyz",
  "keyx",
  "keyc",
  "keyv",
  "keyb",
  "keyn",
  "keym",
  "z",
  "x",
  "c",
  "v",
  "b",
  "n",
  "m",
  "comma",
  ",",
  "<",
  "period",
  ".",
  ">",
  "slash",
  "/",
  "?",
  "controlleft",
  "controlright",
  "control",
  "metaleft",
  "metaright",
  "meta",
  "altleft",
  "altright",
  "alt",
  "space",
  " ",
  "altgraph",
  "contextmenu",
  "printscreen",
  "scrolllock",
  "pause",
  "pageup",
  "pagedown",
  "insert",
  "delete",
  "home",
  "end",
  "arrowleft",
  "arrowup",
  "arrowright",
  "arrowdown",
  "audiovolumemute",
  "audiovolumedown",
  "audiovolumeup",
  "mediatracknext",
  "mediatrackprevious",
  "mediaplaypause",
  "numlock",
  "numpaddivide",
  "numpadmultiply",
  "numpadsubtract",
  "numpad7",
  "numpad8",
  "numpad9",
  "numpad4",
  "numpad5",
  "numpad6",
  "numpadadd",
  "+",
  "numpad1",
  "numpad2",
  "numpad3",
  "numpad0",
  "numpaddecimal",
  "numpadenter",
  "\n",
  "\r",
]);

export class Classifier {
  element(state: PageState, ref: string): PageElement | undefined {
    return state.elements.find((item) => item.ref === ref);
  }

  classOf(action: Action, state: PageState): ActionClass | "missing" | "unknown" {
    switch (action.kind) {
      case "goto":
        return "navigate";
      case "fill": {
        const target = this.element(state, action.ref);
        if (target === undefined) return "missing";
        return this.isPassword(target) ? "password" : "input";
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
    const visible = label.replace(FORMAT_CHARS, "").replace(MARKS, "").trim();
    if (this.labelVariants(label).some((variant) => this.heldLabel(variant))) return "irreversible";
    if (this.isButton(target) && visible === "") return "irreversible";
    if (this.isSubmit(target) && !SAFE_SUBMIT.test(label)) return "irreversible";
    return "click";
  }

  /**
   * The raw label plus cleaned readings of it. A label is held when any reading matches, so
   * cleaning can only add holds: invisible characters removed or read as spaces, and
   * compatibility forms (full-width, styled letters) and accents folded to plain letters.
   */
  labelVariants(label: string): string[] {
    const removed = label.replace(FORMAT_CHARS, "");
    const spaced = label.replace(FORMAT_CHARS, " ");
    const variants = [label, removed, spaced];
    for (const variant of [removed, spaced]) {
      variants.push(variant.normalize("NFKD").replace(MARKS, ""));
      variants.push(variant.normalize("NFKC").normalize("NFD").replace(MARKS, ""));
    }
    return variants;
  }

  heldLabel(label: string): boolean {
    const spaced = label.replace(WHITESPACE_RUN, " ");
    if (IRREVERSIBLE_LABEL.test(spaced) || PURCHASE_LABEL.test(spaced)) return true;
    return this.purchaseWords(spaced.toLowerCase().split(NON_WORD));
  }

  /** Purchase phrases split by any punctuation: check out, check_out, place-order, place this order. */
  purchaseWords(words: string[]): boolean {
    return words.some((word, index) => {
      const next = words[index + 1] ?? "";
      const after = words[index + 2] ?? "";
      if (word === "checkout" || word === "purchase" || word === "purchasing") return true;
      if ((word === "check" || word === "checking") && next === "out") return true;
      if (word === "place" || word === "placing") {
        return next === "order" || next === "orders" || after === "order" || after === "orders";
      }
      return false;
    });
  }

  isTextEntry(target: PageElement): boolean {
    const type = target.inputType?.toLowerCase();
    return TEXT_ROLES.has(target.key.role.toLowerCase()) || (type !== undefined && TEXT_TYPES.has(type));
  }

  pressClass(target: PageElement, key: string): ActionClass | "unknown" {
    const pressed = this.normalizeKey(key);
    if (pressed === undefined) return "unknown";
    if (this.isPassword(target)) return pressed === "enter" ? "irreversible" : "password";
    if (this.isButton(target) && (pressed === "enter" || pressed === "space")) {
      return this.clickClass(target);
    }
    if (pressed === "space" && !this.isTextEntry(target)) {
      // Menu items, tabs, options and similar widgets can act on Space: hold it when the label is held.
      return this.clickClass(target) === "irreversible" ? "irreversible" : "input";
    }
    if (pressed !== "enter") return "input";
    if (this.isSearch(target) || this.isMultiline(target) || this.isCombobox(target)) {
      return "input";
    }
    return "irreversible";
  }

  normalizeKey(key: string): "enter" | "space" | "other" | undefined {
    const tokens = this.splitKey(key);
    const base = tokens[tokens.length - 1];
    if (base === undefined) return undefined;
    for (const modifier of tokens.slice(0, -1)) {
      if (!MODIFIERS.has(modifier.toLowerCase())) return undefined;
    }
    if (ENTER_KEYS.has(base) || ENTER_KEYS.has(base.toLowerCase())) return "enter";
    if (SPACE_KEYS.has(base) || SPACE_KEYS.has(base.toLowerCase())) return "space";
    if (KNOWN_KEYS.has(base) || KNOWN_KEYS.has(base.toLowerCase())) return "other";
    return undefined;
  }

  splitKey(key: string): string[] {
    const tokens: string[] = [];
    let building = "";
    for (const char of key) {
      if (char === "+" && building !== "") {
        tokens.push(building);
        building = "";
      } else {
        building += char;
      }
    }
    tokens.push(building);
    return tokens;
  }

  isPassword(target: PageElement): boolean {
    return target.inputType?.toLowerCase() === "password";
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
