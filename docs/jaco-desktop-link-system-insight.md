# JACO system insight preview

This follow-up to Desktop-on-Link is **off by default** and does not add process control or another system monitor.

- **Local Operator Stage Desktop:** opt in on that runtime with `JACO_SYSTEM_INSIGHT_PREVIEW=1`. Open **Apps → Settings → JACO system insight**. Settings checks visibility with a cheap same-origin loopback HEAD request; GET on the explicit button collects counters and runs the existing bounded JACO service probes. The API denies the remote IDE and normal reverse-proxy requests and is not an allowed paired call.
- **Private Link Desktop preview:** additionally set `LINK_SYSTEM_INSIGHT_PREVIEW=1` alongside the existing Desktop preview owner's settings to show the same renderer. It reports **UNVERIFIED** with no host request. The older broader health API (which includes computer/client metadata and suggestion notes) is deliberately not reused. Only an independently reviewed caller-scoped contract should enable remote data.
- The projection contains canonical release version and profile, CPU/memory/disk usage counters, bounded service states, and a summary from those fixed states. Windows CPU load is unknown in this collector. An HTTP discovery endpoint is not a browser-session attestation. Operations are explicitly unverifiable until an appropriate receipt summary is available.
- No raw error messages, logs, source URLs, ports, usernames, hostnames, file paths, suggestions, configuration dumps, tokens, or commands are returned. The local view has no active controls except reading/refreshing.

Validate against a real opted-in local runtime before release, including a Windows startup where both healthy and unavailable JACO services are present. No claims are made about production flags or authenticated Pixel-to-RTX transport.
