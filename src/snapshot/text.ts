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
