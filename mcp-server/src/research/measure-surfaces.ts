import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  measureToolsListFootprint,
  TOKEN_ESTIMATOR_LABEL,
  type ToolsListFootprintReport,
} from '../tools-list-footprint.js';
import {
  DOMAIN_DEFINITIONS,
  NATIVE_DOMAINS,
  loadNativeCatalog,
  type CatalogEntry,
  type NativeDomain,
} from './surface-meta.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MCP_SERVER_DIR = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(MCP_SERVER_DIR, '..');
const BUILT_FLAT_ENTRY = path.join(MCP_SERVER_DIR, 'dist', 'index.js');
const META_PROTO_ENTRY = path.join(__dirname, 'surface-meta.ts');
const DOMAIN_PROTO_ENTRY = path.join(__dirname, 'surface-domain.ts');

export const GW006_BUDGET_MIN_TOKENS = 5000;
export const GW006_BUDGET_MAX_TOKENS = 8000;
export const HARNESS_TOOL_CAPS = [40, 100, 128] as const;

export interface NamedTaskSpec {
  id: string;
  label: string;
  description: string;
  tools: readonly string[];
}

export const NAMED_ELEMENTEER_TASKS: readonly NamedTaskSpec[] = [
  {
    id: 'task-1-page-inspection',
    label: 'Read-only page inspection',
    description:
      'List Elementor pages on the active site and inspect the content projection of one target page.',
    tools: ['list_elementor_pages', 'get_page_data'],
  },
  {
    id: 'task-2-governed-widget-edit',
    label: 'Single-widget edit with L2 governance queue',
    description:
      'Inspect a page, validate an Elementor write, submit an L2 page update to the change queue, review it, and apply it.',
    tools: [
      'get_page_data',
      'validate_elementor_write',
      'update_page_data',
      'review_change',
      'apply_change',
    ],
  },
  {
    id: 'task-3-page-template-translation',
    label: 'Multi-step page, template, and translation workflow',
    description:
      'Inspect a source page, save a section as a template, compose a target page from templates, analyze translation coverage, batch-translate strings, and flush cache.',
    tools: [
      'get_page_data',
      'save_page_section_as_template',
      'compose_page_from_templates',
      'analyze_translation_coverage',
      'batch_translate_strings',
      'flush_elementor_cache',
    ],
  },
] as const;

export interface TaskRoundTripMeasurement {
  id: string;
  label: string;
  toolSteps: number;
  domainsTouched: NativeDomain[];
  flat: {
    roundTrips: number;
    extraRoundTrips: number;
    onDemandSchemaTokens: number;
  };
  meta: {
    batchRoundTrips: number;
    batchExtraRoundTrips: number;
    sequentialDomainRoundTrips: number;
    sequentialDomainExtraRoundTrips: number;
    onDemandSchemaTokens: number;
  };
  domain: {
    resourceRoundTrips: number;
    resourceExtraRoundTrips: number;
    dynamicEnableRoundTrips: number;
    dynamicEnableExtraRoundTrips: number;
    onDemandDomainSchemaTokens: number;
    promotedToolCountIfDynamic: number;
  };
}

export interface ToolCapEvaluation {
  cap: number;
  flatFits: boolean;
  metaFits: boolean;
  domainInitialFits: boolean;
  domainAfterLargestDomainFits: boolean;
}

export interface SurfaceComparisonReport {
  tokenEstimator: string;
  budgetTokens: {
    targetRangeMin: number;
    targetRangeMax: number;
  };
  surfaces: {
    flat: ToolsListFootprintReport;
    meta: ToolsListFootprintReport;
    domain: ToolsListFootprintReport;
  };
  reductionVsFlat: {
    metaTokenReductionPct: number;
    domainTokenReductionPct: number;
  };
  domainBreakdown: Array<{
    domain: NativeDomain;
    toolCount: number;
    schemaJsonChars: number;
    estimatedSchemaTokens: number;
  }>;
  tasks: TaskRoundTripMeasurement[];
  toolCaps: ToolCapEvaluation[];
  clientCompatibility: {
    flat: string;
    meta: string;
    domain: string;
  };
}

function resolveTsxBinary(): string {
  const candidates = [
    path.join(MCP_SERVER_DIR, 'node_modules', '.bin', 'tsx'),
    path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate local tsx binary in: ${candidates.join(', ')}`);
}

function estimateTokens(jsonChars: number): number {
  return Math.ceil(jsonChars / 4);
}

function measureTaskRoundTrips(
  catalog: readonly CatalogEntry[],
): TaskRoundTripMeasurement[] {
  const byName = new Map(catalog.map((c) => [c.name, c]));
  const byDomain = new Map<NativeDomain, CatalogEntry[]>();
  for (const domain of NATIVE_DOMAINS) {
    byDomain.set(domain, []);
  }
  for (const entry of catalog) {
    byDomain.get(entry.domain)?.push(entry);
  }

  return NAMED_ELEMENTEER_TASKS.map((task) => {
    const entries: CatalogEntry[] = [];
    for (const toolName of task.tools) {
      const entry = byName.get(toolName);
      if (!entry) {
        throw new Error(
          `Named task "${task.id}" references tool "${toolName}" which is not in the registered catalog`,
        );
      }
      entries.push(entry);
    }

    const domainsTouched = Array.from(new Set(entries.map((e) => e.domain)));
    const stepCount = entries.length;

    // On `meta`: client can fetch exact schemas for the needed tools in 1 batch
    // discover_tools(names=[...], include_schema=true) call, or 1 call per domain if exploring sequentially.
    const metaSchemaChars = JSON.stringify(
      entries.map((e) => ({
        name: e.name,
        domain: e.domain,
        description: e.description,
        inputSchema: e.inputSchema,
        annotations: e.annotations ?? null,
      })),
    ).length;

    // On `domain`: reading `elementeer://schemas/domain/{domain}` once per touched domain
    // returns all tool schemas in those domains.
    const domainEntries = domainsTouched.flatMap((d) => byDomain.get(d) ?? []);
    const domainSchemaChars = JSON.stringify(
      domainEntries.map((e) => ({
        name: e.name,
        description: e.description,
        inputSchema: e.inputSchema,
        annotations: e.annotations ?? null,
      })),
    ).length;

    return {
      id: task.id,
      label: task.label,
      toolSteps: stepCount,
      domainsTouched,
      flat: {
        roundTrips: stepCount,
        extraRoundTrips: 0,
        onDemandSchemaTokens: 0,
      },
      meta: {
        batchRoundTrips: stepCount + 1,
        batchExtraRoundTrips: 1,
        sequentialDomainRoundTrips: stepCount + domainsTouched.length,
        sequentialDomainExtraRoundTrips: domainsTouched.length,
        onDemandSchemaTokens: estimateTokens(metaSchemaChars),
      },
      domain: {
        resourceRoundTrips: stepCount + domainsTouched.length,
        resourceExtraRoundTrips: domainsTouched.length,
        dynamicEnableRoundTrips: stepCount + domainsTouched.length * 2,
        dynamicEnableExtraRoundTrips: domainsTouched.length * 2,
        onDemandDomainSchemaTokens: estimateTokens(domainSchemaChars),
        promotedToolCountIfDynamic: domainEntries.length,
      },
    };
  });
}

export async function runSurfaceMeasurement(): Promise<SurfaceComparisonReport> {
  const tsxBin = resolveTsxBinary();

  const [flat, meta, domain, catalog] = await Promise.all([
    measureToolsListFootprint({
      serverEntry: BUILT_FLAT_ENTRY,
      cwd: MCP_SERVER_DIR,
      toolSurface: 'flat',
    }),
    measureToolsListFootprint({
      command: tsxBin,
      serverEntry: META_PROTO_ENTRY,
      cwd: MCP_SERVER_DIR,
      toolSurface: 'meta',
    }),
    measureToolsListFootprint({
      command: tsxBin,
      serverEntry: DOMAIN_PROTO_ENTRY,
      cwd: MCP_SERVER_DIR,
      toolSurface: 'domain',
    }),
    loadNativeCatalog(),
  ]);

  if (flat.toolCount !== catalog.length) {
    throw new Error(
      `Catalog mismatch: flat stdio server reported ${flat.toolCount} tools, in-memory catalog reported ${catalog.length}`,
    );
  }

  const domainBreakdown = DOMAIN_DEFINITIONS.map((def) => {
    const entries = catalog.filter((c) => c.domain === def.id);
    const schemaJsonChars = JSON.stringify(entries).length;
    return {
      domain: def.id,
      toolCount: entries.length,
      schemaJsonChars,
      estimatedSchemaTokens: estimateTokens(schemaJsonChars),
    };
  });

  const largestDomainToolCount = Math.max(...domainBreakdown.map((d) => d.toolCount));
  const tasks = measureTaskRoundTrips(catalog);

  const toolCaps: ToolCapEvaluation[] = HARNESS_TOOL_CAPS.map((cap) => ({
    cap,
    flatFits: flat.toolCount <= cap,
    metaFits: meta.toolCount <= cap,
    domainInitialFits: domain.toolCount <= cap,
    domainAfterLargestDomainFits: domain.toolCount + largestDomainToolCount <= cap,
  }));

  const metaTokenReductionPct = Number(
    (((flat.estimatedTokens - meta.estimatedTokens) / flat.estimatedTokens) * 100).toFixed(2),
  );
  const domainTokenReductionPct = Number(
    (((flat.estimatedTokens - domain.estimatedTokens) / flat.estimatedTokens) * 100).toFixed(2),
  );

  return {
    tokenEstimator: TOKEN_ESTIMATOR_LABEL,
    budgetTokens: {
      targetRangeMin: GW006_BUDGET_MIN_TOKENS,
      targetRangeMax: GW006_BUDGET_MAX_TOKENS,
    },
    surfaces: { flat, meta, domain },
    reductionVsFlat: {
      metaTokenReductionPct,
      domainTokenReductionPct,
    },
    domainBreakdown,
    tasks,
    toolCaps,
    clientCompatibility: {
      flat: 'Direct by-name tool calls work unchanged; breaks strict tool-cap harnesses (40/100/128) and consumes ~54k tokens upfront.',
      meta: 'Universal MCP tool-only support (no resources/read or tools/list_changed required). Legacy by-name callers receive a named redirect pointing to invoke_tool or --tool-surface=flat.',
      domain: 'Requires MCP resources/read for on-demand schemas (or notifications/tools/list_changed for dynamic promotion); legacy by-name callers receive a named redirect pointing to domain_* or --tool-surface=flat.',
    },
  };
}

function assertInvariants(report: SurfaceComparisonReport): void {
  const { flat, meta, domain } = report.surfaces;

  if (flat.toolCount !== 285) {
    throw new Error(`Expected flat baseline toolCount=285, got ${flat.toolCount}`);
  }
  if (flat.estimatedTokens <= GW006_BUDGET_MAX_TOKENS) {
    throw new Error(
      `Expected flat baseline to exceed ${GW006_BUDGET_MAX_TOKENS} tokens, got ${flat.estimatedTokens}`,
    );
  }
  if (meta.estimatedTokens > GW006_BUDGET_MAX_TOKENS) {
    throw new Error(
      `Option A (meta) exceeded GW-006 budget (${meta.estimatedTokens} > ${GW006_BUDGET_MAX_TOKENS})`,
    );
  }
  if (domain.estimatedTokens > GW006_BUDGET_MAX_TOKENS) {
    throw new Error(
      `Option B (domain) exceeded GW-006 budget (${domain.estimatedTokens} > ${GW006_BUDGET_MAX_TOKENS})`,
    );
  }
  if (meta.toolCount > HARNESS_TOOL_CAPS[0]) {
    throw new Error(
      `Option A (meta) exceeded strictest 40-tool harness cap (${meta.toolCount} > 40)`,
    );
  }
  if (domain.toolCount > HARNESS_TOOL_CAPS[0]) {
    throw new Error(
      `Option B (domain) exceeded strictest 40-tool harness cap (${domain.toolCount} > 40)`,
    );
  }
}

function formatHumanReport(report: SurfaceComparisonReport): string {
  const { flat, meta, domain } = report.surfaces;
  const lines: string[] = [
    '=== GW-004 Progressive Disclosure Surface Comparison ===',
    `Token estimator: ${report.tokenEstimator}`,
    `GW-006 target budget: ${report.budgetTokens.targetRangeMin}–${report.budgetTokens.targetRangeMax} tokens`,
    '',
    '1. Initial tools/list footprint (measured over stdio via GW-000):',
    `  flat   : tools=${flat.toolCount}, jsonChars=${flat.jsonChars}, estimatedTokens=${flat.estimatedTokens}, medianToolChars=${flat.medianToolChars}, annotated=${flat.annotatedToolCount}`,
    `  meta   : tools=${meta.toolCount}, jsonChars=${meta.jsonChars}, estimatedTokens=${meta.estimatedTokens} (-${report.reductionVsFlat.metaTokenReductionPct}%), medianToolChars=${meta.medianToolChars}, annotated=${meta.annotatedToolCount}`,
    `  domain : tools=${domain.toolCount}, jsonChars=${domain.jsonChars}, estimatedTokens=${domain.estimatedTokens} (-${report.reductionVsFlat.domainTokenReductionPct}%), medianToolChars=${domain.medianToolChars}, annotated=${domain.annotatedToolCount}`,
    '',
    '2. Domain breakdown (285 native tools):',
    ...report.domainBreakdown.map(
      (d) =>
        `  ${d.domain.padEnd(18)} : tools=${String(d.toolCount).padStart(3)}, schemaChars=${String(d.schemaJsonChars).padStart(6)}, estSchemaTokens=${d.estimatedSchemaTokens}`,
    ),
    '',
    '3. Extra round trips for 3 named concrete Elementeer tasks:',
    ...report.tasks.flatMap((t) => [
      `  ${t.id} (${t.label}) — ${t.toolSteps} steps across [${t.domainsTouched.join(', ')}]:`,
      `    flat   : ${t.flat.roundTrips} calls (+0 extra), on-demand schema=${t.flat.onDemandSchemaTokens} tok`,
      `    meta   : ${t.meta.batchRoundTrips} calls (+${t.meta.batchExtraRoundTrips} batch) or ${t.meta.sequentialDomainRoundTrips} (+${t.meta.sequentialDomainExtraRoundTrips} per-domain), on-demand schema=${t.meta.onDemandSchemaTokens} tok`,
      `    domain : ${t.domain.resourceRoundTrips} calls (+${t.domain.resourceExtraRoundTrips} via resources/read, on-demand domain schemas=${t.domain.onDemandDomainSchemaTokens} tok) or ${t.domain.dynamicEnableRoundTrips} (+${t.domain.dynamicEnableExtraRoundTrips} via dynamic enable, promotes ${t.domain.promotedToolCountIfDynamic} tools)`,
    ]),
    '',
    '4. Harness tool-cap compatibility:',
    ...report.toolCaps.map(
      (c) =>
        `  cap=${String(c.cap).padStart(3)} : flat=${c.flatFits ? 'PASS' : 'FAIL'}, meta=${c.metaFits ? 'PASS' : 'FAIL'}, domain(initial)=${c.domainInitialFits ? 'PASS' : 'FAIL'}, domain(+largest domain)=${c.domainAfterLargestDomainFits ? 'PASS' : 'FAIL'}`,
    ),
    '',
    'PASS: All GW-004 measurement invariants satisfied.',
  ];
  return lines.join('\n');
}

async function main(): Promise<void> {
  const jsonMode = process.argv.includes('--json');
  const report = await runSurfaceMeasurement();
  assertInvariants(report);

  const output = jsonMode
    ? JSON.stringify(report, null, 2)
    : formatHumanReport(report);
  process.stdout.write(`${output}\n`);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return fs.realpathSync(entry) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(entry) === __filename;
  }
}

if (isDirectExecution()) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`measure-surfaces failed: ${message}\n`);
    process.exit(1);
  });
}
