const NAMED_KEYS = new Set([
  "Enter",
  "NumpadEnter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "Insert",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
]);
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "ControlOrMeta"]);

/** True for a named, non-printing key, optionally with modifiers, such as "Enter" or "Shift+Tab". */
export function isNamedKey(key: string): boolean {
  const parts = key.split("+");
  const main = parts.pop();
  if (main === undefined || !NAMED_KEYS.has(main)) return false;
  return parts.every((part) => MODIFIERS.has(part));
}
