# Account-bound Link enrollment (private preview)
Status: Worker contract and mobile inbox candidate. Not deployed. Native desktop bootstrap is not implemented.

## Security model
- Off unless LINK_ACCOUNT_PAIRING=1; the existing Link availability and private-owner policy still apply. The old code flow remains compatible but cannot claim or poll these new requests.
- Creation requires an explicit same-origin action in an existing authenticated Link browser session. Its verified Google subject is the account; the request body cannot supply the owner. Never accept device name or email as an authenticator.
- The mobile inbox lists only the authenticated account's pending requests. Names and versions are device-reported, not attested; display them as text. No QR, shared link, token or pairing code in chat or URL. Mobile approval is an explicit POST and requires current terms.
- The account-bound record also checks authorization at the final transaction, not just at listing. Expiry is enforced on both approval and host delivery; the token is delivered once, only to the client with its distinct high-entropy secret. No approval or host token is written to client-visible inbox results.
- Requests expire after ten minutes, with per-account creation/approval limits and at most eight outstanding requests. A wrong account gets the same response as a nonexistent request. The same account can revoke an eventual Link device using its existing control.
- The launch/cutover and any ability to use device tools are separate from approval; do not extend mandates with this preview.

## Remaining desktop trust binding
Implement browser-mediated, owner-initiated enrollment with the repository's existing authenticated OAuth entry point, plus a dedicated scoped native exchange and device-held proof. Bind loopback callback to a random state and PKCE verifier, or use approved enterprise provisioning. No browser cookie, existing device ticket, or access token may be copied to the runtime. No unsolicited requests from anonymous devices. A completely new, unprovisioned computer needs initial authenticated bootstrap; a device without that trust cannot place a request into an account merely because it knows an email.
Before rollout require two real independent test accounts, a real Windows request and Android approval, TTL, revocation, retries and CSRF checks on staging, then compare the running device identity and test a new receipt through Link. Unit fixtures are not real account or runtime acceptance.
