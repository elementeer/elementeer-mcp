import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElementeerClient } from '../client.js';
import {
  assertValidToolAnnotations,
  requireToolAnnotations,
} from '../tool-annotations.js';
import { registerLibraryTools } from './library.js';
import { registerTemplateManagementTools } from './template-management.js';
import { registerWorkflowStagingTools } from './workflow-staging.js';
import { registerIntelligenceCompositionTools } from './intelligence-composition.js';
import { registerPermissionsManagementTools } from './permissions-management.js';
import { registerContentTools } from './content.js';
import { registerAddonTools } from './addons.js';
import { registerAddonGatewayTools } from './addon-gateway.js';
import { registerEssentialAddonsFreeTools, registerEssentialAddonsAdvancedTools } from './essential-addons.js';
import { registerUltimateAddonsFreeTools, registerUltimateAddonsAdvancedTools } from './ultimate-addons.js';
import { registerCrocoblockFreeTools, registerCrocoblockAdvancedTools } from './crocoblock.js';
import { registerPowerPackFreeTools, registerPowerPackAdvancedTools } from './powerpack.js';
import { registerHappyAddonsFreeTools, registerHappyAddonsAdvancedTools } from './happy-addons.js';
import { registerElementsKitFreeTools, registerElementsKitAdvancedTools } from './elementskit.js';
import { registerPremiumAddonsFreeTools, registerPremiumAddonsAdvancedTools } from './premium-addons.js';
import { registerThePlusAddonsFreeTools, registerThePlusAddonsAdvancedTools } from './the-plus-addons.js';
import { registerAddonEcosystemTools } from './addon-ecosystem.js';
import { registerOrganizationTools } from './organization.js';
import { registerSiteTools } from './site.js';
import { registerPageTools } from './pages.js';
import { registerAssessmentTools } from './assessment.js';
import { registerRecommendationTools } from './recommendations.js';
import { registerAdvancedRecommendationTools } from './advanced-recommendations.js';
import { registerGlobalStylesTools } from './global-styles.js';
import {
  registerAdvancedWizardTools,
  registerFreeWizardTools,
} from './wizard.js';
import { registerStockImageTools } from './stock-images.js';
import { registerChangeQueueTools } from './change-queue.js';
import { registerEnvironmentTools } from './environment-tools.js';
import { registerFingerprintTools } from './fingerprint.js';
import { registerDestinationTools } from './destination.js';
import { registerValidationTools } from './validation.js';
import { registerDesignTokenTools } from './design-tokens.js';
import { registerAiPlanningTools } from './ai-planning.js';
import { registerControlPlaneTools } from './control-plane.js';
import { registerBrandAdaptationTools } from './brand-adaptation.js';
import { registerOutputCritiqueTools } from './output-critique.js';
import { registerPremiumLibraryTools } from './premium-library.js';
import { registerAdvancedWorkflowTools } from './advanced-workflows.js';
import { registerAdvancedMediaTools } from './advanced-media.js';
import { registerIntentWizardTools } from './intent-wizard.js';
import { registerFreeRuntimeWizardTools } from './free-runtime-wizards.js';
import { registerMenuTools } from './menus.js';
import { registerMediaTools } from './media.js';
import { registerSettingsTools } from './settings.js';
import { registerSeoTools } from './seo.js';
import { registerPerformanceFreeTools, registerPerformanceAdvancedTools } from './performance.js';
import { registerModuleWizards } from './wizards.js';
import { registerFormFreeTools, registerFormAdvancedTools } from './forms.js';
import { registerImportExportTools } from './import-export.js';
import { registerTranslationFreeTools, registerTranslationAdvancedTools } from './translation.js';
import { registerAllyTools } from './ally.js';
import { registerLmsTools } from './lms.js';
import { registerCharityTools } from './charity.js';
import { registerBookingTools, registerBookingAdvancedTools } from "./booking.js";
import { registerVoxelTools } from './voxel.js';
import { registerCreatePopupTools } from './create-popup.js';
import { registerDiffPagesTool } from './diff-pages.js';
import { registerCreateFormTools } from './create-form.js';
import { registerWooCommerceTools } from './woocommerce.js';
import { registerDeltaTools } from './delta.js';
import { registerRenderTools } from './render.js';
import { registerEditabilityTools } from './editability.js';
import { registerLibraryCompositionTools } from './library-composition.js';

export interface ToolRegistrationOptions {
  includeAdvanced?: boolean;
  includeStudioFuture?: boolean;
  includeAddonGateway?: boolean;
}

const FREE_TOOL_REGISTRARS = [
  registerLibraryTools,
  registerContentTools,
  registerOrganizationTools,
  registerSiteTools,
  registerAddonTools,
  registerAddonGatewayTools,
  registerEssentialAddonsFreeTools,
  registerUltimateAddonsFreeTools,
  registerCrocoblockFreeTools,
  registerPowerPackFreeTools,
  registerHappyAddonsFreeTools,
  registerElementsKitFreeTools,
  registerPremiumAddonsFreeTools,
  registerThePlusAddonsFreeTools,
  registerPageTools,
  registerDiffPagesTool,
  registerMenuTools,
  registerMediaTools,
  registerSettingsTools,
  registerSeoTools,
  registerPerformanceFreeTools,
  registerAssessmentTools,
  registerRecommendationTools,
  registerIntentWizardTools,
  registerFreeRuntimeWizardTools,
  registerGlobalStylesTools,
  registerFormFreeTools,
  registerTranslationFreeTools,
  registerAllyTools,
  registerLmsTools,
  registerCharityTools,
  registerBookingTools,
  registerVoxelTools,
  registerFreeWizardTools,
  registerFingerprintTools,
  registerDestinationTools,
  registerValidationTools,
  registerModuleWizards,
  registerCreateFormTools,
  registerDeltaTools,
  registerRenderTools,
  registerEditabilityTools,
  registerLibraryCompositionTools,
] as const;

const ADVANCED_TOOL_REGISTRARS = [
  registerStockImageTools,
  registerImportExportTools,
  registerAdvancedMediaTools,
  registerChangeQueueTools,
  registerEnvironmentTools,
  registerTemplateManagementTools,
  registerWorkflowStagingTools,
  registerIntelligenceCompositionTools,
  registerPermissionsManagementTools,
  registerDesignTokenTools,
  registerBrandAdaptationTools,
  registerAdvancedRecommendationTools,
  registerAiPlanningTools,
  registerOutputCritiqueTools,
  registerPremiumLibraryTools,
  registerAdvancedWorkflowTools,
  registerAdvancedWizardTools,
  registerPerformanceAdvancedTools,
  registerTranslationAdvancedTools,
  registerFormAdvancedTools,
  registerEssentialAddonsAdvancedTools,
  registerUltimateAddonsAdvancedTools,
  registerCrocoblockAdvancedTools,
  registerPowerPackAdvancedTools,
  registerHappyAddonsAdvancedTools,
  registerElementsKitAdvancedTools,
  registerPremiumAddonsAdvancedTools,
  registerThePlusAddonsAdvancedTools,
  registerAddonEcosystemTools,
  registerWooCommerceTools,
  registerBookingAdvancedTools,
  registerCreatePopupTools,
] as const;

const STUDIO_FUTURE_TOOL_REGISTRARS = [
  registerControlPlaneTools,
] as const;

const ANNOTATION_ENFORCER_INSTALLED = Symbol.for(
  'elementeer.mcp.toolAnnotationEnforcer',
);

type InstrumentedMcpServer = McpServer & {
  [ANNOTATION_ENFORCER_INSTALLED]?: boolean;
};

function isSchemaCandidate(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  if ('_def' in record || '_zod' in record || typeof record['safeParse'] === 'function') {
    return true;
  }
  const entries = Object.values(record);
  if (entries.length === 0) {
    // Empty `{}` represents a zero-argument parameter schema in server.tool(name, desc, {}, cb).
    return true;
  }
  return entries.some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      ('_def' in entry || '_zod' in entry || typeof (entry as { parse?: unknown }).parse === 'function'),
  );
}

/**
 * Wrap server.tool() and server.registerTool() once so every registered tool receives
 * authoritative MCP annotations from tool-annotations.ts or explicit complete hints,
 * and fails closed when an unannotated or incompletely annotated tool is registered.
 */
export function installToolAnnotationEnforcement(server: McpServer): void {
  const target = server as InstrumentedMcpServer;
  if (target[ANNOTATION_ENFORCER_INSTALLED]) {
    return;
  }
  target[ANNOTATION_ENFORCER_INSTALLED] = true;

  const originalTool = server.tool.bind(server) as (...args: unknown[]) => unknown;
  server.tool = ((name: string, ...rest: unknown[]) => {
    if (rest.length === 0 || typeof rest[rest.length - 1] !== 'function') {
      return originalTool(name, ...rest);
    }

    const callback = rest[rest.length - 1];
    let index = 0;
    const prefix: unknown[] = [];

    if (index < rest.length - 1 && typeof rest[index] === 'string') {
      prefix.push(rest[index]);
      index += 1;
    }

    const middle = rest.slice(index, rest.length - 1);

    if (middle.length === 0) {
      const annotations = requireToolAnnotations(name);
      return originalTool(name, ...prefix, annotations, callback);
    }

    if (middle.length === 1) {
      const arg = middle[0];
      if (isSchemaCandidate(arg)) {
        const annotations = requireToolAnnotations(name);
        return originalTool(name, ...prefix, arg, annotations, callback);
      }
      const validated = assertValidToolAnnotations(name, arg);
      return originalTool(name, ...prefix, validated, callback);
    }

    const schema = middle[0];
    const validated = assertValidToolAnnotations(name, middle[1]);
    return originalTool(name, ...prefix, schema, validated, callback);
  }) as McpServer['tool'];

  if (typeof server.registerTool === 'function') {
    const originalRegisterTool = server.registerTool.bind(server) as (
      name: string,
      config: Record<string, unknown>,
      cb: unknown,
    ) => unknown;

    server.registerTool = ((
      name: string,
      config: Record<string, unknown>,
      cb: unknown,
    ) => {
      const annotations =
        config.annotations !== undefined
          ? assertValidToolAnnotations(name, config.annotations)
          : requireToolAnnotations(name);

      return originalRegisterTool(name, { ...config, annotations }, cb);
    }) as McpServer['registerTool'];
  }
}

export function registerToolSet(
  registrars: ReadonlyArray<
    (server: McpServer, getClient: (siteId?: string) => ElementeerClient) => void
  >,
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
): void {
  installToolAnnotationEnforcement(server);
  for (const registerTools of registrars) {
    registerTools(server, getClient);
  }
}

export function registerFreeTools(
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
  options: Pick<ToolRegistrationOptions, 'includeAddonGateway'> = {},
): void {
  const includeAddonGateway = options.includeAddonGateway ?? true;
  const registrars = includeAddonGateway
    ? FREE_TOOL_REGISTRARS
    : FREE_TOOL_REGISTRARS.filter((registrar) => registrar !== registerAddonGatewayTools);
  registerToolSet(registrars, server, getClient);
}

export function registerAdvancedTools(
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
): void {
  registerToolSet(ADVANCED_TOOL_REGISTRARS, server, getClient);
}

export function registerStudioFutureTools(
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
): void {
  registerToolSet(STUDIO_FUTURE_TOOL_REGISTRARS, server, getClient);
}

export function registerAllTools(
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
  options: ToolRegistrationOptions = {},
): void {
  registerFreeTools(server, getClient, {
    includeAddonGateway: options.includeAddonGateway,
  });

  if (options.includeAdvanced ?? true) {
    registerAdvancedTools(server, getClient);
  }

  if (options.includeStudioFuture ?? true) {
    registerStudioFutureTools(server, getClient);
  }
}

export { registerAddonGatewayTools };
