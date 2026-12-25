// A local routing hint. A question, pasted block or negative instruction stays in chat.
export function handoffIntent(input) {
  const text = input.trim().replace(/^Aura[,!]?[ ]+/i, '');
  if (!text || /[?？`"“”\n]|\b(?:inte|aldrig|endast|bara|utan|never|not|only|don['’]t|stop|stopp|förklara|explain|do not|avoid)\b/iu.test(text)) return null;
  if (/^(?:kör i bakgrunden|fortsätt i bakgrunden|run in the background)\s*:\s*\S/iu.test(text)) return 'background';
  const actions = text.split(/(?:[,;]\s*|\.\s+|\s+(?:och|sedan|därefter|and|then)\s+)/iu)
    .map(x => x.replace(/^(?:(?:och|sedan|därefter|and|then)\s+)+/iu, ''));
  const action = /^(?:fixa|debugga|skapa|kontrollera|kör testerna|create|check|run tests|bygg|implementera|utveckla|granska|felsök|analysera|rätta|testa|verifiera|dokumentera|build|implement|review|debug|analyze|fix|test|verify|document)(?:\s|$)/iu;
  if (!action.test(actions[0])) return null;
  return actions.filter(x => action.test(x)).length >= 2 ? 'multi' : null;
}

export function receiptTarget(message) {
  if (message.role !== 'system') return null;
  return /^intelligence:([a-z0-9._:-]{1,160})$/i.exec(message.meta || '')?.[1] || null;
}
