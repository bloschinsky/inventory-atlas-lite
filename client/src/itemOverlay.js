import { ref, shallowReactive, shallowRef } from 'vue';
import { isSettingsRoute } from './settingsOverlay.js';

/*
  The contextual item view: an existing item opened from the Items list is shown in a dialog over that
  list, which stays mounted with its filters, page, scroll, and selection. The addresses are the
  ordinary /items/:id ones, so the same address opened directly is the standalone page.

  What makes an address contextual is a mark in its history entry: the list session it was opened
  from and the position of the list's own entry. A session ends when the page area leaves the list or
  the list is opened afresh, and it lives in memory only, so a reload, another tab, or an entry left
  over from an earlier list shows the standalone page.

  One item is one history entry: its edit form replaces the details, and Save or Cancel replaces the
  form, so Back and Forward never lead to a form that was already saved. Related items and the full
  history add entries of their own, and closing goes straight back to the list's entry.
*/
export const itemOverlay = shallowRef(null);
// Counts the lists opened afresh from the dialog; the shell keys the page on it.
export const listRevision = ref(0);
// The dialogs opened over the contextual item, topmost last (ItemDialogLayer.vue).
export const dialogLayers = shallowReactive([]);
// Injected by the pages the dialog shows: { header, footer, titleId }. Absent on the standalone pages.
export const itemOverlayKey = Symbol('itemOverlay');

export const isListRoute = route => route.matched[0]?.path === '/items';
export const isEditRoute = route => route.matched[0]?.path === '/items/:id/edit';
const isItemRoute = route => route.matched[0]?.path === '/items/:id' || isEditRoute(route);
// Whether an address shows this item, by its number or its UUID.
export const showsItem = (route, { id, uuid }) => isItemRoute(route) && [String(id), uuid].includes(route.params.id);

// `routes` are the list's own addresses by history position; `opener` is the link that opened the item.
let session = null;
let openingFresh = false;
let closing = false;
const newSession = () => ({ id: `${Date.now()}-${Math.random()}`, routes: new Map(), opener: null });

export const overlayOpener = () => session?.opener ?? null;

export function installItemOverlay(router) {
  const { push, replace } = router;
  const historyState = () => router.options.history.state;

  /*
    Every link and router.push() passes here, so any link to an item inside the list or the dialog is
    contextual without knowing about it. A caller that wants the standalone page says so with
    `state: { itemOverlay: null }`.
  */
  router.push = to => {
    const target = router.resolve(to);
    const current = router.currentRoute.value;
    const open = itemOverlay.value;
    if (open && isListRoute(target)) {
      // A link to a list is an explicit choice of that list, not a return to the covered one.
      openingFresh = true;
      return push(to);
    }
    if (!session || !isItemRoute(target) || to.state?.itemOverlay === null || !(open || isListRoute(current))) return push(to);
    if (!open) session.opener = document.activeElement;
    const mark = open ? { ...open.mark, editedFromDetails: isEditRoute(target) } : { session: session.id, position: historyState().position };
    const location = { path: target.path, query: target.query, hash: target.hash, state: { ...to.state, itemOverlay: mark } };
    return open && isEditRoute(target) ? replace(location) : push(location);
  };

  router.afterEach((to, from, failure) => {
    closing = false;
    const fresh = openingFresh;
    openingFresh = false;
    // Settings covers whatever is open, so nothing changes under it.
    if (failure || isSettingsRoute(to)) return;
    const { position, itemOverlay: mark } = historyState();
    if (isListRoute(to)) {
      if (fresh) listRevision.value++;
      if (fresh || !session) session = newSession();
      session.routes.set(position, to);
      itemOverlay.value = null;
      return;
    }
    const list = isItemRoute(to) && mark && mark.session === session?.id ? session.routes.get(mark.position) : null;
    itemOverlay.value = list ? { route: to, list, mark } : null;
    if (!list) session = null;
  });
}

// Returns to the covered list in one step, whatever was opened over it meanwhile.
export function closeItemOverlay(router) {
  if (closing || !itemOverlay.value) return;
  closing = true;
  const { list, mark } = itemOverlay.value;
  const delta = mark.position - router.options.history.state.position;
  if (delta < 0) router.go(delta);
  else router.replace(list.fullPath);
}
