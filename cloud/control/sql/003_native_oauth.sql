-- Hash-only one-time authorization grants; bound to verified Google subject.
CREATE TABLE IF NOT EXISTS jaco_mcp_native_grant (
 id text PRIMARY KEY, code_hash text UNIQUE NOT NULL, challenge text NOT NULL, tenant text NOT NULL,
 consent_expires_at timestamptz NOT NULL, code_expires_at timestamptz NOT NULL,
 session_expires_at timestamptz NOT NULL, token_hash text UNIQUE,
 token_expires_at timestamptz, redeemed_at timestamptz, revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS jaco_mcp_native_grant_expiry ON jaco_mcp_native_grant(consent_expires_at,token_expires_at);
