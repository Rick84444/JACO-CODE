import {SPEAKABLE_MOTIONS,parseMotionIntent} from './auraBodyLanguage.mjs';
// Aura can steer what the operator's workspace shows while she talks. She writes a directive on its own line,
// the GUI performs it and removes it from the visible and spoken reply. Directives only change what is shown;
// they never run commands, write files or bypass any authority gate.

export const WORKSPACE_VIEWS = Object.freeze(['conversation', 'stage', 'code', 'preview', 'evidence', 'gameboard', 'connections', 'economy', 'agents']);
export const GOOGLE_REMOTE_URL = 'https://remotedesktop.google.com/access';

export const WORKSPACE_CONTROL_INSTRUCTION = [
  'You can show parts of the operator\'s JACO workspace while you talk with them.',
  'Write a directive on its own line; the GUI performs it and hides it from the reply:',
  `[[jaco:open VIEW]] where VIEW is one of ${WORKSPACE_VIEWS.join(', ')};`,
  '[[jaco:terminal]] opens the terminal; [[jaco:file RELATIVE/PATH]] opens a project file in the editor.',
  'Use them only when showing something helps the operator, at most three per reply.',
  'They only change what is shown; they never run commands or change files.',
].join(' ');

// The Operator Stage: Aura in the middle, panels beside her that she lights up while she talks about them.
export const STAGE_PANELS = Object.freeze(['mission', 'browser', 'tools']);
export const STAGE_MOTIONS=SPEAKABLE_MOTIONS;
export const isStageMotion=value=>Boolean(parseMotionIntent(value));
export const STAGE_CONTROL_INSTRUCTION = [
  'You are on the operator\'s stage: you stand in the middle and panels sit beside you.',
  'When you are about to code or the operator asks to see the IDE, put [[jaco:open code]] on its own line. It opens the existing IDE next to your conversation and grants no tool access.',
  'When you talk about one of them, light it up by writing a directive on its own line; the stage enlarges it with a glow and hides the directive:',
  `[[jaco:focus PANEL]] where PANEL is mission (the work running now, its plan and steps), browser (the page your browser shows) or tools (the tool calls you made).`,
  'Use it when the panel helps the operator see what you mean, at most two per reply. It only changes what is shown.',
  'You can keep several pages open (browser server: nova_tab_open, nova_tab_switch) and several terminals (shell server: give shell_run or shell_read a terminal name per task); the operator sees them beside you.',
  'Body language: [[jaco:motion advance]] approaches the viewer; return goes back; explain gestures; show-one through show-five raise that many fingers. For a sequence use advance+show-four or return+explain in one motion cue. Only when useful or requested; one motion cue per reply. Animation only, never device movement or tools.',
].join(' ');

export function stageIdeIntent(input) {
  const request = String(input ?? '').trim().toLowerCase()
    .replace(/^(?:kan du|skulle du kunna|can you|could you|please)\s+/, '');
  if (/^(?:öppna|visa|open|show)\s+(?:the\s+)?ide(?:[:-]?n)?[.!?]*$/u.test(request)) return 'open';
  if (/^(?:koda|programmera|implementera|implement|code)\s+\S/u.test(request)) return 'code';
  if (/^(?:fixa|ändra|skriv|reparera|fix|edit|write|update)\s+(?:om\s+)?(?:the\s+|en\s+|ett\s+|min\s+)?(?:koden|kod|källkoden|kodfilen|buggen|testen|testerna|code|source code|bug|tests?)(?:[:.!?\s-]|$)/u.test(request)) return 'code';
  return null;
}

const DIRECTIVE = /\[\[jaco:(open|terminal|file|focus|motion)(?:\s+([^\]\r\n]{1,300}))?\]\]/gi;
const SAFE_PATH = /^(?!\/)(?![A-Za-z]:)(?!.*(?:^|[\\/])\.\.(?:[\\/]|$))[\w .\-\\/@+]{1,300}$/;

/** @param {string} reply @returns {{ text: string, actions: Array<{type:'open',view:string}|{type:'terminal'}|{type:'file',path:string}|{type:'focus',panel:string}|{type:'motion',motion:string}> }} */
export function extractWorkspaceActions(reply) {
  const actions = [];
  const text = String(reply || '').replace(DIRECTIVE, (_match, verb, arg) => {
    if (actions.length >= 3) return '';
    const kind = verb.toLowerCase();
    const value = String(arg || '').trim();
    if (kind === 'terminal') actions.push({ type: 'terminal' });
    else if (kind === 'open' && WORKSPACE_VIEWS.includes(value.toLowerCase())) actions.push({ type: 'open', view: value.toLowerCase() });
    else if (kind === 'file' && SAFE_PATH.test(value)) actions.push({ type: 'file', path: value.replace(/\\/g, '/') });
    else if (kind === 'focus' && STAGE_PANELS.includes(value.toLowerCase())) actions.push({ type: 'focus', panel: value.toLowerCase() });
    else if(kind==='motion'&&isStageMotion(value.toLowerCase())&&!actions.some(a=>a.type==='motion'))actions.push({type:'motion',motion:value.toLowerCase()});
    return '';
  })
    // A directive with a verb the GUI does not know ([[jaco:browser]]) is still a directive, never reply text.
    .replace(/\[\[jaco:[^\]\r\n]{0,300}\]\]/gi, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, actions };
}

/** The reply text everyone stores and shows: directives removed, never empty. @param {string} reply */
export function workspaceReplyText(reply) {
  const { text } = extractWorkspaceActions(reply);
  return text || 'Showing it in the workspace.';
}
