// Canonical receipt epistemics, not an additional state store or a model confidence score.
// The executor can attest that a call returned successfully. It cannot independently
// attest that an external mutation achieved its intended postcondition.
// No field from a model/tool payload can self-assign INDEPENDENTLY_VERIFIED.
export const OBSERVATION_TASKS = new Set([
  'detect-surfaces','health-check','check-revenue','web-fetch',
  'desktop-windows','desktop-observe','android-status','android-observe',
  'windows-wmi-read','screenshot','get-cursor','repo-list','repo-read',
  'git-status','git-diff','skill-load',
]);

export const EFFECT_EVIDENCE_SCHEMA = 'jaco.effect-evidence/v1';

export function classifyEffectEvidence(taskType, receipt) {
  const observation = OBSERVATION_TASKS.has(String(taskType || ''));
  const level = receipt?.outcomeUnknown === true ? 'UNKNOWN' :
    receipt?.ok !== true ? 'REJECTED' :
    receipt?.verified === true ? 'TOOL_ATTESTED' : 'TRANSPORT_ACK';
  return {
    schema: EFFECT_EVIDENCE_SCHEMA,
    level,
    scope: observation ? 'OBSERVATION' : 'POTENTIAL_MUTATION',
    independent: false,
    basis: 'durable-execution-receipt',
  };
}

// A successful *observation* may be recorded as a non-reusable historical
// observation with explicit tool-origin provenance. A mutation (including
// generic/opaque MCP) MUST NOT become verified knowledge from its own receipt.
// Independent postconditions need a separate canonical verifier + evidence refs;
// accepting caller-provided flags here would let agents promote their own claims.
export function receiptPromotionEligibility(taskType, receipt) {
  const evidence = classifyEffectEvidence(taskType, receipt);
  if (evidence.level !== 'TOOL_ATTESTED') {
    return { allowed: false, reason: 'NOT_VERIFIED_KNOWN_OUTCOME', evidence };
  }
  if (evidence.scope !== 'OBSERVATION') {
    return { allowed: false, reason: 'INDEPENDENT_EFFECT_VERIFICATION_REQUIRED', evidence };
  }
  return { allowed: true, reason: 'HISTORICAL_OBSERVATION_ONLY', evidence };
}

// Outcome evidence for income goals. Finished steps prove that work ran, never that money arrived, so a goal to
// earn or receive money needs a settled external payment. Both owners of a root goal's status use this.
export const INCOME_NOT_OBSERVED = 'INCOME_NOT_OBSERVED';

// Deliberately narrow: an outcome phrase (earn/receive money), not the mere mention of money, prices or payment
// code. A missed phrasing is covered by the explicit goal criterion success_criteria.verified_paid_outcome.
const MONEY_OUTCOME = [
  /\b(?:earn|earning|make|making) (?:us |me )?(?:(?:some|real|actual|our|my|a) )?(?:first )?(?:money|income|revenue|profit|sale)(?![\p{L}-])/u,
  /\b(?:earn|make|get|receive|land|secure|close|generate|work (?:for|towards?|on getting)) (?:us |me )?(?:(?:our|my|the|a) )?first (?:income|revenue|sale|payment|(?:paying|paid) (?:customer|client))(?![\p{L}-])/u,
  /\b(?:generate|generating|bring in|bringing in) (?:(?:real|actual|recurring|our|first) )*(?:revenue|income|sales)(?![\p{L}-])/u,
  /\b(?:get|getting|land|find|acquire) (?:us |me )?(?:(?:our|my|a|the) )?(?:first )?paying (?:customers?|clients?)(?![\p{L}-])/u,
  /\b(?:get|getting) (?:us|me) paid(?![\p{L}-])/u,
  /^(?:(?:start|begin) )?(?:get|getting) paid(?![\p{L}-])/u,
  /\bwork(?:ing)? on (?:(?:our|my|the) )?first (?:income|revenue|sale|payment|paying (?:customer|client))(?![\p{L}-])/u,
  /\bsell (?:our|my) first (?!\p{L}*page)/u,
  /^moneti[sz]e\b/u,
  /(?<!\p{L})sälj(?:a)? (?:vår|vårt|våra|min|mitt) första(?!\p{L})/u,
  /\b(?:and|och) (?:then |sedan )?(?:earn|tjäna) (?:our|my|vår|våra) (?:first|första)(?!\p{L})/u,
  /^(?:(?:goal|target|mål): )?(?:(?:our|my) )?first (?:income|revenue|sale|paying customer)$/u,
  /(?<!\p{L})tjäna(?:r)? (?:(?:in|ihop) )?(?:(?:våra|mina|vår|min|riktiga) )?(?:första )?(?:pengar|peng|krona|kronan)(?!\p{L})/u,
  /(?<!\p{L})(?:jobba|jobbar|arbeta|arbetar) (?:för|mot|med att få|på att få) (?:(?:vår|vårt|våra|min|mitt|den|det) )?första (?:inkomst(?:en)?|intäkt(?:en)?|försäljning(?:en)?|betalning(?:en)?|betalande kund(?:en)?)(?!\p{L})/u,
  /(?<!\p{L})(?:få|får|skaffa|dra|generera|skapa|säkra|nå|landa) (?:in )?(?:(?:vår|vårt|våra|min|mina|en|ett) )?(?:(?:första (?:inkomst(?:en|er)?|intäkt(?:en|er)?|försäljning(?:en)?|betalning(?:en|ar)?))|(?:(?:riktiga|återkommande|verkliga) )?(?:inkomster|intäkter)|(?:första )?betalande kund(?:er|en)?)(?!\p{L})/u,
  /(?<!\p{L})(?:få|dra) in (?:(?:våra|mina|riktiga) )?(?:första )?pengar(?!\p{L})/u,
  /^(?:mål: )?(?:(?:vår|min) )?första (?:inkomst|intäkt|försäljning|betalande kund)$/u,
];

// A sentence that opens with work on an artifact ("fix the page that ...", "skriv en plan för att ...") asks for
// that artifact, not for money.
const ARTIFACT_WORK = /^(?:(?:fix|add|build|write|analy[sz]e|research|review|show|display|test|document|refactor|update|design|explain|plan|investigate|summari[sz]e|implement|debug|list|draft|compare|check|read|verify|ensure|stop|prevent|make sure)\b|(?:make|create) (?:a|an|the)\b|(?:fixa|rätta|lägg|bygg|bygga|skriv|analysera|granska|visa|testa|dokumentera|uppdatera|designa|förklara|planera|undersök|sammanfatta|implementera|felsök|lista|jämför|kolla|läs|kontrollera|verifiera|stoppa|förhindra)(?!\p{L})|(?:skapa|gör) (?:en|ett)(?!\p{L}))/u;
const POLITE_PREFIX = /^(?:(?:please|can you|could you|i want you to|i want to|we need to|kan du|snälla|jag vill att du|vill att du|jag vill|vi ska|vi måste|du ska),? )+/u;

export function requiresSettledPayment(statement, successCriteria = null) {
  if (successCriteria?.verified_paid_outcome === true) return true;
  const sentences = String(statement || '').toLowerCase().split(/[.!?;\n]+/).map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (const sentence of sentences) {
    const text = sentence.replace(POLITE_PREFIX, '');
    const match = MONEY_OUTCOME.map(pattern => pattern.exec(text)).find(Boolean);
    if (match?.index === 0) return true;
    // "... and earn our first money" is a second objective, whatever the sentence opens with.
    if (match && /^(?:and|och) /u.test(match[0])) return true;
    if (ARTIFACT_WORK.test(text)) return false;
    if (match && !/\b(?:how to|how we can|hur (?:man|vi))\b/u.test(text.slice(0, match.index))) return true;
  }
  return false;
}

// Reads a revenue snapshot the payment owner already fetched; it never calls a provider. Only live-mode, succeeded,
// unrefunded charges created after the goal count. Returns their evidence refs.
export function settledPaymentRefs(snapshot, sinceSeconds) {
  if (snapshot?.configured !== true || snapshot.error || !String(snapshot.mode || '').startsWith('live')) return [];
  return (Array.isArray(snapshot.recentCharges) ? snapshot.recentCharges : [])
    .filter(charge => charge?.id && charge.paid === true && charge.status === 'succeeded' && charge.refunded !== true
      && Number(charge.amount) > 0 && Date.parse(charge.created) >= Number(sinceSeconds) * 1000)
    .map(charge => `stripe:charge:${charge.id}`);
}
