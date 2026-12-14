import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
let cached;
let lastError;
export function loadNative() {
    if (cached)
        return cached;
    try {
        const path = fileURLToPath(new URL('../../../crates/dsh-cc-core/index.js', import.meta.url));
        const core = require(path);
        if (typeof core.fastGlob !== 'function' || typeof core.fastGrep !== 'function')
            throw new Error('Unsupported core');
        return cached = core;
    }
    catch (error) {
        lastError = error;
        return null;
    }
}
export function requireNative() {
    const core = loadNative();
    if (!core)
        throw new Error('请先执行 pnpm run build:native 构建原生模块。', { cause: lastError });
    return core;
}
//# sourceMappingURL=native.js.map