const INTERACTIVE_CLICK_SELECTOR =
  'button, .menu, input, a, [role="button"], .prevent-row-click, .tremor-Select-root, .tremor-MultiSelect-root';

/**
 * Tells whether a click landed on an interactive control (or inside one).
 * Such clicks must not count as a click on the row or card itself.
 */
export function isInteractiveClickTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return (
    target.closest(INTERACTIVE_CLICK_SELECTOR) !== null ||
    target.classList.contains("menu-open")
  );
}
