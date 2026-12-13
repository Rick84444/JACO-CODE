## ADDED Requirements

### Requirement: Self-registration of pinned assistants
The issuer SHALL accept dynamic client registration (RFC 7591) only for public clients whose redirect addresses all belong to one pinned assistant, and SHALL issue a stateless client identifier that can only be used with those addresses.

#### Scenario: ChatGPT registers
- **WHEN** a client posts `redirect_uris` of `https://chatgpt.com/connector_platform_oauth_redirect`
- **THEN** the issuer answers 201 with a client identifier, the name ChatGPT and the same addresses, and the metadata lists `registration_endpoint`

#### Scenario: Any other address, mixed hosts or a secret-based method
- **WHEN** a registration names another host, http, a query string, no address, or a method other than `none`
- **THEN** the issuer answers 400 and issues nothing

#### Scenario: Forged or foreign identifier
- **WHEN** a client identifier was altered, or sealed under another secret
- **THEN** authorize, token and revoke treat the client as unknown
