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
  return out.replace(/\bhttps?:\/\/[^\s<>"')\]]+/gi, (found) => shortenUrl(found));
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
  for (let i = destStart; i < text.length; i += 1) {
    if (text[i] === ")") return i;
  }
  return -1;
}

function shortenMarkdownDest(dest: string): string {
  const trimmed = dest.trim();
  if (trimmed.startsWith("<")) {
    const close = trimmed.indexOf(">");
    if (close !== -1) {
      const url = trimmed.slice(1, close);
      return `<${shortenUrl(url)}>${trimmed.slice(close + 1)}`;
    }
  }
  const space = trimmed.search(/\s/);
  if (space === -1) return shortenUrl(trimmed);
  return `${shortenUrl(trimmed.slice(0, space))}${trimmed.slice(space)}`;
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
    const prefix = protocolRelative ? "//" : `${parsed.protocol}//`;
    const shortened = `${prefix}${parsed.host}${parsed.pathname}`;
    return hadQuery ? `${shortened}${QUERY_MARK}` : shortened;
  } catch {
    return undefined;
  }
}

function shortenRelativeUrl(value: string): string {
  const hash = value.indexOf("#");
  const withoutHash = hash === -1 ? value : value.slice(0, hash);
  const query = withoutHash.indexOf("?");
  if (query === -1) return withoutHash;
  return `${withoutHash.slice(0, query)}${QUERY_MARK}`;
}
