// Intelligens Connect computer gauges. Every number comes from the computer's
// own Computer Health report (/link/v1/health, schema jaco.computer-health/v1).
// A value the report does not carry is shown as "not observed" with the reason;
// this module never invents, interpolates or reuses a stale number as live.
export const DESKTOP_LOCAL_URL = 'http://127.0.0.1:3000/';
export const DESKTOP_START_URL = 'jaco://start';
export const LIGHT_STARTER_URL = '/install.ps1';

const finite = v => typeof v === 'number' && Number.isFinite(v);
const clampPct = v => Math.max(0, Math.min(100, v));

// One gauge: advanced term first, plain explanation beside it, real value or
// an exact "not observed" reason. pct is null whenever there is no source.
export function gaugeModel(computer) {
  const h = computer?.health || null;
  const stale = computer?.stale === true;
  const offline = computer?.online !== true;
  const noReport = !h;
  const base = (term, plain) => ({ term, plain, pct: null, value: 'not observed', detail: '' });
  const gauges = [
    base('CPU', 'how hard the processor is working'),
    base('RAM', 'working memory in use'),
    base('Disk', 'storage space in use'),
    base('Network', 'connection to jacocode.com'),
  ];
  if (noReport) {
    for (const g of gauges) g.detail = offline
      ? 'not observed — computer is offline and has sent no health report'
      : 'not observed — computer has not sent a health report yet';
    return { gauges, state: offline ? 'offline' : 'no-report', collectedAt: null };
  }
  const [cpu, ram, disk, net] = gauges;
  if (finite(h.cpu?.loadPct)) {
    cpu.pct = clampPct(h.cpu.loadPct);
    cpu.value = `${Math.round(h.cpu.loadPct)}% busy`;
    cpu.detail = finite(h.cpu.cores) ? `${h.cpu.cores} cores` : '';
  } else {
    cpu.detail = 'not observed — processor load is not reported on this computer (Windows)';
    if (finite(h.cpu?.cores)) cpu.detail += ` · ${h.cpu.cores} cores`;
  }
  if (finite(h.memory?.usedPct)) {
    ram.pct = clampPct(h.memory.usedPct);
    ram.value = `${Math.round(h.memory.usedPct)}% used`;
    ram.detail = finite(h.memory.freeMb) ? `${Math.round(h.memory.freeMb)} MB free` : '';
  } else ram.detail = 'not observed — memory use is not in the health report';
  if (finite(h.disk?.usedPct)) {
    disk.pct = clampPct(h.disk.usedPct);
    disk.value = `${Math.round(h.disk.usedPct)}% used`;
    disk.detail = finite(h.disk.freeGb) ? `${h.disk.freeGb.toFixed(1)} GB free` : '';
  } else disk.detail = 'not observed — disk use is not in the health report';
  if (h.internet && typeof h.internet.ok === 'boolean') {
    net.value = h.internet.ok ? 'reachable' : 'not reachable';
    net.detail = finite(h.internet.latencyMs)
      ? `${Math.round(h.internet.latencyMs)} ms to jacocode.com · throughput not observed (no source)`
      : 'latency not observed · throughput not observed (no source)';
  } else net.detail = 'not observed — internet reachability is not in the health report';
  return { gauges, state: stale ? 'stale' : offline ? 'offline' : 'live', collectedAt: h.collectedAt || null };
}

// Pressing Desktop: on a Windows browser the installed Desktop is started via
// the jaco:// protocol (which opens the local GUI on port 3000) and the local
// address is offered directly. Anywhere else the exact reason is shown with
// one action. The press always answers visibly, never silence.
export function desktopStartPlan({ windows = false } = {}) {
  if (windows) return {
    action: 'start-local',
    startUrl: DESKTOP_START_URL,
    localUrl: DESKTOP_LOCAL_URL,
    status: 'Starting JACO Desktop on this computer — it opens on port 3000. If nothing opens, JACO is not installed here yet: use the setup guide below.',
  };
  return {
    action: 'explain',
    startUrl: null,
    localUrl: DESKTOP_LOCAL_URL,
    status: 'Desktop runs on your Windows computer (port 3000 there), so it cannot start from this device. Open this page on that computer, or use the setup guide.',
  };
}

// Light download: the starter script is small; the payload it then fetches is
// named with its real size from latest.json, never called light itself.
export function downloadPlan(latest) {
  const win = latest?.files?.windows;
  const mb = finite(win?.bytes) ? Math.round(win.bytes / 1048576) : null;
  return {
    starterUrl: LIGHT_STARTER_URL,
    version: typeof latest?.version === 'string' ? latest.version : null,
    payloadMb: mb,
    label: mb
      ? `Small starter first — then it downloads JACO Lite for Windows (${mb} MB, checksum-verified).`
      : 'Small starter first — then it downloads JACO Lite for Windows (size not observed; latest.json did not answer).',
  };
}

export function mountGauges({ document, fetchImpl = fetch, navigatorImpl = navigator } = {}) {
  const root = document.getElementById('computerGauges');
  if (!root) return null;
  const status = root.querySelector('[data-gauges-status]');
  const grid = root.querySelector('[data-gauges-grid]');
  const desktopStatus = document.getElementById('desktopStartStatus');
  const platform = `${navigatorImpl.userAgentData?.platform || navigatorImpl.platform || ''} ${navigatorImpl.userAgent || ''}`;
  const windows = /Win/i.test(platform) && !/Phone|Android/i.test(platform);

  const render = model => {
    grid.replaceChildren(...model.gauges.map(g => {
      const card = document.createElement('article');
      card.className = 'gauge' + (g.pct === null ? ' gauge-unobserved' : '');
      const head = document.createElement('h3');
      head.textContent = `${g.term} `;
      const plain = document.createElement('small');
      plain.textContent = `— ${g.plain}`;
      head.append(plain);
      const dial = document.createElement('div');
      dial.className = 'gauge-dial';
      dial.setAttribute('role', 'img');
      dial.setAttribute('aria-label', `${g.term}: ${g.value}`);
      if (g.pct !== null) dial.style.setProperty('--pct', String(g.pct));
      const value = document.createElement('b');
      value.textContent = g.value;
      dial.append(value);
      const detail = document.createElement('p');
      detail.textContent = g.detail;
      card.append(head, dial, detail);
      return card;
    }));
  };

  async function load() {
    try {
      const r = await fetchImpl('/link/v1/health', { cache: 'no-store', credentials: 'same-origin' });
      if (r.status === 401) { render(gaugeModel(null)); status.textContent = 'Sign in to see your computer gauges. Values: not observed.'; return; }
      if (!r.ok) throw Error(`HEALTH_${r.status}`);
      const { computers } = await r.json();
      const computer = (Array.isArray(computers) ? computers : []).find(c => c.online) || computers?.[0] || null;
      const model = gaugeModel(computer);
      render(model);
      status.textContent = !computer
        ? 'No computer paired yet — gauges: not observed.'
        : model.state === 'live'
          ? `${computer.label || 'Your computer'} · reported ${model.collectedAt || 'just now'}`
          : model.state === 'stale'
            ? `${computer.label || 'Your computer'} · last report ${model.collectedAt || 'unknown time'} — may be out of date`
            : `${computer.label || 'Your computer'} is offline — last known report, not live.`;
    } catch {
      render(gaugeModel(null));
      status.textContent = 'Gauges could not be read — values: not observed. Check your connection and reload.';
    }
  }

  const downloadNote = root.querySelector('[data-download-note]');
  if (downloadNote) {
    fetchImpl('/download/latest.json', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null)).catch(() => null)
      .then(latest => { downloadNote.textContent = downloadPlan(latest).label; });
  }

  const desktopButton = document.querySelector('[data-view="core"]');
  desktopButton?.addEventListener('click', () => {
    const plan = desktopStartPlan({ windows });
    if (desktopStatus) desktopStatus.textContent = plan.status;
    if (plan.action === 'start-local') {
      const a = document.createElement('a');
      a.href = plan.startUrl;
      document.body.append(a);
      a.click();
      a.remove();
    }
  });

  void load();
  const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 60000);
  return { load, stop: () => clearInterval(timer) };
}
