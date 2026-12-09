// Evaluated by the native inspector before one physical AXe command. Only
// observe: no event dispatch, focus changes, value assignment or default actions.
(input => {
  if (Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState').get.call(document) !== 'visible')
    throw Error('refusing physical input: owned Safari tab is not visible');
  const viewport = visualViewport;
  const field = document.activeElement;
  if (input.kind === 'key') {
    if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement &&
      ['text','search','email','url','tel','password'].includes(field.type)) || field.readOnly || field.disabled)
      throw Error('physical keys require a focused editable text field');
  } else if (viewport.width !== input.width || viewport.scale !== 1 || screen.orientation.type !== 'portrait-primary' ||
    input.x < 0 || input.x >= viewport.width || input.y < 0 || input.y >= viewport.height) {
    throw Error(`point (${input.x},${input.y}) outside calibrated portrait visual viewport`);
  }

  return new Promise(resolve => {
    const listeners = new AbortController();
    const on = (name, callback) => window.addEventListener(name, callback, {capture:true, signal:listeners.signal});
    const finish = message => { listeners.abort(); resolve(message); };
    // The deadline bounds an observation; the page's Playwright clock cannot move it.
    const timeout = AbortSignal.timeout(3000 + (input.text?.length ?? 0) * 25);
    timeout.addEventListener('abort', () => finish(`Safari did not deliver trusted ${input.kind} completion`), {once:true, signal:listeners.signal});
    if (input.kind === 'key') {
      let n = 0;
      on('keyup', e => {
        if (!e.isTrusted || e.key === 'Shift') return;
        if (input.key ? e.key !== input.key : e.key !== input.text[n] || e.target !== field)
          finish('unexpected trusted key release during physical entry');
        else if (input.key || ++n === input.text.length) finish('');
      });
      return;
    }

    let start;
    on('touchstart', e => { if (e.isTrusted) start = e; });
    on('touchcancel', e => { if (start && e.isTrusted) finish(input.kind === 'hold' ? '' : 'Safari cancelled the contact'); });
    on('touchend', e => {
      if (!start || !e.isTrusted) return;
      if (input.kind === 'hold') { finish(''); return; }
      // A page can consume the touch without a compatibility click. Inspect
      // defaultPrevented after the page's own touch listeners have run.
      AbortSignal.timeout(0).addEventListener('abort', () => {
        if (start.defaultPrevented || e.defaultPrevented) finish('');
      }, {once:true, signal:listeners.signal});
    });
    on('click', e => {
      if (start && e.isTrusted && input.kind === 'tap') finish('');
    });
  });
})
