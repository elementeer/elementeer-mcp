import { describeWidgetType } from './widget-schemas.js';
function normalizeWidgetType(el) {
    return el.widgetType?.toLowerCase().trim() ?? null;
}
function extractTextFields(settings, widgetType) {
    const texts = {};
    const schema = describeWidgetType(widgetType);
    if (schema.status !== 'supported' || !schema.schema)
        return texts;
    for (const field of schema.schema.text_fields) {
        const value = settings[field];
        if (typeof value === 'string' && value.length > 0) {
            texts[field] = value;
        }
    }
    return texts;
}
function extractLinkFields(settings, widgetType) {
    const links = {};
    const schema = describeWidgetType(widgetType);
    if (schema.status !== 'supported' || !schema.schema)
        return links;
    for (const field of schema.schema.link_fields) {
        const value = settings[field];
        if (typeof value === 'string' && value.length > 0) {
            links[field] = { url: value };
        }
        else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
            const obj = value;
            if (typeof obj.url === 'string' && obj.url.length > 0) {
                links[field] = { url: obj.url, target: obj.is_external ? '_blank' : undefined };
            }
        }
    }
    return links;
}
function extractMediaFields(settings, widgetType) {
    const media = {};
    const schema = describeWidgetType(widgetType);
    if (schema.status !== 'supported' || !schema.schema)
        return media;
    for (const field of schema.schema.media_fields) {
        const value = settings[field];
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
            const obj = value;
            const result = {};
            if (typeof obj.id === 'number')
                result.id = obj.id;
            if (typeof obj.url === 'string')
                result.url = obj.url;
            if (result.id !== undefined || result.url !== undefined) {
                media[field] = result;
            }
        }
        else if (typeof value === 'string' && value.startsWith('http')) {
            media[field] = { url: value };
        }
        else if (typeof value === 'number' && value > 0) {
            media[field] = { id: value };
        }
    }
    return media;
}
const COLOR_KEYS = new Set([
    '_color', 'color', 'background_color', 'text_color',
    'border_color', 'icon_color', 'overlay_color', 'heading_color',
    'title_color', 'subtitle_color', 'description_color',
    'button_color', 'button_text_color', 'link_color',
    'hover_color', 'active_color', 'focus_color',
    '_background_color', '_border_color',
]);
const TYPO_KEYS = new Set([
    'typography_typography', 'typography_font_family', 'typography_font_size',
    'typography_font_weight', 'typography_line_height', 'typography_letter_spacing',
    'typography_text_transform', 'typography_font_style', 'typography_text_decoration',
    'typography_word_spacing',
]);
const SPACING_KEYS = new Set([
    '_padding', '_margin', 'padding', 'margin', 'gap', 'column_gap', 'row_gap',
    '_element_width', 'width', 'height', 'min_height', 'max_width',
    'space_between_widgets', 'content_width',
    '_border_radius', 'border_radius', 'box_shadow_box_shadow',
    'border_width', '_border_width',
    'image_size', 'icon_size',
]);
function extractColors(settings) {
    const colors = {};
    for (const [key, value] of Object.entries(settings)) {
        if (COLOR_KEYS.has(key) && typeof value === 'string' && value.length > 0) {
            colors[key] = value;
        }
    }
    return colors;
}
function extractTypography(settings) {
    const typo = {};
    for (const [key, value] of Object.entries(settings)) {
        if (TYPO_KEYS.has(key) && typeof value === 'object' && value !== null && !Array.isArray(value)) {
            typo[key] = value;
        }
    }
    return typo;
}
function extractSpacing(settings) {
    const spacing = {};
    for (const [key, value] of Object.entries(settings)) {
        if (SPACING_KEYS.has(key) && typeof value === 'object' && value !== null && !Array.isArray(value)) {
            spacing[key] = value;
        }
    }
    return spacing;
}
function projectElementToStructure(el, index) {
    const children = el.elements?.map((child, i) => projectElementToStructure(child, i)) ?? [];
    return {
        index,
        id: el.id,
        elType: el.elType,
        widgetType: el.widgetType,
        title: el.settings?._title || el.settings?.title || el.title,
        children_count: children.length,
        children: children.length > 0 ? children : undefined,
    };
}
function projectElementToContent(el) {
    if (!el.settings)
        return null;
    const widgetType = normalizeWidgetType(el);
    if (!widgetType)
        return null;
    const textFields = extractTextFields(el.settings, widgetType);
    const linkFields = extractLinkFields(el.settings, widgetType);
    const mediaFields = extractMediaFields(el.settings, widgetType);
    if (Object.keys(textFields).length === 0 && Object.keys(linkFields).length === 0 && Object.keys(mediaFields).length === 0) {
        return null;
    }
    return {
        widget_id: el.id,
        widget_type: widgetType,
        admin_label: el.settings._title,
        text_fields: textFields,
        link_fields: linkFields,
        media_fields: mediaFields,
    };
}
function projectElementToInteraction(el) {
    if (!el.settings)
        return null;
    const widgetType = normalizeWidgetType(el);
    if (!widgetType)
        return null;
    const links = [];
    const linkFields = extractLinkFields(el.settings, widgetType);
    for (const [key, value] of Object.entries(linkFields)) {
        links.push({ label: key, url: value.url });
    }
    const buttons = [];
    if (typeof el.settings.button_text === 'string' && el.settings.button_text.length > 0) {
        const url = el.settings.button_url || el.settings.link || (typeof el.settings.link === 'object' ? el.settings.link.url || '' : '');
        buttons.push({ text: el.settings.button_text, url });
    }
    if (typeof el.settings.text === 'string' && el.settings.text.length > 0 && widgetType === 'button') {
        const url = typeof el.settings.link === 'object' && el.settings.link !== null
            ? el.settings.link.url || ''
            : el.settings.link || '';
        if (url.length > 0) {
            buttons.push({ text: el.settings.text, url });
        }
    }
    if (typeof el.settings.button_text === 'string' && el.settings.button_text.length > 0) {
        const existingTexts = new Set(buttons.map(b => b.text));
        if (!existingTexts.has(el.settings.button_text)) {
            const url = el.settings.button_url || '';
            buttons.push({ text: el.settings.button_text, url });
        }
    }
    if (buttons.length === 0 && links.length === 0)
        return null;
    return {
        widget_id: el.id,
        widget_type: widgetType,
        buttons,
        forms: [],
        links,
    };
}
function projectElementToStyleTokens(el) {
    if (!el.settings)
        return null;
    const widgetType = normalizeWidgetType(el);
    const colors = extractColors(el.settings);
    const typography = extractTypography(el.settings);
    const spacing = extractSpacing(el.settings);
    if (Object.keys(colors).length === 0 && Object.keys(typography).length === 0 && Object.keys(spacing).length === 0) {
        return null;
    }
    return {
        widget_id: el.id,
        widget_type: widgetType ?? el.elType,
        colors,
        typography,
        spacing,
    };
}
function walkElements(elements, projector) {
    const results = [];
    for (const el of elements) {
        const projected = projector(el);
        if (projected !== null)
            results.push(projected);
        if (el.elements) {
            results.push(...walkElements(el.elements, projector));
        }
    }
    return results;
}
export function projectElementorData(data, level, meta) {
    const base = {
        pageId: meta.pageId,
        revision: meta.revision,
        projection: level,
        post_title: meta.post_title,
        element_count: data.length,
        // Only emitted when the caller actually had one. An absent key is
        // honest; an empty string would look like a usable token and produce
        // a 409 on the first write.
        ...(meta.content_hash ? { content_hash: meta.content_hash } : {}),
        data: [],
    };
    switch (level) {
        case 'structure':
            base.data = data.map((el, i) => projectElementToStructure(el, i));
            break;
        case 'content':
            base.data = walkElements(data, projectElementToContent);
            break;
        case 'interaction':
            base.data = walkElements(data, projectElementToInteraction);
            break;
        case 'style_tokens':
            base.data = walkElements(data, projectElementToStyleTokens);
            break;
        case 'full':
        default:
            base.data = data;
            break;
    }
    return base;
}
//# sourceMappingURL=projection.js.map