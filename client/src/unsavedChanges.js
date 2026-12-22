import { onBeforeUnmount, onMounted } from 'vue';
import { auth } from './auth.js';
import { i18n } from './i18n/index.js';

/*
  Forms whose unsaved edits must not be lost silently: the Settings forms and the edit form of an
  item. Each mounted form adds a check that gets the address the person is leaving for (none when the
  whole application is left) and answers false, true (ask first), or 'busy' (a save is running, so
  the form stays without a question).
*/
const checks = new Map();

function mayLeave(to) {
  const found = [...checks].map(([check, options]) => [check(to), options]).filter(([answer]) => answer);
  if (!found.length) return true;
  if (found.some(([answer]) => answer === 'busy')) return false;
  return window.confirm(i18n.global.t(found[0][1].message));
}

export function installUnsavedChanges(router) {
  // Closing, Back, Forward, and links all pass here. Once the session is gone there is nothing left to save.
  router.beforeEach((to, from) => to.path === from.path || auth.status !== 'signedIn' || mayLeave(to));
  window.addEventListener('beforeunload', event => {
    if (auth.status === 'signedIn' && [...checks].some(([check, { unload }]) => unload && check())) event.preventDefault();
  });
}

// Asks before leaving the application itself, as Sign out does; a confirmed question is not asked again.
export function confirmLeaving() {
  if (!mayLeave()) return false;
  checks.clear();
  return true;
}

// Registers a form's check for as long as the form is shown. `unload` also covers a reload or a closed tab.
export function useUnsavedChanges(check, { message = 'settings.discardChanges', unload = false } = {}) {
  onMounted(() => checks.set(check, { message, unload }));
  onBeforeUnmount(() => checks.delete(check));
}
