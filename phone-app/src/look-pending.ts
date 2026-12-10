// Changes made on this phone that the PC has not confirmed yet. They beat the PC's older copy, so a choice made here
// (offline, or before the PC's answer arrives) is not undone by a stale deck.
type Values = Record<string, unknown>;

/** The PC's copy without the fields still waiting here, and what is still waiting after seeing it. */
export function mergePending(remote: Values, pending: Values): { apply: Values; pending: Values } {
  const apply = { ...remote };
  const left = { ...pending };
  for (const key of Object.keys(pending)) {
    if (remote[key] === pending[key]) delete left[key];
    else delete apply[key];
  }
  return { apply, pending: left };
}

/** A typed colour as #rrggbb, with or without the #; null until all six digits are there. */
export function typedHex(text: string): string | null {
  const digits = text.trim().toLowerCase().replace(/^#/, '');
  return /^[0-9a-f]{6}$/.test(digits) ? `#${digits}` : null;
}
