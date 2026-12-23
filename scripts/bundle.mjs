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
const copy = (file, from = file) => {
  const source = join(root, from);
  const target = output(file);
  // The active Windows host maps the native library. Leave unchanged files alone.
  if (existsSync(target) && readFileSync(source).equals(readFileSync(target))) return;
  copyFileSync(source, target);
};
for (const file of ['client.js', 'client.js.map', 'icon.svg', 'src/claude.svg', 'README.md', 'PLUGIN.md', 'locale/en.json', 'locale/zh.json',
  'licenses/Geist.txt', 'licenses/NationalPark.txt', 'licenses/Newsreader.txt', 'licenses/Phosphor.txt', 'licenses/Marked.txt', pkg.dsh.bundle.patch,
  `${nativeDir}/index.js`, ...binaries]) copy(file);
// Ship only modules with a current source file, including worker entry points.
const sourceDir = join(root, 'packages/host/src');
for (const name of readdirSync(sourceDir, { recursive: true }).sort()) {
  if (name.endsWith('.ts') && !name.endsWith('.d.ts')) copy(join('packages/host/dist', name.slice(0, -3) + '.js'));
}
const compiler = 'node_modules/typescript-host';
const vendor = 'packages/host/vendor';
copy(vendor + '/typescript.cjs', compiler + '/lib/typescript.js');
for (const name of readdirSync(join(root, compiler, 'lib'))) {
  if (/^lib(?:\.[a-z0-9.]+)?\.d\.ts$/i.test(name)) copy(vendor + '/' + name, compiler + '/lib/' + name);
}
copy('licenses/TypeScript.txt', compiler + '/LICENSE.txt');
copy('licenses/TypeScript-ThirdParty.txt', compiler + '/ThirdPartyNoticeText.txt');
json(`${nativeDir}/package.json`, { type: 'commonjs', main: './index.js' });
json('package.json', manifest);
if (!binaries.length) {
  console.warn('No native binaries found; the package will use DSH built-in search and omit native-only APIs.');
}
console.log(`DSH plugin directory: ${dest} (${binaries.length} native binar${binaries.length === 1 ? 'y' : 'ies'})`);
