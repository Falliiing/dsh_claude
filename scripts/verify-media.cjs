// DSH Desktop's Electron in Node mode: verify-media.cjs [directory containing img1.png and img2.png].
// All fixture generation is in memory. Only the local attachment service writes to a fresh temporary home.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');

const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const dimensions = ({ width, height }) => `${width}x${height}`;

// A valid one-page PDF, including its cross-reference table, without any external tooling.
function pdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 100 100] >>',
  ];
  let data = '%PDF-1.4\n';
  const xref = ['0000000000 65535 f '];
  for (const object of objects) {
    xref.push(`${String(data.length).padStart(10, '0')} 00000 n `);
    data += `${xref.length - 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${data}xref\n0 ${xref.length}\n${xref.join('\n')}\ntrailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`);
}

function fileSamples(zipSync) {
  const text = Buffer.from('DSH 本地附件 · UTF-8\r\n');
  const docx = zipSync({
    '[Content_Types].xml': Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DSH</w:t></w:r></w:p></w:body></w:document>'),
  });
  return Object.entries({
    'sample.txt': text, 'sample.pdf': pdf(), 'sample.zip': zipSync({'sample.txt': text}), 'sample.docx': docx,
    'data.csv': Buffer.from('item,count\r\nsample,2\r\n'), 'data.json': Buffer.from('{"ok":true}'),
    'empty.txt': Buffer.alloc(0), 'multi-chunk.bin': Buffer.alloc(160 * 1024 + 7, 'DSH\0'),
  });
}

async function* chunks(data) {
  for (let i = 0; i < data.length; i += 8191) yield data.subarray(i, i + 8191);
}

async function verify(home, directory) {
  const load = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const attachment = '@deepseek-ai/dsh-attachment-local';
  const { LocalAttachmentStore } = load(attachment);
  const sharp = createRequire(load.resolve(attachment))('sharp');
  const { zipSync } = load('fflate');
  const { Context } = load('@deepseek-ai/cordis');
  console.log(`Electron ${process.versions.electron}, ${attachment} ${load(attachment + '/package.json').version}, sharp ${sharp.versions.sharp}`);
  const sources = ['img1.png', 'img2.png'].map(name => {
    const file = path.join(directory, name);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.size > 0 && stat.size <= 50 * 1024 * 1024, `${name}: expected a regular PNG up to 50 MiB`);
    const data = fs.readFileSync(file);
    return { name, mediaType:'image/png', data, originalHash:hash(data), mtime:stat.mtimeMs };
  });
  const images = sources.map(({name,mediaType,data}) => ({name, mediaType, data}));
  for (const format of ['png', 'jpeg', 'webp', 'gif']) {
    const channels = format === 'jpeg' ? 3 : 4;
    const data = await sharp({create:{width:64,height:32,channels,background:{r:10,g:85,b:200,alpha:0.6}}})
      .toFormat(format).toBuffer();
    images.push({ name:`sample.${format}`, mediaType:`image/${format}`, data });
  }
  const files = fileSamples(zipSync);
  const root = path.join(home, 'attachments', 'v1');
  async function mounted(test) {
    const ctx = new Context();
    try {
      await ctx.plugin(LocalAttachmentStore, { dshHome: home });
      assert.equal(ctx.attachments.root, root, 'Refusing a store outside the isolated home');
      return await test(ctx.attachments);
    } finally { await ctx.fiber.dispose(); }
  }
  const { imageRefs, fileRefs } = await mounted(async store => {
    const imageRefs = await store.saveImages(images);
    assert.equal(imageRefs.length, images.length);
    await assert.rejects(store.validateImage({...images[0],mediaType:'image/jpeg'}), {code:'IMAGE_TYPE_MISMATCH'});
    const fileRefs = [];
    for (const [name,data] of files) {
      const ref = await store.saveFileStream({name, data:chunks(data)});
      assert.equal(ref.name,name);
      assert.equal(ref.bytes,data.length);
      assert.equal(ref.attachmentId,hash(data));
      fileRefs.push(ref);
    }
    const mixed = [{type:'text',text:'Local fixture'},
      ...imageRefs.map((ref,i)=>({type:'image',attachment:ref,encodedBytes:images[i].data.length})),
      ...fileRefs.map(attachment=>({type:'file',attachment}))];
    const admitted = await store.admitPromptContent(mixed);
    assert.deepEqual(admitted, mixed.map(({encodedBytes, ...part}) => part));
    return {imageRefs, fileRefs};
  });
  await mounted(async store => {
    for (const [i,ref] of imageRefs.entries()) {
      const source = images[i];
      const {data,ref:readRef} = await store.readImage(ref);
      assert.deepEqual(readRef,ref);
      assert.equal(ref.name,source.name);
      assert.equal(ref.attachmentId,hash(data));
      assert.equal(ref.bytes,data.byteLength);
      assert.equal(path.dirname(path.dirname(store.imageHostPath(ref))),path.join(root,'objects'));
      const info = await sharp(data).metadata();
      assert.equal(ref.mediaType,`image/${info.format}`);
      assert.equal(dimensions(ref),dimensions(info));
      const original = await sharp(source.data).metadata();
      assert.equal(dimensions(ref.originalDimensions ?? ref), dimensions(original.autoOrient ?? original));
      const target = { width:128, height:128, maxImageBytes:128*1024, imageTargetBytes:64*1024 };
      const scaled = await store.readImageRequest(ref,target);
      assert.ok(scaled.width<=target.width && scaled.height<=target.height && scaled.bytes<=target.maxImageBytes);
      assert.equal(scaled.bytes,scaled.data.byteLength);
      assert.equal(dimensions(await sharp(scaled.data).metadata()),dimensions(scaled));
      const cached = await store.readImageRequest(ref,target);
      assert.equal(cached.variantId,scaled.variantId);
      assert.equal(hash(cached.data),hash(scaled.data));
      const mode = hash(source.data) === ref.attachmentId ? 'same bytes' : 'normalized';
      console.log(`PASS ${ref.name}: ${source.data.length} B -> ${ref.bytes} B ${info.format} ${dimensions(ref)} (${mode}); projection ${dimensions(scaled)}`);
    }
    for (const [i,ref] of fileRefs.entries()) {
      const data = files[i][1];
      const filename = store.fileHostPath(ref);
      assert.equal(path.dirname(path.dirname(path.dirname(filename))),path.join(root,'files'));
      assert.equal(path.basename(filename),ref.name);
      let pos = 0;
      for await (const block of store.readFileStream(ref)) {
        assert.ok(Buffer.from(block).equals(data.subarray(pos,pos + block.byteLength)), `Changed file data: ${ref.name}`);
        pos += block.byteLength;
      }
      assert.equal(pos,ref.bytes);
    }
    console.log(`PASS ${fileRefs.length} exact file round trips: ${fileRefs.map(ref=>ref.name).join(', ')}`);
  });
  for (const { name, originalHash, mtime } of sources) {
    const file = path.join(directory,name);
    assert.equal(hash(fs.readFileSync(file)),originalHash);
    assert.equal(fs.statSync(file).mtimeMs,mtime);
  }
  console.log('PASS remount, mixed prompt admission, cached image projections, MIME mismatch rejection, source hashes and modification times');
}

async function main() {
  if (!process.versions.electron || !process.env.DSH_INSTALL_DIR) throw Error('Use DSH Desktop Electron with ELECTRON_RUN_AS_NODE=1 and DSH_INSTALL_DIR');
  if (process.argv.length>3) throw Error('Usage: verify-media.cjs [screenshot directory]');
  const directory = fs.realpathSync(path.resolve(process.argv[2] || path.join(__dirname,'..','..','img')));
  const parent = fs.realpathSync(os.tmpdir());
  const prefix = 'dsh-attachment-check-';
  const home = fs.mkdtempSync(path.join(parent,prefix));
  try {
    // Explicit storage and cache roots only. Never initialize the DSH application or a profile.
    process.env.DSH_HOME = home;
    delete process.env.DSH_PROFILE_DIR;
    delete process.env.DSH_PROFILE;
    await verify(home,directory);
  } finally {
    assert.equal(path.dirname(home),parent);
    assert.ok(path.basename(home).startsWith(prefix));
    assert.equal(fs.realpathSync(home),home);
    // DSH deliberately publishes read-only attachment objects and aliases. On Windows
    // remove that attribute only within this run's private directory before unlinking.
    if (process.platform === 'win32') {
      for (const item of fs.readdirSync(home,{recursive:true,withFileTypes:true})) {
        if (!item.isFile()) continue;
        const file = path.join(item.parentPath,item.name);
        assert.ok(fs.realpathSync(file).startsWith(home + path.sep));
        fs.chmodSync(file,0o600);
      }
    }
    fs.rmSync(home,{recursive:true,maxRetries:3,retryDelay:100});
    assert.ok(!fs.existsSync(home));
    console.log('PASS temporary attachment home removed');
  }
}
main().catch(error=>{console.error(`FAIL ${error.code || error.name}: ${error.message}`);process.exitCode=1;});
