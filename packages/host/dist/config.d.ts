/** Host-only configuration. Defaults are applied here without a runtime schema dependency. */
import type { PermissionMode } from '@dsh-external/cc-shared';
export interface Config {
    /** Enable the optional Rust-backed Grep/Glob tools when the native module exists. */
    enableNativeSearch: boolean;
    /** Initial permission gate for tools owned by this plugin. */
    defaultPermissionMode: PermissionMode;
}
export declare const DEFAULT_CONFIG: Readonly<Config>;
/** Apply defaults and reject malformed Loader/direct-apply inputs consistently. */
export declare function resolveConfig(input?: unknown): Config;
