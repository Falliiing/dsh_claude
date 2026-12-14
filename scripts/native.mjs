import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../crates/dsh-cc-core/', import.meta.url));
const require = createRequire(import.meta.url);
const [operation = 'build', ...args] = process.argv.slice(2);
const triple = execFileSync('rustc', ['-vV'], { cwd, encoding: 'utf8' }).match(/^host: (\S+)/m)[1];
const temp = realpathSync(tmpdir());
let lib;
try {
  // napi-rs checks LIBNODE_PATH on MinGW even with dynamic N-API symbols.
  // Use the current Node executable's exports only for linking. No global DLLs.
  if (triple.endsWith('windows-gnu') && !process.env.LIBNODE_PATH) {
    lib = mkdtempSync(join(temp, 'dsh-cc-link-'));
    copyFileSync(process.execPath, join(lib, 'libnode.dll'));
  }
  const env = lib ? { ...process.env, LIBNODE_PATH: lib } : process.env;
  const options = { cwd, env, stdio: 'inherit' };
  if (operation === 'build') {
    const cli = join(dirname(require.resolve('@napi-rs/cli/package.json')), 'cli.mjs');
    execFileSync(process.execPath, [cli, 'build', '--target', triple, '--platform', '--no-js', ...args], options);
  } else {
    execFileSync('cargo', [operation, ...args], options);
  }
} finally {
  if (lib && dirname(lib) === temp && realpathSync(lib) === lib) rmSync(lib, { recursive: true });
}
