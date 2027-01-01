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

/** Scheme names are short, so the match is capped to keep each attempt cheap on long text. */
const URL_START = /(?<![A-Za-z])(?:[a-z][a-z\d+.-]{0,31}:\/\/|mailto:)/iy;

/** CommonMark lets a backslash escape any ASCII punctuation, and nothing else. */
const ESCAPABLE = /[!-/:-@[-`{-~]/;

/**
 * Walk the text once, left to right. A bare URL is consumed whole, so a "](" inside its
 * query cannot start a link target. A closed markdown link target is shortened as a target.
 * Square brackets are counted so a URL that is link text stops at the "](" that ends it.
 */
function replaceUrls(text: string): string {
  const destEnd = destEndFinder(text);
  let out = "";
  let plainStart = 0;
  let brackets = 0;
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    if (char === "\\" && ESCAPABLE.test(text.charAt(i + 1))) {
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
      const end = text.charAt(i + 1) === "(" ? destEnd(i + 2) : -1;
      if (end === -1) {
        i += 1;
        continue;
      }
      out += `${text.slice(plainStart, i)}](${shortenMarkdownDest(text.slice(i + 2, end))}`;
      i = end;
      plainStart = end;
      continue;
    }
    URL_START.lastIndex = i;
    if (URL_START.test(text)) {
      const end = bareUrlEnd(text, i, brackets > 0 ? destEnd : undefined);
      out += `${text.slice(plainStart, i)}${shortenBareUrl(text.slice(i, end))}`;
      i = end;
      plainStart = end;
      continue;
    }
    i += 1;
  }
  return out + text.slice(plainStart);
}

/**
 * Shorten bare URLs only, for a link title: a title cannot hold another link target, so it is
 * never walked for "](" again. This keeps nested titles from recursing.
 */
function replaceBareUrlsOnly(text: string): string {
  let out = "";
  let plainStart = 0;
  let i = 0;
  while (i < text.length) {
    if (text.charAt(i) === "\\" && ESCAPABLE.test(text.charAt(i + 1))) {
      i += 2;
      continue;
    }
    URL_START.lastIndex = i;
    if (URL_START.test(text)) {
      const end = bareUrlEnd(text, i, undefined);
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

/** Finds where the markdown link target starting at a position ends, or -1 when it never closes. */
type DestEndFinder = (destStart: number) => number;

/**
 * Same rules as a left-to-right scan (backslash escapes, nested parentheses, or a target in
 * "<...>"), but every answer is worked out once from the right, so asking at each of many
 * unclosed "](" stays linear in the length of the text.
 */
function destEndFinder(text: string): DestEndFinder {
  const n = text.length;
  let tables: { close: Int32Array; gt: Int32Array; paren: Int32Array } | undefined;
  const build = () => {
    // close[p]: first ")" at depth 0 scanning from p. For p just after an "(", that is the
    // ")" closing it, so the same table also skips nested groups.
    const close = new Int32Array(n + 2).fill(-1);
    // gt[p]: first unescaped ">" scanning from p. paren[p]: first ")" at or after p.
    const gt = new Int32Array(n + 2).fill(-1);
    const paren = new Int32Array(n + 2).fill(-1);
    for (let p = n - 1; p >= 0; p -= 1) {
      const char = text.charAt(p);
      paren[p] = char === ")" ? p : (paren[p + 1] ?? -1);
      if (char === "\\") {
        close[p] = close[p + 2] ?? -1;
        gt[p] = gt[p + 2] ?? -1;
      } else if (char === ")") {
        close[p] = p;
        gt[p] = gt[p + 1] ?? -1;
      } else if (char === "(") {
        const nested = close[p + 1] ?? -1;
        close[p] = nested === -1 ? -1 : (close[nested + 1] ?? -1);
        gt[p] = gt[p + 1] ?? -1;
      } else {
        close[p] = close[p + 1] ?? -1;
        gt[p] = char === ">" ? p : (gt[p + 1] ?? -1);
      }
    }
    return { close, gt, paren };
  };
  return (destStart) => {
    let i = destStart;
    while (i < n && text.charAt(i) === " ") i += 1;
    if (i >= n) return -1;
    tables ??= build();
    if (text.charAt(i) === "<") {
      const gt = tables.gt[i + 1] ?? -1;
      return gt === -1 ? -1 : (tables.paren[gt + 1] ?? -1);
    }
    return tables.close[i] ?? -1;
  };
}

function shortenMarkdownDest(dest: string): string {
  const leading = dest.match(/^\s*/)?.[0] ?? "";
  const trimmed = dest.trim();
  if (trimmed.startsWith("<")) {
    const close = indexOfUnescaped(trimmed, ">", 1);
    if (close !== -1) {
      const url = trimmed.slice(1, close);
      return `${leading}<${shortenUrl(url)}>${replaceBareUrlsOnly(trimmed.slice(close + 1))}`;
    }
  }
  const space = firstUnescapedSpace(trimmed);
  const raw = space === -1 ? trimmed : trimmed.slice(0, space);
  const rest = space === -1 ? "" : replaceBareUrlsOnly(trimmed.slice(space));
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
function closesLinkText(text: string, index: number, destEnd: DestEndFinder | undefined): boolean {
  if (destEnd === undefined) return false;
  return text.charAt(index) === "]" && text.charAt(index + 1) === "(" && destEnd(index + 2) !== -1;
}

/** Characters that can carry on a URL's path after a ")" that has no matching "(". */
const PATH_AFTER_PAREN = /[A-Za-z\d/?#=&%_~(-]/;

/**
 * The path ends at whitespace, a double quote, an angle bracket, or an unmatched ")" that is
 * not followed by more path. An apostrophe is part of the path (URLs keep it unencoded), and
 * a trailing one is given back as prose. Once a "?" or "#" starts the query or fragment,
 * everything up to the next whitespace belongs to the URL, apart from trailing punctuation,
 * so no part of the query is left behind as prose. Inside link text (`destEnd` given), the
 * "](" that closes the link also ends the URL.
 */
function bareUrlEnd(text: string, start: number, destEnd: DestEndFinder | undefined): number {
  let end = start;
  let depth = 0;
  while (end < text.length) {
    const char = text.charAt(end);
    const next = text.charAt(end + 1);
    if (char === "?" || char === "#" || (char === "\\" && (next === "?" || next === "#"))) {
      return queryEnd(text, end, destEnd);
    }
    if (char === "\\") {
      end += end + 1 < text.length ? 2 : 1;
      continue;
    }
    if (closesLinkText(text, end, destEnd)) break;
    if (/\s/.test(char)) break;
    const stops =
      char === "<" ||
      char === ">" ||
      char === '"' ||
      (char === ")" && depth === 0 && !PATH_AFTER_PAREN.test(next));
    if (stops) {
      const query = queryAhead(text, end, destEnd);
      if (query !== -1) return queryEnd(text, query, destEnd);
      break;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    end += 1;
  }
  while (end > start && /[.,;:!?']/.test(text.charAt(end - 1))) end -= 1;
  return end;
}

/** How far past a path stop to look for a "?" or "#" that would still belong to the URL. */
const QUERY_LOOKAHEAD = 2_048;

/**
 * After the path stopped at an odd character, find a "?" or "#" before the next whitespace
 * (or the "](" that closes link text), so a query behind that character is still cut. The
 * look is capped so that many such stops on one line stay linear.
 */
function queryAhead(text: string, from: number, destEnd: DestEndFinder | undefined): number {
  const limit = Math.min(text.length, from + QUERY_LOOKAHEAD);
  for (let i = from; i < limit; i += 1) {
    const char = text.charAt(i);
    if (/\s/.test(char) || closesLinkText(text, i, destEnd)) return -1;
    if (char === "?" || char === "#") return i;
  }
  return -1;
}

function queryEnd(text: string, queryStart: number, destEnd: DestEndFinder | undefined): number {
  let end = queryStart;
  while (end < text.length) {
    const char = text.charAt(end);
    if (/\s/.test(char) || WIDE_PUNCTUATION.test(char)) break;
    if (closesLinkText(text, end, destEnd)) break;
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
