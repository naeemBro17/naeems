/**
 * Fix 181: an open dialog has its own Back step (useModalBackClose), and
 * taking it away again needs a moment. Close the dialog, wait for this, and
 * only then go back a page or close the sheet under it; otherwise the two
 * steps run into each other and one Back too many or too few is left.
 */
export function dialogClosed(): Promise<void> {
  const step = (): unknown => (window.history.state as { modalBackCloseId?: string } | null)?.modalBackCloseId;
  const open = step();
  if (open === undefined) return Promise.resolve();
  return new Promise((resolve) => {
    let tries = 0;
    const look = () => {
      tries += 1;
      if (step() !== open || tries > 25) resolve();
      else window.setTimeout(look, 20);
    };
    window.setTimeout(look, 20);
  });
}
