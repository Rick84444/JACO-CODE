// Which desktop controls are left to the user: secrets, and anything that commits a payment.
// The label and the automation id are both read, in one folded form, so spelling tricks and naming styles do not matter.
import { outgoingSpendCheck } from '../connected/spendGuard.mjs';

/** Lower case, no accents, no invisible characters, and words apart: "btnBuyNow", "BUY_NOW" and "Buy\u00a0now" read the same. */
export function foldLabel(value) {
  return String(value ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '')
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const SECRET = new RegExp([
  'pass ?(word|wd|code|phrase|fras)', '\\bpwd\\b', 'losenord', '\\bpin\\b', 'pin ?kod', '\\bt?otp\\b', '\\bcv[vc]2?\\b', '\\btokens?\\b', '\\bsecrets?\\b',
  'one ?time', 'engangs ?(kod|losen)', '\\b[2m]fa\\b', 'two ?factor', 'tva ?faktor', '(verification|security|auth|authentication|authenticator|recovery|backup) ?codes?\\b',
  '(verifierings|verifikations|sakerhets|bekraftelse|autentiserings|aterstallnings|reserv) ?kod', 'bank ?id\\b', '(card|kort) ?(number|nummer|num|nr|no)\\b', 'credit ?card', 'kreditkort',
  '(api|private|secret|recovery) ?key', '(api|privat|hemlig) ?nyckel', '(seed|recovery) ?phrase', 'client ?secret', 'person ?nummer', 'social ?security',
].join('|'), 'u');
const CARD_FIELD = /(card|kort) ?(number|nummer|num|nr|no)\b|\bcv[vc]2?\b|credit ?card|kreditkort/u;
const PAYMENT = new RegExp('\\b(' + [
  'pay', 'buy', 'purchase', 'subscribe', 'donate', 'transfer', 'send money', 'order now', 'check ?out', 'place (the |your |my |an )?order', 'add funds', 'top ?up',
  '(complete|confirm|finish|submit|authorize|approve) (the |your |my )?(purchase|order|payment|transfer)', '(start|begin) (a |my |your |the )?(paid )?(plan|subscription|membership)',
  'add (a |new )?(card|payment method)', 'betala', 'kop', 'bestall', 'overfor', 'swisha?', 'signera', 'prenumerera', 'skicka pengar', 'till kassan',
  '(slutfor|bekrafta|godkann|genomfor|skicka|lagg) (din |ditt |mitt |min )?(kop|kopet|order|ordern|bestallning|bestallningen|betalning|betalningen|overforing|overforingen)', 'lagg till (kort|betalsatt)',
].join('|') + ')\\b', 'u');
const PAYMENT_WINDOW = /\b(check ?out|payment|kassan?|betalning|betala)\b/u;
// Harmless on their own; in a window where a card is entered they complete the payment.
const COMMIT = /\b(ok|confirm|continue|submit|finish|complete|done|next|agree|accept|approve|proceed|bekrafta|fortsatt|slutfor|godkann|skicka|klar|nasta|acceptera|ga vidare)\b/u;

const words = node => `${foldLabel(node?.name)} | ${foldLabel(node?.automationId)}`;
const patternsOf = node => [].concat(node?.patterns ?? []).join(' ');

export const isSecretNode = node => node?.isPassword === true || /^\[redacted/.test(node?.value || '') || SECRET.test(words(node));
/** A place where a secret can be shown, as opposed to a button or a heading that mentions one. */
export const isSecretField = node => isSecretNode(node) && (node.isPassword === true || node.controlType === 'Edit' || /(^|[\s,])Value([\s,]|$)/.test(patternsOf(node)));
export const isPaymentWindow = (title, nodes) => PAYMENT_WINDOW.test(foldLabel(title)) || nodes.some(node => isSecretField(node) && CARD_FIELD.test(words(node)));

export function isPaymentNode(node, paymentWindow = false) {
  const text = words(node);
  return PAYMENT.test(text) || (paymentWindow && COMMIT.test(text)) || outgoingSpendCheck({ type: 'desktop-invoke', data: { name: `${node?.name || ''}` } }) !== null;
}
/** Text that must not be typed whatever the field is called. */
export const isCardText = text => outgoingSpendCheck({ type: 'type-text', data: { text: String(text ?? '') } }) !== null;
