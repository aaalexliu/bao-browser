// Shared sensitive-field and value masking for desktop capture and audit trails.

export const SENSITIVE_AC = new Set([
  "current-password", "new-password", "cc-number", "cc-csc", "cc-exp",
  "cc-exp-month", "cc-exp-year", "one-time-code",
]);

export const SENSITIVE_RE = /pass(word|code)|\bssn\b|social.?security|credit.?card|card.?number|\bcc-?num|\bcvv\b|\bcvc\b|security.?code|\botp\b|one.?time.?code|routing.?number|\bpin\b/i;

export interface FieldHint {
  type?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  value?: string;
}

export function luhnCard(v: string): boolean {
  const d = v.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(d)) return false;
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = +d[i]!;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

/** Value-shape net: exact SSN, or a Luhn-valid card. Field names are separate. */
export function isSensitiveValue(value: string): boolean {
  if (/^\s*\d{3}-?\d{2}-?\d{4}\s*$/.test(value)) return true;
  return luhnCard(value);
}
