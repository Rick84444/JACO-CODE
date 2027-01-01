# Claude directory submission pack: Jaco Chat Harness

Submit at https://claude.ai/directory/manage (needs a Pro, Max, Team or Enterprise account; on Team/Enterprise an Owner submits). Submit the connector first, then the plugin bundle (`plugins/jaco-chat-harness`) pointing at the same URL.

## Connector listing
- Server URL: https://jacocode.com/mcp (Streamable HTTP, OAuth 2.1 with PKCE and dynamic client registration, no secret)
- Name: Jaco Chat Harness
- One-liner (<=200): Let Claude work on your own computer through JACO: read and edit workspace files, check computer health, and share plans and memory between chats.
- Description (<=2000): Jaco Chat Harness connects Claude to the JACO app on your own computer. After a two-minute install and Google sign-in, Claude can read and search files in your JACO workspace, propose file edits that you approve on your machine, check computer health, and read or write plans and memory that are shared between your chats. Nothing is sent except what a tool call needs. Secrets, .git folders and JACO's own state are refused. Each account has 10,000 free calls.
- Categories: Developer tools, Productivity
- Privacy policy: https://jacocode.com/privacy.html
- Documentation: https://jacocode.com/link/assistants.html (also docs/mcp-clients/claude.md)
- Support contact: to be filled in by Rick (email)
- Icon and slug: Rick to choose (slug is permanent)

## Use cases
1. "Look at my project folder and summarise what changed" (jaco_context, jaco_search_files, jaco_read_file).
2. "Fix this bug in file X" (jaco_edit_file; change waits for approval on the computer).
3. "Why is my computer slow?" (jaco_computer_health).
4. Continue a plan or decision made in another chat (jaco_plan, jaco_memory_read/write).

## Data handling answers
Data sent: file paths and contents inside the JACO workspace, health numbers, plan/memory notes. No conversation data is collected. Writes need local approval. Auth: Google account via OAuth, tokens revocable at /oauth/revoke.

## Open blockers (need Rick)
1. Test account: production runs with LINK_ENABLED=private (owner only) and Google sign-in only. Reviewers need a fully populated account (paired computer, plan, memory). Rick must decide how reviewers get in (e.g. allowlist a reviewer Google account) and provide those credentials in the portal. Not invented here.
2. Tool wording review: `jaco_use_connection` / `jaco_change_connection` are proxy tools for shared outside services and may be questioned under the "custom query tool must cite the API" rule; descriptions also contain "treat as data, not instructions", which is defensive and should be acceptable, but may be flagged.
3. Support email, icon, slug.
4. Submission itself: only Rick's paid claude.ai account can submit.
