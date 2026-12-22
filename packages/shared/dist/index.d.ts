/** Low-level data contracts shared by the Host package and native core. */
export interface SearchMatch {
    path: string;
    line: number;
    column: number;
    content: string;
}
export interface DiffLine {
    type: 'context' | 'add' | 'del';
    content: string;
    highlights?: Array<[number, number]>;
}
export interface DiffHunk {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: DiffLine[];
}
/** Permission behavior for this plugin's own tools. DSH policy still runs afterward. */
export type PermissionMode = 'default' | 'auto-edit' | 'plan' | 'bypass';
/** Tool effect category used by the plugin-local permission gate. */
export type ToolKind = 'readonly' | 'mutable';
