// Runs before the app, in words an old browser knows: there the app itself cannot start.
if (!window.AbortSignal || !AbortSignal.timeout) {
  document.body.innerHTML = '<div class="boot-screen" role="alert"><p>'
    + (/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document
      ? 'This iPhone or iPad is too old for Invex. It needs iOS 16.4 or newer. Update it in Settings, under General, or use another device.'
      : 'This browser is too old for Invex. Update it, then open Invex again.') + '</p></div>';
}
