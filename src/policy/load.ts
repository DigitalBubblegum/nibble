import { readFile } from "node:fs/promises";
import path from "node:path";
import { domainToASCII } from "node:url";
import type { ActionClass, Effect, Rules } from "../contracts.ts";
import { PolicyEngine } from "./engine.ts";

const ACTION_CLASSES = ["navigate", "input", "click", "upload", "password", "irreversible"] as const;
const EFFECTS = ["allow", "ask", "deny"] as const;
const APPROVALS = ["everything", "final", "yolo"] as const;
const TOP_KEYS = new Set([
  "approval",
  "actions",
  "allowDomains",
  "denyDomains",
  "allowPrivateHosts",
  "uploadRoots",
  "dryRun",
]);

type Approval = (typeof APPROVALS)[number];

interface SecurityFile {
  approval: Approval;
  actions: Partial<Record<ActionClass, Effect>>;
  allowDomains: "any" | string[];
  denyDomains: string[];
  allowPrivateHosts: string[];
  uploadRoots: string[];
  dryRun: boolean;
}

const LEVELS: Record<Approval, Record<ActionClass, Effect>> = {
  everything: {
    navigate: "ask",
    input: "ask",
    click: "ask",
    upload: "ask",
    irreversible: "ask",
    password: "deny",
  },
  final: {
    navigate: "allow",
    input: "allow",
    click: "allow",
    upload: "allow",
    irreversible: "ask",
    password: "deny",
  },
  yolo: {
    navigate: "allow",
    input: "allow",
    click: "allow",
    upload: "allow",
    irreversible: "allow",
    password: "deny",
  },
};

const DEFAULT_FILE: SecurityFile = {
  approval: "final",
  actions: {},
  allowDomains: "any",
  denyDomains: [],
  allowPrivateHosts: [],
  uploadRoots: [],
  dryRun: false,
};

export class RulesLoader {
  async load(securityFile: string): Promise<PolicyEngine> {
    const parsed = await this.read(securityFile);
    const rules = this.resolve(parsed);
    if (parsed.approval === "yolo") {
      console.warn(
        "nibble: approval is yolo; irreversible actions run without asking. Domain, private-network, uploadRoots and dryRun rules still apply.",
      );
    }
    return new PolicyEngine(rules);
  }

  async read(securityFile: string): Promise<SecurityFile> {
    let text: string;
    try {
      text = await readFile(securityFile, "utf8");
    } catch (error) {
      if (this.isMissing(error)) return { ...DEFAULT_FILE, actions: {} };
      throw new Error(
        `Cannot read security rules at ${securityFile}. Fix the file permissions and restart.`,
        {
          cause: error,
        },
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(`Security rules at ${securityFile} are malformed JSON. Fix the file and restart.`, {
        cause: error,
      });
    }
    return this.validate(value, securityFile);
  }

  validate(value: unknown, securityFile: string): SecurityFile {
    if (!this.isRecord(value)) {
      throw new Error(`Security rules at ${securityFile} must be a JSON object. Fix the file and restart.`);
    }
    for (const key of Object.keys(value)) {
      if (!TOP_KEYS.has(key)) {
        throw new Error(
          `Security rules at ${securityFile} have unknown key "${key}". Remove it and restart.`,
        );
      }
    }
    const approval = this.field(value, "approval", DEFAULT_FILE.approval);
    if (!this.isApproval(approval)) {
      throw new Error(
        `Security rules at ${securityFile} have an invalid approval level. Use everything, final or yolo.`,
      );
    }
    return {
      approval,
      actions: this.actions(this.field(value, "actions", DEFAULT_FILE.actions), securityFile),
      allowDomains: this.allowDomains(
        this.field(value, "allowDomains", DEFAULT_FILE.allowDomains),
        securityFile,
      ),
      denyDomains: this.domains(
        this.field(value, "denyDomains", DEFAULT_FILE.denyDomains),
        "denyDomains",
        securityFile,
      ),
      allowPrivateHosts: this.privateHosts(
        this.field(value, "allowPrivateHosts", DEFAULT_FILE.allowPrivateHosts),
        securityFile,
      ),
      uploadRoots: this.uploadRoots(this.field(value, "uploadRoots", DEFAULT_FILE.uploadRoots), securityFile),
      dryRun: this.boolean(this.field(value, "dryRun", DEFAULT_FILE.dryRun), "dryRun", securityFile),
    };
  }

  field(value: Record<string, unknown>, key: string, fallback: unknown): unknown {
    return Object.hasOwn(value, key) ? value[key] : fallback;
  }

  resolve(file: SecurityFile): Rules {
    const actions = { ...LEVELS[file.approval] };
    for (const actionClass of ACTION_CLASSES) {
      const override = file.actions[actionClass];
      if (override !== undefined) actions[actionClass] = override;
    }
    return {
      allowDomains: file.allowDomains,
      denyDomains: file.denyDomains,
      allowPrivateHosts: file.allowPrivateHosts,
      actions,
      uploadRoots: file.uploadRoots,
      dryRun: file.dryRun,
    };
  }

  actions(value: unknown, securityFile: string): Partial<Record<ActionClass, Effect>> {
    if (!this.isRecord(value)) {
      throw new Error(
        `Security rules at ${securityFile} have invalid actions. Use an object of class to effect.`,
      );
    }
    const actions: Partial<Record<ActionClass, Effect>> = {};
    for (const [key, effect] of Object.entries(value)) {
      if (!this.isActionClass(key)) {
        throw new Error(
          `Security rules at ${securityFile} have unknown actions key "${key}". Remove it and restart.`,
        );
      }
      if (!this.isEffect(effect)) {
        throw new Error(
          `Security rules at ${securityFile} have an invalid effect for ${key}. Use allow, ask or deny.`,
        );
      }
      if (key === "password" && effect !== "deny") {
        throw new Error(
          `Security rules at ${securityFile} set password to ${effect}. Password fills are always denied; remove it or set it to deny.`,
        );
      }
      actions[key] = effect;
    }
    return actions;
  }

  allowDomains(value: unknown, securityFile: string): "any" | string[] {
    if (value === "any") return "any";
    return this.domains(value, "allowDomains", securityFile);
  }

  domains(value: unknown, field: string, securityFile: string): string[] {
    const entries = this.stringList(value, field, securityFile);
    return entries.map((entry) => this.normalizeDomain(entry, field, securityFile));
  }

  normalizeDomain(entry: string, field: string, securityFile: string): string {
    const trimmed = entry.trim();
    if (
      trimmed.length === 0 ||
      trimmed.includes("*") ||
      trimmed.includes("/") ||
      trimmed.includes(":") ||
      trimmed.includes("?") ||
      trimmed.includes("#") ||
      trimmed.includes("@") ||
      trimmed.includes(" ")
    ) {
      throw new Error(
        `Security rules at ${securityFile} have an invalid ${field} entry. Use a bare domain such as blocked.test.`,
      );
    }
    const ascii = domainToASCII(trimmed).toLowerCase();
    if (!this.isBareDomain(ascii)) {
      throw new Error(
        `Security rules at ${securityFile} have an invalid ${field} entry. Use a bare domain such as blocked.test.`,
      );
    }
    return ascii;
  }

  isBareDomain(ascii: string): boolean {
    if (ascii.length === 0 || ascii.length > 253) return false;
    const labels = ascii.split(".");
    return labels.every((label) => this.isDomainLabel(label));
  }

  isDomainLabel(label: string): boolean {
    if (label.length === 0 || label.length > 63) return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
    for (const char of label) {
      const code = char.charCodeAt(0);
      const digit = code >= 48 && code <= 57;
      const letter = code >= 97 && code <= 122;
      if (!digit && !letter && char !== "-") return false;
    }
    return true;
  }

  stringList(value: unknown, field: string, securityFile: string): string[] {
    if (!Array.isArray(value)) {
      throw new Error(`Security rules at ${securityFile} have invalid ${field}. Use a list of strings.`);
    }
    const items: string[] = [];
    for (const item of value) {
      if (typeof item !== "string" || item.length === 0) {
        throw new Error(`Security rules at ${securityFile} have invalid ${field}. Use a list of strings.`);
      }
      items.push(item);
    }
    return items;
  }

  privateHosts(value: unknown, securityFile: string): string[] {
    const hosts = this.stringList(value, "allowPrivateHosts", securityFile);
    for (const host of hosts) {
      if (!/^(\[[0-9a-fA-F:.]+\]|[^:]+):\d+$/.test(host)) {
        throw new Error(
          `Security rules at ${securityFile} have invalid allowPrivateHosts entry. Use host:port and restart.`,
        );
      }
    }
    return hosts;
  }

  uploadRoots(value: unknown, securityFile: string): string[] {
    const roots = this.stringList(value, "uploadRoots", securityFile);
    for (const root of roots) {
      if (!path.isAbsolute(root)) {
        throw new Error(
          `Security rules at ${securityFile} have a relative uploadRoots path. Use absolute directories.`,
        );
      }
    }
    return roots;
  }

  boolean(value: unknown, field: string, securityFile: string): boolean {
    if (typeof value !== "boolean") {
      throw new Error(`Security rules at ${securityFile} have invalid ${field}. Use true or false.`);
    }
    return value;
  }

  isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  isApproval(value: unknown): value is Approval {
    return typeof value === "string" && (APPROVALS as readonly string[]).includes(value);
  }

  isActionClass(value: string): value is ActionClass {
    return (ACTION_CLASSES as readonly string[]).includes(value);
  }

  isEffect(value: unknown): value is Effect {
    return typeof value === "string" && (EFFECTS as readonly string[]).includes(value);
  }

  isMissing(error: unknown): boolean {
    return this.isRecord(error) && error["code"] === "ENOENT";
  }
}
