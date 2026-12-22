export const DEFAULT_CONFIG = Object.freeze({
    enableNativeSearch: true,
    defaultPermissionMode: 'default',
});
const MODES = new Set(['default', 'auto-edit', 'plan', 'bypass']);
/** Apply defaults and reject malformed Loader/direct-apply inputs consistently. */
export function resolveConfig(input = {}) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new TypeError('claude-code config must be an object');
    }
    const value = input;
    const enableNativeSearch = value.enableNativeSearch ?? DEFAULT_CONFIG.enableNativeSearch;
    const defaultPermissionMode = value.defaultPermissionMode ?? DEFAULT_CONFIG.defaultPermissionMode;
    if (typeof enableNativeSearch !== 'boolean') {
        throw new TypeError('enableNativeSearch must be a boolean');
    }
    if (typeof defaultPermissionMode !== 'string' || !MODES.has(defaultPermissionMode)) {
        throw new TypeError('defaultPermissionMode must be default, auto-edit, plan, or bypass');
    }
    return { enableNativeSearch, defaultPermissionMode: defaultPermissionMode };
}
//# sourceMappingURL=config.js.map