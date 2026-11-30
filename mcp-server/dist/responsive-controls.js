export class ResponsiveControlError extends Error {
    code;
    details;
    constructor(code, message, details) {
        super(`[${code}] ${message}`);
        this.code = code;
        this.details = details;
        this.name = 'ResponsiveControlError';
    }
}
const VALID_BREAKPOINTS = ['desktop', 'tablet', 'mobile'];
const VALID_CSS_UNITS = new Set(['px', 'em', 'rem', '%', 'vw', 'vh', 'clamp', 'auto']);
const VALID_BOX_UNITS = new Set(['px', 'em', 'rem', '%']);
const VALID_ALIGNMENTS = new Set([
    'left',
    'center',
    'right',
    'justify',
    'flex-start',
    'flex-end',
    'space-between',
]);
const VALID_WHITE_SPACES = new Set([
    'normal',
    'nowrap',
    'pre',
    'pre-wrap',
    'pre-line',
]);
function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function clonePlain(value) {
    if (value === null || typeof value !== 'object')
        return value;
    if (Array.isArray(value))
        return value.map((item) => clonePlain(item));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (v !== undefined) {
            out[k] = clonePlain(v);
        }
    }
    return out;
}
function assertCssMeasure(value, path) {
    if (!isPlainObject(value)) {
        throw new ResponsiveControlError('INVALID_CSS_MEASURE', `${path}: expected CssMeasure object { unit, size }.`);
    }
    const unit = value.unit;
    const size = value.size;
    if (typeof unit !== 'string' || !VALID_CSS_UNITS.has(unit)) {
        throw new ResponsiveControlError('INVALID_CSS_MEASURE', `${path}.unit: invalid unit ${JSON.stringify(unit)}.`, { path, unit });
    }
    if (typeof size !== 'number' && typeof size !== 'string') {
        throw new ResponsiveControlError('INVALID_CSS_MEASURE', `${path}.size: expected number or string, got ${typeof size}.`, { path, size });
    }
    if (typeof size === 'number' && !Number.isFinite(size)) {
        throw new ResponsiveControlError('INVALID_CSS_MEASURE', `${path}.size: number must be finite.`);
    }
    return { unit: unit, size };
}
function assertBoxSpacing(value, path) {
    if (!isPlainObject(value)) {
        throw new ResponsiveControlError('INVALID_BOX_SPACING', `${path}: expected BoxSpacing object.`);
    }
    const unit = value.unit;
    if (typeof unit !== 'string' || !VALID_BOX_UNITS.has(unit)) {
        throw new ResponsiveControlError('INVALID_BOX_SPACING', `${path}.unit: invalid spacing unit ${JSON.stringify(unit)}.`, { path, unit });
    }
    const result = {
        unit: unit,
        top: value.top,
        right: value.right,
        bottom: value.bottom,
        left: value.left,
    };
    for (const side of ['top', 'right', 'bottom', 'left']) {
        const sideVal = value[side];
        if (typeof sideVal !== 'number' && typeof sideVal !== 'string') {
            throw new ResponsiveControlError('INVALID_BOX_SPACING', `${path}.${side}: expected number or string, got ${typeof sideVal}.`);
        }
    }
    if (value.isLinked !== undefined) {
        if (typeof value.isLinked !== 'boolean') {
            throw new ResponsiveControlError('INVALID_BOX_SPACING', `${path}.isLinked: expected boolean.`);
        }
        result.isLinked = value.isLinked;
    }
    return result;
}
function assertResponsiveValue(raw, path, itemValidator) {
    if (!isPlainObject(raw)) {
        throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', `${path}: expected responsive object { desktop, tablet?, mobile? }.`);
    }
    if (!('desktop' in raw) || raw.desktop === undefined) {
        throw new ResponsiveControlError('MISSING_DESKTOP_BREAKPOINT', `${path}: missing required 'desktop' breakpoint value.`, { path });
    }
    const out = {
        desktop: itemValidator(raw.desktop, `${path}.desktop`),
    };
    if (raw.tablet !== undefined) {
        out.tablet = itemValidator(raw.tablet, `${path}.tablet`);
    }
    if (raw.mobile !== undefined) {
        out.mobile = itemValidator(raw.mobile, `${path}.mobile`);
    }
    return out;
}
function assertFontWeight(value, path) {
    if (typeof value === 'string' && value.trim().length > 0)
        return value;
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', `${path}: fontWeight must be a non-empty string or finite number.`);
}
function assertAlignment(value, path) {
    if (typeof value === 'string' && VALID_ALIGNMENTS.has(value)) {
        return value;
    }
    throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', `${path}: invalid alignment ${JSON.stringify(value)}.`);
}
function assertWhiteSpace(value, path) {
    if (typeof value === 'string' && VALID_WHITE_SPACES.has(value)) {
        return value;
    }
    throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', `${path}: invalid whiteSpace ${JSON.stringify(value)}.`);
}
export function validateResponsiveLayoutControls(controls) {
    if (!isPlainObject(controls)) {
        throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', 'responsiveControls must be a plain object.');
    }
    const normalized = {};
    if (controls.typography !== undefined) {
        if (!isPlainObject(controls.typography)) {
            throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', 'typography must be an object.');
        }
        const typo = {};
        if (controls.typography.fontFamily !== undefined) {
            if (typeof controls.typography.fontFamily !== 'string' || controls.typography.fontFamily.trim().length === 0) {
                throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', 'typography.fontFamily must be a non-empty string.');
            }
            typo.fontFamily = controls.typography.fontFamily;
        }
        if (controls.typography.fontSize !== undefined) {
            typo.fontSize = assertResponsiveValue(controls.typography.fontSize, 'typography.fontSize', assertCssMeasure);
        }
        if (controls.typography.lineHeight !== undefined) {
            typo.lineHeight = assertResponsiveValue(controls.typography.lineHeight, 'typography.lineHeight', assertCssMeasure);
        }
        if (controls.typography.letterSpacing !== undefined) {
            typo.letterSpacing = assertResponsiveValue(controls.typography.letterSpacing, 'typography.letterSpacing', assertCssMeasure);
        }
        if (controls.typography.fontWeight !== undefined) {
            typo.fontWeight = assertResponsiveValue(controls.typography.fontWeight, 'typography.fontWeight', assertFontWeight);
        }
        if (Object.keys(typo).length > 0) {
            normalized.typography = typo;
        }
    }
    if (controls.spacing !== undefined) {
        if (!isPlainObject(controls.spacing)) {
            throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', 'spacing must be an object.');
        }
        const spacing = {};
        if (controls.spacing.gap !== undefined) {
            spacing.gap = assertResponsiveValue(controls.spacing.gap, 'spacing.gap', assertCssMeasure);
        }
        if (controls.spacing.padding !== undefined) {
            spacing.padding = assertResponsiveValue(controls.spacing.padding, 'spacing.padding', assertBoxSpacing);
        }
        if (controls.spacing.margin !== undefined) {
            spacing.margin = assertResponsiveValue(controls.spacing.margin, 'spacing.margin', assertBoxSpacing);
        }
        if (Object.keys(spacing).length > 0) {
            normalized.spacing = spacing;
        }
    }
    if (controls.sizing !== undefined) {
        if (!isPlainObject(controls.sizing)) {
            throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', 'sizing must be an object.');
        }
        const sizing = {};
        if (controls.sizing.width !== undefined) {
            sizing.width = assertResponsiveValue(controls.sizing.width, 'sizing.width', assertCssMeasure);
        }
        if (controls.sizing.maxWidth !== undefined) {
            sizing.maxWidth = assertResponsiveValue(controls.sizing.maxWidth, 'sizing.maxWidth', assertCssMeasure);
        }
        if (controls.sizing.minHeight !== undefined) {
            sizing.minHeight = assertResponsiveValue(controls.sizing.minHeight, 'sizing.minHeight', assertCssMeasure);
        }
        if (Object.keys(sizing).length > 0) {
            normalized.sizing = sizing;
        }
    }
    if (controls.alignment !== undefined) {
        normalized.alignment = assertResponsiveValue(controls.alignment, 'alignment', assertAlignment);
    }
    if (controls.whiteSpace !== undefined) {
        normalized.whiteSpace = assertResponsiveValue(controls.whiteSpace, 'whiteSpace', assertWhiteSpace);
    }
    return normalized;
}
function breakpointKeyToSettingsKey(baseKey, bp) {
    return bp === 'desktop' ? baseKey : `${baseKey}_${bp}`;
}
function writeResponsiveSetting(settings, baseKey, value) {
    if (!value)
        return;
    for (const bp of VALID_BREAKPOINTS) {
        const bpVal = value[bp];
        if (bpVal !== undefined) {
            settings[breakpointKeyToSettingsKey(baseKey, bp)] = clonePlain(bpVal);
        }
    }
}
function readResponsiveSetting(settings, candidateKeys, itemParser, logicalPath) {
    for (const baseKey of candidateKeys) {
        const desktopVal = settings[baseKey];
        const tabletVal = settings[`${baseKey}_tablet`];
        const mobileVal = settings[`${baseKey}_mobile`];
        const hasAny = desktopVal !== undefined || tabletVal !== undefined || mobileVal !== undefined;
        if (!hasAny)
            continue;
        if (desktopVal === undefined) {
            throw new ResponsiveControlError('MISSING_DESKTOP_BREAKPOINT', `${logicalPath}: Elementor setting '${baseKey}_tablet' or '${baseKey}_mobile' is present without desktop key '${baseKey}'.`, { baseKey, logicalPath });
        }
        const out = {
            desktop: itemParser(desktopVal, `${logicalPath}.desktop`),
        };
        if (tabletVal !== undefined) {
            out.tablet = itemParser(tabletVal, `${logicalPath}.tablet`);
        }
        if (mobileVal !== undefined) {
            out.mobile = itemParser(mobileVal, `${logicalPath}.mobile`);
        }
        return out;
    }
    return undefined;
}
function parseCssMeasureFromElementor(raw, path) {
    if (!isPlainObject(raw)) {
        throw new ResponsiveControlError('INVALID_CSS_MEASURE', `${path}: expected Elementor measure object.`);
    }
    const unit = raw.unit;
    const size = raw.size;
    if (typeof unit !== 'string' || !VALID_CSS_UNITS.has(unit)) {
        throw new ResponsiveControlError('INVALID_CSS_MEASURE', `${path}.unit: invalid unit ${JSON.stringify(unit)}.`);
    }
    if (typeof size !== 'number' && typeof size !== 'string') {
        throw new ResponsiveControlError('INVALID_CSS_MEASURE', `${path}.size: expected number or string.`);
    }
    return { unit: unit, size };
}
function parseBoxSpacingFromElementor(raw, path) {
    return assertBoxSpacing(raw, path);
}
/**
 * Convert canonical ResponsiveLayoutControls + global tokens into Elementor
 * container or widget settings & `__globals__` map.
 */
export function responsiveControlsToElementorSettings(controls, options = {}) {
    const validated = validateResponsiveLayoutControls(controls);
    const target = options.target ?? 'container';
    const settings = options.preserveSettings
        ? clonePlain(options.preserveSettings)
        : {};
    if (validated.typography) {
        if (validated.typography.fontFamily !== undefined) {
            settings.typography_font_family = validated.typography.fontFamily;
        }
        writeResponsiveSetting(settings, 'typography_font_size', validated.typography.fontSize);
        writeResponsiveSetting(settings, 'typography_line_height', validated.typography.lineHeight);
        writeResponsiveSetting(settings, 'typography_letter_spacing', validated.typography.letterSpacing);
        writeResponsiveSetting(settings, 'typography_font_weight', validated.typography.fontWeight);
    }
    if (validated.spacing) {
        const gapKey = target === 'container' ? 'flex_gap' : 'gap';
        const paddingKey = target === 'container' ? 'padding' : '_padding';
        const marginKey = target === 'container' ? 'margin' : '_margin';
        writeResponsiveSetting(settings, gapKey, validated.spacing.gap);
        writeResponsiveSetting(settings, paddingKey, validated.spacing.padding);
        writeResponsiveSetting(settings, marginKey, validated.spacing.margin);
    }
    if (validated.sizing) {
        const widthKey = target === 'container' ? 'width' : '_element_custom_width';
        if (target === 'widget' && validated.sizing.width !== undefined && settings._element_width === undefined) {
            settings._element_width = 'initial';
        }
        writeResponsiveSetting(settings, widthKey, validated.sizing.width);
        writeResponsiveSetting(settings, 'max_width', validated.sizing.maxWidth);
        writeResponsiveSetting(settings, 'min_height', validated.sizing.minHeight);
    }
    if (validated.alignment) {
        writeResponsiveSetting(settings, 'align', validated.alignment);
    }
    if (validated.whiteSpace) {
        writeResponsiveSetting(settings, 'white_space', validated.whiteSpace);
    }
    const existingGlobals = isPlainObject(settings.__globals__) ? settings.__globals__ : {};
    const mergedGlobals = {};
    for (const [k, v] of Object.entries(existingGlobals)) {
        if (typeof v === 'string' && v.trim().length > 0) {
            mergedGlobals[k] = v;
        }
    }
    if (options.globals) {
        for (const [k, v] of Object.entries(options.globals)) {
            if (typeof v === 'string' && v.trim().length > 0) {
                mergedGlobals[k] = v;
            }
        }
    }
    if (Object.keys(mergedGlobals).length > 0) {
        settings.__globals__ = { ...mergedGlobals };
    }
    return {
        settings,
        globals: mergedGlobals,
    };
}
/**
 * Extract canonical ResponsiveLayoutControls and global token bindings from
 * Elementor container or widget settings.
 */
export function elementorSettingsToResponsiveControls(settings, options = {}) {
    if (!isPlainObject(settings)) {
        throw new ResponsiveControlError('INVALID_RESPONSIVE_CONTROL', 'Elementor settings must be a plain object.');
    }
    const target = options.target;
    const responsiveControls = {};
    const typography = {};
    if (typeof settings.typography_font_family === 'string' && settings.typography_font_family.trim().length > 0) {
        typography.fontFamily = settings.typography_font_family;
    }
    const fontSize = readResponsiveSetting(settings, ['typography_font_size'], parseCssMeasureFromElementor, 'typography.fontSize');
    if (fontSize)
        typography.fontSize = fontSize;
    const lineHeight = readResponsiveSetting(settings, ['typography_line_height'], parseCssMeasureFromElementor, 'typography.lineHeight');
    if (lineHeight)
        typography.lineHeight = lineHeight;
    const letterSpacing = readResponsiveSetting(settings, ['typography_letter_spacing'], parseCssMeasureFromElementor, 'typography.letterSpacing');
    if (letterSpacing)
        typography.letterSpacing = letterSpacing;
    const fontWeight = readResponsiveSetting(settings, ['typography_font_weight'], assertFontWeight, 'typography.fontWeight');
    if (fontWeight)
        typography.fontWeight = fontWeight;
    if (Object.keys(typography).length > 0) {
        responsiveControls.typography = typography;
    }
    const spacing = {};
    const gapKeys = target === 'widget' ? ['gap', 'flex_gap'] : ['flex_gap', 'gap'];
    const paddingKeys = target === 'widget' ? ['_padding', 'padding'] : ['padding', '_padding'];
    const marginKeys = target === 'widget' ? ['_margin', 'margin'] : ['margin', '_margin'];
    const gap = readResponsiveSetting(settings, gapKeys, parseCssMeasureFromElementor, 'spacing.gap');
    if (gap)
        spacing.gap = gap;
    const padding = readResponsiveSetting(settings, paddingKeys, parseBoxSpacingFromElementor, 'spacing.padding');
    if (padding)
        spacing.padding = padding;
    const margin = readResponsiveSetting(settings, marginKeys, parseBoxSpacingFromElementor, 'spacing.margin');
    if (margin)
        spacing.margin = margin;
    if (Object.keys(spacing).length > 0) {
        responsiveControls.spacing = spacing;
    }
    const sizing = {};
    const widthKeys = target === 'widget' ? ['_element_custom_width', 'width'] : ['width', '_element_custom_width'];
    const width = readResponsiveSetting(settings, widthKeys, parseCssMeasureFromElementor, 'sizing.width');
    if (width)
        sizing.width = width;
    const maxWidth = readResponsiveSetting(settings, ['max_width'], parseCssMeasureFromElementor, 'sizing.maxWidth');
    if (maxWidth)
        sizing.maxWidth = maxWidth;
    const minHeight = readResponsiveSetting(settings, ['min_height'], parseCssMeasureFromElementor, 'sizing.minHeight');
    if (minHeight)
        sizing.minHeight = minHeight;
    if (Object.keys(sizing).length > 0) {
        responsiveControls.sizing = sizing;
    }
    const alignment = readResponsiveSetting(settings, ['align', 'text_align'], assertAlignment, 'alignment');
    if (alignment)
        responsiveControls.alignment = alignment;
    const whiteSpace = readResponsiveSetting(settings, ['white_space', '_white_space'], assertWhiteSpace, 'whiteSpace');
    if (whiteSpace)
        responsiveControls.whiteSpace = whiteSpace;
    const globals = {};
    if (isPlainObject(settings.__globals__)) {
        for (const [k, v] of Object.entries(settings.__globals__)) {
            if (typeof v === 'string' && v.trim().length > 0) {
                globals[k] = v;
            }
        }
    }
    const tokenDependencies = parseGlobalTokenDependencies(globals);
    return {
        responsiveControls,
        globals,
        tokenDependencies,
    };
}
/**
 * Parse Elementor `__globals__` URI strings into color & typography token IDs.
 */
export function parseGlobalTokenDependencies(globals) {
    const colors = new Set();
    const typography = new Set();
    for (const [key, ref] of Object.entries(globals)) {
        if (typeof ref !== 'string' || ref.trim().length === 0)
            continue;
        const match = /^globals\/(colors|typography)\?id=(.+)$/.exec(ref.trim());
        if (match) {
            const kind = match[1];
            const tokenId = match[2].trim();
            if (tokenId.length > 0) {
                if (kind === 'colors')
                    colors.add(tokenId);
                if (kind === 'typography')
                    typography.add(tokenId);
            }
        }
        else if (/color/i.test(key)) {
            colors.add(ref.trim());
        }
        else if (/typography|font/i.test(key)) {
            typography.add(ref.trim());
        }
    }
    return {
        colors: [...colors],
        typography: [...typography],
    };
}
/**
 * Perform a full lossless roundtrip: ResponsiveLayoutControls -> Elementor settings -> ResponsiveLayoutControls.
 */
export function roundtripResponsiveControls(controls, options = {}) {
    const elementorSettings = responsiveControlsToElementorSettings(controls, options);
    const extracted = elementorSettingsToResponsiveControls(elementorSettings.settings, {
        target: options.target,
    });
    return { elementorSettings, extracted };
}
//# sourceMappingURL=responsive-controls.js.map