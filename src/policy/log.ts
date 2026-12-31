import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import type { ActionLog, ElementKey, LogEntry } from "../contracts.ts";

/** Roles whose accessible label is the chosen answer. */
const CHOICE_ITEM_ROLES = new Set([
  "checkbox",
  "radio",
  "option",
  "switch",
  "menuitemcheckbox",
  "menuitemradio",
]);

/** Roles whose selection is a chosen answer. */
const CHOICE_FIELD_ROLES = new Set(["combobox", "listbox", "select"]);

const LABEL_CONTINUES = /[\p{L}\p{N}_]/u;

// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- owner prefers static methods on ChoiceLog
export class ChoiceLog {
  static readonly marker = "[choice]";

  static hidesChoice(entry: LogEntry): boolean {
    const target = entry.target;
    if (target === undefined) return false;
    const role = target.role.toLowerCase();
    if (CHOICE_ITEM_ROLES.has(role)) return true;
    if (!CHOICE_FIELD_ROLES.has(role)) return false;
    return entry.action === "select" || entry.action === "click";
  }

  static target(entry: LogEntry): ElementKey | undefined {
    const target = entry.target;
    if (target === undefined) return undefined;
    if (!this.hidesChoice(entry)) return target;
    return { ...target, label: this.marker };
  }

  static detail(entry: LogEntry): string | undefined {
    const detail = entry.detail;
    if (detail === undefined) return undefined;
    const target = entry.target;
    if (target === undefined || !this.hidesChoice(entry) || target.label.length === 0) return detail;
    return this.redactLabel(detail, target.label);
  }

  static redactLabel(detail: string, label: string): string {
    if (detail === label) return this.marker;
    let result = detail;
    for (const quote of ['"', "'"]) {
      result = result.split(`${quote}${label}${quote}`).join(`${quote}${this.marker}${quote}`);
    }
    return this.redactDelimited(result, label);
  }

  static redactDelimited(detail: string, label: string): string {
    let result = "";
    let from = 0;
    while (from <= detail.length) {
      const at = detail.indexOf(label, from);
      if (at === -1) {
        result += detail.slice(from);
        break;
      }
      const before = at === 0 ? "" : detail.charAt(at - 1);
      const afterAt = at + label.length;
      const after = afterAt >= detail.length ? "" : detail.charAt(afterAt);
      const delimited =
        (before === "" || !LABEL_CONTINUES.test(before)) && (after === "" || !LABEL_CONTINUES.test(after));
      result += detail.slice(from, at);
      result += delimited ? this.marker : label;
      from = afterAt;
    }
    return result;
  }
}

export class ActionLogFile implements ActionLog {
  readonly logFile: string;

  constructor(logFile: string) {
    this.logFile = logFile;
  }

  async append(entry: LogEntry): Promise<void> {
    const line: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      session: entry.session,
      event: entry.event,
      url: this.stripUrl(entry.url),
      ok: entry.ok,
    };
    if (entry.action !== undefined) line["action"] = entry.action;
    const target = ChoiceLog.target(entry);
    if (target !== undefined) line["target"] = target;
    if (entry.effect !== undefined) line["effect"] = entry.effect;
    const detail = ChoiceLog.detail(entry);
    if (detail !== undefined) line["detail"] = this.stripDetail(detail);

    await mkdir(path.dirname(this.logFile), { recursive: true, mode: 0o700 });
    const handle = await open(this.logFile, "a", 0o600);
    try {
      await handle.chmod(0o600);
      await handle.writeFile(`${JSON.stringify(line)}\n`);
    } finally {
      await handle.close();
    }
  }

  stripUrl(url: string): string {
    try {
      const parsed = new URL(url);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      const cut = url.split(/[?#]/, 1)[0];
      return cut ?? "";
    }
  }

  stripDetail(detail: string): string {
    return detail.replace(/https?:\/\/[^\s]+/gi, (found) => this.stripUrl(found));
  }
}
