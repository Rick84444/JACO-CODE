// Explicit operator actions in the conversation. Ordinary language is never
// interpreted by the model as permission to mutate a durable mission.
/** @returns {{kind:'stop'|'pause'|'resume', target?:string} | {kind:'start', goal:string} | {kind:'stop-uncertain'} | {kind:'steer', instruction:string} | null} */
export function parseAuraMissionCommand(message = '') {
  const text = String(message).trim();
  // Only an explicit operator imperative enters the independent control lane.
  // Questions, quoted instructions and ambiguous targets never mutate missions.
  const command = text.replace(/^(?:Aura[,!:]?\s+)/i, '');
  if (/[?]$/.test(command)) return null;
  if (/^(?:avsluta|stoppa|radera) (?:de |alla )?uppdrag(?:en)? med okända utfall[.!]?$/i.test(command) || /^(?:cancel|stop) (?:all )?missions with unknown outcomes[.!]?$/i.test(command)) return {kind:'stop-uncertain'};
  const start = /^(?:starta (?:ett nytt |nytt |ett )?uppdrag|start (?:a new |a )?mission)\s*:\s*([\s\S]+)$/i.exec(command);
  if (start?.[1].trim()) return {kind:'start',goal:start[1].trim()};
  const lifecycle = /^(pausa|återuppta|fortsätt|pause|resume|stoppa|avsluta|stop|cancel)\s+(?:(?:det |the )?(?:pågående |current )?(?:uppdraget|uppdrag|mission))(?:\s*:\s*([^\r\n]+))?[.!]?$/i.exec(command);
  if (lifecycle) {
    const verb = lifecycle[1].toLowerCase();
    const kind = /^(pausa|pause)$/.test(verb) ? 'pause' : /^(återuppta|fortsätt|resume)$/.test(verb) ? 'resume' : 'stop';
    const target = lifecycle[2]?.trim();
    return target ? {kind,target} : {kind};
  }

  if (/^(?:stoppa|avsluta) (?:det )?(?:pågående )?uppdraget[.!]?$/i.test(text) || /^stop (?:the )?(?:current )?mission[.!]?$/i.test(text)) return { kind:'stop' };
  const change = /^(?:(?:ändra|uppdatera|styr) (?:det )?(?:pågående )?uppdraget|(?:steer|update) (?:the )?(?:current )?mission):\s*([\s\S]+)$/i.exec(text);
  if (change && change[1].trim()) return { kind:'steer', instruction:change[1].trim().slice(0,2000) };
  return null;
}

const SHORT_WORK_ORDER_FOLLOW_UP = /^(?:gör det|fortsätt|kör|testa|fixa det|åtgärda det|driftsätt|merga|pusha|starta|do it|go ahead|continue|run it|test it|fix it|deploy|merge|push)[.!?]?$/i;
const CONVERSATION_ONLY = /^(?:vad|varför|hur|vilken|vilket|vilka|vem|var|när|what|why|how|which|who|where|when|förklara|berätta|beskriv|explain|tell me|describe|visa hur|show me how)\b/i;
const WORK_ORDER_POLITE_PREFIX = /^(?:kan du|skulle du kunna|skulle du vilja|hjälp mig att|jag vill att du|jag vill att vi|jag vill|please|could you|can you|would you|help me(?: to)?|i need you to|i want you to|i'd like you to|i want)\s+/i;
const WORK_ORDER_VERB = /^(?:bygg|gör|skap|implement|uppdater|kontroller|koll|gransk|analyser|undersök|hitt|sök|driftsätt|merg|push|koppl|verifier|test|reparer|återställ|installer|konfigur|integrer|bevak|rens|rediger|ändr|skriv|läs|jämför|felsök|optim|förbättr|fortsätt|kör|fix|åtgärd|start|build|create|implement|update|check|inspect|review|analy[sz]e|investigate|find|search|deploy|merge|push|connect|verify|test|repair|restore|install|configure|integrate|monitor|clean|edit|change|write|read|compare|debug|optimi[sz]e|improve|continue|run|fix)\w*\b/i;

/**
 * Detect an operator-issued work order before it is sent as ordinary chat.
 * Questions and direct presentation/browser commands remain conversational so
 * Aura can use the live tool catalog without creating an unnecessary mission.
 * @returns {{kind:'mission',contextRequired:boolean}|null}
 */
export function parseAuraWorkOrderIntent(message = '') {
  const text = String(message).trim().replace(/^(?:Aura[,!:]?\s+)/i, '');
  if (!text || text.length > 12000) return null;
  const missionCommand = parseAuraMissionCommand(text);
  if (missionCommand) return missionCommand.kind === 'start' ? { kind:'mission', contextRequired:false, explicit:true } : null;
  if (/^(?:[\"'`]|>)/.test(text) || CONVERSATION_ONLY.test(text)) return null;
  const normalized = text.replace(WORK_ORDER_POLITE_PREFIX, '');
  if (CONVERSATION_ONLY.test(normalized)) return null;
  if (SHORT_WORK_ORDER_FOLLOW_UP.test(normalized)) return { kind:'mission', contextRequired:true };
  // Opening/focusing a page or desktop panel is a direct tool/UI action, not a new project mission.
  if (/^(?:öppna|visa|fokusera|open|show|focus)\b/i.test(normalized)) return null;
  if (WORK_ORDER_VERB.test(normalized)) return { kind:'mission', contextRequired:false };
  return null;
}
