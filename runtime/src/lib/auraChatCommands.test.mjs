import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAuraWorkOrderIntent } from './auraChatCommands.mjs';

test('clear Swedish work orders become durable missions', () => {
  for (const text of [
    'Bygg klart JACO Link',
    'Kan du fixa chatten så att Aura återkommer?',
    'Kontrollera om jacocode är uppdaterad',
    'Granska issue 470 och välj ett verifieringstest',
    'Uppdatera runtime och bygg klienten',
    'Driftsätt och merga ändringen',
    'Felsök datorn'
  ]) {
    assert.equal(parseAuraWorkOrderIntent(text)?.kind, 'mission', text);
  }
});

test('English work orders become durable missions', () => {
  for (const text of [
    'Build the browser integration',
    'Please fix the mission lifecycle',
    'Check whether the runtime is current',
    'Deploy and verify the release'
  ]) {
    assert.equal(parseAuraWorkOrderIntent(text)?.kind, 'mission', text);
  }
});

test('questions remain in the conversation lane', () => {
  for (const text of [
    'Vad är JACO Link?',
    'Varför används MCP?',
    'Hur fungerar mission control?',
    'Kan du förklara hur browser-verktygen fungerar?',
    'What is the difference between a mission and a chat?',
    'How does the browser tool work?'
  ]) {
    assert.equal(parseAuraWorkOrderIntent(text), null, text);
  }
});

test('direct browser and desktop presentation requests remain direct tool actions', () => {
  for (const text of [
    'Öppna browsern',
    'Öppna https://example.com',
    'Visa verktygsfönstret',
    'Open the browser',
    'Show the tools window'
  ]) {
    assert.equal(parseAuraWorkOrderIntent(text), null, text);
  }
});

test('short confirmations retain the preceding task context', () => {
  for (const text of ['Gör det', 'Fortsätt', 'Kör', 'Testa', 'Fixa det', 'Do it', 'Go ahead']) {
    assert.equal(parseAuraWorkOrderIntent(text)?.contextRequired, true, text);
  }
});

test('explicit mission syntax is recognized without losing the supplied goal', () => {
  assert.deepEqual(parseAuraWorkOrderIntent('Starta uppdrag: verifiera browsern'), {
    kind: 'mission',
    contextRequired: false,
    explicit: true
  });
});

test('mission lifecycle commands remain in the existing control lane', () => {
  for (const text of ['Fortsätt uppdraget', 'Pausa uppdraget', 'Stoppa uppdraget', 'Steer current mission: inspect the last receipt']) {
    assert.equal(parseAuraWorkOrderIntent(text), null, text);
  }
});
