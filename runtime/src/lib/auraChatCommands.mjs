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
