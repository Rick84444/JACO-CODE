# AKOOL VFX pilot

Status: implementation of read-only preflight; not live-verified or enabled in Aura.

## Local validation

From the repository root with Node 22 or later:

```sh
node runtime/tools/akool-preflight.mjs self-test
node runtime/tools/akool-preflight.mjs credit
node runtime/tools/akool-preflight.mjs status JOB_ID
```

Set AKOOL_API_KEY through the local secret store or a temporary environment variable before the latter two commands. Never put credentials, signed media URLs, reference faces or customer content in Git, chat logs or mission receipts. Self-test requires no credentials or network.

## Existing MCP integration target

Official remote endpoint: https://openapi.akool.com/mcp/v1 (HTTP transport).
Official MCP documentation specifies x-client-id and x-client-secret headers. Use the existing runtime secret mechanism; do not assume REST API keys are interchangeable. First connect with only account_credit permitted. Discovery and live tool authorization remain unverified.

## Acceptance gates

1. Confirm customer's commercial plan, exact video-model credit pricing, input permissions, vendor retention/deletion terms, and budget.
2. Run mocked tests, then authenticated read-only balance check and tool discovery.
3. Before allowing upload or render, verify private temporary storage, per-job authorization, permitted input rights, disclosure of altered media, and an isolated spend limit. No automatic retry of paid submission after ambiguous response.
4. Run one authorized 5–10 second clip with rights-cleared test material; record actual credits used, job ID, and visual QA, without exposing media URLs.
5. Verify download and deletion behavior; review quality and budget before longer footage. Face Swap Plus recommends short segments; preserve original audio and time alignment.
6. Only after tests, add the provider to the existing Aura tool registry and expose an explicit VFX workflow. Keep production runtime untouched until reviewed.

Sources:
- https://docs.akool.com/mcp-server
- https://docs.akool.com/ai-tools-suite/faceswap/faceswap-plus
- https://docs.akool.com/ai-tools-suite/faceswap/get-credit
- https://docs.akool.com/ai-tools-suite/faceswap/get-result
