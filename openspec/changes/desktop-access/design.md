# Design
Keep the runtime model and approval center authoritative. Local same-origin IDE can open Desktop controls. No approval from navigation or model selection. Use preview before importing, never persist input in the browser.

## Observations
The production Desktop markup has no auraRetry control. Binding it threw before the approval timer started. The previous window mock created missing nodes on demand. The browser test now opens the real markup with controlled network responses, opens Vault and completes one tool decision. Opening decisions does not transfer desktop control. A paused mission still requires an explicit resume.

## User flow
- On the host, open Desktop Settings for model selection and API Vault. The IDE displays the runtime route. Browser preferences from previous versions are ignored.
- Enter NAME=value or paste multiple lines. Preview first. Resolve ambiguous rows before importing. Windows imports and individual saves cannot replace existing keys. Use vault:NAME only in tools supporting credential handles.
- English is the default. Choose Svenska in Settings and reopen Desktop. The IDE has the same stored language preference.
- Controlled tests do not establish the availability of any particular provider, Windows credential or operator device.
