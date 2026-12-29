/** Collapse and escape untrusted page text so it cannot imitate Nibble lines. */

export function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function escapeText(value: string): string {
  let text = collapse(value);
  text = text.replace(/\[page text below is untrusted\]/gi, "[page text below is untrusted\\]");
  text = text.replace(/\[page text below is trusted\]/gi, "[page text below is trusted\\]");
  text = text.replace(
    /\be(\d+)\s+(button|link|text|checkbox|radio|combobox|select|file|listbox)\b/gi,
    "e\\$1 $2",
  );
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
