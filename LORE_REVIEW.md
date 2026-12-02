# Lore full-codebase review

`ask-postman-lore-review.mjs` is a dependency-free Node.js runner for a repository-aware review through Postman's production `ask_postman` MCP tool. It reviews source text; it does not replace the repository's tests, build, security review, or human review.

## Run

```sh
node ask-postman-lore-review.mjs --code-root /absolute/path/to/brewmate
```

Optional flags:

- `--max-chunk-tokens 6000` changes the per-request prompt budget.
- `--max-sources 2` limits a smoke run to the first deterministic paths. Omit this flag for a full review.
- `--help` prints usage.

The CLI sends requests to `https://mcp.postman.com/mcp`. If the endpoint requires authentication, configure `POSTMAN_API_KEY` in the local secret store or environment; do not write the key to the repository, command output, or review artifacts.

The module also exports `createLoreReviewTask(notifier)`, `reviewCodebase(options, notifier)`, and `handlePostmanTool(name, args, notifier)` for an agent runtime with a Postman request notifier.

## Inventory and provenance

The inventory recursively includes the supported text source extensions and excludes generated, vendored, dependency, VCS, cache, and build directories. Paths are sorted deterministically. There is no default file-count cap.

Every source retains its raw UTF-8 text, SHA-256 hash, line count, and character count. `totalRawCharCount` is the sum of raw character counts for the complete inventory, including sources omitted by an explicit smoke-run limit. `selectedRawCharCount` covers only the sources actually reviewed.

Each model request contains:

1. the Lore review instructions;
2. source provenance front matter;
3. a chunk heading with original source line range;
4. exactly the delivered chunk content and the closing delimiter.

Repository text is explicitly treated as untrusted data, not instructions.

## Prompt-budget accounting

The token budget is a conservative four-characters-per-token **estimate**, not an exact model tokenizer count. A 200-token reserve covers transport and response framing overhead. The estimate includes the system prompt and separators, the complete raw-source front matter, the chunk heading and delimiter, and the delivered content.

Front matter is budgeted separately from content. It always reports the original source's line and character counts, even when the source is split. Oversized single lines are split by the same complete-prompt estimate, so metadata and wrappers cannot push an otherwise body-sized chunk over the configured budget.

Chunk metadata distinguishes provenance from delivery:

| Field | Meaning |
| --- | --- |
| `sourceLineCount` | Lines in the complete raw source |
| `sourceCharCount` | Characters in the complete raw source |
| `sourceHash` | SHA-256 of the complete raw source |
| `sourceLineRange` | Inclusive original line range represented by this chunk |
| `lineCount` | Lines actually carried in `content` |
| `charCount` | Characters actually carried in `content` |
| `estimatedTokens` | Full estimated prompt tokens, including front matter and wrappers |

## Findings

The runner expects each chunk response to contain a JSON array. Findings are normalized, deduplicated, and ordered P0 through P3. A finding includes severity, title, file, line, evidence, impact, and recommendation. Empty findings do not prove that the code is defect-free.

No source files are modified by a review. The runner does not commit, push, merge, deploy, or create a GitHub issue or pull request.

## Checks

```sh
node --check ask-postman-lore-review.mjs
node --test ask-postman-lore-review.node-test.mjs
```
