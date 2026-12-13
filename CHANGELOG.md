# Changelog

All notable changes to Elementeer MCP will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.5.7] - 2026-12-13

Patch release of the MCP server (decision D9). It hardens the client contract with the plugin; the tool count is 285.

### Added
- **Publication status in `get_page_data`**: `get_page_data` now projects `publicationStatus` from the plugin response.
- **Content hash transition guard**: when the plugin still reports the legacy 32-character MD5 `content_hash`, the MCP accepts it and emits the warning `CONTENT_HASH_CONTRACT_MISMATCH` instead of failing.

### Changed
- **Addon contract**: the client normalizes the plugin's `/addons` response into one shape, and `@ts-nocheck` is removed from the addon tools, so `list_active_addons`, `detect_uae` and `widget_census` no longer fail with `addons.map is not a function`.
- **Translation coverage**: `analyze_translation_coverage` reports cells the plugin cannot decide as `unknown` and no longer counts them as missing.
- **One `content_hash`**: the plugin's hash is the single hash used by the MCP gate, so `patch_composed_page` works against a current plugin.

### Fixed
- **Structured errors**: a plugin answer that is an HTML page (for example the WordPress fatal-error page) becomes a structured error; a JSON error whose `message` contains HTML is reported the same way. The 12 wizard catch blocks now return `isError`.
- **`session_restore`**: it no longer reports a rollback when there were 0 snapshots to restore.

### Removed
- **`analyze_uae_usage`**: the tool is removed (registered tools: 285). `mcp-server/dist` is rebuilt and no longer contains it.

### Distribution
- `mcp-server/dist` is committed and executed by Capacium and git installs without a build; it was rebuilt from the integrated sources for this release.

### Known limitations
- `detect_uae`, `detect_happy_addons` and `detect_crocoblock` compare the adapter slugs (`ultimate-elementor`, `happy-elementor-addons`, `crocoblock-suite`) with the registry slug the plugin sends; they can report "Not detected" for a registered addon (register B12, not measured live).
- `analyze_translation_coverage` cannot report `outdated` for WPML: the plugin's filter response does not carry it.
- `update_page_data` rejects a 32-character operator override as `CONTENT_HASH_STALE_FORMAT`, also against an old plugin.
- `cap validate capability.yaml` stays INVALID for the separate `owner`/`name` identity fields (decision D2).

## [2.5.6] - 2026-12-01

### Fixed
- **Capacium Activation Probes**: Route the MCP command through the compiled CLI entrypoint. With no arguments it starts the stdio server; `--version` and `--help` now satisfy Capacium's activation probes without changing the client-facing MCP behavior.

## [2.5.5] - 2026-11-30

### Fixed
- **Capacium Production Install**: Ship the compiled JavaScript runtime in the release tag because Capacium installs source listings with production-only npm dependencies. This avoids requiring TypeScript build tooling at installation time.

## [2.5.4] - 2026-11-30

### Fixed
- **Capacium Source Install**: Build the MCP runtime during Capacium's source-based installation so `dist/index.js` and `dist/cli.js` exist before activation.
- **Publish Signal**: Treat the Exchange's immediate asynchronous quality score as reporting rather than a post-publication failure gate; maturity enforcement belongs in a delayed check.

## [2.5.3] - 2026-11-30

### Changed
- **Primary Distribution**: Restored Capacium Exchange as the preferred installation path (`cap install elementeer-mcp`) with a version-coupled capability manifest and trusted GitHub OIDC publishing. The immutable GitHub release tarball remains the direct fallback.
- **Installation Truth**: Removed the unpublished npm package from the quick start and badges instead of presenting npmjs.org as an available registry.

## [2.5.2] - 2026-11-29

### Changed
- **Distribution**: Removed Capacium-specific manifests and installation instructions. Elementeer MCP continues to ship through the canonical Forgejo release and its GitHub mirror as `elementeer-mcp-v2.5.2.tgz`.
- **Recovery Guidance**: Replaced the Capacium-specific refresh command with client-agnostic MCP restart and reinstall guidance.

## [2.5.1] - 2026-11-29

### Fixed
- **Standalone Free Direct Write Execution**: Added `supportsChangeQueue()` on `ElementeerClient` (respecting `activationMode: 'standalone-free'` and discovered REST routes) and `shouldQueueGovernanceChange()` in `governance-helper.ts`, so Free write tools (including `update_page_data`, `update_site_settings`, `set_global_colors`, `set_global_typography`, `set_site_logo`, `update_seo_meta`, `update_template_data`, `save_page_section_as_template`, `save_full_page_as_template`, `compose_page_from_templates`, `flush_elementor_cache`, `clean_database`, `create_form_light`, and Free runtime wizard presets) execute directly on standalone Free sites when the Pro Change Queue (`/changes/queue`) is absent while preserving Pro Change Queue governance and L3 consent checks.
- **Preflight Route Mapping**: Added `publish_page` (`PUT /pages/{id}/status`) to `OPERATION_ROUTE_MAP` in `ElementeerClient.preflightRoute()`.

## [2.5.0] - 2026-11-29

### Added
- **Native Delivery & Editability Gate (Free)**: Added `evaluate_page_editability`, `publish_page`, and `set_homepage` with fail-closed hash-bound editability checks, fallback budget enforcement, and native Elementor tree validation (`153` Free tools, `285` Free+Advanced tools, `286` total tools).
- **Library-First Idempotent Composition & Granular Patching (Free)**: Added `compose_library_page` and `patch_composed_page` with deterministic `componentKey` / `structureHash` deduplication, `CompositionManifest` output, and targeted element patching.
- **Widget Control Validator & Responsive Control Roundtrip (Free)**: Added `validate_widget_controls` (covering `nav-menu` and `tp_*` widget schemas) and `convert_responsive_controls` for desktop, tablet, and mobile settings with `__globals__` binding preservation.

### Changed
- **Dynamic Runtime Version Reporting**: Updated CLI (`elementeer-mcp --version`) and MCP server initialization metadata to read the package version dynamically from `package.json`.
- **Standalone Package Distribution**: Moved the type-only `@elementeer/shared` workspace reference to `devDependencies` and updated release packaging to build a standard `npm pack` tarball (`elementeer-mcp-v2.5.0.tgz`) installable outside the monorepo.
- **Release Gate Script**: Updated `scripts/release-check.sh` to support branch-ref checks (`refs/heads/*`) without requiring tag checks while preserving tag-ref (`refs/tags/v*`) and `workflow_dispatch` validation.

## [2.4.3] - 2026-11-18

No change to the MCP server.

- The release object, its title and its body are written by the ops-engine on the canonical Forgejo and on the GitHub mirror; no workflow of the repository creates or edits it any more.
- The release gate compares the declared version source against the real tag, and the dead mirror-preparation step is removed from the release workflow.
- Planning artifacts and blueprint documents are removed from the published tree.

## [2.3.0] - 2026-08-11

ELM-CMS-P0 integrity repairs. Wave `CP-OPT-2026-08-05-W1`, iteration I00, candidate `7c2fac1`.
Independently reviewed and reproduced by the Elementeer review authority (EVIDENCE_REVIEW: PASS).

### Fixed
- **IMP-001 queue-type drift**: `elementor_data` is normalised from string to array before the change queue persists it and before the executor applies it. Affects `update_template_data` and `update_page_data`.
- **IMP-002 change-queue tests reactivated**: `describe.skip` removed; suite runs green at 24/24 with an added string/array roundtrip test.

### Notes
- Contract parity against `elementeer-specs` measured read-only: 9 PARITY_OK / 3 PARTIAL / 7 GAP. The 7 gaps (notably `CapabilityBinding` and `ChangeSet`) are P1 candidates and not addressed here.

## [Unreleased]

### Changed
- **Rebrand complete**: All Elementify references replaced with Elementeer across code, docs, and config (readme.txt, plugin composer.json, mirror manifest, quickstart, tier docs)
- **License clarified**: MCP Server = Apache-2.0, WordPress Plugin = GPL-2.0-or-later
- **TIERS.md added**: Complete Free vs Advanced vs Studio comparison table with pricing logic
- **Plugin rebrand**: Main plugin file renamed to `elementeer.php`, namespace `Elementeer\MCP\`
- **Mirror system verified**: Free mirror gate passes with all Elementeer branding

## [2.0.1] - 2026-04-22

### Added
- **Five Advanced Feature Domains**: Media AI, Addon Ecosystem Expansion, Performance Analysis Enhancement, Accessibility Enhancement, Snapshot & Versioning
- **Release Validation Suite**: Comprehensive validation across 8 testing phases with automated scripts
- **Plugin ZIP Structure & Naming Validation**: Ensured consistent versioning and correct file naming
- **Documentation Updates**: Updated changelog, roadmap, and testing workflow documentation
- **ReleaseChain Integration**: Automated release validation workflow with Ralph Loop execution

### Changed
- **Version Consistency**: Updated ELEMENTEER_VERSION constant to 2.0.1
- **Plugin Header**: Version updated to 2.0.1 in plugin main file
- **Build Scripts**: Enhanced create-plugin-zip.sh for proper folder structure
- **Release Naming Convention**: All release ZIP files now follow "elementeer.X.Y.Z.zip" format (non-negotiable)

### Fixed
- **Authentication**: Wildcard capability support and Elementor permission error elimination
- **API Key Validation**: Improved authentication for all endpoints

## [2.0.0] - 2026-04-20

### Added
- **AddonRegistry compatibility fix**: Made AddonRegistry class non-abstract to prevent 500 errors
- **API key structure validation**: Updated API key structure to match exact expected fields
- **Queue V2 improvements**: Fixed duplicate function names and parameter handling

### Changed
- **Plugin version bump**: Updated plugin version to 2.0.0 for consistency
- **Build script enhancements**: Improved build process with fixed TypeScript compilation

## [1.0.0] - 2026-04-18

### Added
- **PRD v4: Elementor Addon Ecosystem Integration**
  - Complete adapter framework for Elementor addons
  - Tier 1-3 plugin adapters (11 total):
    - Essential Addons for Elementor
    - Crocoblock (JetEngine, JetElements)
    - Ultimate Addons for Elementor
    - PowerPack Addons for Elementor  
    - Happy Addons for Elementor
    - ElementsKit Addons for Elementor
    - Premium Addons for Elementor
    - The Plus Addons for Elementor
    - Dynamic Content for Elementor
    - ShopEngine (WooCommerce builder)
    - Unlimited Elements for Elementor
  - Addon detection and analysis tools (45+ new MCP tools)
  - Ecosystem analysis: `analyze_addon_overlap`, `widget_census`, `addon_ecosystem_wizard`
  - Integrated addon data into Site Assessment

### Changed
- **CI Pipeline Stabilization**
  - Fixed Mockery/Patchwork test conflicts
  - Removed `continue-on-error: true` from GitHub Actions
  - Improved test isolation and reliability
  - Added comprehensive E2E test suite
- **Version consistency**: All components now at 1.0.0
- **Improved error handling** in REST API endpoints
- **Enhanced documentation** for addon integration

### Fixed
- Tool registration inconsistencies in `product-tiers.ts`
- PHPUnit test bootstrap conflicts
- TypeScript compilation warnings
- CLI version reporting (now shows 1.0.0)

### Technical Details
- **PHP**: Added `AddonAdapterInterface`, `BaseAddonAdapter`, `AddonRegistry`
- **REST API**: New endpoints `/elementeer/v1/addons`, `/addons/{slug}/widgets`, `/addons/{slug}/usage`
- **TypeScript**: 45+ new tool implementations for addon ecosystem
- **Tests**: 100% test coverage for new features, 657+ passing tests

## [0.5.1] - 2026-04-15

### Added
- Initial PRD v4 foundation
- Basic addon detection framework
- Improved TypeScript tool organization

### Fixed
- Minor bug fixes and improvements

## [0.5.0] - 2026-04-15

### Added
- Phase 5: Production Foundation
- Governance layer with L1-L3 operation modes
- Change queue system for human review
- Premium library integration (Advanced tier)
- Theme Builder template creation
- Advanced creator mode workflows
- Brand adaptation planning
- WooCommerce integration tools
- Amelia booking plugin support
- Charity/donation plugin support
- LMS (LearnDash/Tutor) integration
- Multilingual translation tools
- Accessibility (Ally) integration
- Performance optimization tools
- Security scanning and diagnostics

### Changed
- Complete refactor of MCP server architecture
- Improved error handling and logging
- Enhanced documentation

---

[1.0.0]: https://github.com/elementeer/elementeer-mcp/releases/tag/v1.0.0
[0.5.1]: https://github.com/elementeer/elementeer-mcp/releases/tag/v0.5.1
[0.5.0]: https://github.com/elementeer/elementeer-mcp/releases/tag/v0.5.0
