/** Browser-side helpers. Each export is self-contained so Playwright can serialize it. */

export function installShown(): void {
  const shown = (node: Element, allowHiddenNative = false): boolean => {
    if (!(node instanceof HTMLElement) && !(node instanceof SVGElement)) return false;
    const html = node as HTMLElement;
    const native =
      html instanceof HTMLInputElement &&
      (html.type === "file" || html.type === "checkbox" || html.type === "radio");
    let current: Element | null = html;
    while (current) {
      const style = current.ownerDocument.defaultView?.getComputedStyle(current);
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return false;
      }
      if (current instanceof HTMLElement && current.hidden) return false;
      if (current.getAttribute("aria-hidden") === "true") return false;
      if (Number(style.opacity) === 0 && !(allowHiddenNative && native && current === html)) return false;
      const fontSize = Number.parseFloat(style.fontSize);
      if (Number.isFinite(fontSize) && fontSize < 2 && current === html) return false;
      const parentNode: Node | null = current.parentNode;
      current = current.parentElement ?? (parentNode instanceof ShadowRoot ? parentNode.host : null);
    }
    const raw = html.getBoundingClientRect();
    if (!(allowHiddenNative && native) && (raw.width < 1 || raw.height < 1)) return false;
    const style = html.ownerDocument.defaultView?.getComputedStyle(html);
    if (style && !(allowHiddenNative && native)) {
      if (style.clipPath !== "none" && style.clipPath !== "") return false;
      if ((style.overflow === "hidden" || style.overflow === "clip") && raw.width <= 1 && raw.height <= 1) {
        return false;
      }
    }
    const rect = { left: raw.left, top: raw.top, right: raw.right, bottom: raw.bottom };
    let ancestor: Element | null =
      html.parentElement ?? (html.parentNode instanceof ShadowRoot ? html.parentNode.host : null);
    while (ancestor) {
      const ancestorStyle = ancestor.ownerDocument.defaultView?.getComputedStyle(ancestor);
      if (ancestorStyle) {
        const overflowX = ancestorStyle.overflowX;
        const overflowY = ancestorStyle.overflowY;
        const scrollable =
          overflowX === "auto" ||
          overflowX === "scroll" ||
          overflowX === "overlay" ||
          overflowY === "auto" ||
          overflowY === "scroll" ||
          overflowY === "overlay";
        const clipped =
          overflowX === "hidden" || overflowX === "clip" || overflowY === "hidden" || overflowY === "clip";
        const box = ancestor.getBoundingClientRect();
        if (scrollable && ancestor instanceof HTMLElement) {
          if (rect.bottom <= box.top) {
            const shift = Math.min(box.top - rect.top, ancestor.scrollTop + ancestor.clientHeight);
            rect.top += shift;
            rect.bottom += shift;
          } else if (rect.top >= box.bottom) {
            const room = ancestor.scrollHeight - ancestor.clientHeight - ancestor.scrollTop;
            const shift = Math.min(rect.bottom - box.bottom, Math.max(room, 0));
            rect.top -= shift;
            rect.bottom -= shift;
          }
          if (rect.right <= box.left) {
            const shift = Math.min(box.left - rect.left, ancestor.scrollLeft + ancestor.clientWidth);
            rect.left += shift;
            rect.right += shift;
          } else if (rect.left >= box.right) {
            const room = ancestor.scrollWidth - ancestor.clientWidth - ancestor.scrollLeft;
            const shift = Math.min(rect.right - box.right, Math.max(room, 0));
            rect.left -= shift;
            rect.right -= shift;
          }
        }
        if (clipped) {
          const overlap = !(
            rect.right <= box.left ||
            rect.left >= box.right ||
            rect.bottom <= box.top ||
            rect.top >= box.bottom
          );
          if (!overlap) return false;
        }
      }
      const parentNode: Node | null = ancestor.parentNode;
      ancestor = ancestor.parentElement ?? (parentNode instanceof ShadowRoot ? parentNode.host : null);
    }
    const doc = html.ownerDocument.documentElement;
    const width = Math.max(doc.scrollWidth, doc.clientWidth);
    const height = Math.max(doc.scrollHeight, doc.clientHeight);
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= width || rect.top >= height) return false;
    return true;
  };
  (globalThis as unknown as { __nibbleShown: typeof shown }).__nibbleShown = shown;
}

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
  formScope: string;
  rootScope: string;
  safeName: string;
} {
  const shown = (
    globalThis as unknown as { __nibbleShown?: (node: Element, allowHiddenNative?: boolean) => boolean }
  ).__nibbleShown;
  const element = el as HTMLElement;
  const input = element instanceof HTMLInputElement ? element : null;
  const select = element instanceof HTMLSelectElement ? element : null;
  const area = element instanceof HTMLTextAreaElement ? element : null;
  const type = input ? input.type : element instanceof HTMLButtonElement ? element.type : "";
  const nativeHidden = type === "file" || type === "checkbox" || type === "radio";
  const root = element.getRootNode();
  let label: HTMLElement | null = null;
  if (element.id && (root instanceof Document || root instanceof ShadowRoot)) {
    const labelled = root.querySelector(`label[for="${CSS.escape(element.id)}"]`);
    if (labelled instanceof HTMLElement) label = labelled;
  }
  if (!label) {
    const wrapped = element.closest("label");
    if (wrapped instanceof HTMLElement) label = wrapped;
  }
  const visible = shown
    ? nativeHidden
      ? shown(element, true) || (label ? shown(label) : false)
      : shown(element)
    : false;
  const options = select
    ? [...select.options]
        .filter((option) => option.value !== "")
        .map((option) => option.label || option.value)
    : [];
  const accept = input?.accept
    ? input.accept
        .split(",")
        .map((part) => part.replace(/\s+/g, " ").trim())
        .filter((part) => part.length > 0)
    : [];
  const legendNode = element.closest("fieldset");
  const legend = (legendNode?.querySelector("legend")?.textContent ?? "").replace(/\s+/g, " ").trim();
  const scopeOf = (node: Element): string => {
    const parts: string[] = [];
    let current: Element | null = node;
    while (current) {
      const parent: Element | null = current.parentElement;
      const rootNode: Node = current.getRootNode();
      const host: Element | null = rootNode instanceof ShadowRoot ? rootNode.host : null;
      const container: Element | null = parent ?? host;
      if (!container) {
        parts.unshift(current.id || current.tagName.toLowerCase());
        break;
      }
      const index = [...container.children].indexOf(current);
      parts.unshift(`${current.tagName.toLowerCase()}${String(index)}`);
      current = container;
    }
    return parts.join("/");
  };
  const form = input?.form ?? select?.form ?? area?.form ?? element.closest("form");
  const formScope = form ? scopeOf(form) : "";
  const rootScope = scopeOf(
    element.getRootNode() instanceof ShadowRoot
      ? (element.getRootNode() as ShadowRoot).host
      : element.ownerDocument.documentElement,
  );
  const referencedText = (id: string, seen: Set<string>): string => {
    if (seen.has(id)) return "";
    seen.add(id);
    const rootNode = element.getRootNode();
    const target =
      rootNode instanceof Document || rootNode instanceof ShadowRoot ? rootNode.getElementById(id) : null;
    if (!target) return "";
    if (target instanceof HTMLInputElement && target.type === "password") return "";
    const labelledBy = target.getAttribute("aria-labelledby");
    if (labelledBy) {
      return labelledBy
        .split(/\s+/)
        .map((part) => referencedText(part, seen))
        .filter((part) => part.length > 0)
        .join(" ");
    }
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      if (target instanceof HTMLInputElement && target.type === "password") return "";
      return target.value;
    }
    return (target.textContent ?? "").replace(/\s+/g, " ").trim();
  };
  const labelledBy = element.getAttribute("aria-labelledby");
  const safeName = labelledBy
    ? labelledBy
        .split(/\s+/)
        .map((part) => referencedText(part, new Set<string>()))
        .filter((part) => part.length > 0)
        .join(" ")
    : "";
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
    formScope,
    rootScope,
    safeName,
  };
}

export function passwordSecrets(): string[] {
  const secrets: string[] = [];
  const visit = (root: Document | ShadowRoot): void => {
    for (const input of root.querySelectorAll("input[type=password]")) {
      if (input instanceof HTMLInputElement && input.value) secrets.push(input.value);
    }
    for (const host of root.querySelectorAll("*")) {
      if (host.shadowRoot) visit(host.shadowRoot);
    }
  };
  visit(document);
  return secrets;
}

export function frameElementShown(el: Element): boolean {
  const shown = (
    globalThis as unknown as { __nibbleShown?: (node: Element, allowHiddenNative?: boolean) => boolean }
  ).__nibbleShown;
  return shown ? shown(el) : false;
}

export function contentLines(): string[] {
  const shown = (
    globalThis as unknown as { __nibbleShown?: (node: Element, allowHiddenNative?: boolean) => boolean }
  ).__nibbleShown;
  if (!shown) return [];
  const lines: string[] = [];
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
  visit(document);
  return lines;
}

export function alertTexts(): string[] {
  const shown = (
    globalThis as unknown as { __nibbleShown?: (node: Element, allowHiddenNative?: boolean) => boolean }
  ).__nibbleShown;
  if (!shown) return [];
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
  const texts: string[] = [];
  const visit = (root: Document | ShadowRoot): void => {
    for (const el of root.querySelectorAll("[role=alert], [role=status]")) {
      if (!(el instanceof HTMLElement) || !shown(el)) continue;
      const text = visibleText(el);
      if (text) texts.push(text);
    }
    for (const host of root.querySelectorAll("*")) {
      if (host.shadowRoot) visit(host.shadowRoot);
    }
  };
  visit(document);
  return texts;
}
