# ADR: Progressive Disclosure Surface for Elementeer Native MCP Tools (GW-004)

- **Status**: Proposed (confirms owner decision D2 with measured evidence)
- **Date**: 2026-12-14
- **PRD / Issue**: `ELEMENTEER-MCP-META-TOOL-GATEWAY` (`elementeer/elementeer-planning#27`, task GW-004)
- **Base SHA**: `845c1d8ec7bddabac1bcbb7ad3264296e1ec17e7`
- **Prototypes & Harness**:
  - Option A (`meta`): `mcp-server/src/research/surface-meta.ts`
  - Option B (`domain`): `mcp-server/src/research/surface-domain.ts`
  - Measurement harness: `mcp-server/src/research/measure-surfaces.ts` (backed by GW-000 `mcp-server/src/tools-list-footprint.ts`)

---

## 1. Context

On the 2.5.7 MCP baseline (`845c1d8ec7bddabac1bcbb7ad3264296e1ec17e7`), `elementeer-mcp` registers **285 native tools** on a single flat `tools/list` payload:

- **215,217 JSON characters**
- **53,805 estimated tokens** (`Math.ceil(jsonChars / 4)`, GW-000 estimator)
- **590 median characters per tool** (largest: `create_form_advanced` at 3,844 chars)
- **0 of 285 tools annotated**

This upfront schema payload consumes ~54k tokens before the user's first prompt and exceeds tool-count caps in common MCP harnesses (40, 100, and 128 tools). GW-004 evaluates two progressive-disclosure shapes for the 285 native tools against the GW-000 stdio measurement harness:

- **Option A (`meta`)**: Compact native routers (`discover_tools`, `invoke_tool`) backed by the full 285-tool catalog.
- **Option B (`domain`)**: Lazy domain toolsets (12 `domain_*` dispatchers + `enable_domain_toolset`) paired with MCP resources (`elementeer://schemas/domains`, `elementeer://schemas/domain/{domain}`, `elementeer://schemas/tool/{toolName}`) for on-demand schemas.

Owner decision **D2 (2026-12-14)** preset `meta` as the default surface for the first addendum release (MCP `2.6.0`), with the rule that GW-004 still measures both shapes and may only depart from D2 if measured numbers show `meta` fails the GW-006 budget (5,000–8,000 tokens).

---

## 2. Measured Comparison (GW-000 Stdio Harness)

All three surfaces were measured over real MCP stdio JSON-RPC (`tools/list`) using `mcp-server/src/research/measure-surfaces.ts` (invoking GW-000's `measureToolsListFootprint`). Token counts use GW-000's stated estimator: `Math.ceil(jsonChars / 4)`.

### 2.1 Initial `tools/list` Footprint

| Surface | Tools in `tools/list` | JSON Characters | Estimated Tokens (`chars/4`) | Reduction vs `flat` | Median Chars/Tool | Annotated Tools | Within GW-006 Budget (5k–8k)? |
|---|---:|---:|---:|---:|---:|---:|---|
| `flat` (2.5.7 baseline) | 285 | 215,217 | 53,805 | — | 590 | 0 | **FAIL** |
| **Option A (`meta`)** | **2** | **2,413** | **604** | **-98.88%** | 1,200 | 2 | **PASS** |
| Option B (`domain`) | 13 | 18,076 | 4,519 | -91.60% | 1,263 | 13 | PASS (tight margin) |

*Note on GW-005 addon gateway*: Adding the two constant-size external addon gateway tools (`discover_addon_tools`, `invoke_addon_tool`) adds ~2 tools (~600–800 estimated tokens), placing the full default `meta` surface at **4 tools (~1,200–1,400 estimated tokens)** — well under the 5,000-token floor of the GW-006 target range. By contrast, Option B (`domain`) starts at 4,519 tokens before adding the addon gateway (~5,100–5,300 tokens combined), immediately exceeding 5,000 tokens before any domain is promoted.

### 2.2 Domain Distribution of the 285 Native Tools

| Domain | Native Tools | Full Schema JSON Chars | Est. Schema Tokens |
|---|---:|---:|---:|
| `content` | 89 | 65,560 | 16,390 |
| `addons` | 36 | 13,224 | 3,306 |
| `templates` | 33 | 26,308 | 6,577 |
| `wizards-planning` | 27 | 26,907 | 6,727 |
| `verticals` | 26 | 11,981 | 2,996 |
| `sites` | 18 | 12,091 | 3,023 |
| `governance` | 15 | 12,012 | 3,003 |
| `seo-performance` | 14 | 7,991 | 1,998 |
| `design` | 9 | 9,796 | 2,449 |
| `forms-popups` | 9 | 11,500 | 2,875 |
| `pages` | 6 | 9,529 | 2,383 |
| `translation` | 3 | 2,816 | 704 |
| **Total** | **285** | **209,715** | **52,431** |

### 2.3 Extra Round Trips and On-Demand Schema Cost (3 Named Concrete Tasks)

Every tool name below was verified against the live 285-tool catalog by `measure-surfaces.ts`.

1. **Task 1 — Read-only page inspection (`task-1-page-inspection`)**
   - Operations (2 steps, 1 domain `[pages]`): `list_elementor_pages` → `get_page_data`.
2. **Task 2 — Single-widget edit with L2 governance queue (`task-2-governed-widget-edit`)**
   - Operations (5 steps, 2 domains `[pages, governance]`): `get_page_data` → `validate_elementor_write` → `update_page_data` → `review_change` → `apply_change`.
3. **Task 3 — Multi-step page, template, and translation workflow (`task-3-page-template-translation`)**
   - Operations (6 steps, 4 domains `[pages, templates, translation, seo-performance]`): `get_page_data` → `save_page_section_as_template` → `compose_page_from_templates` → `analyze_translation_coverage` → `batch_translate_strings` → `flush_elementor_cache`.

| Task | `flat` Calls (+Extra) | `meta` Calls (+Extra: batch / per-domain) | `domain` Calls (+Extra: resources / dynamic enable) | Total Est. Tokens (`flat` / `meta` / `domain` via resources) |
|---|---|---|---|---|
| **Task 1**: Page inspection (2 steps, 1 domain) | 2 (+0) | 3 (+1) / 3 (+1) | 3 (+1) / 4 (+2, +6 tools) | 53,805 / **1,195** / 6,905 |
| **Task 2**: Governed widget edit (5 steps, 2 domains) | 5 (+0) | 6 (+1) / 7 (+2) | 7 (+2) / 9 (+4, +21 tools) | 53,805 / **2,051** / 9,896 |
| **Task 3**: Page + template + translation (6 steps, 4 domains) | 6 (+0) | 7 (+1) / 10 (+4) | 10 (+4) / 14 (+8, +56 tools) | 53,805 / **2,333** / 16,135 |

Key observations:
- `meta` fetches **only the exact tool schemas needed** (591 / 1,447 / 1,729 tokens) in a single batched `discover_tools(names=[...], include_schema=true)` call (+1 round trip) or one discovery per domain (+1 to +4 round trips).
- `domain` with `resources/read` fetches whole domain schema bundles (2,386 / 5,377 / 11,616 tokens) and requires 1 `resources/read` round trip per touched domain.
- `domain` with dynamic `enable_domain_toolset` doubles the overhead (+2 per domain: `enable_domain_toolset` + `tools/list` refresh) and inflates the active tool list by 6 to 56 tools on these tasks alone.

### 2.4 Harness Tool-Cap Behaviour

| Harness Tool Cap | `flat` (285) | `meta` (2 native / 4 w/ gateway) | `domain` Initial (13) | `domain` + Largest Domain (`content`, +89 = 102) |
|---|---|---|---|---|
| **40 tools** (e.g., Cursor) | FAIL | **PASS** | PASS | **FAIL** |
| **100 tools** (e.g., Windsurf) | FAIL | **PASS** | PASS | **FAIL** |
| **128 tools** (e.g., OpenAI / Copilot) | FAIL | **PASS** | PASS | PASS (fails once 2+ large domains are enabled) |

`meta` stays strictly constant at **2 native tools** (4 total with GW-005's addon gateway) regardless of catalog growth or how many domains a workflow touches.

### 2.5 Protocol & Client Compatibility

| Dimension | `flat` | Option A (`meta`) | Option B (`domain`) |
|---|---|---|---|
| Required MCP features | `tools/list`, `tools/call` | `tools/list`, `tools/call` (100% universal) | `tools/list`, `tools/call`, plus `resources/read` and/or `notifications/tools/list_changed` |
| Works in tool-only MCP hosts | Only if tool cap > 285 | **Yes, universally** | Degraded (no schema fetch without `resources/read`; no lazy promotion without `list_changed`) |
| Legacy clients calling tools by flat name | Works directly | Named redirect + `--tool-surface=flat` opt-out | Named redirect + `--tool-surface=flat` opt-out |

---

## 3. Decision

### 3.1 Chosen Shape: Option A (`meta`) — Confirmed

We **confirm owner decision D2** and select **Option A (`meta`)** — compact native routers (`discover_tools`, `invoke_tool`) — as the progressive-disclosure shape and **default surface** (`--tool-surface=meta`) for `elementeer-mcp` 2.6.0.

Rationale backed by measurements:
1. **98.88% reduction in initial `tools/list` tokens** (53,805 → 604 tokens for the native surface; ~1,200–1,400 tokens with GW-005's two addon gateway tools).
2. **Lowest total task token footprint** across all three representative workflows (1,195–2,333 tokens vs 6,905–16,135 for `domain` and 53,805 for `flat`), because `discover_tools` returns only the requested tool schemas rather than whole domain bundles.
3. **Constant tool count under all harness caps** (40 / 100 / 128), even as native tools or third-party WordPress addons grow.
4. **Universal MCP client compatibility** — requires only `tools/list` and `tools/call`, with zero dependency on `resources/read` or `notifications/tools/list_changed`.
5. **Equal or fewer extra round trips** than `domain` (+1 batched discovery vs +1 to +4 resource reads or +2 to +8 dynamic enables).

### 3.2 Target Initial `tools/list` Token Budget for GW-006

Using GW-000's `Math.ceil(jsonChars / 4)` estimator:

- **Default `meta` surface ceiling (native routers + GW-005 addon gateway, no promoted addons)**: **5,000 tokens** (expected actual: ~1,200–1,400 tokens; >3.5× headroom for richer router descriptions and annotations).
- **Hard upper bound with opt-in `--promote-addons=<slug>`**: **8,000 tokens** (matches the upper end of the PRD's 5k–8k target range).
- GW-006 tests will assert `report.estimatedTokens <= 5000` for `--tool-surface=meta` via GW-000's `measureToolsListFootprint`.

### 3.3 Migration Path for Clients That Call Tools by Name

To ensure no silent breakage for existing scripts, prompts, or clients that invoke native tools directly by their flat names:

1. **Named Redirect on Unknown / Flat Tool Call (GW-006)**:
   - When `--tool-surface=meta` is active and a client calls a known native tool directly (for example `get_page_data`), the server intercepts the call instead of returning a generic "tool not found" error and returns a structured, named redirect error (`TOOL_MOVED_TO_META_SURFACE`) containing:
     - the requested tool name (`get_page_data`),
     - the exact replacement call (`invoke_tool({ "tool": "get_page_data", "arguments": ... })`),
     - the discovery command (`discover_tools({ "names": ["get_page_data"], "include_schema": true })`), and
     - the opt-out flag (`--tool-surface=flat` / `ELEMENTEER_TOOL_SURFACE=flat`).
2. **Selectable Flat Surface (`--tool-surface=flat`)**:
   - `--tool-surface=flat` (or `ELEMENTEER_TOOL_SURFACE=flat`) remains selectable in GW-006 and produces a `tools/list` output byte-identical to GW-000's 285-tool baseline (plus additive GW-003 annotations).
3. **Opt-In Addon Promotion (`--promote-addons=<slug>`)**:
   - Operators who want specific third-party WordPress addon tools exposed at top level alongside the `meta` routers may pass `--promote-addons=<slug>` (comma-separated). Only the named addon's validated descriptors are promoted; all other native and addon tools remain behind the compact routers.

---

## 4. Owner Decisions Status

### 4.1 Decisions Already Closed by the Owner (2026-12-14, per `prd.md`)

- **D2 (OD1)**: `meta` (`discover_tools` / `invoke_tool`) is the default surface of the first addendum release; no flat-first interim release. `--tool-surface=flat` stays selectable. *(Confirmed by this ADR's measurements.)*
- **D3 (OD2)**: L1 runs directly, L2 always goes through the change queue (`review_change` + `apply_change`), L3 is refused unless an explicit owner flag is set (flag name and storage decided in GW-005).
- **D4 (OD3)**: Dedicated key scope for the addon gateway (e.g., `addon-gateway:invoke`); `addon-analysis:write` is not reused.
- **D5 (OD4)**: Release versions after 2.5.7: plugin `2.7.0`, MCP `2.6.0`.
- **D6 (OD5)**: GW-007 interop tests use the published release asset `themecanal-updater-0.10.0.zip` (170,341 bytes, sha256 `40ef2ea5f6d673d02783590216b281d3dd48f8121d64ce669fb13065369d324a`).

### 4.2 Closed List of Remaining Owner Decisions

Only **two** minor policy items remain for owner sign-off when accepting this ADR (neither blocks GW-006 implementation if defaults below are accepted):

1. **Concrete GW-006 CI token ceiling**: Accept **5,000 tokens** as the CI ceiling for default `--tool-surface=meta` (4 tools) and **8,000 tokens** as the hard upper bound when `--promote-addons` is used — *or* enforce a single 8,000-token ceiling. *(Recommended: 5,000 default / 8,000 with promoted addons.)*
2. **Lifecycle policy for `--tool-surface=flat`**: Decide whether `--tool-surface=flat` is a **permanent compatibility flag** or **deprecated after MCP 2.6.0** for removal in a future major version. *(Recommended: permanent compatibility flag with no removal date until external client telemetry exists.)*

No other owner decisions remain open.
