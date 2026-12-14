/** Per-live-session filesystem observations used by this plugin's Edit tool. */
export class SessionStateStore {
  private readonly reads = new Map<string, Map<string, string>>();

  recordRead(sessionId: string, targetKey: string, version: string): void {
    let sessionReads = this.reads.get(sessionId);
    if (sessionReads === undefined) {
      sessionReads = new Map();
      this.reads.set(sessionId, sessionReads);
    }
    sessionReads.set(targetKey, version);
  }

  readVersion(sessionId: string, targetKey: string): string | undefined {
    return this.reads.get(sessionId)?.get(targetKey);
  }

  disposeSession(sessionId: string): void {
    this.reads.delete(sessionId);
  }

  clear(): void {
    this.reads.clear();
  }
}
