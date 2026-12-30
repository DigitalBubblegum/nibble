import type { ElementHandle, Frame, Page } from "playwright";
import type { ElementKey, PageElement, Ref } from "../contracts.ts";
import {
  alertTexts,
  contentLines,
  frameElementShown,
  inspectElement,
  installShown,
  passwordSecrets,
} from "./dom.ts";
import { contentLine, escapeText, maskSecrets } from "./text.ts";

const INTERACTIVE = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "slider",
  "spinbutton",
  "switch",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "treeitem",
]);

interface AriaNode {
  role?: string;
  name?: string;
  ref?: string;
  required?: boolean;
  checked?: boolean | "mixed";
  disabled?: boolean;
  children?: unknown[];
}

export interface RawControl {
  handle: ElementHandle;
  role: string;
  label: string;
  group?: string;
  frames: string[];
  value?: string;
  checked?: boolean;
  required?: boolean;
  disabled?: boolean;
  options?: string[];
  inputType?: string;
  accept?: string[];
  choice?: string;
  fieldName?: string;
  formScope?: string;
  rootScope?: string;
}

export interface CaptureResult {
  documentId: string;
  url: string;
  title: string;
  content: string;
  messages: string[];
  controls: RawControl[];
}

export async function capturePage(page: Page): Promise<CaptureResult> {
  const secrets = await collectSecrets(page);
  const tree = parseNodes(await page.ariaSnapshotJSON({ mode: "ai" }));
  const found: RawControl[] = [];
  await walk(page, tree, undefined, found, secrets);
  const [documentId, content, messages] = await Promise.all([
    documentIdOf(page),
    pageContent(page, secrets),
    pageMessages(page, secrets),
  ]);
  return {
    documentId,
    url: maskSecrets(page.url(), secrets),
    title: maskSecrets(await page.title(), secrets),
    content,
    messages,
    controls: groupChoices(found).map((control) => maskControl(control, secrets)),
  };
}

async function collectSecrets(page: Page): Promise<string[]> {
  const secrets: string[] = [];
  for (const frame of page.frames()) {
    const found = await frame.evaluate(passwordSecrets).catch(() => [] as string[]);
    secrets.push(...found);
  }
  return secrets;
}

function maskControl(control: RawControl, secrets: readonly string[]): RawControl {
  const masked: RawControl = {
    ...control,
    label: maskSecrets(control.label, secrets),
    frames: control.frames.map((frame) => maskSecrets(frame, secrets)),
  };
  if (control.group) masked.group = maskSecrets(control.group, secrets);
  if (control.value) masked.value = maskSecrets(control.value, secrets);
  if (control.options) masked.options = control.options.map((option) => maskSecrets(option, secrets));
  if (control.accept) masked.accept = control.accept.map((item) => maskSecrets(item, secrets));
  if (control.choice) masked.choice = maskSecrets(control.choice, secrets);
  return masked;
}

export function assignRefs(
  controls: RawControl[],
  refs: Map<string, Ref>,
  next: { value: number },
): { elements: PageElement[]; handles: Map<Ref, ElementHandle> } {
  const counts = new Map<string, number>();
  const elements: PageElement[] = [];
  const handles = new Map<Ref, ElementHandle>();
  for (const control of controls) {
    const base = JSON.stringify({
      role: control.role,
      label: control.label,
      group: control.group ?? "",
      frames: control.frames,
    });
    const nth = counts.get(base) ?? 0;
    counts.set(base, nth + 1);
    const key: ElementKey = {
      role: control.role,
      label: control.label,
      nth,
      frames: control.frames,
    };
    if (control.group) key.group = control.group;
    const id = JSON.stringify(key);
    let ref = refs.get(id);
    if (!ref) {
      ref = `e${String(next.value)}`;
      next.value += 1;
      refs.set(id, ref);
    }
    const element: PageElement = { ref, key };
    if (control.value !== undefined) element.value = control.value;
    if (control.checked !== undefined) element.checked = control.checked;
    if (control.required) element.required = true;
    if (control.disabled) element.disabled = true;
    if (control.options) element.options = control.options;
    if (control.inputType) element.inputType = control.inputType;
    if (control.accept) element.accept = control.accept;
    elements.push(element);
    handles.set(ref, control.handle);
  }
  return { elements, handles };
}

function parseNodes(value: unknown): AriaNode[] {
  if (!Array.isArray(value)) return [];
  const nodes: AriaNode[] = [];
  for (const item of value) {
    const node = parseNode(item);
    if (node) nodes.push(node);
  }
  return nodes;
}

function parseNode(value: unknown): AriaNode | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const node: AriaNode = {};
  if (typeof record["role"] === "string") node.role = record["role"];
  if (typeof record["name"] === "string") node.name = record["name"];
  if (typeof record["ref"] === "string") node.ref = record["ref"];
  if (typeof record["required"] === "boolean") node.required = record["required"];
  if (record["checked"] === true || record["checked"] === false || record["checked"] === "mixed") {
    node.checked = record["checked"];
  }
  if (typeof record["disabled"] === "boolean") node.disabled = record["disabled"];
  if (Array.isArray(record["children"])) node.children = record["children"];
  return node;
}

async function walk(
  page: Page,
  nodes: AriaNode[],
  group: string | undefined,
  found: RawControl[],
  secrets: readonly string[],
): Promise<void> {
  for (const node of nodes) {
    const nextGroup = node.role === "group" || node.role === "radiogroup" ? (node.name ?? group) : group;
    if (node.role && INTERACTIVE.has(node.role) && node.ref) {
      const control = await readControl(page, node, nextGroup, secrets);
      if (control) found.push(control);
    }
    if (!node.children) continue;
    const childNodes: AriaNode[] = [];
    for (const child of node.children) {
      const parsed = parseNode(child);
      if (parsed) childNodes.push(parsed);
    }
    await walk(page, childNodes, nextGroup, found, secrets);
  }
}

async function readControl(
  page: Page,
  node: AriaNode,
  group: string | undefined,
  secrets: readonly string[],
): Promise<RawControl | undefined> {
  const ariaRef = node.ref;
  if (!ariaRef) return undefined;
  const handle = await page.getByRef(ariaRef).elementHandle();
  const owner = await handle.ownerFrame();
  if (owner && !(await frameShown(owner))) return undefined;
  if (owner) await owner.evaluate(installShown);
  const info = await handle.evaluate(inspectElement);
  if (info.type === "hidden" || !info.visible) return undefined;

  const frame = await handle.ownerFrame();
  const frames = frame ? framePath(frame) : [];
  const rawName = info.safeName || (node.name ?? "");
  const choice = escapeText(maskSecrets(rawName, secrets));
  const role = roleOf(node.role ?? "button", info.tag, info.type);
  const label = choice;
  const control: RawControl = { handle, role, label, frames };
  if (info.formScope) control.formScope = info.formScope;
  if (info.rootScope) control.rootScope = info.rootScope;
  if (group) control.group = escapeText(maskSecrets(group, secrets));
  else if (info.legend) control.group = escapeText(maskSecrets(info.legend, secrets));
  if (node.required || info.required) control.required = true;
  if (node.disabled || info.disabled) control.disabled = true;
  if (info.type) control.inputType = info.type;
  if (info.type === "file") {
    control.role = "file";
    control.inputType = "file";
    if (info.accept.length > 0) control.accept = info.accept.map((item) => escapeText(item));
  } else if (info.type === "password") {
    control.inputType = "password";
    if (info.passwordSet) control.value = "••••";
  } else if (info.value) {
    control.value = info.value;
  }
  if (role === "checkbox") {
    control.checked = info.checked || node.checked === true;
    if (info.name) control.fieldName = info.name;
  }
  if (role === "radio") {
    control.checked = info.checked || node.checked === true;
    control.choice = choice;
    if (info.name) control.fieldName = info.name;
    if (info.legend) {
      control.group = escapeText(info.legend);
      control.label = escapeText(info.legend);
    } else if (group) {
      control.label = escapeText(group);
    }
  }
  if (info.options.length > 0) control.options = info.options.map((option) => escapeText(option));
  if (role === "combobox" && control.options === undefined) {
    const openOptions = childOptions(node);
    if (openOptions.length > 0) control.options = openOptions;
  }
  return control;
}

function childOptions(node: AriaNode): string[] {
  if (!node.children) return [];
  const options: string[] = [];
  for (const child of node.children) {
    const parsed = parseNode(child);
    if (parsed?.role === "option" && parsed.name) options.push(escapeText(parsed.name));
    if (parsed) options.push(...childOptions(parsed));
  }
  return options;
}

/** Native inputs Chromium builds from spinbutton fields, stepped with arrow keys like a number input. */
const DATE_TIME_TYPES = new Set(["date", "time", "datetime-local", "month", "week"]);

function roleOf(role: string, tag: string, type: string): string {
  if (type === "file") return "file";
  if (tag === "select") return "select";
  if (tag === "input" && role === "textbox" && DATE_TIME_TYPES.has(type)) return "spinbutton";
  if (role === "textbox" || role === "searchbox") return "text";
  return role;
}

function groupChoices(found: RawControl[]): RawControl[] {
  const grouped: RawControl[] = [];
  const radioAt = new Map<string, number>();
  for (const control of found) {
    if (control.role === "radio") {
      const scope = `${control.frames.join(">")}\0${control.rootScope ?? ""}\0${control.formScope ?? ""}`;
      const key = control.fieldName
        ? `${scope}\0name:${control.fieldName}`
        : `${scope}\0${control.group ?? control.label}`;
      const existing = radioAt.get(key);
      if (existing === undefined) {
        radioAt.set(key, grouped.length);
        grouped.push({
          handle: control.handle,
          role: "radio",
          label: control.group ?? control.fieldName ?? control.label,
          frames: control.frames,
          options: [control.choice ?? control.label],
          ...(control.group ? { group: control.group } : {}),
          ...(control.required ? { required: true } : {}),
          ...(control.disabled ? { disabled: true } : {}),
          ...(control.checked ? { value: control.choice ?? control.label } : {}),
        });
      } else {
        const group = grouped[existing];
        if (!group) continue;
        group.options = [...(group.options ?? []), control.choice ?? control.label];
        if (control.required) group.required = true;
        if (control.checked) group.value = control.choice ?? control.label;
      }
      continue;
    }
    grouped.push(control);
  }
  return grouped;
}

function framePath(frame: Frame): string[] {
  const frames: string[] = [];
  let current: Frame | null = frame;
  while (current?.parentFrame()) {
    const url = new URL(current.url());
    frames.unshift(`${url.origin}${url.pathname}`);
    current = current.parentFrame();
  }
  return frames;
}

async function documentIdOf(page: Page): Promise<string> {
  const origin = await page.evaluate(() => String(performance.timeOrigin));
  return `${origin}:${page.url()}`;
}

async function pageContent(page: Page, secrets: readonly string[]): Promise<string> {
  const chunks: string[] = [];
  for (const frame of page.frames()) {
    if (!(await frameShown(frame))) continue;
    await frame.evaluate(installShown);
    const lines = await frame.evaluate(contentLines).catch(() => [] as string[]);
    chunks.push(...lines);
  }
  const title = maskSecrets(await page.title(), secrets);
  return chunks
    .map((line) => contentLine(maskSecrets(line, secrets)))
    .filter((line) => line.length > 0 && line !== `# ${escapeText(title)}`)
    .join("\n");
}

async function pageMessages(page: Page, secrets: readonly string[]): Promise<string[]> {
  const messages: string[] = [];
  for (const frame of page.frames()) {
    if (!(await frameShown(frame))) continue;
    await frame.evaluate(installShown);
    const found = await frame.evaluate(alertTexts).catch(() => [] as string[]);
    messages.push(...found.map((text) => escapeText(maskSecrets(text, secrets))));
  }
  return messages;
}

async function frameShown(frame: Frame): Promise<boolean> {
  let current: Frame | null = frame;
  while (current?.parentFrame()) {
    const owner = await current.frameElement().catch(() => null);
    if (!owner) return false;
    const parent = current.parentFrame();
    if (parent) await parent.evaluate(installShown);
    const shown = await owner.evaluate(frameElementShown);
    await owner.dispose();
    if (!shown) return false;
    current = parent;
  }
  return true;
}
