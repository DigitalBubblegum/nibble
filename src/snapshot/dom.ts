/** Browser-side helpers. Each export is self-contained so Playwright can serialize it. */

export function inspectElement(el: Element): {
  tag: string;
  type: string;
  value: string;
  passwordSet: boolean;
  checked: boolean;
  required: boolean;
  disabled: boolean;
  accept: string[];
  options: string[];
  name: string;
  legend: string;
  visible: boolean;
} {
  const shown = (node: Element, allowFile: boolean): boolean => {
    if (!(node instanceof HTMLElement) && !(node instanceof SVGElement)) return false;
    const html = node as HTMLElement;
    const file = html instanceof HTMLInputElement && html.type === "file";
    let current: Element | null = html;
    while (current) {
      const style = current.ownerDocument.defaultView?.getComputedStyle(current);
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")
        return false;
      if (current instanceof HTMLElement && current.hidden) return false;
      if (current.getAttribute("aria-hidden") === "true") return false;
      if (Number(style.opacity) === 0 && !(allowFile && file && current === html)) return false;
      const parentNode: Node | null = current.parentNode;
      current = current.parentElement ?? (parentNode instanceof ShadowRoot ? parentNode.host : null);
    }
    const rect = html.getBoundingClientRect();
    if (!allowFile && (rect.width < 1 || rect.height < 1)) return false;
    const style = html.ownerDocument.defaultView?.getComputedStyle(html);
    if (style && !allowFile) {
      if (style.clipPath !== "none" && style.clipPath !== "") return false;
      if ((style.overflow === "hidden" || style.overflow === "clip") && rect.width <= 1 && rect.height <= 1) {
        return false;
      }
    }
    const doc = html.ownerDocument.documentElement;
    const width = Math.max(doc.scrollWidth, doc.clientWidth);
    const height = Math.max(doc.scrollHeight, doc.clientHeight);
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= width || rect.top >= height) return false;
    return true;
  };

  const element = el as HTMLElement;
  const input = element instanceof HTMLInputElement ? element : null;
  const select = element instanceof HTMLSelectElement ? element : null;
  const area = element instanceof HTMLTextAreaElement ? element : null;
  const type = input ? input.type : element instanceof HTMLButtonElement ? element.type : "";
  const file = type === "file";
  const visibleTarget = file ? (element.closest("label") ?? element.parentElement ?? element) : element;
  const visible = file ? shown(visibleTarget, true) || shown(element, true) : shown(element, false);
  const options = select
    ? [...select.options]
        .filter((option) => option.value !== "")
        .map((option) => option.label || option.value)
    : [];
  const accept = input?.accept
    ? input.accept
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
    : [];
  const legend = (element.closest("fieldset")?.querySelector("legend")?.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim();
  let value = "";
  let passwordSet = false;
  if (input && type === "password") passwordSet = input.value.length > 0;
  else if (input && type !== "file" && type !== "checkbox" && type !== "radio") value = input.value;
  else if (area) value = area.value;
  else if (select) {
    value = [...select.selectedOptions]
      .filter((option) => option.value !== "")
      .map((option) => option.label || option.value)
      .join(", ");
  }
  return {
    tag: element.tagName.toLowerCase(),
    type,
    value,
    passwordSet,
    checked: input?.checked === true,
    required:
      input?.required === true ||
      select?.required === true ||
      area?.required === true ||
      element.getAttribute("aria-required") === "true",
    disabled:
      input?.disabled === true ||
      select?.disabled === true ||
      area?.disabled === true ||
      element.getAttribute("aria-disabled") === "true",
    accept,
    options,
    name: input?.name ?? select?.name ?? area?.name ?? "",
    legend,
    visible,
  };
}

export function contentLines(): string[] {
  const shown = (node: Element): boolean => {
    if (!(node instanceof HTMLElement) && !(node instanceof SVGElement)) return false;
    const html = node as HTMLElement;
    let current: Element | null = html;
    while (current) {
      const style = current.ownerDocument.defaultView?.getComputedStyle(current);
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")
        return false;
      if (current instanceof HTMLElement && current.hidden) return false;
      if (current.getAttribute("aria-hidden") === "true") return false;
      if (Number(style.opacity) === 0) return false;
      const parentNode: Node | null = current.parentNode;
      current = current.parentElement ?? (parentNode instanceof ShadowRoot ? parentNode.host : null);
    }
    const rect = html.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = html.ownerDocument.defaultView?.getComputedStyle(html);
    if (style) {
      if (style.clipPath !== "none" && style.clipPath !== "") return false;
      if ((style.overflow === "hidden" || style.overflow === "clip") && rect.width <= 1 && rect.height <= 1) {
        return false;
      }
    }
    const doc = html.ownerDocument.documentElement;
    const width = Math.max(doc.scrollWidth, doc.clientWidth);
    const height = Math.max(doc.scrollHeight, doc.clientHeight);
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= width || rect.top >= height) return false;
    return true;
  };

  const lines: string[] = [];
  const visit = (root: Document | ShadowRoot): void => {
    for (const el of root.querySelectorAll("h1, h2, h3, h4, h5, h6, p, li")) {
      if (!(el instanceof HTMLElement) || !shown(el)) continue;
      if (el.closest("label, button, select, textarea")) continue;
      if (el.tagName === "LI" && el.querySelector("a, button, input, select, textarea")) continue;
      const text = visibleText(el);
      if (!text) continue;
      const tag = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) lines.push(`${"#".repeat(Number(tag.slice(1)))} ${text}`);
      else lines.push(text);
    }
    for (const host of root.querySelectorAll("*")) {
      if (host.shadowRoot) visit(host.shadowRoot);
    }
  };
  const visibleText = (el: HTMLElement): string => {
    const parts: string[] = [];
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (parent && shown(parent)) parts.push(node.textContent ?? "");
      node = walker.nextNode();
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  };

  visit(document);
  return lines;
}

function visibleAlertText(el: HTMLElement): string {
  const shown = (node: Element): boolean => {
    if (!(node instanceof HTMLElement)) return false;
    let current: Element | null = node;
    while (current) {
      const style = current.ownerDocument.defaultView?.getComputedStyle(current);
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")
        return false;
      if (current instanceof HTMLElement && current.hidden) return false;
      if (current.getAttribute("aria-hidden") === "true") return false;
      if (Number(style.opacity) === 0) return false;
      const parentNode: Node | null = current.parentNode;
      current = current.parentElement ?? (parentNode instanceof ShadowRoot ? parentNode.host : null);
    }
    const rect = node.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const doc = node.ownerDocument.documentElement;
    const width = Math.max(doc.scrollWidth, doc.clientWidth);
    const height = Math.max(doc.scrollHeight, doc.clientHeight);
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= width || rect.top >= height) return false;
    return true;
  };
  const parts: string[] = [];
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && shown(parent)) parts.push(node.textContent ?? "");
    node = walker.nextNode();
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function alertTexts(): string[] {
  const shown = (node: Element): boolean => {
    if (!(node instanceof HTMLElement)) return false;
    let current: Element | null = node;
    while (current) {
      const style = current.ownerDocument.defaultView?.getComputedStyle(current);
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")
        return false;
      if (current instanceof HTMLElement && current.hidden) return false;
      if (Number(style.opacity) === 0) return false;
      const parentNode: Node | null = current.parentNode;
      current = current.parentElement ?? (parentNode instanceof ShadowRoot ? parentNode.host : null);
    }
    const rect = node.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  };
  const texts: string[] = [];
  for (const el of document.querySelectorAll("[role=alert], [role=status]")) {
    if (!(el instanceof HTMLElement) || !shown(el)) continue;
    const text = visibleAlertText(el);
    if (text) texts.push(text);
  }
  return texts;
}
