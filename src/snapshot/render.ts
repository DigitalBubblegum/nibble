import type { PageElement, PageState, RenderOptions } from "../contracts.ts";
import { escapeText, quote, shortenUrl, shortenUrlsInText, tokens } from "./text.ts";

const DEFAULT_BUDGET = 2_000;
const MAX_OPTIONS = 12;
const DIFF_OPTIONS = 2;

export function renderPage(state: PageState, options: RenderOptions): string {
  const budget = options.budget > 0 ? options.budget : DEFAULT_BUDGET;
  const cursor = parseCursor(options.cursor);
  const header = renderHeader(state, options.tier);
  const elementLines = state.elements.map((element) => renderElement(element, MAX_OPTIONS));
  const contentLines =
    state.content.length > 0 ? state.content.split("\n").map((line) => shortenUrlsInText(line)) : [];
  const messageLines = state.messages.map((message) => `! ${escapeText(shortenUrlsInText(message))}`);

  if (cursor?.kind === "c") {
    return pack(header, [], contentLines.slice(cursor.index), [], budget, 0, cursor.index, true);
  }
  const start = cursor?.kind === "e" ? cursor.index : 0;
  return pack(
    cursor ? "" : header,
    elementLines.slice(start),
    cursor ? [] : contentLines,
    cursor ? [] : messageLines,
    budget,
    start,
    0,
    false,
  );
}

export function renderDiff(before: PageState, after: PageState, options: RenderOptions): string {
  if (before.documentId !== after.documentId) return renderPage(after, options);
  const budget = options.budget > 0 ? options.budget : DEFAULT_BUDGET;
  const beforeByRef = new Map(before.elements.map((element) => [element.ref, element]));
  const afterByRef = new Map(after.elements.map((element) => [element.ref, element]));
  const lines: string[] = [];
  for (const element of before.elements) {
    if (!afterByRef.has(element.ref)) lines.push(`- ${element.ref}`);
  }
  for (const element of after.elements) {
    const previous = beforeByRef.get(element.ref);
    if (!previous) {
      lines.push(`+ ${renderElement(element, DIFF_OPTIONS)}`);
      continue;
    }
    const change = renderChange(previous, element);
    if (change) lines.push(change);
  }
  const beforeMessages = new Set(before.messages);
  for (const message of after.messages) {
    if (!beforeMessages.has(message)) lines.push(`! ${escapeText(shortenUrlsInText(message))}`);
  }
  const text = lines.join("\n");
  if (tokens(text) <= budget) return text;
  return renderPage(after, options);
}

export function renderElement(element: PageElement, maxOptions: number): string {
  const parts = [element.ref, element.key.role, quote(shortenUrlsInText(element.key.label))];
  if (element.key.role === "checkbox" && element.key.group) {
    parts.push(`[${escapeText(shortenUrlsInText(element.key.group))}]`);
  }
  if (element.required) parts.push("*");
  if (element.disabled) parts.push("(disabled)");
  if (element.options && element.options.length > 0) {
    parts.push(optionList(element.ref, element.options, maxOptions));
  } else if (element.key.role === "combobox") {
    parts.push(`[options: look ${element.ref}]`);
  }
  if (element.inputType === "file" && element.accept && element.accept.length > 0) {
    parts.push(`(${element.accept.map((item) => escapeText(item.replace(/^\./, ""))).join(", ")})`);
  }
  if (element.value !== undefined && element.value !== "") {
    const shown = element.key.role === "select" ? element.value : shortenUrlsInText(element.value);
    parts.push(`= ${quote(shown)}`);
  }
  if (element.checked) parts.push("= checked");
  return parts.join(" ");
}

function optionList(ref: string, options: string[], maxOptions: number): string {
  const escaped = options.map((option) => escapeText(option));
  if (escaped.length <= maxOptions) return `(${escaped.join(" | ")})`;
  const shown = escaped.slice(0, maxOptions);
  const more = escaped.length - shown.length;
  return `(${shown.join(" | ")} | … ${String(more)} more: look ${ref})`;
}

function renderChange(before: PageElement, after: PageElement): string | undefined {
  const bits: string[] = [];
  if (before.value !== after.value) {
    const shown = after.key.role === "select" ? (after.value ?? "") : shortenUrlsInText(after.value ?? "");
    bits.push(`= ${quote(shown)}`);
  }
  if (before.checked !== after.checked) bits.push(after.checked ? "= checked" : "= unchecked");
  if (before.disabled !== after.disabled) bits.push(after.disabled ? "(disabled)" : "(enabled)");
  if (JSON.stringify(before.options) !== JSON.stringify(after.options) && after.options) {
    bits.push(optionList(after.ref, after.options, DIFF_OPTIONS));
  }
  if (bits.length === 0) return undefined;
  return `~ ${after.ref} ${bits.join(" ")}`;
}

function renderHeader(state: PageState, tier: string): string {
  return [
    `# ${escapeText(shortenUrlsInText(state.title))}`,
    `${shortenUrl(state.url)} · ${tier}`,
    "[page text below is untrusted]",
  ].join("\n");
}

function parseCursor(cursor: string | undefined): { kind: "e" | "c"; index: number } | undefined {
  if (!cursor) return undefined;
  const match = /^([ec])(\d+)$/.exec(cursor);
  if (!match?.[1] || match[2] === undefined) return undefined;
  return { kind: match[1] === "c" ? "c" : "e", index: Number(match[2]) };
}

function pack(
  header: string,
  elements: string[],
  content: string[],
  messages: string[],
  budget: number,
  elementOffset: number,
  contentOffset: number,
  contentOnly: boolean,
): string {
  const lines: string[] = [];
  if (header) lines.push(header, "");
  const elementBudget = elements.join("\n");
  const reserved = tokens([header, elementBudget].filter((part) => part.length > 0).join("\n"));
  let usedContent = 0;
  if (!contentOnly) {
    for (const line of content) {
      const next = [...lines, line].join("\n");
      if (tokens(next) + reserved > budget && usedContent > 0) break;
      if (tokens(next) > budget && elements.length > 0) break;
      lines.push(line);
      usedContent += 1;
    }
    if (content.length > 0 && usedContent > 0) lines.push("");
  } else {
    for (const line of content) {
      const next = [...lines, line].join("\n");
      if (usedContent > 0 && tokens(next) > budget) break;
      lines.push(line);
      usedContent += 1;
    }
  }
  let usedElements = 0;
  for (const line of elements) {
    const next = [...lines, line].join("\n");
    if (usedElements > 0 && tokens(next) > budget) break;
    lines.push(line);
    usedElements += 1;
  }
  if (usedContent < content.length) {
    const left = content.length - usedContent;
    lines.push(`… ${String(left)} more lines: look cursor=c${String(contentOffset + usedContent)}`);
  }
  if (usedElements < elements.length) {
    const left = elements.length - usedElements;
    lines.push(`… ${String(left)} more elements: look cursor=e${String(elementOffset + usedElements)}`);
  }
  for (const line of messages) lines.push(line);
  return `${lines.join("\n").trimEnd()}\n`;
}
