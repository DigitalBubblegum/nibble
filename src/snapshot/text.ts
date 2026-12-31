/** Collapse and escape untrusted page text so it cannot imitate Nibble lines. */

export function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function escapeText(value: string): string {
  let text = collapse(value);
  text = text.replace(/\[\s*page text below is untrusted\s*\]/gi, "[page text below is untrusted\\]");
  text = text.replace(/\[\s*page text below is trusted\s*\]/gi, "[page text below is trusted\\]");
  text = text.replace(/\be(\d+)\s+([A-Za-z][\w-]*)\b/g, "e\\$1 $2");
  return text;
}

export function quote(value: string): string {
  return `"${escapeText(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function contentLine(value: string): string {
  const heading = /^(#{1,6}) (.*)$/.exec(value);
  if (heading?.[1] !== undefined && heading[2] !== undefined) {
    return `${heading[1]} ${escapeText(heading[2])}`;
  }
  const escaped = escapeText(value);
  if (/^e\d+\b/.test(escaped) || /^[-+~!] /.test(escaped) || escaped.startsWith("…")) return `\\${escaped}`;
  return escaped;
}

export function tokens(value: string): number {
  return value.length / 4;
}

export function maskSecrets(value: string, secrets: readonly string[]): string {
  let text = value;
  const ordered = [...secrets].filter((secret) => secret.length > 0).sort((a, b) => b.length - a.length);
  for (const secret of ordered) text = text.split(secret).join("••••");
  return text;
}

const QUERY_MARK = "?…";

/** Keep scheme, host and path. Drop query, fragment and userinfo. */
export function shortenUrl(value: string): string {
  if (value.length === 0) return value;
  if (value.startsWith("#")) return "";
  const absolute = shortenAbsoluteUrl(value);
  if (absolute !== undefined) return absolute;
  return shortenRelativeUrl(value);
}

/** Shorten every rendered URL in markdown, HTML attributes or bare text. */
export function shortenUrlsInText(text: string): string {
  let out = replaceMarkdownUrls(text);
  out = out.replace(
    /\b((?:href|src|action)\s*=\s*["'])([^"']+)(["'])/gi,
    (_match, open: string, url: string, close: string) => `${open}${shortenUrl(url)}${close}`,
  );
  return replaceBareUrls(out);
}

function replaceMarkdownUrls(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf("](", index);
    if (start === -1) {
      out += text.slice(index);
      break;
    }
    const destStart = start + 2;
    const destEnd = markdownDestEnd(text, destStart);
    if (destEnd === -1) {
      out += text.slice(index);
      break;
    }
    out += text.slice(index, destStart);
    out += shortenMarkdownDest(text.slice(destStart, destEnd));
    index = destEnd;
  }
  return out;
}

function markdownDestEnd(text: string, destStart: number): number {
  let i = destStart;
  while (i < text.length && text[i] === " ") i += 1;
  if (text[i] === "<") {
    const close = text.indexOf(">", i + 1);
    if (close === -1) return -1;
    const end = text.indexOf(")", close + 1);
    return end;
  }
  let depth = 0;
  for (; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if (char === "(") {
      depth += 1;
      continue;
    }
    if (char === ")") {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

function shortenMarkdownDest(dest: string): string {
  const leading = dest.match(/^\s*/)?.[0] ?? "";
  const trimmed = dest.trim();
  if (trimmed.startsWith("<")) {
    const close = trimmed.indexOf(">");
    if (close !== -1) {
      const url = trimmed.slice(1, close);
      return `${leading}<${shortenUrl(url)}>${trimmed.slice(close + 1)}`;
    }
  }
  const space = firstUnescapedSpace(trimmed);
  const raw = space === -1 ? trimmed : trimmed.slice(0, space);
  const rest = space === -1 ? "" : trimmed.slice(space);
  return `${leading}${escapeMarkdownUrl(shortenUrl(unescapeMarkdownUrl(raw)))}${rest}`;
}

function firstUnescapedSpace(value: string): number {
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "\\") {
      i += 1;
      continue;
    }
    if (value[i] === " " || value[i] === "\t") return i;
  }
  return -1;
}

function unescapeMarkdownUrl(value: string): string {
  return value.replace(/\\([()\\])/g, "$1");
}

function escapeMarkdownUrl(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/[()]/g, "\\$&");
}

function replaceBareUrls(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const dest = text.indexOf("](", index);
    const start = bareUrlStart(text, index);
    if (start === -1) {
      out += text.slice(index);
      break;
    }
    if (dest !== -1 && dest < start) {
      const destEnd = markdownDestEnd(text, dest + 2);
      if (destEnd !== -1 && destEnd >= start) {
        out += text.slice(index, destEnd + 1);
        index = destEnd + 1;
        continue;
      }
    }
    const end = bareUrlEnd(text, start);
    out += text.slice(index, start);
    out += shortenBareUrl(text.slice(start, end));
    index = end;
  }
  return out;
}

function bareUrlStart(text: string, from: number): number {
  const slice = text.slice(from);
  const match = /https?:\/\//i.exec(slice);
  if (!match) return -1;
  return from + match.index;
}

function bareUrlEnd(text: string, start: number): number {
  let end = start;
  let depth = 0;
  while (end < text.length) {
    const char = text.charAt(end);
    if (char === "\\") {
      end += end + 1 < text.length ? 2 : 1;
      continue;
    }
    if (/\s/.test(char) || char === "<" || char === ">" || char === '"' || char === "'") break;
    if (char === "(") depth += 1;
    if (char === ")") {
      if (depth === 0) break;
      depth -= 1;
    }
    end += 1;
  }
  while (end > start && /[.,;:!?]$/.test(text.slice(start, end))) end -= 1;
  return end;
}

function shortenBareUrl(value: string): string {
  const escaped = /\\[()\\]/.test(value);
  const shortened = shortenUrl(unescapeMarkdownUrl(value));
  return escaped ? escapeMarkdownUrl(shortened) : shortened;
}

function shortenAbsoluteUrl(value: string): string | undefined {
  const protocolRelative = value.startsWith("//");
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value);
  if (!protocolRelative && !hasScheme) return undefined;
  try {
    const parsed = new URL(protocolRelative ? `https:${value}` : value);
    const hadQuery = value.includes("?");
    const hadHash = value.includes("#");
    const hadUser = parsed.username !== "" || parsed.password !== "";
    if (!hadQuery && !hadHash && !hadUser) return value;
    if (protocolRelative || parsed.protocol === "http:" || parsed.protocol === "https:") {
      const prefix = protocolRelative ? "//" : `${parsed.protocol}//`;
      const shortened = `${prefix}${parsed.host}${parsed.pathname}`;
      return hadQuery ? `${shortened}${QUERY_MARK}` : shortened;
    }
    return shortenNonHierarchicalUrl(value, hadQuery);
  } catch {
    return undefined;
  }
}

function shortenNonHierarchicalUrl(value: string, hadQuery: boolean): string {
  const hash = value.indexOf("#");
  const withoutHash = hash === -1 ? value : value.slice(0, hash);
  const query = withoutHash.indexOf("?");
  const base = query === -1 ? withoutHash : withoutHash.slice(0, query);
  return hadQuery || query !== -1 ? `${base}${QUERY_MARK}` : base;
}

function shortenRelativeUrl(value: string): string {
  const hash = value.indexOf("#");
  const withoutHash = hash === -1 ? value : value.slice(0, hash);
  const query = withoutHash.indexOf("?");
  if (query === -1) return withoutHash;
  return `${withoutHash.slice(0, query)}${QUERY_MARK}`;
}
