// All writes, including checkpoints, are confined to a unique test directory.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import native from '../crates/dsh-cc-core/index.js';

const temp = realpathSync(tmpdir());
const dir = mkdtempSync(join(temp, 'dsh-cc-smoke-'));
const root = join(dir, 'work');
const savedHome = process.env.DSH_HOME;
process.env.DSH_HOME = join(dir, 'home');
after(() => {
  if (savedHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = savedHome;
  assert.equal(dirname(realpathSync(dir)), temp);
  assert.equal(realpathSync(dir), dir);
  rmSync(dir, { recursive: true });
});
mkdirSync(join(root, 'src'), { recursive: true });
const file = join(root, 'src', 'item.ts');
writeFileSync(file, 'hello world  \r\nhello there\r\n');
writeFileSync(join(root, '.gitignore'), 'ignore.ts\n');
writeFileSync(join(root, '.dshignore'), 'omit.ts\n');
for (const name of ['ignore.ts', 'omit.ts']) writeFileSync(join(root, name), 'hello');

test('ignore rules and relative paths', async () => {
  assert.deepEqual(await native.fastGlob(root, '**/*.ts'), ['src/item.ts']);
  assert.equal(await native.rebuildFileIndex(root), 1);
  assert.deepEqual(native.fuzzyMatchFiles('item'), ['src/item.ts']);
});
test('grep reports line and byte column without dropping spaces', async () => {
  const result = await native.fastGrep(root, 'world', '*.ts', 1);
  assert.deepEqual(result, [{path: 'src/item.ts', line: 1, column: 7, content: 'hello world  '}]);
  await assert.rejects(native.fastGrep(root, '['));
});
test('zero limits return no files, hits, or stale index entries', async () => {
  assert.deepEqual(await native.fastGlob(root, '*.ts', 0), []);
  assert.deepEqual(await native.fastGrep(root, 'hello', undefined, 0), []);
  assert.equal(await native.rebuildFileIndex(root, 0), 0);
  assert.deepEqual(native.fuzzyMatchFiles('item'), []);
});
test('invalid and ambiguous replacements leave the original intact', async () => {
  const before = readFileSync(file);
  await assert.rejects(native.atomicEditAndDiff(file, '', 'x', true), /oldStr/);
  await assert.rejects(native.atomicEditAndDiff(file, 'hello', 'x'), /唯一/);
  assert.deepEqual(readFileSync(file), before);
});
test('atomic edit, CRLF and JS highlight offsets', async () => {
  writeFileSync(file, '😀 const token = 1\r\n');
  const [hunk] = await native.atomicEditAndDiff(file, '1', '2');
  const add = hunk.lines.find(row => row.type === 'add');
  assert.equal(add.content, '😀 const token = 2');
  assert.ok(add.highlights.some(range => add.content.slice(...range) === '2'));
  assert.equal(readFileSync(file, 'utf8'), '😀 const token = 2\r\n');
});
test('distinct snapshot IDs, restore and session separation', async () => {
  const ids = await Promise.all(Array.from({length: 5}, () => native.createCheckpoint('local', [file])));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(await native.listCheckpoints('local'), [...ids].sort());
  assert.deepEqual(await native.listCheckpoints('other'), []);
  writeFileSync(file, 'change');
  assert.deepEqual(await native.restoreCheckpoint('local', ids[0]), [file]);
  assert.equal(readFileSync(file, 'utf8'), '😀 const token = 2\r\n');
  await assert.rejects(native.listCheckpoints('../other'));
  await assert.rejects(native.restoreCheckpoint('local', '../x'));
});
test('a corrupt second snapshot object prevents either restore', async () => {
  const second = join(root, 'second');
  writeFileSync(second, 'second');
  const id = await native.createCheckpoint('check', [file, second]);
  const base = join(dir, 'home', 'checkpoints', 'check');
  const data = JSON.parse(readFileSync(join(base, 'manifests', `${id}.json`), 'utf8'));
  assert.match(data.entries[1].hash, /^[0-9a-f]{64}$/);
  writeFileSync(join(base, 'objects', data.entries[1].hash), 'broken');
  writeFileSync(file, 'keep');
  await assert.rejects(native.restoreCheckpoint('check', id), /完整性/);
  assert.equal(readFileSync(file, 'utf8'), 'keep');
});
const frame = (text, cols = 8) => native.diffScreenBuffers(Buffer.from(text), cols, 1).toString();
test('incremental patch restores color and skips unchanged frames', () => {
  frame('text 0 0 10,20,30 - 1 hello');
  const patch = frame('text 0 0 10,20,30 - 1 hellp');
  assert.ok(patch.startsWith('\x1b[?2026h\x1b[1;5H') && patch.includes('\x1b[38;2;10;20;30mp') && patch.endsWith('\x1b[?2026l'));
  assert.equal(frame('text 0 0 10,20,30 - 1 hellp'), '');
});
test('grapheme clusters, right-edge clipping, overlap and resize', () => {
  frame('text 0 0 - - 0 文👩‍💻éa');
  assert.ok(frame('text 0 0 - - 0 文👩‍💻éb').includes('\x1b[1;6H'));
  assert.ok(!frame('text 0 0 - - 0 ab文', 3).includes('文'));
  assert.ok(!frame('text 0 0 - - 0 文\ntext 1 0 - - 0 b', 5).includes('文'));
  assert.ok(frame('text 0 0 - - 0 A', 2).includes('A'));
});
test('reject invalid dimensions and encoding', () => {
  assert.throws(() => frame('', 0));
  assert.throws(() => frame('', 0xffffffff));
  assert.throws(() => native.diffScreenBuffers(Buffer.from([255]), 4, 1));
});
