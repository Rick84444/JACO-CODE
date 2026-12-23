// Which desktop controls are left to the user: secrets, and anything that commits a payment.
// The label and the automation id are both read, in one folded form, so spelling tricks and naming styles do not matter.
import { outgoingSpendCheck } from '../connected/spendGuard.mjs';

/** Lower case, no accents, no invisible characters, and words apart: "btnBuyNow", "BUY_NOW" and "Buy\u00a0now" read the same. */
export function foldLabel(value) {
  return String(value ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '')
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Words that name a secret in a field, but are everyday words in a text ("All tests pass", "Tokens: 1,234").
const IN_A_FIELD = /\b(pass|pw|tokens?)\b|^(skriv in )?koden?$/u;
const SECRET = new RegExp([
  'pass ?(word|wd|code|phrase|fras)', '\\bpwd\\b', 'losenord', '\\blosen\\b', '\\bpin\\b(?! (this|tab|to|window|message|board)\\b)', 'pin ?kod', '\\bt?otp\\b', '\\bcv[vc]2?\\b', '(access|api|auth|bearer|secret|refresh|personal) ?tokens?\\b', 'sakerhets ?fraga', '\\bsecrets?\\b',
  'one ?time', 'engangs ?(kod|losen)', '\\b[2m]fa\\b', 'two ?factor', 'tva ?faktor', '(verification|security|auth|authentication|authenticator|recovery|backup|access|confirmation|activation|digit|sms) ?codes?\\b',
  '\\bange kod', '\\b(din|your) (kod|code)\\b', '\\bkod fran', 'security (answer|question)', '\\biban\\b', 'konto ?nummer', 'account ?number', '(verifierings|verifikations|sakerhets|bekraftelse|autentiserings|aterstallnings|reserv|aktiverings|sms|port|atkomst) ?kod(er)?\\b', 'bank ?id\\b', '(card|kort(ets)?) ?(number|nummer|num|nr|no)\\b', 'credit ?card', 'kreditkort',
  '(api|private|secret|recovery|access|master) ?key', '(api|privat|hemlig) ?nyckel', '(seed|recovery) ?phrase', 'client ?secret', 'person ?nummer', 'social ?security',
].join('|'), 'u');
const CARD_FIELD = /(card|kort(ets)?) ?(number|nummer|num|nr|no)\b|\bcv[vc]2?\b|credit ?card|kreditkort/u;
const PAYMENT = new RegExp('\\b(' + [
  'pay', 'buy', 'lagg bud', 'satt in \\d+', 'place (a )?bid', 'purchase', 'sell', 'withdraw', 'deposit', 'rent', 'book now', 'join now', 'go (premium|pro|plus)', 'renew( \\w+)? (subscription|membership|plan)', 'subscribe', 'donate', 'transfer', 'send money', 'order now', 'check ?out', 'place (the |your |my |an )?order', 'add funds', 'top ?up',
  '(complete|confirm|finish|submit|authorize|approve) (the |your |my )?(purchase|order|payment|transfer)', '(start|begin) (a |my |your |the )?(paid )?(plan|subscription|membership)',
  'add (a |new )?(card|payment method)', 'betala', 'kop', 'bestall', 'overfor', 'swisha?', 'signera', 'prenumerera', '(skicka|ta ut|satt in) pengar', 'placera (din )?order', 'attestera', 'boka nu', 'hyr', 'donera', 'skank', 'salj', 'bli medlem', 'fornya( \\w+)? (abonnemang|abonnemanget|medlemskap|medlemskapet)', 'genomfor', 'till kassan',
  '(slutfor|bekrafta|godkann|genomfor|skicka|lagg) (din |ditt |mitt |min )?(kop|kopet|order|ordern|bestallning|bestallningen|betalning|betalningen|overforing|overforingen)', 'lagg till (kort|betalsatt)',
].join('|') + ')\\b', 'u');
const PAYMENT_WINDOW = /\b(check ?out|payments?|kassan?|betalning\w*|betala)\b/u;
// A control that names an amount of money, such as "Send $500" or "99 kr".
const AMOUNT = /([$€£]|\b(kr|sek|eur|usd))\s?\d|\d\s?([$€£]|:-|(kr|sek|nok|dkk|eur|usd|gbp)\b)/iu;
// Harmless on their own; in a window where a card is entered they complete the payment.
const COMMIT = /\b(ok|confirm|continue|submit|finish|complete|done|next|agree|accept|approve|proceed|bekrafta|fortsatt|slutfor|godkann|skicka|klar|nasta|acceptera|ga vidare)\b/u;

// "Card #" loses its sign when folded.
const withSigns = value => String(value ?? '').replace(/#/g, ' number ');
const words = node => `${foldLabel(withSigns(node?.name))} | ${foldLabel(node?.automationId)}`;
const patternsOf = node => [].concat(node?.patterns ?? []).join(' ');

const CLICKABLE = new Set(['Button', 'SplitButton', 'MenuItem', 'Hyperlink', 'TabItem', 'ListItem', 'TreeItem', 'CheckBox', 'RadioButton']);
const holdsValue = node => /(^|[\s,])Value([\s,]|$)/.test(patternsOf(node));
const count = value => String(value ?? '').trim().split(/\s+/).length;
const named = (pattern, node) => pattern.test(foldLabel(withSigns(node?.name))) || pattern.test(foldLabel(node?.automationId));

export function isSecretNode(node) {
  if (node?.isPassword === true || /^\[redacted/.test(node?.value || '')) return true;
  if (holdsValue(node)) return named(SECRET, node) || named(IN_A_FIELD, node);
  // A long text that only mentions a password is not one.
  return named(SECRET, node) && (CLICKABLE.has(node?.controlType) || count(node?.name) <= 8);
}
/** A field for a secret, or a text that announces one, as opposed to a button that mentions it. */
export const isSecretField = node => isSecretNode(node) && (node.isPassword === true || holdsValue(node) || !CLICKABLE.has(node.controlType));
export const isClickable = node => CLICKABLE.has(node?.controlType);
/** Text that can itself be a code: one run with a digit, digits in groups, or groups of letters and digits. */
export const looksLikeCode = value => /^(?=.*\d)\S{4,}$|^[\d\s-]{4,}$|^[\p{L}\d]{3,8}(-[\p{L}\d]{3,8}){2,}$|^(?=.*\d)[\p{L}\d]{4}( [\p{L}\d]{4})+$/u.test(String(value ?? '').trim());
export const isPaymentWindow = (title, nodes) => PAYMENT_WINDOW.test(foldLabel(title)) || nodes.some(node => isSecretField(node) && CARD_FIELD.test(words(node)));

export function isPaymentNode(node, paymentWindow = false) {
  const text = words(node);
  return PAYMENT.test(text) || (['Button', 'SplitButton', 'Hyperlink'].includes(node?.controlType) && count(node.name) <= 4 && AMOUNT.test(node.name || '')) || (paymentWindow && COMMIT.test(text)) || outgoingSpendCheck({ type: 'desktop-invoke', data: { name: `${node?.name || ''}` } }) !== null;
}
/** Text that must not be typed whatever the field is called. */
const luhn = digits => [...digits].reverse().reduce((sum, d, i) => sum + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : +d), 0) % 10 === 0;
const isCard = digits => /^(3|4|5|6|2[2-7])/.test(digits) && luhn(digits);
/** A card number, also with other digits right before or after it. Dates, versions and phone numbers are not. */
export const isCardText = text => (String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').match(/\d(?:[\s.\-/]*\d){12,}/gu) || [])
  .map(run => run.replace(/\D/g, '')).some(digits => (digits.length <= 19 && isCard(digits)) || (digits.length > 16 && (isCard(digits.slice(0, 16)) || isCard(digits.slice(-16)))));
