/* A verified update must surface the control window even when an older helper
   supplies Windows' initial SW_HIDE startup state. */
function createStartupPresentation({ getWindow, startHidden = false, schedule = setImmediate }) {
  let ready = false, updated = false, queued = false, shown = false;
  const window = () => {
    const value = getWindow();
    return value && !value.isDestroyed() ? value : null;
  };
  function initialShow() { const value = window(); if (!shown && value) { shown = true; value.show(); } }
  function presentUpdate() {
    if (!ready || !updated || queued) return;
    queued = true;
    schedule(() => {
      const value = window();
      if (!value) return;
      if (value.isMinimized()) value.restore();
      // Reset Electron's visibility cache as well as the Windows startup state.
      value.hide();
      value.show();
      value.focus();
    });
  }
  return {
    ready() {
      if (ready) return;
      ready = true;
      // Consume the initial Windows display state before presenting an update.
      // The second show runs on the next event-loop turn for old hidden helpers.
      if (!startHidden || updated) initialShow();
      presentUpdate();
    },
    updated() { updated = true; if (ready) initialShow(); presentUpdate(); },
  };
}
module.exports = { createStartupPresentation };
