// Build a standalone directory for DSH's local directory installer. Do not copy
// development manifests, node_modules, credentials, test data or Cargo caches.
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const dest = join(root, 'release');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const require = createRequire(import.meta.url);
const nativeDir = 'crates/dsh-cc-core';
const native = require(join(root, nativeDir));
const binary = Object.keys(require.cache).find(file => file.endsWith('.node') && require.cache[file].exports === native);
if (!binary || dirname(binary) !== join(root, nativeDir)) throw new Error('Build the local native addon first');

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
for (const file of ['client.js', 'icon.svg', 'README.md', 'locale/en.json', 'locale/zh.json',
  'licenses/Geist.txt', 'licenses/Newsreader.txt', 'licenses/Phosphor.txt', 'licenses/Marked.txt', pkg.dsh.bundle.patch,
  `${nativeDir}/index.js`, binary.slice(root.length + 1)]) copy(file);
for (const module of ['index', 'config', 'state', 'permissions', 'native', 'skillRoute', 'github', 'tools/index', 'tools/runtime',
  'tools/read', 'tools/edit', 'tools/search', 'tools/bash', 'tools/subagent']) {
  copy(`packages/host/dist/${module}.js`);
}
json(`${nativeDir}/package.json`, { type: 'commonjs', main: './index.js' });
json('package.json', manifest);
console.log(`DSH plugin directory: ${dest}`);
