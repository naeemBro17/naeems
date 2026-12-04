/** Fix 74.5: a Winter campaign shows a date in its name ("Winter Fest 12.12") as the big text and the rest as the small line. */
export function splitWinterName(name: string): { big: string; kicker: string } {
  const clean = name.trim().replace(/\s+/g, ' ');
  const m = clean.match(/\b(\d{1,2}\.\d{1,2})\b/);
  if (!m || m.index === undefined) return { big: clean, kicker: '' };
  const kicker = (clean.slice(0, m.index) + clean.slice(m.index + m[1].length)).replace(/\s+/g, ' ').replace(/^[\s\-·|:]+|[\s\-·|:]+$/g, '');
  return { big: m[1], kicker };
}
