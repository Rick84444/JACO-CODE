// The light behind the glass, and a panel that leans a little towards the pointer. Decoration only.
const depth = document.createElement('div');
depth.className = 'depth'; depth.setAttribute('aria-hidden', 'true');
depth.append(document.createElement('i'), document.createElement('i'));
document.body.prepend(depth);
if (matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) {
  const lean = (x, y) => { document.documentElement.style.setProperty('--ry', x.toFixed(2) + 'deg'); document.documentElement.style.setProperty('--rx', y.toFixed(2) + 'deg'); };
  let next = null;
  addEventListener('pointermove', event => {
    if (next) return;
    next = requestAnimationFrame(() => { next = null; lean((event.clientX / innerWidth - .5) * 3, (.5 - event.clientY / innerHeight) * 2.4); });
  }, { passive: true });
  document.addEventListener('pointerleave', () => lean(0, 0));
}
