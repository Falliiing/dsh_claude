import type { Context } from '@deepseek-ai/cordis';
type Change = {
    path?: unknown;
    before?: unknown;
    after?: unknown;
};
/** Reuse the successful provider result. Never send the snapshots back to the model. */
export declare function rememberEdit(ctx: Context, sessionId: string, change: Change): void;
/** DSH owns both the profile storage and the owner-only request transport.
 * The optional service stays cold until an actual edit or an explicit history request. */
export declare function registerHistory(ctx: Context): (id: string) => Promise<void>;
export {};
