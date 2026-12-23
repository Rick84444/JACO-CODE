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
  'pass ?(word|wd|code|phrase|fras)', '\\b(pwd|pw|pass)\\b', 'losenord', '\\blosen\\b', '\\bpin\\b(?! (this|tab|to|window|message|board)\\b)', 'pin ?kod', '\\bt?otp\\b', '\\bcv[vc]2?\\b', '\\btokens?\\b', '\\bsecrets?\\b',
  'one ?time', 'engangs ?(kod|losen)', '\\b[2m]fa\\b', 'two ?factor', 'tva ?faktor', '(verification|security|auth|authentication|authenticator|recovery|backup|access|confirmation|activation|digit|sms) ?codes?\\b',
  '\\bange kod', '\\bkod fran', 'security (answer|question)', '\\biban\\b', 'konto ?nummer', 'account ?number', '(verifierings|verifikations|sakerhets|bekraftelse|autentiserings|aterstallnings|reserv|aktiverings|sms|port|atkomst) ?kod(er)?\\b', 'bank ?id\\b', '(card|kort(ets)?) ?(number|nummer|num|nr|no)\\b', 'credit ?card', 'kreditkort',
  '(api|private|secret|recovery|access|master) ?key', '(api|privat|hemlig) ?nyckel', '(seed|recovery) ?phrase', 'client ?secret', 'person ?nummer', 'social ?security',
].join('|'), 'u');
const CARD_FIELD = /(card|kort(ets)?) ?(number|nummer|num|nr|no)\b|\bcv[vc]2?\b|credit ?card|kreditkort/u;
const PAYMENT = new RegExp('\\b(' + [
  'pay', 'buy', 'purchase', 'sell', 'withdraw', 'deposit', 'rent', 'book now', 'join now', 'go (premium|pro|plus)', 'renew( \\w+)? (subscription|membership|plan)', 'subscribe', 'donate', 'transfer', 'send money', 'order now', 'check ?out', 'place (the |your |my |an )?order', 'add funds', 'top ?up',
  '(complete|confirm|finish|submit|authorize|approve) (the |your |my )?(purchase|order|payment|transfer)', '(start|begin) (a |my |your |the )?(paid )?(plan|subscription|membership)',
  'add (a |new )?(card|payment method)', 'betala', 'kop', 'bestall', 'overfor', 'swisha?', 'signera', 'prenumerera', '(skicka|ta ut|satt in) pengar', 'placera (din )?order', 'attestera', 'boka nu', 'hyr', 'donera', 'skank', 'salj', 'bli medlem', 'fornya( \\w+)? (abonnemang|abonnemanget|medlemskap|medlemskapet)', 'genomfor', 'till kassan',
  '(slutfor|bekrafta|godkann|genomfor|skicka|lagg) (din |ditt |mitt |min )?(kop|kopet|order|ordern|bestallning|bestallningen|betalning|betalningen|overforing|overforingen)', 'lagg till (kort|betalsatt)',
].join('|') + ')\\b', 'u');
const PAYMENT_WINDOW = /\b(check ?out|payments?|kassan?|betalning\w*|betala)\b/u;
// A control that names an amount of money, such as "Send $500" or "99 kr".
const AMOUNT = /[$€£]\s?\d|\d\s?([$€£]|(kr|sek|nok|dkk|eur|usd|gbp)\b)/iu;
// Harmless on their own; in a window where a card is entered they complete the payment.
const COMMIT = /\b(ok|confirm|continue|submit|finish|complete|done|next|agree|accept|approve|proceed|bekrafta|fortsatt|slutfor|godkann|skicka|klar|nasta|acceptera|ga vidare)\b/u;

// "Card #" loses its sign when folded.
const withSigns = value => String(value ?? '').replace(/#/g, ' number ');
const words = node => `${foldLabel(withSigns(node?.name))} | ${foldLabel(node?.automationId)}`;
const patternsOf = node => [].concat(node?.patterns ?? []).join(' ');

export const isSecretNode = node => node?.isPassword === true || /^\[redacted/.test(node?.value || '') || SECRET.test(words(node));
const CLICKABLE = new Set(['Button', 'SplitButton', 'MenuItem', 'Hyperlink', 'TabItem', 'ListItem', 'TreeItem', 'CheckBox', 'RadioButton']);
/** A field for a secret, or a text that announces one, as opposed to a button that mentions it. */
export const isSecretField = node => isSecretNode(node) && (node.isPassword === true || /(^|[\s,])Value([\s,]|$)/.test(patternsOf(node)) || !CLICKABLE.has(node.controlType));
/** Text that can itself be a code: one run without spaces, or digits in groups. */
export const looksLikeCode = value => /^(?=.*\d)\S{4,}$|^[\d\s-]{4,}$/u.test(String(value ?? '').trim());
export const isPaymentWindow = (title, nodes) => PAYMENT_WINDOW.test(foldLabel(title)) || nodes.some(node => isSecretField(node) && CARD_FIELD.test(words(node)));

export function isPaymentNode(node, paymentWindow = false) {
  const text = words(node);
  return PAYMENT.test(text) || (AMOUNT.test(node?.name || '') && patternsOf(node) !== '') || (paymentWindow && COMMIT.test(text)) || outgoingSpendCheck({ type: 'desktop-invoke', data: { name: `${node?.name || ''}` } }) !== null;
}
/** Text that must not be typed whatever the field is called. */
export const isCardText = text => {
  const plain = String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '');
  return /\d{13,}/.test(plain.replace(/(\d)[\s.\-/]+(?=\d)/gu, '$1')) || outgoingSpendCheck({ type: 'type-text', data: { text: plain } }) !== null;
};
