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
  const out = text
    .replace(
      /\b((?:href|src|action|formaction|poster)\s*=\s*)(?:(["'])(.*?)\2|([^\s"'>]+))/gi,
      (
        match,
        open: string,
        mark: string | undefined,
        quoted: string | undefined,
        bare: string | undefined,
      ) => {
        if (mark !== undefined && quoted !== undefined) return `${open}${mark}${shortenUrl(quoted)}${mark}`;
        if (bare !== undefined) return `${open}${shortenUrl(bare)}`;
        return match;
      },
    )
    .replace(/^(\s{0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]*>|[^\s<]+)/gm, (_match, open: string, url: string) =>
      url.startsWith("<") ? `${open}<${shortenUrl(url.slice(1, -1))}>` : `${open}${shortenUrl(url)}`,
    );
  return replaceUrls(out);
}

const URL_START = /(?<![A-Za-z])(?:[a-z][a-z\d+.-]*:\/\/|mailto:)/iy;

/**
 * Walk the text once, left to right. A bare URL is consumed whole, so a "](" inside its
 * query cannot start a link target. A closed markdown link target is shortened as a target.
 * Square brackets are counted so a URL that is link text stops at the "](" that ends it.
 */
function replaceUrls(text: string): string {
  let out = "";
  let plainStart = 0;
  let brackets = 0;
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    if (char === "\\") {
      i += 2;
      continue;
    }
    if (char === "[") {
      brackets += 1;
      i += 1;
      continue;
    }
    if (char === "]") {
      brackets = Math.max(0, brackets - 1);
      const destEnd = text.charAt(i + 1) === "(" ? markdownDestEnd(text, i + 2) : -1;
      if (destEnd === -1) {
        i += 1;
        continue;
      }
      out += `${text.slice(plainStart, i)}](${shortenMarkdownDest(text.slice(i + 2, destEnd))}`;
      i = destEnd;
      plainStart = destEnd;
      continue;
    }
    URL_START.lastIndex = i;
    if (URL_START.test(text)) {
      const end = bareUrlEnd(text, i, brackets > 0);
      out += `${text.slice(plainStart, i)}${shortenBareUrl(text.slice(i, end))}`;
      i = end;
      plainStart = end;
      continue;
    }
    i += 1;
  }
  return out + text.slice(plainStart);
}

/** Index of the first unescaped `char` at or after `from`, or -1. */
function indexOfUnescaped(text: string, char: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text.charAt(i) === "\\") {
      i += 1;
      continue;
    }
    if (text.charAt(i) === char) return i;
  }
  return -1;
}

function markdownDestEnd(text: string, destStart: number): number {
  let i = destStart;
  while (i < text.length && text[i] === " ") i += 1;
  if (text[i] === "<") {
    const close = indexOfUnescaped(text, ">", i + 1);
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
    const close = indexOfUnescaped(trimmed, ">", 1);
    if (close !== -1) {
      const url = trimmed.slice(1, close);
      return `${leading}<${shortenUrl(url)}>${replaceUrls(trimmed.slice(close + 1))}`;
    }
  }
  const space = firstUnescapedSpace(trimmed);
  const raw = space === -1 ? trimmed : trimmed.slice(0, space);
  const rest = space === -1 ? "" : replaceUrls(trimmed.slice(space));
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

/** Full-width punctuation ends a URL in text written without spaces, such as Chinese or Japanese. */
const WIDE_PUNCTUATION = /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/;

/** True when a "](" at `index` closes a markdown link, so link text that is a URL ends there. */
function closesLinkText(text: string, index: number): boolean {
  return (
    text.charAt(index) === "]" && text.charAt(index + 1) === "(" && markdownDestEnd(text, index + 2) !== -1
  );
}

/**
 * The path ends at whitespace, a quote, an angle bracket or an unmatched ")". Once a "?" or
 * "#" starts the query or fragment, everything up to the next whitespace belongs to the URL,
 * apart from trailing punctuation, so no part of the query is left behind as prose. Inside
 * link text, the "](" that closes the link also ends the URL.
 */
function bareUrlEnd(text: string, start: number, inLinkText: boolean): number {
  let end = start;
  let depth = 0;
  while (end < text.length) {
    const char = text.charAt(end);
    const next = text.charAt(end + 1);
    if (char === "?" || char === "#" || (char === "\\" && (next === "?" || next === "#"))) {
      return queryEnd(text, end, inLinkText);
    }
    if (char === "\\") {
      end += end + 1 < text.length ? 2 : 1;
      continue;
    }
    if (inLinkText && closesLinkText(text, end)) break;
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

function queryEnd(text: string, queryStart: number, inLinkText: boolean): number {
  let end = queryStart;
  while (end < text.length) {
    const char = text.charAt(end);
    if (/\s/.test(char) || WIDE_PUNCTUATION.test(char)) break;
    if (inLinkText && closesLinkText(text, end)) break;
    end += char === "\\" ? 2 : 1;
  }
  end = Math.min(end, text.length);
  while (end > queryStart + 1 && /[.,;:!?)\]}"'>*_~`]/.test(text.charAt(end - 1))) end -= 1;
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
