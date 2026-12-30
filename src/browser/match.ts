/** Choosing an option by its exact text. Nibble never guesses. */

const LIMIT = 10;
const TEXT_LIMIT = 80;

export function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export type Choice = { ok: true; index: number } | { ok: false; candidates: string[] };

export function choose(options: readonly string[], wanted: string): Choice {
  const target = collapse(wanted);
  const exact: number[] = [];
  options.forEach((option, index) => {
    if (collapse(option) === target) exact.push(index);
  });
  const [only] = exact;
  if (exact.length === 1 && only !== undefined) return { ok: true, index: only };
  if (exact.length > 1)
    return { ok: false, candidates: exact.map((index) => collapse(options[index] ?? "")) };
  return { ok: false, candidates: closest(options, wanted).filter((option) => !echoes(option, target)) };
}

/** Options such as `Add "x"` repeat what was typed, and an error must never repeat a typed value. */
function echoes(option: string, target: string): boolean {
  return (
    target.length > 0 &&
    /^(add|create|new|use)\b/i.test(option) &&
    option.toLowerCase().includes(target.toLowerCase())
  );
}

/** Options most like `wanted`: same start first, then containing it, then contained in it. */
export function closest(options: readonly string[], wanted: string): string[] {
  const target = collapse(wanted).toLowerCase();
  const ranked: { option: string; rank: number; order: number }[] = [];
  options.forEach((raw, order) => {
    const option = collapse(raw);
    const lower = option.toLowerCase();
    let rank = -1;
    if (target.length > 0 && lower.startsWith(target)) rank = 0;
    else if (target.length > 0 && lower.includes(target)) rank = 1;
    else if (lower.length > 0 && target.includes(lower)) rank = 2;
    if (rank >= 0) ranked.push({ option, rank, order });
  });
  if (ranked.length === 0) return options.slice(0, LIMIT).map(collapse);
  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return ranked.slice(0, LIMIT).map((item) => item.option);
}

/** Page text for an error message: quoted, short and limited in number. */
export function describeCandidates(candidates: readonly string[]): string {
  if (candidates.length === 0) return "none";
  return candidates
    .slice(0, LIMIT)
    .map((candidate) => JSON.stringify(collapse(candidate).slice(0, TEXT_LIMIT)))
    .join(", ");
}
