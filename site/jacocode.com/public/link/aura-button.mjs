// JACO Aura button: the one Aura presence on Desktop, IDE and Link.
// Dick approved 2026-12-17: sober deep living glass, weak white pulsing ring,
// avatar off everywhere with no fallback. A press always reacts visibly at
// once; the host reports connecting/listening/working or the exact error.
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
        .ball{position:absolute;inset:4%;border-radius:50%;overflow:hidden;
          background:
            radial-gradient(circle at 31% 24%,rgba(255,255,255,.95) 0 2.5%,rgba(255,255,255,.28) 8%,transparent 24%),
            radial-gradient(circle at 72% 78%,rgba(64,156,255,.5),transparent 46%),
            radial-gradient(circle at 50% 58%,rgba(155,205,255,.2),transparent 52%),
            linear-gradient(145deg,rgba(255,255,255,.22),rgba(120,150,180,.08) 38%,rgba(5,10,18,.72) 78%);
          box-shadow:inset 0 1px 2px rgba(255,255,255,.85),inset 10px 14px 28px rgba(255,255,255,.13),inset -16px -20px 34px rgba(0,0,0,.62),inset 0 0 0 1px rgba(255,255,255,.2),0 14px 34px rgba(0,0,0,.5),0 0 24px rgba(96,176,255,.22);
          backdrop-filter:blur(3px) saturate(1.25)}
        .ball::before{content:"";position:absolute;inset:9%;border-radius:50%;
          background:radial-gradient(circle at 38% 30%,rgba(255,255,255,.34),transparent 34%),radial-gradient(circle at 62% 70%,rgba(86,174,255,.28),transparent 48%);
          filter:blur(5px);animation:aura-drift 9s ease-in-out infinite alternate}
        .ball::after{content:"";position:absolute;left:17%;top:9%;width:34%;height:19%;border-radius:50%;transform:rotate(-24deg);
          background:linear-gradient(180deg,rgba(255,255,255,.88),rgba(255,255,255,0));filter:blur(2px);opacity:.72}
        .core{position:absolute;inset:31%;border-radius:50%;
          background:radial-gradient(circle,rgba(255,255,255,.92) 0 7%,rgba(190,225,255,.5) 24%,rgba(74,158,255,.16) 58%,transparent 72%);
          filter:blur(2px);animation:aura-breathe 4.8s ease-in-out infinite}
        .ring{position:absolute;inset:0;border-radius:50%;border:1.5px solid rgba(255,255,255,.78);
          box-shadow:0 0 10px rgba(255,255,255,.42),inset 0 0 12px rgba(255,255,255,.16);animation:aura-pulse 4.8s ease-in-out infinite}
        .word{position:absolute;inset:0;display:grid;place-items:center;font-size:calc(var(--aura-size)*.13);font-weight:600;letter-spacing:.24em;text-indent:.24em;text-shadow:0 1px 8px rgba(0,0,0,.75),0 0 12px rgba(160,210,255,.55)}
        :host([size="small"]) .word{display:none}
        :host([state="connecting"]) .ring,:host([state="listening"]) .ring{animation-duration:1.6s;border-color:#fff}
        :host([state="working"]) .core{animation-duration:2.2s}
        :host([state="error"]) .ring{border-color:rgba(255,150,150,.95);box-shadow:0 0 12px rgba(255,90,90,.5);animation:none}
        :host([state="error"]) .core{background:radial-gradient(circle,rgba(255,235,235,.9) 0 7%,rgba(255,140,140,.42) 28%,transparent 70%)}
        @keyframes aura-pulse{0%,100%{opacity:.58;transform:scale(.992)}50%{opacity:1;transform:scale(1.008)}}
        @keyframes aura-breathe{0%,100%{opacity:.68;transform:scale(.94)}50%{opacity:1;transform:scale(1.06)}}
        @keyframes aura-drift{from{transform:translate(-3%,-2%) rotate(-4deg)}to{transform:translate(4%,3%) rotate(5deg)}}
        @media(prefers-reduced-motion:reduce){.ball::before,.core,.ring{animation:none}}
      </style>
      <button type="button" part="button"><span class="ball"></span><span class="core"></span><span class="ring"></span><span class="word">AURA</span></button>`;
    this._button = this.shadowRoot.querySelector('button');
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
