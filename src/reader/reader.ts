import { Readability } from "@mozilla/readability";
import { JSDOM, type DOMWindow } from "jsdom";
import TurndownService from "turndown";
import type { Egress, Policy, ReadResult } from "../contracts.ts";

const ACCEPT = "text/markdown, text/html;q=0.9";
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const EXTERNAL_SCRIPT_TEXT_FLOOR = 200;
const JAVASCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
]);

interface Fetched {
  url: string;
  response: Response;
  body: string;
}

/** Tiers 1 and 2: markdown sources, then HTTP extraction. Never runs page scripts. */
export class Reader {
  private readonly egress: Egress;
  private readonly checkUrl: Policy["checkUrl"];

  constructor(egress: Egress, checkUrl: Policy["checkUrl"]) {
    this.egress = egress;
    this.checkUrl = checkUrl;
  }

  async read(url: string): Promise<ReadResult> {
    const page = await this.fetchChecked(url, ACCEPT);
    if (!page.response.ok) {
      return {
        ok: false,
        reason: `The server returned ${String(page.response.status)}. Open this URL in the browser.`,
      };
    }

    const type = this.mediaType(page.response);
    if (this.isMarkdown(type)) {
      return this.agentResult(page, page.body);
    }
    if (!this.isHtml(type)) {
      return {
        ok: false,
        reason: `Unsupported content type ${type || "unknown"}. Open this URL in the browser.`,
      };
    }

    const alternate = this.markdownAlternate(page.body, page.url);
    if (alternate !== undefined) {
      const markdown = await this.fetchAlternate(alternate);
      if (markdown !== undefined) return this.agentResult(markdown, markdown.body);
    }

    const extracted = this.fromHtml(page.body, page.url);
    if (!extracted.ok) return extracted;

    let content = extracted.content;
    if (this.isSiteRoot(url)) {
      const index = await this.readLlmsTxt(page.url);
      if (index !== undefined) content = `${content.trim()}\n\n${index.trim()}\n`;
    }
    return { ok: true, tier: "http", url: page.url, title: extracted.title, content };
  }

  private async fetchChecked(start: string, accept: string): Promise<Fetched> {
    let current = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      this.assertAllowed(current);
      const response = await this.egress.fetch(current, { headers: { accept } });
      if (!REDIRECT_STATUSES.has(response.status)) {
        return { url: current, response, body: await response.text() };
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error(
          `Too many redirects from ${this.publicUrl(start)}. Open the URL in the browser or try a different link.`,
        );
      }
      const location = response.headers.get("location");
      if (location === null || location === "") {
        throw new Error(
          `Redirect from ${this.publicUrl(current)} had no Location. Open the URL in the browser.`,
        );
      }
      current = new URL(location, current).href;
    }
    throw new Error(
      `Too many redirects from ${this.publicUrl(start)}. Open the URL in the browser or try a different link.`,
    );
  }

  private assertAllowed(url: string): void {
    this.assertHttpScheme(url);
    const verdict = this.checkUrl(url);
    if (verdict.effect === "deny") {
      throw new Error(`Refused ${this.publicUrl(url)}: ${verdict.reason}. Choose a URL the rules allow.`);
    }
  }

  private assertHttpScheme(url: string): void {
    let protocol: string;
    try {
      protocol = new URL(url).protocol;
    } catch {
      return;
    }
    if (protocol !== "http:" && protocol !== "https:") {
      const scheme = protocol.endsWith(":") ? protocol.slice(0, -1) : protocol;
      throw new Error(
        `Refused ${scheme} URL: only http and https URLs can be read. Use an http or https URL.`,
      );
    }
  }

  private publicUrl(url: string): string {
    try {
      const parsed = new URL(url);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      const withoutHash = url.split("#")[0] ?? url;
      return withoutHash.split("?")[0] ?? withoutHash;
    }
  }

  private mediaType(response: Response): string {
    return (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  }

  private isMarkdown(type: string): boolean {
    return type === "text/markdown" || type === "text/x-markdown";
  }

  private isHtml(type: string): boolean {
    return type === "text/html" || type === "application/xhtml+xml" || type === "";
  }

  private agentResult(page: Fetched, markdown: string): ReadResult {
    return {
      ok: true,
      tier: "agent",
      url: page.url,
      title: this.markdownTitle(markdown, page.url),
      content: markdown,
    };
  }

  private markdownTitle(markdown: string, fallback: string): string {
    const heading = markdown.match(/^#[ \t]+(.+)$/m);
    return heading?.[1]?.trim() || fallback;
  }

  private markdownAlternate(html: string, base: string): string | undefined {
    const dom = new JSDOM(html, { url: base });
    for (const link of dom.window.document.querySelectorAll("link[rel]")) {
      const rel = link.getAttribute("rel") ?? "";
      const type = (link.getAttribute("type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      const href = link.getAttribute("href");
      if (rel.split(/\s+/).includes("alternate") && type === "text/markdown" && href) {
        try {
          return new URL(href, base).href;
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }

  private fromHtml(html: string, url: string): ReadResult {
    const dom = new JSDOM(html, { url });
    const { document } = dom.window;
    const scripts = this.scriptStats(document);
    this.stripHidden(document, dom.window);
    this.stripNoise(document);
    this.absolutize(document, url);

    const visible = this.visibleText(document.body);
    if (this.needsBrowser(visible, scripts)) {
      return {
        ok: false,
        reason: "The page has little text relative to its scripts. Open this URL in the browser.",
      };
    }

    const title = document.title.trim() || url;
    const clone = document.cloneNode(true);
    if (!(clone instanceof dom.window.Document)) {
      return { ok: false, reason: "The HTML could not be cloned. Open this URL in the browser." };
    }
    const article = new Readability(clone, { charThreshold: 80 }).parse();
    const extracted = article?.content?.trim() ?? "";
    const extractedText = article?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const useBody = extracted === "" || extractedText.length < visible.length * 0.5;
    const source = useBody ? document.body.innerHTML : extracted;
    const content = this.toMarkdown(source).trim();
    if (content === "") {
      return { ok: false, reason: "No readable content was found. Open this URL in the browser." };
    }
    return { ok: true, tier: "http", url, title: article?.title?.trim() || title, content };
  }

  private scriptStats(document: Document): { chars: number; external: number } {
    let chars = 0;
    let external = 0;
    for (const script of document.querySelectorAll("script")) {
      if (!this.isExecutableScript(script)) continue;
      chars += script.textContent.length;
      if (script.hasAttribute("src")) external += 1;
    }
    return { chars, external };
  }

  private isExecutableScript(script: Element): boolean {
    const type = (script.getAttribute("type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!JAVASCRIPT_TYPES.has(type)) return false;
    return !script.textContent.includes("self.__next_f");
  }

  private needsBrowser(visible: string, scripts: { chars: number; external: number }): boolean {
    if (scripts.chars === 0 && scripts.external === 0) return false;
    return visible.length < Math.max(scripts.chars, scripts.external > 0 ? EXTERNAL_SCRIPT_TEXT_FLOOR : 0);
  }

  private stripHidden(document: Document, view: DOMWindow): void {
    const elements = [...document.querySelectorAll("body *")];
    for (const element of elements) {
      if (this.isHidden(element, view)) element.remove();
    }
  }

  private isHidden(element: Element, view: DOMWindow): boolean {
    if (element.hasAttribute("hidden")) return true;
    if (element.getAttribute("aria-hidden") === "true") return true;
    const style = view.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")
      return true;
    if (style.opacity === "0") return true;
    if (style.fontSize === "0px") return true;
    const left = Number.parseFloat(style.left);
    const top = Number.parseFloat(style.top);
    if (
      (style.position === "absolute" || style.position === "fixed") &&
      ((Number.isFinite(left) && left <= -999) || (Number.isFinite(top) && top <= -999))
    ) {
      return true;
    }
    const width = Number.parseFloat(style.width);
    const height = Number.parseFloat(style.height);
    if (
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width <= 1 &&
      height <= 1 &&
      (style.overflow === "hidden" || style.clipPath !== "none")
    ) {
      return true;
    }
    return false;
  }

  private stripNoise(document: Document): void {
    for (const node of [...document.querySelectorAll("script, style, noscript, template, iframe")]) {
      node.remove();
    }
    const comments: Node[] = [];
    const walker = document.createTreeWalker(document, 0x80); // NodeFilter.SHOW_COMMENT
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      comments.push(current);
    }
    for (const comment of comments) comment.parentNode?.removeChild(comment);
    for (const image of [...document.querySelectorAll("img")]) {
      const width = image.getAttribute("width");
      const height = image.getAttribute("height");
      if ((width === "0" || width === "1") && (height === "0" || height === "1")) image.remove();
    }
  }

  private absolutize(document: Document, base: string): void {
    for (const anchor of document.querySelectorAll("a[href]")) {
      const href = anchor.getAttribute("href");
      if (href === null || href === "") continue;
      try {
        anchor.setAttribute("href", new URL(href, base).href);
      } catch {
        anchor.removeAttribute("href");
      }
    }
  }

  private visibleText(root: Element | null): string {
    return (root?.textContent ?? "").replace(/\s+/g, " ").trim();
  }

  private toMarkdown(html: string): string {
    const service = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      bulletListMarker: "-",
    });
    service.addRule("table", {
      filter: "table",
      replacement: (_content, node) => this.tableMarkdown(node),
    });
    return service.turndown(html);
  }

  private tableMarkdown(node: Node): string {
    const rows = this.descendantsNamed(node, "TR");
    if (rows.length === 0) return "";
    const line = (row: Node): string => `| ${this.rowCells(row).join(" | ")} |`;
    const header = rows[0];
    if (header === undefined) return "";
    const width = this.rowCells(header).length;
    const divider = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
    return `\n\n${[line(header), divider, ...rows.slice(1).map(line)].join("\n")}\n\n`;
  }

  private descendantsNamed(root: Node, name: string): Node[] {
    const found: Node[] = [];
    const visit = (current: Node): void => {
      for (const child of current.childNodes) {
        if (child.nodeName === name) found.push(child);
        visit(child);
      }
    };
    visit(root);
    return found;
  }

  private rowCells(row: Node): string[] {
    const cells: string[] = [];
    for (const child of row.childNodes) {
      if (child.nodeName === "TD" || child.nodeName === "TH") {
        cells.push(this.cellMarkdown(child));
      }
    }
    return cells;
  }

  private cellMarkdown(cell: Node): string {
    const html =
      "innerHTML" in cell && typeof cell.innerHTML === "string" ? cell.innerHTML : (cell.textContent ?? "");
    return this.toMarkdown(html).replace(/\s+/g, " ").trim().replaceAll("|", "\\|");
  }

  private async fetchAlternate(url: string): Promise<Fetched | undefined> {
    try {
      const markdown = await this.fetchChecked(url, ACCEPT);
      if (markdown.response.ok && this.isMarkdown(this.mediaType(markdown.response))) return markdown;
      return undefined;
    } catch {
      return undefined;
    }
  }

  private isSiteRoot(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.pathname === "/" || parsed.pathname === "";
    } catch {
      return false;
    }
  }

  private async readLlmsTxt(pageUrl: string): Promise<string | undefined> {
    const llms = new URL("/llms.txt", pageUrl).href;
    try {
      const fetched = await this.fetchChecked(llms, "text/plain, text/markdown;q=0.9");
      if (!fetched.response.ok) return undefined;
      const type = this.mediaType(fetched.response);
      if (type !== "" && type !== "text/plain" && !this.isMarkdown(type)) return undefined;
      const text = fetched.body.trim();
      return text === "" ? undefined : text;
    } catch {
      return undefined;
    }
  }
}
