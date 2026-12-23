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
    write: false, target: 'es2022', minify: true, sourcemap: true,
    lib: { entry: 'src/plugin.tsx', formats: ['cjs'] },
    rolldownOptions: { external: ['react', 'react/jsx-runtime'], output: { exports: 'named' } },
  },
});
const files = (Array.isArray(result) ? result : [result]).flatMap(output => output.output);
const chunks = files.filter(file => file.type === 'chunk');
const maps = files.filter(file => file.type === 'asset' && file.fileName.endsWith('.map'));
if (chunks.length !== 1 || chunks[0].dynamicImports.length || maps.length !== 1) {
  throw new Error('The client must build as a single module with embedded styles and one source map.');
}
const chunk = chunks[0];
const bundle = `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory(require){
const module = {exports:{}}, exports = module.exports;
${chunk.code}
return module.exports;
}});\n`;
await writeFile(new URL('client.js', import.meta.url), bundle + '//# sourceMappingURL=client.js.map\n');
await writeFile(new URL('client.js.map', import.meta.url), maps[0].source);
console.log(`Built ${pkg.name}/client (${Buffer.byteLength(bundle)} bytes)`);
