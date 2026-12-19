/*
  Keyboard focus of the shell's own modal dialogs (those without Bootstrap JavaScript): Tab and
  Shift+Tab wrap around inside the dialog instead of leaving it for the page underneath, which the
  shell also makes inert while the dialog is open.
*/
const focusableSelector = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function wrapFocus(panel, event) {
  const focusable = [...panel.querySelectorAll(focusableSelector)].filter(node => node.getClientRects().length);
  if (!focusable.length) return;
  const edge = event.shiftKey ? focusable[0] : focusable.at(-1);
  if (document.activeElement !== edge && panel.contains(document.activeElement)) return;
  event.preventDefault();
  (event.shiftKey ? focusable.at(-1) : focusable[0]).focus();
}
