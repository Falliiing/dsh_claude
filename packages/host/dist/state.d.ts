/** Per-live-session filesystem observations used by this plugin's Edit tool. */
export declare class SessionStateStore {
    private readonly reads;
    recordRead(sessionId: string, targetKey: string, version: string): void;
    readVersion(sessionId: string, targetKey: string): string | undefined;
    disposeSession(sessionId: string): void;
    clear(): void;
}
