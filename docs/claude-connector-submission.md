# Claude connector submission (reviewer and maintainer notes)

Internal notes for the Anthropic connectors directory submission. The submission itself is done by a maintainer in the developer portal (https://claude.ai/directory/manage). Do not paste credentials into the portal; Anthropic's testing guide says "Don't put credentials in the developer portal." A reviewer asks for test access by email.

## Connector facts

- Remote MCP URL: `https://api.vytallink.xmartlabs.com/connector/mcp` (API host from `mcp-server/manifest.json` `VYTALLINK_BASE_URL`; Streamable HTTP, universal URL).
- Authentication: OAuth 2.0 with PKCE S256. Registration via Client ID Metadata Document (CIMD) by default, Dynamic Client Registration (DCR) as fallback. Tokens are in memory; after a backend restart or phone reconnect Claude gets 401 and the user signs in again.
- Public docs: https://vytallink.xmartlabs.com/claude-bundle-setup.html#claude-connector
- Privacy policy: https://vytallink.xmartlabs.com/privacy
- Support: vytalLink@xmartlabs.com, https://github.com/xmartlabs/vytalLink/issues (from `mcp-server/manifest.json`)
- Company: Xmartlabs, https://xmartlabs.com

## Tools exposed by the connector

Source: `vytalLink-back/backend/vytal_mcp/tools.py` `TOOL_ANNOTATIONS`; sign-in tools are not exposed on the connector (`remote.py` `LOGIN_TOOLS`).

| Tool | Title | readOnlyHint | destructiveHint | idempotentHint | openWorldHint | Needs sign-in |
|---|---|---|---|---|---|---|
| `get_api_docs` | Get vytalLink API docs | true | false | true | false | no |
| `get_health_metrics` | Get health metrics | true | false | true | false | yes |
| `get_summary` | Get health summary | true | false | true | false | yes |

## Test account (no phone needed)

Synthetic test mode (`vytalLink-back/backend/health/synthetic_provider.py`): on the sign-in page that Claude opens, enter

- Word: `testmode`
- Code: `999999`

The session maps to user `test_user` and serves static synthetic data (2024-2025 epoch, shifted so any requested date range returns data). These are not real credentials and expose no real user data. Steps: add the custom connector with the URL above, click Connect, enter the word and code, approve, then ask for sleep, steps, or a summary.

## Submission checklist (requirements quoted from Anthropic docs)

Source: https://claude.com/docs/connectors/building/submission.md unless noted.

- [ ] "Your server is remote and reachable over HTTPS" - yes, `https://api.vytallink.xmartlabs.com/connector/mcp`.
- [ ] "Every tool has a `title` and a `readOnlyHint` or `destructiveHint` annotation" - done (table above).
- [ ] "Authentication: use OAuth 2.0 for authenticated services" - done (CIMD + DCR); https://claude.com/docs/connectors/building/authentication.md
- [ ] "You've tested it in Claude: add the server as a custom connector and call each tool from a conversation" - to do by maintainer before submitting; also exercise via MCP Inspector (review-criteria page, "Test before you submit").
- [ ] "Documentation: provide clear setup and usage instructions" / "Public documentation: required by your publish date" (https://claude.com/docs/connectors/building/review-criteria.md) - public page above.
- [ ] Listing needs "documentation URL, privacy policy URL, support contact, an icon" - URLs above; icon `mcp-server/icon.png` (512x512).
- [ ] Privacy policy: the page says "Privacy policy: local connectors must include privacy policies", and the policy must cover "Data collection practices, Usage and storage, Third-party sharing, Data retention, Contact information". Stated for local connectors; the live policy covers these for the connector too (see gaps below).
- [ ] Portal step 7 "Data handling": declare that the connector handles personal health data (the connector reads health data; API is first-party).
- [ ] Portal step 9: seven compliance acknowledgments, including "conversation data collection" (the connector collects none).
- [ ] Directory terms: Anthropic Software Directory Terms and Policy (links on the submission page).
- [ ] Review criteria (https://claude.com/docs/connectors/building/review-criteria.md): "Every tool must return a successful response when called with valid parameters"; "Don't collect conversation data beyond what the tool needs"; tool descriptions must not instruct Claude's behavior (prompt-injection patterns) - maintainer should reread the three tool descriptions in `tools.py` against this list.
- [ ] Test account: "if your connector needs sign-in, a reviewer emails you to ask for test access" (https://claude.com/docs/connectors/building/testing.md) - reply with the synthetic credentials above.

## Open questions (need a human or legal decision)

1. Resolved: the privacy policy token line was rewritten to match the backend (sessions 24 h, ChatGPT/MCP access tokens within 2 h; connector access 1 h, refresh up to 30 days) and "Last updated" set to December 9, 2026. Legal should still confirm the wording.
2. The Claude Desktop extension declares `compatibility.claude_desktop: ">=18.35363.2"`, the build it was tested on (macOS `CFBundleShortVersionString`). Confirm the version string Claude Desktop reports on Windows before relying on this floor.
3. Policy claims "We do not store, cache, or log health data on our servers". INFO logs record only counts; `backend/vytal_mcp/websocket.py` logs full MCP WebSocket responses at DEBUG level. Confirm production runs above DEBUG (tracked as T24) before submitting.
4. Policy does not name Claude/Anthropic explicitly in the generic AI services text; a connector-specific paragraph now does. Legal to confirm.
5. The policy's legal framing (HIPAA statement, GDPR basis) is unchanged; whether the directory's "personal health data" disclosure needs extra review is a legal call.
6. Should the connector be listed as Community only, or is Verified review wanted? Verified review needs a test-access email exchange.
