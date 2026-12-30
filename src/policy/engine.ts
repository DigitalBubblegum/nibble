import { realpath } from "node:fs/promises";
import path from "node:path";
import type { Action, ActionClass, Effect, PageState, Policy, Rules, Verdict } from "../contracts.ts";
import { Classifier } from "./classify.ts";
import { Hosts } from "./hosts.ts";

export class PolicyEngine implements Policy {
  readonly rules: Rules;
  readonly classifier = new Classifier();
  readonly hosts = new Hosts();

  constructor(rules: Rules) {
    this.rules = rules;
  }

  checkUrl(url: string): Verdict {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return this.verdict("deny", "navigate", "Use an absolute http or https URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return this.verdict("deny", "navigate", "Only http and https URLs are allowed.");
    }
    const host = this.hosts.normalize(parsed.hostname);
    if (host.length === 0) {
      return this.verdict("deny", "navigate", "Use an absolute http or https URL.");
    }
    if (this.hosts.deniedByList(host, this.rules.denyDomains)) {
      return this.verdict("deny", "navigate", "This domain is denied by the owner rules.");
    }
    if (!this.hosts.allowedByList(host, this.rules.allowDomains)) {
      return this.verdict("deny", "navigate", "This domain is not in allowDomains.");
    }
    if (this.hosts.isPrivate(host) && !this.hosts.privateAllowed(parsed, this.rules.allowPrivateHosts)) {
      return this.verdict("deny", "navigate", "Private network addresses are blocked.");
    }
    return this.verdict(this.rules.actions.navigate, "navigate", "URL is allowed by the owner rules.");
  }

  async checkAction(action: Action, state: PageState): Promise<Verdict> {
    if (action.kind === "goto") return this.checkUrl(action.url);

    const classified = this.classifier.classOf(action, state);
    if (classified === "missing") {
      return this.verdict("deny", "click", "The target is not on the current page. Look again.");
    }
    if (classified === "unknown") {
      return this.verdict("deny", "irreversible", "This key is not recognised. Use a supported key.");
    }

    if (action.kind === "upload") {
      const allowed = await this.uploadAllowed(action.path, this.rules.uploadRoots);
      if (!allowed) {
        return this.verdict("deny", "upload", "Upload a file from an allowed directory.");
      }
    }

    if (classified === "password") {
      const reason =
        action.kind === "press"
          ? "Key presses on password fields are always denied, except Enter."
          : "Password fills are always denied.";
      return this.verdict("deny", "password", reason);
    }

    if (classified === "irreversible" && this.rules.dryRun) {
      return this.verdict("deny", "irreversible", "dryRun denies irreversible actions.");
    }

    return this.verdict(this.rules.actions[classified], classified, this.reason(classified));
  }

  async uploadAllowed(filePath: string, roots: string[]): Promise<boolean> {
    if (roots.length === 0) return false;
    let resolved: string;
    try {
      resolved = await realpath(path.resolve(filePath));
    } catch {
      return false;
    }
    for (const root of roots) {
      let realRoot: string;
      try {
        realRoot = await realpath(root);
      } catch {
        continue;
      }
      if (this.inside(resolved, realRoot)) return true;
    }
    return false;
  }

  inside(resolved: string, root: string): boolean {
    const relative = path.relative(root, resolved);
    return (
      relative === "" ||
      (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
    );
  }

  verdict(effect: Effect, actionClass: ActionClass, reason: string): Verdict {
    return { effect, class: actionClass, reason };
  }

  reason(actionClass: ActionClass): string {
    return `Classified as ${actionClass}.`;
  }
}
