const INTERACTIVE_CLICK_SELECTOR =
  'button, .menu, input, a, [role="button"], .prevent-row-click, .tremor-Select-root, .tremor-MultiSelect-root';

/**
 * Tells whether a click landed on an interactive control (or inside one).
 * Such clicks must not count as a click on the row or card itself.
 *
 * `boundary` is the element whose own handler is running: it may carry
 * role="button" itself (the section header) and must not swallow its own
 * clicks, while controls nested in it still count as interactive.
 */
export function isInteractiveClickTarget(
  target: EventTarget | null,
  boundary?: Element | null
): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const match = target.closest(INTERACTIVE_CLICK_SELECTOR);
  if (match !== null && match !== boundary) {
    return true;
  }
  return target.classList.contains("menu-open");
}
