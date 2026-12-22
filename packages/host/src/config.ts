/** Host-only configuration. Defaults are applied here without a runtime schema dependency. */
import type { PermissionMode } from '@dsh-external/cc-shared';

export interface Config {
  /** Enable the optional Rust-backed Grep/Glob tools when the native module exists. */
  enableNativeSearch: boolean;
  /** Initial permission gate for tools owned by this plugin. */
  defaultPermissionMode: PermissionMode;
}

export const DEFAULT_CONFIG: Readonly<Config> = Object.freeze({
  enableNativeSearch: true,
  defaultPermissionMode: 'default',
});

const MODES = new Set<PermissionMode>(['default', 'auto-edit', 'plan', 'bypass']);

/** Apply defaults and reject malformed Loader/direct-apply inputs consistently. */
export function resolveConfig(input: unknown = {}): Config {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('claude-code config must be an object');
  }
  const value = input as Record<string, unknown>;
  const enableNativeSearch = value.enableNativeSearch ?? DEFAULT_CONFIG.enableNativeSearch;
  const defaultPermissionMode = value.defaultPermissionMode ?? DEFAULT_CONFIG.defaultPermissionMode;
  if (typeof enableNativeSearch !== 'boolean') {
    throw new TypeError('enableNativeSearch must be a boolean');
  }
  if (typeof defaultPermissionMode !== 'string' || !MODES.has(defaultPermissionMode as PermissionMode)) {
    throw new TypeError('defaultPermissionMode must be default, auto-edit, plan, or bypass');
  }
  return { enableNativeSearch, defaultPermissionMode: defaultPermissionMode as PermissionMode };
}
