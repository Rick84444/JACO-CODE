// Whether assistants may control the desktop now, and how the operator says yes from a phone.
// A standing grant that merely ran out is renewed when it is needed, exactly as at start. A grant the operator turned
// off, or limited in time by hand, is never renewed here: that takes one decision in the existing Approval Center.
import crypto from 'node:crypto';

const REQUEST_MS = 15 * 60_000, QUIET_MS = 10 * 60_000;

/** @param {{desktop:any, standing:()=>any, onApproval:()=>any, standingExpiry?:string|null, now?:()=>number, log?:(message:string)=>void}} deps */
export function createScreenControl({ desktop, standing, onApproval, standingExpiry = null, now = Date.now, log = () => {} }) {
  let renewable = standingExpiry, request = null, quietUntil = 0;
  const active = grant => grant?.enabled === true && Date.parse(grant.expires_at) > now();
  const pending = () => { if (request && now() - request.at > REQUEST_MS) request = null; return request; };

  return {
    grant() {
      const grant = desktop.getGrant();
      if (active(grant) || !grant || !renewable || grant.expires_at !== renewable || !grant.allowed_processes?.length) return grant;
      const wanted = standing();
      if (!wanted) return grant;
      try {
        const renewed = desktop.configureGrant(wanted);
        renewable = renewed.expires_at;
        log(`desktop control renewed until ${renewed.expires_at}`);
        return renewed;
      } catch { return grant; }
    },
    /** One open request at a time; after a no, assistants cannot ask again for a while. */
    ask(label = 'An assistant') {
      if (now() < quietUntil) return { state: 'DECLINED', retryAfterMs: quietUntil - now() };
      if (!pending()) request = { id: crypto.randomUUID(), at: now(), label: String(label).replace(/\s+/g, ' ').slice(0, 60) };
      return { state: 'WAITING_FOR_USER', id: request.id };
    },
    approvals() {
      if (!pending()) return [];
      const programs = onApproval()?.allowed_processes || [];
      return [{ id: `screen:${request.id}`, kind: 'SCREEN', source: 'screen-control', title: `${request.label} wants to control the desktop`, status: 'REVIEW', risk: 'MEDIUM',
        reason: `Allows connected assistants to click and type in: ${programs.join(', ')}. It lasts up to 8 hours. Passwords and payments stay with you.`,
        createdAt: new Date(request.at).toISOString(), actions: ['approve', 'reject'], details: { programs } }];
    },
    decide(id, decision) {
      if (!pending() || request.id !== id) throw new Error('SCREEN_REQUEST_NOT_PENDING');
      if (decision === 'reject') { request = null; quietUntil = now() + QUIET_MS; return { state: 'DECLINED' }; }
      if (decision !== 'approve') throw new Error('INVALID_SCREEN_DECISION');
      const grant = desktop.configureGrant(onApproval());
      request = null;
      return { state: 'GRANTED', expiresAt: grant.expires_at };
    },
  };
}
