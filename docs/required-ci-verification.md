# Required CI verification

The required aggregator must be present on every pull request to main. Code changes require the contract and Lite suites in addition to the secret and debt checks. Markdown-only documentation changes may skip the code suites, but never the secret or debt checks.

Use separate control pull requests after changing the branch rule. An intentionally failing Nova assertion must leave the required aggregator red and prevent merging. A documentation-only change must report a successful aggregator even though both code suites are skipped. Never merge the intentionally failing control.
