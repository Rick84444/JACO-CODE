// JACO Aura button: the one Aura presence on Desktop, IDE and Link.
// Dick 2027-01-01: the glass sphere is replaced by her chosen avatar in a
// circle — the portrait still as the base, her smiling film while she is
// present and ready, and the film of her coding in JACO while she works.
// The media ships beside this module on every surface that serves it
// (Link's own folder, the Desktop stage's vendor map), so it resolves
// against the module URL. A press always reacts visibly at once; the host
// reports connecting/listening/working or the exact error.
const STATES = new Set(['idle', 'connecting', 'listening', 'working', 'error']);
const LABELS = {
  idle: 'Aura · Redo',
  connecting: 'Aura · Ansluter…',
  listening: 'Aura · Lyssnar',
  working: 'Aura · Arbetar',
  error: 'Aura · Fel',
};

// Server-side rendering (React SSR, Node tests) imports this file without a DOM; the element is only
// registered where customElements exists, so a plain base class is enough there.
const ElementBase = globalThis.HTMLElement ?? class {};

// Static URL arguments let the IDE bundler emit each media asset. Unbundled
// Link and Desktop still resolve the same files beside the shared module.
const mediaUrls = Object.freeze({
  'aura-avatar.webp': new URL('./aura-avatar.webp', import.meta.url).href,
  'aura-idle.webm': new URL('./aura-idle.webm', import.meta.url).href,
  'aura-working.webm': new URL('./aura-working.webm', import.meta.url).href,
});
const mediaUrl = name => mediaUrls[name];

export class JacoAuraButton extends ElementBase {
  static get observedAttributes() { return ['state', 'label', 'size', 'visual']; }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>
        :host{display:inline-grid;place-items:center;--aura-size:72px;font-family:Helvetica,Arial,sans-serif}
        :host([size="small"]){--aura-size:40px}
        :host([size="large"]){--aura-size:min(46vmin,340px)}
        button{position:relative;width:var(--aura-size);height:var(--aura-size);border:0;border-radius:50%;cursor:pointer;padding:0;background:transparent;color:#fff;-webkit-tap-highlight-color:transparent}
        button:focus-visible{outline:2px solid rgba(255,255,255,.9);outline-offset:5px}
        :host([visual]) button{cursor:inherit;pointer-events:none}
        .face{position:absolute;inset:4%;border-radius:50%;overflow:hidden;background:#0b0e13;
          box-shadow:inset 0 0 0 1px rgba(255,255,255,.2),0 14px 34px rgba(0,0,0,.5),0 0 24px rgba(96,176,255,.22)}
        .face img,.face video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
        .face video{opacity:0;transition:opacity .45s ease}
        .face .unavailable{display:none}
        :host([state="idle"]) .film-idle,:host([state="connecting"]) .film-idle,:host([state="listening"]) .film-idle{opacity:1}
        :host([state="working"]) .film-working{opacity:1}
        .ring{position:absolute;inset:0;border-radius:50%;border:1.5px solid rgba(255,255,255,.78);
          box-shadow:0 0 10px rgba(255,255,255,.42),inset 0 0 12px rgba(255,255,255,.16);animation:aura-pulse 4.8s ease-in-out infinite}
        :host([state="connecting"]) .ring,:host([state="listening"]) .ring{animation-duration:1.6s;border-color:#fff}
        :host([state="error"]) .ring{border-color:rgba(255,150,150,.95);box-shadow:0 0 12px rgba(255,90,90,.5);animation:none}
        @keyframes aura-pulse{0%,100%{opacity:.58;transform:scale(.992)}50%{opacity:1;transform:scale(1.008)}}
        @media(prefers-reduced-motion:reduce){.ring{animation:none}.face video{display:none}}
      </style>
      <button type="button" part="button"><span class="face"><img class="still" alt="" src="${mediaUrl('aura-avatar.webp')}"><video class="film-idle" muted loop playsinline autoplay preload="auto" src="${mediaUrl('aura-idle.webm')}"></video><video class="film-working" muted loop playsinline autoplay preload="auto" src="${mediaUrl('aura-working.webm')}"></video></span><span class="ring"></span></button>`;
    this._button = this.shadowRoot.querySelector('button');
    // A surface that cannot serve the media (a bundle without the files beside the module) falls
    // back to the still portrait, then to the dark circle — never to a broken-image glyph.
    this.shadowRoot.querySelectorAll('img,video').forEach(node => {
      node.addEventListener('error', () => node.classList.add('unavailable'), true);
    });
    if (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.shadowRoot.querySelectorAll('video').forEach(video => { video.removeAttribute('autoplay'); video.pause(); });
    }
    this._button.addEventListener('click', () => {
      if (this.hasAttribute('visual')) return;
      // Immediate visible reaction before any host work starts.
      if (this.state === 'idle' || this.state === 'error') this.setState('connecting');
      this.dispatchEvent(new CustomEvent('aura-press', { bubbles: true, composed: true }));
    });
  }

  connectedCallback() { this._sync(); }
  attributeChangedCallback() { this._sync(); }
  get state() { return STATES.has(this.getAttribute('state')) ? this.getAttribute('state') : 'idle'; }
  // React 19 assigns known custom-element properties directly (<AuraButton state=…>), so state needs a setter.
  set state(value) { if (value == null) this.removeAttribute('state'); else this.setAttribute('state', STATES.has(value) ? value : 'error'); }

  setState(state, detail = '') {
    const next = STATES.has(state) ? state : 'error';
    this.setAttribute('state', next);
    if (detail) this.setAttribute('label', detail);
    else if (state !== 'error') this.removeAttribute('label');
    this._sync();
  }

  _sync() {
    if (!this._button) return;
    const label = this.getAttribute('label') || LABELS[this.state];
    this._button.setAttribute('aria-label', label);
    this._button.title = label;
    this._button.setAttribute('aria-pressed', String(['connecting', 'listening', 'working'].includes(this.state)));
    if (this.hasAttribute('visual')) {
      this._button.tabIndex = -1;
      this._button.setAttribute('aria-hidden', 'true');
    } else {
      this._button.removeAttribute('tabindex');
      this._button.removeAttribute('aria-hidden');
    }
  }
}

export function defineAuraButton() {
  if (typeof customElements !== 'undefined' && !customElements.get('jaco-aura-button')) {
    customElements.define('jaco-aura-button', JacoAuraButton);
  }
  return JacoAuraButton;
}

defineAuraButton();
