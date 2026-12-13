import { z } from 'zod';
/**
 * Register a single module wizard as an MCP tool.
 */
export function registerModuleWizard(server, getClient, options) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id, label, description, requiredCapability: _requiredCapability, governanceLevel: _governanceLevel = 'L0' } = options;
    server.tool(`wizard_${id}`, `${label} wizard — ${description}`, {
        site_id: z.string().optional(),
    }, async ({ site_id }) => {
        try {
            const client = getClient(site_id);
            const result = await client.getWizard(id);
            return {
                content: [{
                        type: 'text',
                        text: [
                            `# ${label} Wizard`,
                            `**Status**: ${result.status}`,
                            '',
                            '## Gaps',
                            ...result.gaps.map(gap => `- ${gap.severity.toUpperCase()}: ${gap.description}`),
                            '',
                            '## Recommendations',
                            ...result.recommendations.map(rec => `- ${rec.priority.toUpperCase()}: ${rec.title} — ${rec.description}`),
                            '',
                            result.suggested_tools.length > 0 ? [
                                '## Suggested MCP Tools',
                                ...result.suggested_tools.map(tool => `- \`${tool.tool}\`: ${tool.purpose}` + (tool.governance_level ? ` (${tool.governance_level})` : '')),
                                ''
                            ].join('\n') : '',
                            result.suggested_plugins.length > 0 ? [
                                '## Suggested Plugins',
                                ...result.suggested_plugins.map(plugin => `- **${plugin.name}** (${plugin.slug}): ${plugin.reason}`),
                                ''
                            ].join('\n') : '',
                        ].filter(line => line !== '').join('\n'),
                    }],
            };
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Error running wizard: ${error instanceof Error ? error.message : String(error)}`,
                    }],
                isError: true,
            };
        }
    });
}
/**
 * Register all module wizards (to be called from tools/index.ts).
 */
export function registerModuleWizards(server, getClient) {
    // These will be populated in Phase 3.3
    const wizardDefinitions = [
        {
            id: 'acf',
            label: 'ACF',
            description: 'Detect ACF/Meta Box → assess field coverage → recommend field groups',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'comments',
            label: 'Comments',
            description: 'Assess volume → moderation backlog → recommend plugin or disabling',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'multi',
            label: 'Multilingual',
            description: 'Detect WPML/Polylang → translation coverage → language pair recommendation',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'plugin',
            label: 'Plugin Stack',
            description: 'Detect conflicts/redundancies → outdated plugins → optimal stack',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'export',
            label: 'Import/Export',
            description: 'Assess exportable content → format recommendation → batch strategy',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'health',
            label: 'Site Health',
            description: 'PHP version → memory → DB bloat → cache → hosting recommendation',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'forms',
            label: 'Forms',
            description: 'Detect form plugins (CF7, WPForms, Gravity Forms) → form inventory → migration recommendations',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'ally',
            label: 'Accessibility',
            description: 'Detect accessibility plugins (Elementor Ally) → scan results → fix recommendations',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'lms',
            label: 'LMS',
            description: 'Detect LMS plugins (LearnDash, Tutor LMS, LifterLMS) → course inventory → integration recommendations',
            requiredCapability: 'plugin-stack-context:read',
        },
        {
            id: 'charity',
            label: 'Charity',
            description: 'Detect donation plugins (GiveWP, Charitable) → form inventory → campaign recommendations',
            requiredCapability: 'plugin-stack-context:read',
        },
    ];
    for (const def of wizardDefinitions) {
        registerModuleWizard(server, getClient, def);
    }
}
//# sourceMappingURL=wizards.js.map