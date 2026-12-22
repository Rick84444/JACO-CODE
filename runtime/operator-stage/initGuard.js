// Desktop init guard (c-6608ec46): a tiny classic script that runs before the stage
// module, so the page tells the truth even when stage.js or the runtime never answers.
// Connecting and ready are never shown at once, controls are disabled with the reason
// instead of silently doing nothing, and a watchdog turns a dead start into an exact
// cause with one retry button instead of "Connecting to Aura\u2026" forever.
(function () {
  if (new URLSearchParams(location.search).has('inspect')) return;
  window.__jacoDesktopInitGuard = true;
  var TIMEOUT_MS = 12000;
  function $(id) { return document.getElementById(id); }
  function setControls(disabled, explanation) {
    document.querySelectorAll('button, input, select').forEach(function (el) {
      if (el.id === 'initRetry') return;
      if (disabled && !el.disabled) {
        el.disabled = true;
        el.dataset.initDisabled = '1';
        if (explanation && !el.title) { el.title = explanation; el.dataset.initTitle = '1'; }
      } else if (!disabled && el.dataset.initDisabled === '1') {
        el.disabled = false;
        delete el.dataset.initDisabled;
        if (el.dataset.initTitle === '1') { el.title = ''; delete el.dataset.initTitle; }
      }
    });
  }
  function fail(cause) {
    if (document.body.dataset.initState === 'ready') return;
    document.body.dataset.initState = 'error';
    var status = $('status'); if (status) status.textContent = 'Kunde inte ansluta till Aura';
    var label = $('auraCameraStatus'); if (label) label.textContent = 'Aura \u00b7 Fel';
    var button = $('auraButton'); if (button) button.setAttribute('state', 'error');
    var banner = $('initBanner'), text = $('initCause');
    if (banner && text) { text.textContent = cause; banner.hidden = false; }
    setControls(true, cause);
  }
  document.body.dataset.initState = 'connecting';
  var label = $('auraCameraStatus'); if (label) label.textContent = 'Aura \u00b7 Ansluter\u2026';
  var button = $('auraButton'); if (button) button.setAttribute('state', 'connecting');
  setControls(true, 'V\u00e4ntar p\u00e5 svar fr\u00e5n JACO-runtime p\u00e5 den h\u00e4r datorn\u2026');
  // <summary> cannot be disabled; block it visibly while init has not answered.
  document.addEventListener('click', function (event) {
    if (document.body.dataset.initState === 'ready') return;
    if (event.target.closest && event.target.closest('summary')) {
      event.preventDefault();
      var status = $('status');
      if (status && document.body.dataset.initState === 'connecting') {
        status.textContent = 'Connecting to Aura\u2026 (v\u00e4ntar p\u00e5 JACO-runtime)';
      }
    }
  }, true);
  var retry = $('initRetry');
  if (retry) retry.addEventListener('click', function () {
    if (typeof window.__jacoDesktopRetry === 'function') window.__jacoDesktopRetry();
    else location.reload();
  });
  window.addEventListener('error', function (event) {
    if (event.target && event.target.id === 'stageScript') {
      fail('Desktop-scriptet stage.js kunde inte laddas fr\u00e5n ' + location.host + '.');
    }
  }, true);
  setTimeout(function () {
    var state = document.body.dataset.initState;
    if (state !== 'ready' && state !== 'error') {
      fail('Desktop-init svarade inte inom ' + Math.round(TIMEOUT_MS / 1000) +
        ' s. stage.js eller JACO-runtime p\u00e5 ' + location.host + ' svarar inte.');
    }
  }, TIMEOUT_MS);
})();
