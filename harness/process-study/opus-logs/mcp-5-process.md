# Process log — mcp-5

## Tools used (counts approximate)
- **Bash**: ~5 calls. Used for (a) an initial `git ls-files` repo survey, (b) two `grep -rln` symbol locators (`authenticateMcp`, `adminOnly`) — the first attempt failed because zsh choked on an unquoted `--include=*.ts` glob, so I re-ran with the flag quoted, (c) listing the `http/` and `mcp/` dirs plus a `find` for server/index/listen files, (d) a `grep -rn adminOnly` scoped to the tools dir + `ls` of that dir, (e) `mkdir -p` for the output dir.
- **Read**: 7 whole-file reads — `http/server.ts`, `http/auth.ts`, `http/routes.ts`, `bin/http.ts`, `mcp/dispatch.ts`, `mcp/tool.ts`, `mcp/tools/index.ts`, plus `trpc/context.ts`. All were read in full (files were small, 30–510 lines); no ranged reads were needed and I re-read nothing.
- **Grep/Glob (dedicated tools)**: none directly; I used Bash `grep`/`find` instead. No Glob tool calls.
- No sub-agents, no web tools.

## Approach
- I surveyed structure first (`git ls-files`), which showed a pnpm monorepo with `apps/dashboard` and `packages/mcp-server`. I did NOT dive blindly.
- I located the relevant files by grepping for the two symbols the question names verbatim (`authenticateMcp`, `adminOnly`). That immediately pointed at `packages/mcp-server/src/http/{auth,routes}.ts`, `trpc/context.ts`, and `mcp/{dispatch,tool}.ts` — the exact call chain the question asks about. This is the fastest possible route: the question hands you the symbols.
- I then batched reads of the whole HTTP + MCP dispatch layer in two parallel Read groups.

## Call chains traced
- **Two listeners**: `bin/http.ts` builds `publicServer` and `internalServer` via `createHttpServer(...surface)` → `server.ts` `createHttpServer` → `routes.ts` `createRouteHandler`. Traced both surface branches inside `createRouteHandler`.
- **authenticateMcp**: followed from its two call sites in `routes.ts` (both `/mcp` and `/transcript` pass the literal `"public"`) and its call site in `trpc/context.ts` `createContextFactory` (passes `"internal"`). Read the function body in `auth.ts`, including `resolveAgent`, `resolveAllowNoAuth`, and the `AuthConfig`/`adminToken` doc comments.
- **adminOnly**: followed `ToolDefinition.adminOnly` (optional) in `tool.ts` → its two enforcement points in `dispatch.ts` (`callTool` throw, and `toolsForRole` list-filter) → the seven-tool registry `tools/index.ts`.

## Verification
- Confirmed the "seven tools" claim by reading `tools/index.ts` (array has exactly 7 entries) and cross-checking with `ls` of the tools dir (7 tool files + index + schemas).
- Confirmed "none set adminOnly" with a scoped `grep -rn adminOnly packages/mcp-server/src/mcp/tools/` — zero hits. This is the load-bearing negative, so I verified it directly rather than inferring.
- Confirmed the surface argument to `authenticateMcp` is a hardcoded literal `"public"` at the `/mcp` site (routes.ts line ~145), which is what makes the admin branch unreachable — I read the exact lines rather than trusting the comment.
- Confirmed the admin branch is the ONLY admin-returning path in `auth.ts` by reading the whole function; `resolveAgent` and `verifyDbToken` only ever return `{ role: "agent" }` or null.

## Iteration / hypothesis revision
- Initial hypothesis after reading auth.ts: "adminOnly is probably enforced in the HTTP auth layer." Reading `dispatch.ts` revised this — enforcement is NOT in the HTTP layer at all; it's in `callTool` in the MCP dispatch layer, downstream of routing. The HTTP layer only sets the `role` on the context (`agent` for public `/mcp`); the tool-level gate compares that role. I corrected the mental model accordingly.
- Secondary refinement: I initially thought of the gate as "enforced," but since no tool sets the flag it is more precisely a *latent/dormant* guard. I made sure the answer states both: the enforcement site AND that it never currently fires. I also noted the second enforcement surface (`toolsForRole` filtering `tools/list`), which is easy to miss if you only look at `callTool`.

## Uncertainty
- Whether `/transcript` should be mentioned as part of the public surface: the question says "which paths it serves," so I included it (it's agent-authed exactly like `/mcp`). Low risk of over-answering; I kept it brief.
- No unresolved uncertainty remained; every claim maps to a concrete symbol I read.
