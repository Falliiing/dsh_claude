import type { Context } from '@deepseek-ai/cordis';
/** The plugin's own managed library, never a user or project skill root. */
export declare function managedSkillRoot(): string;
/**
 * Register the managed provider and the owner-only route when DSH mounts the
 * matching services. Missing services leave the plugin's tools unaffected.
 */
export declare function registerSkillRoute(ctx: Context): void;
