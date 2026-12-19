/*
  Copying and saving generated text. Both work on the plain-HTTP self-hosted address too, or report
  plainly that they could not, so the caller can show the text for copying by hand.
*/

/*
  Starts a clipboard write of text that is still being produced. Call it inside the click, before
  any awaited request, because Safari refuses a write that comes after one; the browser waits for the
  promised text instead. The promise of a ClipboardItem is always handled, so a failed request never
  becomes an unhandled rejection when the browser refuses or never reads it. The returned promise
  rejects when the browser has no clipboard here (an insecure context) or refuses the write.
*/
export function writeClipboard(textPromise) {
  // The caller's promise is handled here too, so it never goes unhandled when nothing reads it.
  textPromise.catch(() => {});
  const clipboard = navigator.clipboard;
  try {
    if (typeof ClipboardItem === 'function' && typeof clipboard?.write === 'function') {
      const blob = textPromise.then(text => new Blob([text], { type: 'text/plain' }));
      blob.catch(() => {});
      return clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
    }
    if (typeof clipboard?.writeText === 'function') return textPromise.then(text => clipboard.writeText(text));
    return Promise.reject(new Error('Clipboard unavailable'));
  } catch (clipboardError) {
    return Promise.reject(clipboardError);
  }
}

// Saves the text as a file through a temporary object URL; `type` carries the charset.
export function downloadText(text, fileName, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: fileName });
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers (iOS Safari) still read the URL after click() returns, so it is released later.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
