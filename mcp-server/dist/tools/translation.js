import { z } from 'zod';
import { getIntegrations } from '../config.js';
import { createOpenAiTranslationProvider } from '../translation-provider.js';
function cellStatus(cell) {
    return cell.status;
}
/** Row status derived from its translation cells; the source language is never its own cell. */
function rowStatus(row) {
    const statuses = new Set(row.translations.map(cellStatus));
    if (statuses.size === 0)
        return 'no target languages';
    if (statuses.size === 1)
        return [...statuses][0];
    return 'mixed';
}
/** Coverage over decided cells only; not determinable when no cell was decided (e.g. only unknown). */
function formatCoverage(summary) {
    const decided = summary.total_translated + summary.total_missing;
    const unknown = summary.total_unknown ?? 0;
    if (decided === 0) {
        return unknown > 0
            ? `not determinable (all ${unknown} cells are unknown)`
            : 'not determinable (no translation cells)';
    }
    const percent = `${summary.coverage_percent.toFixed(1)}%`;
    return unknown > 0 ? `${percent} of decided cells (${unknown} unknown cells excluded)` : percent;
}
export function registerTranslationFreeTools(server, getClient) {
    // ------------------------------------------------------------------ //
    // analyze_translation_coverage
    // ------------------------------------------------------------------ //
    server.tool('analyze_translation_coverage', 'Analyze translation coverage across posts and pages. Scans multilingual plugin (WPML/Polylang) and generates a coverage matrix (page_id × language → translated | missing | unknown).', {
        site_id: z.string().optional().describe('Site ID from config (defaults to active site)'),
        post_types: z.array(z.string()).optional().default(['post', 'page']).describe('Post types to include in analysis'),
        include_summary: z.boolean().default(true).describe('Include summary statistics in output'),
    }, async ({ site_id, post_types: _post_types, include_summary }) => {
        try {
            const client = getClient(site_id);
            const coverage = await client.getTranslationCoverage();
            const lines = [];
            // Header
            lines.push('# Translation Coverage Analysis');
            lines.push('');
            // Multilingual plugin status
            if (coverage.multilingual_plugin) {
                lines.push(`**Multilingual plugin**: ${coverage.multilingual_plugin}`);
            }
            else {
                lines.push('**Multilingual plugin**: None detected (single‑language site)');
            }
            // Configured languages
            lines.push(`**Configured languages**: ${coverage.configured_languages.join(', ') || '(none)'}`);
            lines.push('');
            // Summary
            const summary = coverage.summary;
            const totalUnknown = summary.total_unknown ?? 0;
            if (include_summary) {
                const { total_posts, total_translated, total_missing, total_outdated } = summary;
                lines.push('## Summary');
                lines.push(`- **Total posts analyzed**: ${total_posts}`);
                lines.push(`- **Translated posts**: ${total_translated}`);
                lines.push(`- **Missing translations**: ${total_missing}`);
                if (summary.total_unknown !== undefined) {
                    lines.push(`- **Unknown status**: ${totalUnknown} (the multilingual plugin returned no translation data; not counted as missing)`);
                }
                // A zero here is not a measurement: the plugin does not detect outdated translations.
                lines.push(total_outdated > 0
                    ? `- **Outdated translations**: ${total_outdated}`
                    : '- **Outdated translations**: not detected (the plugin does not report outdated translations)');
                lines.push(`- **Coverage**: ${formatCoverage(summary)}`);
                lines.push('');
            }
            // Coverage matrix (condensed)
            if (coverage.coverage_matrix.length > 0) {
                lines.push('## Coverage Matrix (first 20 items)');
                lines.push('| Post ID | Title | Language | Status | Translations |');
                lines.push('|---------|-------|----------|--------|--------------|');
                const matrix = coverage.coverage_matrix.slice(0, 20);
                for (const item of matrix) {
                    const translationStatus = item.translations.map(t => `${t.language}: ${t.status}${t.post_id ? ` (#${t.post_id})` : ''}`).join(', ');
                    lines.push(`| ${item.post_id} | ${item.post_title.substring(0, 30)}${item.post_title.length > 30 ? '…' : ''} | ${item.post_language} | ${rowStatus(item)} | ${translationStatus} |`);
                }
                if (coverage.coverage_matrix.length > 20) {
                    lines.push(`| … ${coverage.coverage_matrix.length - 20} more rows … |`);
                }
                lines.push('');
            }
            // Recommendations based on gaps
            if (summary.total_missing > 0 || summary.total_outdated > 0 || totalUnknown > 0) {
                lines.push('## Recommendations');
                if (summary.total_missing > 0) {
                    lines.push(`- **Missing translations**: ${summary.total_missing} translations are missing. Use your multilingual plugin interface to translate them.`);
                }
                if (summary.total_outdated > 0) {
                    lines.push(`- **Outdated translations**: ${summary.total_outdated} translations are reported as outdated. Review and update them.`);
                }
                if (totalUnknown > 0) {
                    lines.push(`- **Unknown status**: ${totalUnknown} translations could not be determined. Check them in your multilingual plugin before treating them as missing.`);
                }
                if (!coverage.multilingual_plugin) {
                    lines.push('- **Install multilingual plugin**: Consider WPML (premium), Polylang (free), or TranslatePress for multilingual support.');
                }
                lines.push('');
            }
            lines.push(`*Analysis generated at ${new Date().toISOString().replace('T', ' ').substring(0, 19)}*`);
            return {
                content: [{
                        type: 'text',
                        text: lines.join('\n'),
                    }],
            };
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Error analyzing translation coverage: ${error instanceof Error ? error.message : String(error)}`,
                    }],
            };
        }
    });
}
export function registerTranslationAdvancedTools(server, getClient) {
    // ------------------------------------------------------------------ //
    // batch_translate_strings (LANG-004)
    // ------------------------------------------------------------------ //
    server.tool('batch_translate_strings', 'AI-powered batch translation of WPML/Polylang string translations. Uses OpenAI (or other AI provider) to translate missing strings with context-awareness. L2 governance: auto-queues changes.', {
        site_id: z.string().optional().describe('Site ID from config (defaults to active site)'),
        target_language: z.string().describe('Target language code (e.g., "es", "fr")'),
        source_language: z.string().optional().describe('Source language code (defaults to site default)'),
        provider: z.enum(['openai', 'deepl', 'google']).optional().default('openai').describe('Translation provider'),
        preview: z.boolean().default(true).describe('Preview mode (true = return translations without applying)'),
        max_strings: z.number().optional().default(50).describe('Maximum number of strings to translate in this batch'),
    }, async ({ site_id, target_language, source_language, provider = 'openai', preview = true, max_strings = 50 }) => {
        try {
            const client = getClient(site_id);
            const integrations = getIntegrations();
            const untranslated = await client.getUntranslatedStrings(target_language);
            const stringsToTranslate = untranslated.strings.slice(0, max_strings);
            const lines = [
                '# Batch String Translation',
                `**Target language**: ${target_language}`,
                `**Source language**: ${source_language || 'auto'}`,
                `**Provider**: ${provider}`,
                `**Preview mode**: ${preview ? 'Yes' : 'No'}`,
                `**Untranslated strings found**: ${untranslated.total}`,
                `**Strings to translate in batch**: ${stringsToTranslate.length}`,
            ];
            if (stringsToTranslate.length === 0) {
                lines.push('\nNo untranslated strings to translate.');
                return {
                    content: [{ type: 'text', text: lines.join('\n') }],
                };
            }
            // Show untranslated strings table
            lines.push('\n## Untranslated Strings');
            lines.push('| ID | Text | Context |');
            lines.push('|----|------|---------|');
            for (const str of stringsToTranslate.slice(0, 10)) {
                lines.push(`| ${str.id} | ${str.text.substring(0, 50)}${str.text.length > 50 ? '…' : ''} | ${str.context || ''} |`);
            }
            if (stringsToTranslate.length > 10) {
                lines.push(`| … ${stringsToTranslate.length - 10} more … |`);
            }
            let translations = [];
            let translationError;
            if (provider === 'openai') {
                const apiKey = integrations.openai_api_key;
                if (!apiKey) {
                    lines.push('\n⚠️ OpenAI API key not configured. Add `openai_api_key` to integrations in config.');
                    lines.push('Skipping AI translation.');
                }
                else {
                    try {
                        const translationProvider = createOpenAiTranslationProvider(apiKey);
                        translations = await translationProvider.translateStrings(stringsToTranslate, target_language, source_language);
                        lines.push(`\n✅ AI translation completed: ${translations.length} strings translated.`);
                    }
                    catch (error) {
                        translationError = `AI translation failed: ${error instanceof Error ? error.message : String(error)}`;
                        lines.push(`\n❌ ${translationError}`);
                    }
                }
            }
            else {
                lines.push(`\n⚠️ Provider "${provider}" not yet implemented. Currently only OpenAI is supported.`);
            }
            // If we have translations, send them to WordPress (preview or apply)
            if (translations.length > 0) {
                const result = await client.translateStrings(target_language, translations, preview);
                lines.push(`\n**Applied/Preview**: ${result.applied} strings (preview=${result.preview})`);
                if (result.strings.length > 0) {
                    lines.push('\n## Translated Strings');
                    lines.push('| Original | Translation |');
                    lines.push('|----------|-------------|');
                    for (const str of result.strings.slice(0, 10)) {
                        lines.push(`| ${str.text.substring(0, 40)}${str.text.length > 40 ? '…' : ''} | ${str.translated_text.substring(0, 40)}${str.translated_text.length > 40 ? '…' : ''} |`);
                    }
                    if (result.strings.length > 10) {
                        lines.push(`| … ${result.strings.length - 10} more … |`);
                    }
                }
            }
            else if (translationError) {
                lines.push('\nNo translations applied due to error.');
            }
            else {
                lines.push('\nNo translations generated.');
            }
            return {
                content: [{ type: 'text', text: lines.join('\n') }],
            };
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Error in batch translation: ${error instanceof Error ? error.message : String(error)}`,
                    }],
            };
        }
    });
    // ------------------------------------------------------------------ //
    // translate_media_metadata (LANG-005)
    // ------------------------------------------------------------------ //
    server.tool('translate_media_metadata', 'Translate media metadata (alt text, captions, descriptions, titles) for target language. SEO-aware translation with context. L2 governance: auto-queues changes.', {
        site_id: z.string().optional().describe('Site ID from config (defaults to active site)'),
        target_language: z.string().describe('Target language code (e.g., "es", "fr")'),
        source_language: z.string().optional().describe('Source language code (defaults to site default)'),
        provider: z.enum(['openai', 'deepl', 'google']).optional().default('openai').describe('Translation provider'),
        preview: z.boolean().default(true).describe('Preview mode (true = return translations without applying)'),
        max_items: z.number().optional().default(20).describe('Maximum number of media items to translate in this batch'),
    }, async ({ site_id, target_language, source_language, provider = 'openai', preview = true, max_items = 20 }) => {
        try {
            const client = getClient(site_id);
            const integrations = getIntegrations();
            const untranslated = await client.getUntranslatedMedia(target_language);
            const itemsToTranslate = untranslated.media.slice(0, max_items);
            const lines = [
                '# Media Metadata Translation',
                `**Target language**: ${target_language}`,
                `**Source language**: ${source_language || 'auto'}`,
                `**Provider**: ${provider}`,
                `**Preview mode**: ${preview ? 'Yes' : 'No'}`,
                `**Untranslated media items found**: ${untranslated.total}`,
                `**Items to translate in batch**: ${itemsToTranslate.length}`,
            ];
            if (itemsToTranslate.length === 0) {
                lines.push('\nNo untranslated media metadata to translate.');
                return {
                    content: [{ type: 'text', text: lines.join('\n') }],
                };
            }
            // Show untranslated media items table
            lines.push('\n## Untranslated Media Items');
            lines.push('| ID | Title | Alt Text |');
            lines.push('|----|-------|----------|');
            for (const item of itemsToTranslate.slice(0, 10)) {
                lines.push(`| ${item.media_id} | ${item.title?.substring(0, 30) || '(no title)'}${item.title && item.title.length > 30 ? '…' : ''} | ${item.alt?.substring(0, 30) || ''}${item.alt && item.alt.length > 30 ? '…' : ''} |`);
            }
            if (itemsToTranslate.length > 10) {
                lines.push(`| … ${itemsToTranslate.length - 10} more … |`);
            }
            let translations = [];
            let translationError;
            if (provider === 'openai') {
                const apiKey = integrations.openai_api_key;
                if (!apiKey) {
                    lines.push('\n⚠️ OpenAI API key not configured. Add `openai_api_key` to integrations in config.');
                    lines.push('Skipping AI translation.');
                }
                else {
                    try {
                        const translationProvider = createOpenAiTranslationProvider(apiKey);
                        translations = await translationProvider.translateMediaMetadata(itemsToTranslate, target_language, source_language);
                        lines.push(`\n✅ AI translation completed: ${translations.length} media items translated.`);
                    }
                    catch (error) {
                        translationError = `AI translation failed: ${error instanceof Error ? error.message : String(error)}`;
                        lines.push(`\n❌ ${translationError}`);
                    }
                }
            }
            else {
                lines.push(`\n⚠️ Provider "${provider}" not yet implemented. Currently only OpenAI is supported.`);
            }
            // If we have translations, send them to WordPress (preview or apply)
            if (translations.length > 0) {
                const result = await client.translateMediaMetadata(target_language, translations, preview);
                lines.push(`\n**Applied/Preview**: ${result.applied} items (preview=${result.preview})`);
                if (result.items.length > 0) {
                    lines.push('\n## Translated Media Items');
                    lines.push('| ID | Title | Alt Text |');
                    lines.push('|----|-------|----------|');
                    for (const item of result.items.slice(0, 10)) {
                        lines.push(`| ${item.media_id} | ${item.title?.substring(0, 30) || '(no title)'}${item.title && item.title.length > 30 ? '…' : ''} | ${item.alt?.substring(0, 30) || ''}${item.alt && item.alt.length > 30 ? '…' : ''} |`);
                    }
                    if (result.items.length > 10) {
                        lines.push(`| … ${result.items.length - 10} more … |`);
                    }
                }
            }
            else if (translationError) {
                lines.push('\nNo translations applied due to error.');
            }
            else {
                lines.push('\nNo translations generated.');
            }
            return {
                content: [{ type: 'text', text: lines.join('\n') }],
            };
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Error in media metadata translation: ${error instanceof Error ? error.message : String(error)}`,
                    }],
            };
        }
    });
}
export function registerTranslationTools(server, getClient) {
    registerTranslationFreeTools(server, getClient);
    registerTranslationAdvancedTools(server, getClient);
}
//# sourceMappingURL=translation.js.map