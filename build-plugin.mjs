import { build } from 'vite';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const pkg = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
if (pkg.name !== '@dsh-external/claude-code' || pkg.exports['./client'] !== './client.js') {
  throw new Error('Expected the merged Claude plugin manifest at the repository root.');
}

// Keep application startup out of the plugin. The DSH loader provides its React instance.
const result = await build({
  configFile: false, root, publicDir: false, define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false, target: 'es2022', minify: true,
    lib: { entry: 'src/plugin.tsx', formats: ['cjs'] },
    rolldownOptions: { external: ['react', 'react/jsx-runtime'], output: { exports: 'named' } },
  },
});
const files = (Array.isArray(result) ? result : [result]).flatMap(output => output.output);
if (files.length !== 1 || files[0].type !== 'chunk' || files[0].dynamicImports.length) {
  throw new Error('The client must build as a single module with embedded styles.');
}
const bundle = `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory(require){
const module = {exports:{}}, exports = module.exports;
${files[0].code}
return module.exports;
}});\n`;
await writeFile(new URL('client.js', import.meta.url), bundle);
console.log(`Built ${pkg.name}/client (${Buffer.byteLength(bundle)} bytes)`);
