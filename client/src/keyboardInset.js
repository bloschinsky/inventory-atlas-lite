import { onBeforeUnmount, onMounted } from 'vue';

/*
  Keeps `--app-keyboard-inset` at the height the on-screen keyboard takes from the bottom of the page.
  A phone's keyboard shrinks only the visual viewport, so controls fixed to the bottom would stay
  behind it. A pinch zoom shrinks the visual viewport too and does not count.
*/
export function useKeyboardInset() {
  const viewport = window.visualViewport;
  const root = document.documentElement;
  let inset = 0;
  function update() {
    const next = viewport.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
    if (next === inset) return;
    const opened = next > inset;
    inset = next;
    root.style.setProperty('--app-keyboard-inset', `${inset}px`);
    // The bottom controls moved up, possibly over the field being typed in.
    if (opened && document.activeElement?.matches('input, select, textarea')) document.activeElement.scrollIntoView({ block: 'nearest' });
  }
  onMounted(() => {
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    if (viewport) update();
  });
  onBeforeUnmount(() => {
    viewport?.removeEventListener('resize', update);
    viewport?.removeEventListener('scroll', update);
    root.style.removeProperty('--app-keyboard-inset');
  });
}
