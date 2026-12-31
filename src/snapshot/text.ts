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
  const out = text.replace(
    /\b((?:href|src|action)\s*=\s*)(["'])(.*?)\2/gi,
    (_match, open: string, mark: string, url: string) => `${open}${mark}${shortenUrl(url)}${mark}`,
  );
  return replaceMarkdownUrls(out);
}

/**
 * Walk the text once. A closed markdown link target is shortened as a target, and the text
 * between targets (including link text) is shortened as bare text, so neither pass runs
 * across the other. An unclosed "](" is plain text.
 */
function replaceMarkdownUrls(text: string): string {
  let out = "";
  let plainStart = 0;
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf("](", index);
    if (start === -1) break;
    const destStart = start + 2;
    const destEnd = markdownDestEnd(text, destStart);
    if (destEnd === -1) {
      index = destStart;
      continue;
    }
    out += `${replaceBareUrls(text.slice(plainStart, start))}](`;
    out += shortenMarkdownDest(text.slice(destStart, destEnd));
    plainStart = destEnd;
    index = destEnd;
  }
  return out + replaceBareUrls(text.slice(plainStart));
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
      return `${leading}<${shortenUrl(url)}>${replaceBareUrls(trimmed.slice(close + 1))}`;
    }
  }
  const space = firstUnescapedSpace(trimmed);
  const raw = space === -1 ? trimmed : trimmed.slice(0, space);
  const rest = space === -1 ? "" : replaceBareUrls(trimmed.slice(space));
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

/** Undo CommonMark backslash escapes (any ASCII punctuation) in a link target. */
function unescapeMarkdownUrl(value: string): string {
  return value.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

function escapeMarkdownUrl(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/[()]/g, "\\$&");
}

function replaceBareUrls(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const start = bareUrlStart(text, index);
    if (start === -1) break;
    const end = bareUrlEnd(text, start);
    out += text.slice(index, start);
    out += shortenBareUrl(text.slice(start, end));
    index = end;
  }
  return out + text.slice(index);
}

/** Any scheme:// or mailto:, even straight after an underscore, escape or digit. */
function bareUrlStart(text: string, from: number): number {
  const match = /(?<![A-Za-z])(?:[a-z][a-z\d+.-]*:\/\/|mailto:)/i.exec(text.slice(from));
  if (!match) return -1;
  return from + match.index;
}

/**
 * The path ends at whitespace, a quote, an angle bracket or an unmatched ")". Once a "?" or
 * "#" starts the query or fragment, everything up to the next whitespace belongs to the URL,
 * apart from trailing punctuation, so no part of the query is left behind as prose.
 */
function bareUrlEnd(text: string, start: number): number {
  let end = start;
  let depth = 0;
  while (end < text.length) {
    const char = text.charAt(end);
    const next = text.charAt(end + 1);
    if (char === "?" || char === "#" || (char === "\\" && (next === "?" || next === "#"))) {
      return queryEnd(text, end);
    }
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

function queryEnd(text: string, queryStart: number): number {
  let end = queryStart;
  while (end < text.length && !/\s/.test(text.charAt(end))) end += 1;
  while (end > queryStart + 1 && /[.,;:!?)\]}"'>*_~]/.test(text.charAt(end - 1))) end -= 1;
  return end;
}

/** Bare text keeps its markdown escapes as written; only the query, fragment and userinfo go. */
function shortenBareUrl(value: string): string {
  return shortenUrl(value);
}

/**
 * Cut by hand, not with the URL parser: the parser turns backslashes into slashes and
 * rejects some URLs (such as a bad port), which would corrupt the path or keep userinfo.
 */
function shortenAbsoluteUrl(value: string): string | undefined {
  const scheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.exec(value);
  const authorityStart = value.startsWith("//")
    ? 2
    : scheme && value.startsWith("//", scheme[0].length)
      ? scheme[0].length + 2
      : -1;
  if (authorityStart === -1) return scheme ? cutQueryAndFragment(value) : undefined;
  const authorityEnd = firstIndexOfAny(value, "/\\?#", authorityStart);
  const authority = value.slice(authorityStart, authorityEnd);
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  return `${value.slice(0, authorityStart)}${host}${cutQueryAndFragment(value.slice(authorityEnd))}`;
}

function firstIndexOfAny(value: string, chars: string, from: number): number {
  for (let i = from; i < value.length; i += 1) {
    if (chars.includes(value.charAt(i))) return i;
  }
  return value.length;
}

function shortenRelativeUrl(value: string): string {
  return cutQueryAndFragment(value);
}

function cutQueryAndFragment(value: string): string {
  const hash = value.indexOf("#");
  const withoutHash = hash === -1 ? value : value.slice(0, hash);
  const query = withoutHash.indexOf("?");
  if (query === -1) return withoutHash;
  return `${withoutHash.slice(0, query)}${QUERY_MARK}`;
}
