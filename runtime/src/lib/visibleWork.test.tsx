import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {AuraTerminal} from '../components/AuraTerminal';
import {AuraLiveTerminalWindow} from '../components/AuraLiveTerminalWindow';
import {HardwareTerminal} from '../components/HardwareTerminal';
import {UiLanguageProvider} from '../i18n/UiLanguage';
import {humanizeEvent} from './humanChat';
import type {CognitiveEvent} from '../hooks/useCognitiveLive';

const base:CognitiveEvent={id:'x',at:'2026-11-11T13:00:00Z',type:'NOVA_ACTION_STARTED',category:'action',title:'Working',text:'Steg 2: Jag kontrollerar modellvalet JACO_PRIMARY_PROVIDER för att förstå varför planeringen stoppas.',durable:true,seq:1,missionId:'m',missionGoal:null,actionId:'a',evidence:{outcome:'observed',path:null,url:null,commit:null,exitCode:null,error:null}};
test('human intent survives a configuration name while genuine errors remain human-readable',()=>{
  assert.equal(humanizeEvent(base,'sv').text,base.text);
  assert.doesNotMatch(humanizeEvent({...base,category:'blocked',text:'PAID_PROVIDER_DISABLED',evidence:{...base.evidence,outcome:'failed'}},'sv').text,/PAID_PROVIDER_DISABLED/);
});
test('the visible terminal renders escaped observed output and labels interrupted observation honestly',()=>{
  const event={...base,terminal:{phase:'finished',command:'npm test',stdout:'<script>unsafe</script>\ntests passed',stderr:'',exitCode:0,truncated:false}};
  const html=renderToStaticMarkup(<UiLanguageProvider initialLanguage="sv"><AuraTerminal events={[event]} missionId="m" connection="unavailable"/></UiLanguageProvider>);
  assert.match(html,/npm test/);assert.match(html,/tests passed/);assert.match(html,/Slutkod/);
  assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.match(html,/Anslutningen är avbruten/);
});

test('Live Terminal defaults to observed human narration and keeps shell output in a separate tab',()=>{
  const event={...base,terminal:{phase:'finished',command:'node secret-diagnostic.js',stdout:'PRIVATE_COMMAND_OUTPUT',stderr:'',exitCode:0,truncated:false}};
  const html=renderToStaticMarkup(<UiLanguageProvider initialLanguage="sv">
    <AuraLiveTerminalWindow events={[event]} missionId="m" missionGoal="Kontrollera projektet"
      connection="live" onClose={()=>{}}/>
  </UiLanguageProvider>);
  assert.match(html,/Aura Live Terminal/);
  assert.match(html,/Vad Aura gör/);
  assert.match(html,/Kommandon/);
  assert.match(html,/Steg 2: Jag kontrollerar modellvalet/);
  assert.match(html,/Aktivitetsflödet anslutet/);
  assert.doesNotMatch(html,/PRIVATE_COMMAND_OUTPUT|node secret-diagnostic\.js/);
  assert.match(html,/aria-modal="false"/);
});
test('Live Terminal reports disconnected data honestly instead of claiming active execution',()=>{
  const html=renderToStaticMarkup(<UiLanguageProvider initialLanguage="sv">
    <AuraLiveTerminalWindow events={[]} missionId={null} missionGoal={null}
      connection="unavailable" onClose={()=>{}}/>
  </UiLanguageProvider>);
  assert.match(html,/Ingen liveanslutning/);
  assert.match(html,/Inga steg har rapporterats/);
});

test('hardware tab is discoverable and the monitor starts with no fabricated live metrics',()=>{
 const windowHtml=renderToStaticMarkup(<UiLanguageProvider initialLanguage="en"><AuraLiveTerminalWindow events={[]} missionId={null} missionGoal={null} connection="live" onClose={()=>{}}/></UiLanguageProvider>);
 assert.match(windowHtml,/aura-live-hardware-tab/);
 const html=renderToStaticMarkup(<UiLanguageProvider initialLanguage="en"><HardwareTerminal/></UiLanguageProvider>);
 assert.match(html,/Waiting for measurement/);assert.doesNotMatch(html,/LIVE ? observed system data|JACO RSS:/);
});