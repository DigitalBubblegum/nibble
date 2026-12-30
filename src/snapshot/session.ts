import type { Page } from "playwright";
import type { Captured, Ref, Snapshotter } from "../contracts.ts";
import { assignRefs, capturePage } from "./capture.ts";

export class SessionSnapshotter implements Snapshotter {
  private readonly refs = new Map<string, Ref>();
  private readonly next = { value: 1 };

  async capture(page: Page): Promise<Captured> {
    const captured = await capturePage(page);
    const assigned = assignRefs(captured.controls, this.refs, this.next);
    return {
      state: {
        documentId: captured.documentId,
        url: captured.url,
        title: captured.title,
        content: captured.content,
        elements: assigned.elements,
        messages: captured.messages,
      },
      handles: assigned.handles,
    };
  }
}
