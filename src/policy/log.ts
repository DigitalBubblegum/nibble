import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import type { ActionLog, LogEntry } from "../contracts.ts";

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
    if (entry.target !== undefined) line["target"] = entry.target;
    if (entry.effect !== undefined) line["effect"] = entry.effect;
    if (entry.detail !== undefined) line["detail"] = this.stripDetail(entry.detail);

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
