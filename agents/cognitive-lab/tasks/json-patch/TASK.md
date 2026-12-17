# Tool: applyPatch

Write an ES module that exports `function applyPatch(document, patch)` implementing JSON Patch (RFC 6902) with
JSON Pointer paths (RFC 6901). It supports the operations `add`, `remove`, `replace`, `move`, `copy` and `test`.

- Return the patched document as a new value; never modify `document` or `patch`.
- The patch is atomic: if any operation fails, throw an `Error` and leave everything unchanged.
- Follow the RFCs exactly, including pointer escaping, the empty pointer, array indexes and `-`, and the rules for
  `move` and `test`.
