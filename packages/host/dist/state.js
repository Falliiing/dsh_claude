/** Per-live-session filesystem observations used by this plugin's Edit tool. */
export class SessionStateStore {
    reads = new Map();
    recordRead(sessionId, targetKey, version) {
        let sessionReads = this.reads.get(sessionId);
        if (sessionReads === undefined) {
            sessionReads = new Map();
            this.reads.set(sessionId, sessionReads);
        }
        sessionReads.set(targetKey, version);
    }
    readVersion(sessionId, targetKey) {
        return this.reads.get(sessionId)?.get(targetKey);
    }
    disposeSession(sessionId) {
        this.reads.delete(sessionId);
    }
    clear() {
        this.reads.clear();
    }
}
//# sourceMappingURL=state.js.map