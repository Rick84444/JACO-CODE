const ACTIVE_STATUSES = new Set(['ACTIVE','PLANNING','EXECUTING','READY','QUEUED','RUNNING']);
const ATTENTION_STATUSES = new Set(['BLOCKED','AWAITING_VERIFICATION']);
const TERMINAL_STATUSES = new Set(['DONE','COMPLETED','SUCCEEDED','FAILED','CANCELLED','CANCELED','STOPPED','REJECTED']);

export const isActiveMissionStatus = status => ACTIVE_STATUSES.has(String(status || '').toUpperCase());
export const isMissionNoticeStatus = status => ATTENTION_STATUSES.has(String(status || '').toUpperCase()) || TERMINAL_STATUSES.has(String(status || '').toUpperCase());
export const isTerminalMissionStatus = status => TERMINAL_STATUSES.has(String(status || '').toUpperCase());

const textOf = value => {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  try { return JSON.stringify(value); } catch { return String(value); }
};

/** Build a factual chat follow-up from the durable mission ledger and review receipt. */
export function buildMissionFollowUp(mission = {}, review = null, language = 'sv') {
  const status = String(mission?.status || '').toUpperCase();
  if (!isMissionNoticeStatus(status)) return null;
  const english = String(language || 'sv').toLowerCase().startsWith('en');
  const tr = (sv, en) => english ? en : sv;
  const goal = textOf(mission?.goal || mission?.id || 'uppdraget').slice(0, 500);
  const receipts = Array.isArray(mission?.receipts) ? mission.receipts : [];
  const verified = receipts.filter(receipt => receipt?.ok === true && receipt?.verified === true).length;
  const failed = receipts.filter(receipt => receipt?.ok === false && receipt?.outcomeUnknown !== true).length;
  const uncertain = receipts.filter(receipt => receipt?.outcomeUnknown === true).length;
  const tests = Array.isArray(review?.tests) ? review.tests : [];
  const testsPassed = tests.filter(test => test?.ok === true || test?.passed === true).length;
  const last = receipts[receipts.length - 1];
  const detail = textOf(last?.error || last?.result?.error || last?.result?.summary || last?.result?.message || mission?.lastError || mission?.blocker).slice(0, 600);
  const receiptLine = receipts.length
    ? tr(`Verifierade verktygskvitton: ${verified}/${receipts.length}.`, `Verified tool receipts: ${verified}/${receipts.length}.`)
    : tr('Inga verktygskvitton rapporterades.', 'No tool receipts were reported.');
  const testLine = tests.length ? tr(`Tester: ${testsPassed}/${tests.length} godkända.`, `Tests: ${testsPassed}/${tests.length} passed.`) : '';
  const detailLine = detail ? `\n${tr('Senaste resultat eller hinder: ', 'Latest result or blocker: ')}${detail}` : '';
  let content = '';
  if (status === 'BLOCKED') {
    content = tr(`Uppdraget behöver uppmärksamhet: ${goal}.\n${detail || 'Aura har stannat vid en blockerare. Uppdraget finns kvar i Gameboard.'}`, `The mission needs attention: ${goal}.\n${detail || 'Aura stopped at a blocker. The mission remains in Gameboard.'}`);
  } else if (status === 'AWAITING_VERIFICATION') {
    content = tr(`Uppdraget väntar på verifiering: ${goal}. Arbetet är inte slutligt godkänt ännu.${detailLine}`, `The mission is awaiting verification: ${goal}. The work is not finally verified yet.${detailLine}`);
  } else if (['DONE','COMPLETED','SUCCEEDED'].includes(status)) {
    content = tr(`Uppdraget är klart: ${goal}.\n${receiptLine}${testLine ? `\n${testLine}` : ''}${uncertain ? `\nUtfall som kräver kontroll: ${uncertain}.` : ''}${failed ? `\nMisslyckade åtgärder: ${failed}.` : ''}${detailLine}`, `Mission completed: ${goal}.\n${receiptLine}${testLine ? `\n${testLine}` : ''}${uncertain ? `\nOutcomes requiring review: ${uncertain}.` : ''}${failed ? `\nFailed actions: ${failed}.` : ''}${detailLine}`);
  } else if (status === 'FAILED') {
    content = tr(`Uppdraget misslyckades: ${goal}.\n${detail || 'Se uppdragets kvitton i Gameboard.'}`, `Mission failed: ${goal}.\n${detail || 'Review the mission receipts in Gameboard.'}`);
  } else {
    content = tr(`Uppdraget avslutades (${status}): ${goal}.\n${detail || 'Se uppdragets kvitton i Gameboard.'}`, `Mission ended (${status}): ${goal}.\n${detail || 'Review the mission receipts in Gameboard.'}`);
  }
  return { status, content };
}
