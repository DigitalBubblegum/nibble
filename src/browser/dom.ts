/**
 * Functions that run inside the page. Each one must be self-contained:
 * Playwright sends only its source, not anything it closes over.
 * Their results come from the page, so callers validate them.
 */

/** Marks the time of the latest DOM change, for settling. */
export function watchMutations(): void {
  const key = "__nibbleMutatedAt";
  const mark = (): void => {
    Object.defineProperty(globalThis, key, { value: Date.now(), configurable: true, writable: true });
  };
  mark();
  new MutationObserver(mark).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
}

export function mutatedAt(): unknown {
  return (globalThis as Record<string, unknown>)["__nibbleMutatedAt"];
}

export function isConnected(el: Element): boolean {
  return el.isConnected;
}

export function describeControl(el: Element): { tag: string; type: string; role: string } {
  const input = el instanceof HTMLInputElement ? el : null;
  return {
    tag: el.tagName.toLowerCase(),
    type: input ? input.type : "",
    role: el.getAttribute("role") ?? "",
  };
}

/** Text of a choice: its aria-label, its labels, or its own text. */
export function choiceText(el: Element): string {
  const collapse = (value: string): string => value.replace(/\s+/g, " ").trim();
  const aria = collapse(el.getAttribute("aria-label") ?? "");
  if (aria) return aria;
  const labels = el instanceof HTMLInputElement && el.labels ? [...el.labels] : [];
  const labelled = collapse(labels.map((label) => label.textContent).join(" "));
  if (labelled) return labelled;
  if (el instanceof HTMLInputElement) return collapse(el.value);
  return collapse(el.textContent);
}

/** Every radio in the same group as `el`, in document order. */
export function radioGroup(el: Element): Element[] {
  const input = el instanceof HTMLInputElement ? el : null;
  const root = el.getRootNode();
  const scope: ParentNode = root instanceof Document || root instanceof ShadowRoot ? root : document;
  if (input?.name) {
    const named = [...scope.querySelectorAll('input[type="radio"]')].filter(
      (item) => item instanceof HTMLInputElement && item.name === input.name && item.form === input.form,
    );
    if (named.length > 0) return named;
  }
  const container = el.closest('fieldset, [role="radiogroup"]');
  if (container) return [...container.querySelectorAll('input[type="radio"], [role="radio"]')];
  return [el];
}

/** Native select options, without empty placeholders. */
export function selectOptions(el: Element): { index: number; label: string }[] {
  if (!(el instanceof HTMLSelectElement)) return [];
  return [...el.options]
    .map((option, index) => ({ index, value: option.value, label: option.label || option.value }))
    .filter((option) => option.value !== "")
    .map((option) => ({ index: option.index, label: option.label.replace(/\s+/g, " ").trim() }));
}

export function selectedLabels(el: Element): string[] {
  if (!(el instanceof HTMLSelectElement)) return [];
  return [...el.selectedOptions].map((option) => (option.label || option.value).replace(/\s+/g, " ").trim());
}

/** Visible options of a custom combobox or listbox. */
export function listOptions(el: Element): Element[] {
  const shown = (node: Element): boolean =>
    node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  const root = el.getRootNode();
  const scope = root instanceof Document || root instanceof ShadowRoot ? root : document;
  const lists: Element[] = [];
  if (el.getAttribute("role") === "listbox") lists.push(el);
  const ids = `${el.getAttribute("aria-controls") ?? ""} ${el.getAttribute("aria-owns") ?? ""}`
    .split(/\s+/)
    .filter((id) => id.length > 0);
  for (const id of ids) {
    const list = scope.getElementById(id);
    if (list) lists.push(list);
  }
  if (lists.length === 0) {
    for (const list of document.querySelectorAll('[role="listbox"]')) {
      if (shown(list)) lists.push(list);
    }
  }
  const options: Element[] = [];
  for (const list of lists) {
    for (const option of list.querySelectorAll('[role="option"]')) {
      if (shown(option) && !options.includes(option)) options.push(option);
    }
  }
  return options;
}

export function fieldValue(el: Element): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  if (el instanceof HTMLSelectElement) return el.value;
  return el.textContent.replace(/\s+/g, " ").trim();
}

export function fileNames(el: Element): string[] {
  if (!(el instanceof HTMLInputElement) || el.files === null) return [];
  return [...el.files].map((file) => file.name);
}

export function firstLabel(el: Element): Element | null {
  return el instanceof HTMLInputElement && el.labels ? (el.labels[0] ?? null) : null;
}

export function blur(el: Element): void {
  if (el instanceof HTMLElement) el.blur();
}

export function isMultiple(el: Element): boolean {
  return el instanceof HTMLSelectElement && el.multiple;
}

export function typeable(el: Element): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  );
}

export function isTextInput(el: Element): boolean {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

/**
 * Whether a text box hides its characters the way a password box does,
 * through `-webkit-text-security` or `text-security`. Such boxes are treated as password fields.
 */
export function hidesText(el: Element): boolean {
  const textTypes = ["", "text", "search", "tel", "url", "email", "number"];
  const textBox =
    (el instanceof HTMLInputElement && textTypes.includes(el.type)) ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable);
  if (!textBox) return false;
  const style = getComputedStyle(el);
  return [style.getPropertyValue("-webkit-text-security"), style.getPropertyValue("text-security")].some(
    (value) => value.trim() !== "" && value.trim() !== "none",
  );
}

/**
 * Values of password fields, and of text boxes that hide their characters,
 * including inside open shadow roots. Each hidden value is also given as the page shows it
 * elsewhere: with whitespace collapsed, and line by line.
 * Like every function here it runs inside the page, so it repeats the check in `hidesText`
 * rather than calling it.
 */
export function passwordValues(): string[] {
  const textTypes = ["", "text", "search", "tel", "url", "email", "number"];
  const hides = (el: Element): boolean => {
    const style = getComputedStyle(el);
    return [style.getPropertyValue("-webkit-text-security"), style.getPropertyValue("text-security")].some(
      (value) => value.trim() !== "" && value.trim() !== "none",
    );
  };
  const values: string[] = [];
  const add = (text: string): void => {
    const forms = [text, text.trim(), text.replace(/\s+/g, " ").trim()];
    for (const line of text.split(/\n/)) forms.push(line.replace(/\s+/g, " ").trim());
    for (const form of forms) if (form.length > 0 && !values.includes(form)) values.push(form);
  };
  const visit = (root: Document | ShadowRoot): void => {
    for (const input of root.querySelectorAll('input[type="password"]')) {
      if (input instanceof HTMLInputElement && input.value.length > 0) values.push(input.value);
    }
    for (const box of root.querySelectorAll("input, textarea, [contenteditable]")) {
      if (!hides(box)) continue;
      if (box instanceof HTMLInputElement && textTypes.includes(box.type)) {
        add(box.value);
      } else if (box instanceof HTMLTextAreaElement) {
        add(box.value);
      } else if (box instanceof HTMLElement && box.isContentEditable) {
        // innerText follows the hidden rendering, so the forms come from the DOM: the whole text,
        // each text node and each child element, as content lines and labels show them.
        add(box.textContent);
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
          add(node.textContent ?? "");
        for (const child of box.querySelectorAll("*")) add(child.textContent);
      }
    }
    for (const host of root.querySelectorAll("*")) {
      if (host.shadowRoot) visit(host.shadowRoot);
    }
  };
  visit(document);
  return values;
}
