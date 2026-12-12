const MAX_BYTES = 96 * 1024;
const path = '/api/aura/workbench/link/avatar';
const stillLabel = 'Stilla porträtt från den anslutna datorn';
const absentLabel = 'Inget Aura-porträtt delas från datorn';
const offlineLabel = 'Aura-porträttet är inte tillgängligt just nu';

export function avatarDataUrl(data) {
  if (data?.state !== 'READY' || data?.mime !== 'image/webp' ||
      !Number.isInteger(data.width) || data.width < 1 || data.width > 768 ||
      !Number.isInteger(data.height) || data.height < 1 || data.height > 768) return null;
  const b64 = data.base64;
  if (typeof b64 !== 'string' || b64.length < 36 || b64.length > 4 * Math.ceil(MAX_BYTES / 3)
    || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)
    || !b64.startsWith('UklGR')) return null;
  // No host-returned URL, arbitrary MIME type or external request is accepted.
  return 'data:image/webp;base64,' + b64;
}

export function mountChatAvatar({node, send}) {
  const img = node.querySelector('img');
  const label = node.querySelector('[data-avatar-status]');
  let selected = null, active = null, requested = null;
  const reset = (caption) => {
    img.hidden = true;
    img.removeAttribute('src');
    label.textContent = caption;
    node.dataset.avatarState = 'fallback';
  };
  img.addEventListener('error', () => reset(offlineLabel));
  return {
    clear() { selected = null; requested = null; active = null; reset(offlineLabel); },
    async show(host) {
      if (!host) { this.clear(); return; }
      if (selected === host && (active || requested === host)) return;
      selected = host;
      const request = {};
      active = request;
      reset('Hämtar Aura-porträtt…');
      try {
        const payload = await send('GET', path, undefined, {timeout: 10000});
        if (active !== request || selected !== host) return;
        requested = host;
        const url = avatarDataUrl(payload);
        if (!url) { reset(payload?.state === 'INVALID' ? 'Aura-porträttet kunde inte läsas' : absentLabel); return; }
        img.src = url;
        img.hidden = false;
        label.textContent = stillLabel;
        node.dataset.avatarState = 'portrait';
      } catch {
        if (active === request && selected === host) { requested = host; reset(offlineLabel); }
      } finally { if (active === request) active = null; }
    },
  };
}
