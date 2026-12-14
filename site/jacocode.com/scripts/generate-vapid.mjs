// Prints a new VAPID key pair for JACO Remote push notifications. Nothing is written to disk.
// Set the two values as Cloudflare worker secrets: LINK_VAPID_PUBLIC and LINK_VAPID_PRIVATE. Never commit them.
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const publicKey = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
const privateJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
console.log('LINK_VAPID_PUBLIC=' + publicKey);
console.log('LINK_VAPID_PRIVATE=' + privateJwk);
