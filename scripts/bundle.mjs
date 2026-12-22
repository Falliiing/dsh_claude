// Build a standalone directory for DSH's local directory installer. Do not copy
// development manifests, node_modules, credentials, test data or Cargo caches.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
// Prepare and test an independent release without hot-reloading the active desktop.
const dest = process.env.CLAUDE_BUILD_DIR ? resolve(process.env.CLAUDE_BUILD_DIR) : join(root, 'release');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const nativeDir = 'crates/dsh-cc-core';
const binaries = readdirSync(join(root, nativeDir), { withFileTypes: true })
  .filter(entry => entry.isFile() && /^dsh-cc-core\.[a-z0-9-]+\.node$/.test(entry.name))
  .map(entry => `${nativeDir}/${entry.name}`)
  .sort();

function output(relative) {
  const path = join(dest, relative);
  mkdirSync(dirname(path), { recursive: true });
  if (realpathSync(dirname(path)) !== dirname(path) || (existsSync(path) && realpathSync(path) !== path)) {
    throw new Error(`Refusing redirected output ${path}`);
  }
  return path;
}
const manifest = { ...pkg };
for (const key of ['scripts', 'devDependencies', 'packageManager', 'files']) delete manifest[key];
const json = (file, data) => writeFileSync(output(file), JSON.stringify(data, null, 2) + '\n');
const copy = file => {
  const source = join(root, file);
  const target = output(file);
  // The active Windows host maps the native library. Leave unchanged files alone.
  if (existsSync(target) && readFileSync(source).equals(readFileSync(target))) return;
  copyFileSync(source, target);
};
for (const file of ['client.js', 'icon.svg', 'src/claude.svg', 'README.md', 'locale/en.json', 'locale/zh.json',
  'licenses/Geist.txt', 'licenses/NationalPark.txt', 'licenses/Newsreader.txt', 'licenses/Phosphor.txt', 'licenses/Marked.txt', pkg.dsh.bundle.patch,
  `${nativeDir}/index.js`, ...binaries]) copy(file);
for (const module of ['index', 'config', 'consoleEnv', 'workflow', 'splash', 'state', 'permissions', 'native', 'skillRoute', 'github', 'tools/index', 'tools/runtime',
  'tools/read', 'tools/edit', 'tools/search', 'tools/bash', 'tools/subagent']) {
  copy(`packages/host/dist/${module}.js`);
}
json(`${nativeDir}/package.json`, { type: 'commonjs', main: './index.js' });
json('package.json', manifest);
if (!binaries.length) {
  console.warn('No native binaries found; the package will use DSH built-in search and omit native-only APIs.');
}
console.log(`DSH plugin directory: ${dest} (${binaries.length} native binar${binaries.length === 1 ? 'y' : 'ies'})`);
