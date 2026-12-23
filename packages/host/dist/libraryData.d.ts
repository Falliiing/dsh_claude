export type Placement = {
    project?: string;
    group?: string;
    parent?: string;
    deleted?: boolean;
};
export type Library = Record<string, Placement>;
export type Change = {
    id: string;
    patch: Record<string, string | boolean | null> | null;
    opId?: string;
};
export declare const MAX_LIBRARY_ROWS = 10000;
/** Strict route and durable-boundary validation. */
export declare function parseLibrary(input: unknown): Library;
/** Preserve the pre-existing tolerant browser-storage behavior for legacy rows. */
export declare function readLegacyLibrary(input: unknown): Library;
export declare function parseChange(input: unknown): Change;
export declare function parseChanges(input: unknown): Change[];
export declare function applyChanges(base: Library, changes: readonly Change[]): Library;
/** Merge legacy browser fields only where the durable DSH record has none. */
export declare function mergeLegacyRows(current: Library, legacy: Library): Library;
