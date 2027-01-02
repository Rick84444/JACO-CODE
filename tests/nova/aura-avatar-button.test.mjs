import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

test('one shared Aura button component: her avatar in a circle, films per state, weak white pulse', () => {
  const component = read('site/jacocode.com/public/link/aura-button.mjs');
  assert.match(component, /customElements\.define\('jaco-aura-button'/);
  // The chosen avatar (operator 2027-01-01) replaces the glass sphere: the still portrait is the
  // base, the smiling film shows while she is present, the coding film while she works.
  assert.match(component, /aura-avatar\.webp/);
  assert.match(component, /aura-idle\.webm/);
  assert.match(component, /aura-working\.webm/);
  assert.match(component, /\[state="working"\]\) \.film-working/);
  assert.match(component, /import\.meta\.url/); // media resolves beside the module on every surface
  for(const name of ['aura-avatar.webp','aura-idle.webm','aura-working.webm']) {
    assert.ok(component.includes("new URL('./"+name+"', import.meta.url)"),'literal URL lets Vite bundle '+name);
  }
  assert.match(component, /aura-pulse/); // weak white ring pulse
  assert.match(component, /prefers-reduced-motion/);
  // A press reacts visibly at once, before host work.
  assert.match(component, /setState\('connecting'\)/);
  assert.match(component, /aura-press/);
  for (const state of ['idle', 'connecting', 'listening', 'working', 'error']) assert.match(component, new RegExp(state));
});

test('Desktop, IDE and Link use the same component and serve the same avatar media', () => {
  const desktop = read('runtime/operator-stage/index.html');
  const stage = read('runtime/operator-stage/stage.js');
  const assets = read('runtime/operator-stage/assets.mjs');
  assert.match(desktop, /<jaco-aura-button id="auraButton" size="large"/);
  assert.match(desktop, /<jaco-aura-button id="callAura" size="small"/);
  assert.doesNotMatch(desktop, /id="orb"|auraStill/);
  assert.match(stage, /import '\/vendor\/aura-button\.mjs'/);
  assert.doesNotMatch(stage, /aura-rig\.mjs|createAuraRigLightform/);
  assert.match(assets, /'vendor\/aura-button\.mjs':'\.\.\/site\/jacocode\.com\/public\/link\/aura-button\.mjs'/);
  assert.match(assets, /'vendor\/aura-avatar\.webp':'\.\.\/site\/jacocode\.com\/public\/link\/aura-avatar\.webp'/);
  assert.match(assets, /'vendor\/aura-idle\.webm':'\.\.\/site\/jacocode\.com\/public\/link\/aura-idle\.webm'/);
  assert.match(assets, /'\.webm':'video\/webm'/); // the working film serves through the same map once it lands

  const ideTrigger = read('runtime/src/components/CognitiveWorkspace.tsx');
  const ideScene = read('runtime/src/components/AuraPortrait.tsx');
  const wrapper = read('runtime/src/components/AuraButton.tsx');
  assert.match(wrapper, /site\/jacocode\.com\/public\/link\/aura-button\.mjs/);
  assert.match(ideTrigger, /<AuraButton size="small"/);
  assert.match(ideScene, /<AuraButton size="large"/);
  assert.doesNotMatch(ideScene, /auraRigLightform|<canvas/);

  const link = read('site/jacocode.com/public/link/remote.html');
  const remote = read('site/jacocode.com/public/link/remote.js');
  assert.match(link, /<jaco-aura-button id="auraCover" size="large"/);
  assert.match(link, /<jaco-aura-button id="callStart"/);
  assert.doesNotMatch(link, /aura-96d5e9ec|333E2/);
  assert.match(remote, /import '\/link\/aura-button\.mjs'/);
  assert.match(remote, /addEventListener\('aura-press'/);
});

test('the Desktop stage is chat first: a compact avatar circle, the conversation owns the column', () => {
  const css = read('runtime/operator-stage/stage.css');
  assert.match(css, /\.aura jaco-aura-button \{ --aura-size: clamp\(96px, 18vmin, 152px\); \}/);
  assert.match(css, /\.log \{ flex: 1;/);
});

test('phone call is audio-only when avatar is off, never declined for portrait', () => {
  const host = read('runtime/src/lib/auraCallHost.mjs');
  assert.doesNotMatch(host, /AURA_PORTRAIT_UNAVAILABLE|captureStream\(24\)|avatarVersion/);
  assert.match(host, /AURA_WEBRTC_UNAVAILABLE/);
});

test('the element accepts state as a property, as React 19 sets it on custom elements', async () => {
  const { JacoAuraButton } = await import('../../site/jacocode.com/public/link/aura-button.mjs');
  const attrs = new Map();
  const fake = { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k), getAttribute: k => attrs.get(k) ?? null };
  const desc = Object.getOwnPropertyDescriptor(JacoAuraButton.prototype, 'state');
  assert.equal(typeof desc.set, 'function');
  desc.set.call(fake, 'listening'); assert.equal(desc.get.call(fake), 'listening');
  desc.set.call(fake, 'bogus'); assert.equal(desc.get.call(fake), 'error');
  desc.set.call(fake, null); assert.equal(desc.get.call(fake), 'idle');
});
