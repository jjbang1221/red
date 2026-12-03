#!/usr/bin/env node
/**
 * 从 luding.glb 提取单个红军战士，导出为独立干净的 GLB（供 Tripo 自动绑骨）。
 *
 * 关键点：luding.glb 用 EXT_meshopt_compression 压缩顶点，且没有内嵌 fallback 裸数据。
 * 本脚本用项目自带的 assets/vendor/meshopt_decoder.js 解码压缩数据，
 * 再重组成一个不压缩、只含目标人物的标准 GLB。
 *
 * 用法：
 *   node tools/extract_soldier.mjs                  # 李满仓（节点 94）
 *   node tools/extract_soldier.mjs --suffix .001    # 第二名红军
 *   node tools/extract_soldier.mjs --list           # 列出所有红军
 *   node tools/extract_soldier.mjs --no-texture     # 只导几何（绑定最稳，文件最小）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from '../assets/vendor/meshopt_decoder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'assets', 'models', 'landscapes', 'luding.glb');
const OUT_DIR = path.join(ROOT, 'assets', 'models', 'agents');
const BASE_NAME = 'People supplied marcher-male';

function readGlb(file) {
  const buf = fs.readFileSync(file);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== 0x46546c67) throw new Error('不是合法 GLB: ' + file);
  let off = 12;
  const jlen = dv.getUint32(off, true); const jtype = dv.getUint32(off + 4, true); off += 8;
  if (jtype !== 0x4e4f534a) throw new Error('第一个 chunk 不是 JSON');
  const json = JSON.parse(buf.subarray(off, off + jlen).toString('utf8')); off += jlen;
  const blen = dv.getUint32(off, true); const btype = dv.getUint32(off + 4, true); off += 8;
  if (btype !== 0x004e4942) throw new Error('第二个 chunk 不是 BIN');
  const bin = buf.subarray(off, off + blen);
  return { json, bin };
}

function writeGlb(file, json, bin) {
  const js = Buffer.from(JSON.stringify(json), 'utf8');
  const jsPad = Buffer.alloc((4 - (js.length % 4)) % 4, 0x20);
  const binPad = Buffer.alloc((4 - (bin.length % 4)) % 4, 0);
  const total = 12 + 8 + js.length + jsPad.length + 8 + bin.length + binPad.length;
  const out = Buffer.alloc(total);
  let o = 0;
  out.writeUInt32LE(0x46546c67, o); o += 4;
  out.writeUInt32LE(2, o); o += 4;
  out.writeUInt32LE(total, o); o += 4;
  out.writeUInt32LE(js.length + jsPad.length, o); o += 4;
  out.writeUInt32LE(0x4e4f534a, o); o += 4;
  js.copy(out, o); o += js.length; jsPad.copy(out, o); o += jsPad.length;
  out.writeUInt32LE(bin.length + binPad.length, o); o += 4;
  out.writeUInt32LE(0x004e4942, o); o += 4;
  bin.copy(out, o); o += bin.length; binPad.copy(out, o);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out);
}

function collectTextureIndices(material, set) {
  for (const k of ['normalTexture', 'emissiveTexture', 'occlusionTexture'])
    if (material[k]) set.add(material[k].index);
  const pbr = material.pbrMetallicRoughness || {};
  for (const k of ['baseColorTexture', 'metallicRoughnessTexture'])
    if (pbr[k]) set.add(pbr[k].index);
}

async function extract(doc, bin, suffix, withTexture) {
  await MeshoptDecoder.ready;
  const targetName = BASE_NAME + suffix;
  const nodeIndex = doc.nodes.findIndex(n => n.name === targetName);
  if (nodeIndex < 0) throw new Error('找不到节点: ' + targetName);
  const node = doc.nodes[nodeIndex];
  const prims = doc.meshes[node.mesh].primitives;
  console.log(`  目标节点: index=${nodeIndex} name=${targetName}`);
  console.log(`  网格: ${prims.length} 个部件`);

  const accessors = new Set(), materials = new Set();
  for (const p of prims) {
    Object.values(p.attributes).forEach(a => accessors.add(a));
    if (p.indices !== undefined) accessors.add(p.indices);
    if (p.material !== undefined) materials.add(p.material);
  }
  const textures = new Set();
  if (withTexture) for (const m of materials) collectTextureIndices(doc.materials[m], textures);
  const images = new Set();
  if (withTexture) for (const t of textures) {
    const tex = doc.textures[t];
    if (tex.extensions?.EXT_texture_webp) images.add(tex.extensions.EXT_texture_webp.source);
    if (tex.source !== undefined) images.add(tex.source);
  }

  // 收集需要重建的 bufferView，取压缩源来自 EXT_meshopt_compression.buffer
  const viewKinds = new Map(); // oldViewIndex -> {kind, srcBuffer}
  const accessorViews = new Map();
  for (const a of accessors) {
    const acc = doc.accessors[a];
    if (acc.bufferView === undefined) continue;
    const view = doc.bufferViews[acc.bufferView];
    const ext = view.extensions?.EXT_meshopt_compression;
    viewKinds.set(acc.bufferView, { kind: 'vertex', srcBuffer: ext ? ext.buffer : view.buffer });
    accessorViews.set(a, acc.bufferView);
  }
  if (withTexture) for (const i of images) {
    const img = doc.images[i];
    if (img.bufferView !== undefined) {
      viewKinds.set(img.bufferView, { kind: 'image', srcBuffer: doc.bufferViews[img.bufferView].buffer });
    }
  }

  // 定位各源 buffer 在 BIN chunk 中的偏移（GLB 只有一个 BIN chunk 串接所有 buffer）
  const binOffsets = [];
  let accOffset = 0;
  for (const b of doc.buffers) { binOffsets.push(accOffset); accOffset += b.byteLength; }

  const newBinParts = [];
  const newViews = [];
  const viewMap = new Map();
  let newOffset = 0;
  for (const old of [...viewKinds.keys()].sort((a, b) => a - b)) {
    const info = viewKinds.get(old);
    const srcView = doc.bufferViews[old];
    const ext = srcView.extensions?.EXT_meshopt_compression;
    let data;
    if (info.kind === 'vertex' && ext) {
      // meshopt 压缩数据：按扩展里的 offset/length 从源 buffer 取，解码到裸数据
      const srcBufOffset = binOffsets[info.srcBuffer] + ext.byteOffset;
      const compressed = bin.subarray(srcBufOffset, srcBufOffset + ext.byteLength);
      const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[srcView.typeOf || 'VEC3'];
      // 从使用该 view 的 accessor 推断 count / componentType / type
      let count = ext.count, componentType = 5126, type = 'VEC3';
      for (const [ai, vi] of accessorViews) {
        if (vi === old) {
          const a = doc.accessors[ai];
          count = a.count; componentType = a.componentType; type = a.type;
          break;
        }
      }
      const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
      const stride = components * (componentType === 5126 ? 4 : componentType === 5123 ? 2 : 1);
      const target = new Uint8Array(count * stride);
      MeshoptDecoder.decodeGltfBuffer(target, count, stride, compressed, ext.mode, ext.filter);
      data = Buffer.from(target.buffer, target.byteOffset, target.byteLength);
    } else {
      const srcBufOffset = binOffsets[info.srcBuffer] + (ext ? ext.byteOffset : (srcView.byteOffset || 0));
      const length = ext ? ext.byteLength : srcView.byteLength;
      data = Buffer.from(bin.subarray(srcBufOffset, srcBufOffset + length));
    }
    while (newOffset % 4) { newBinParts.push(Buffer.from([0])); newOffset++; }
    const nv = { buffer: 0, byteOffset: newOffset, byteLength: data.length };
    if (srcView.target) nv.target = srcView.target;
    newViews.push(nv);
    viewMap.set(old, newViews.length - 1);
    newBinParts.push(data);
    newOffset += data.length;
  }
  const newBin = Buffer.concat(newBinParts);

  // 重映射 accessors
  const accMap = new Map(), newAccessors = [];
  for (const old of [...accessors].sort((a, b) => a - b)) {
    const acc = { ...doc.accessors[old] };
    if (acc.bufferView !== undefined) acc.bufferView = viewMap.get(acc.bufferView);
    newAccessors.push(acc);
    accMap.set(old, newAccessors.length - 1);
  }

  // 重映射 images / textures / materials
  const imgMap = new Map(), texMap = new Map(), matMap = new Map();
  const newImages = [], newTextures = [], newMaterials = [];
  if (withTexture) {
    for (const old of [...images].sort((a, b) => a - b)) {
      const img = { ...doc.images[old] };
      if (img.bufferView !== undefined) img.bufferView = viewMap.get(img.bufferView);
      newImages.push(img); imgMap.set(old, newImages.length - 1);
    }
    for (const old of [...textures].sort((a, b) => a - b)) {
      const tex = structuredClone(doc.textures[old]);
      if (tex.extensions?.EXT_texture_webp)
        tex.extensions.EXT_texture_webp.source = imgMap.get(tex.extensions.EXT_texture_webp.source);
      if (tex.source !== undefined) tex.source = imgMap.get(tex.source);
      newTextures.push(tex); texMap.set(old, newTextures.length - 1);
    }
  }
  for (const old of [...materials].sort((a, b) => a - b)) {
    const mat = structuredClone(doc.materials[old]);
    if (withTexture) {
      for (const k of ['normalTexture', 'emissiveTexture', 'occlusionTexture'])
        if (mat[k]) mat[k].index = texMap.get(mat[k].index);
      const pbr = mat.pbrMetallicRoughness || {};
      for (const k of ['baseColorTexture', 'metallicRoughnessTexture'])
        if (pbr[k]) pbr[k].index = texMap.get(pbr[k].index);
    }
    newMaterials.push(mat); matMap.set(old, newMaterials.length - 1);
  }

  const newPrims = prims.map(p => {
    const np = { ...p };
    np.attributes = Object.fromEntries(Object.entries(p.attributes).map(([k, v]) => [k, accMap.get(v)]));
    if (p.indices !== undefined) np.indices = accMap.get(p.indices);
    if (p.material !== undefined) np.material = matMap.get(p.material);
    return np;
  });

  // 脚底放到 y=0
  let minY = null;
  for (const p of prims) {
    const pos = doc.accessors[p.attributes.POSITION];
    if (pos.min && minY !== null) minY = Math.min(minY, pos.min[1]);
    else if (pos.min) minY = pos.min[1];
  }
  const scale = node.scale || [1, 1, 1];
  const lift = minY !== null ? -(minY * scale[1]) : 0;

  const newDoc = {
    asset: { version: '2.0', generator: 'shanhe-extract-soldier' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{
      name: 'LiManCang_Soldier',
      mesh: 0,
      rotation: node.rotation || [0, 0, 0, 1],
      scale,
      translation: [0, +lift.toFixed(6), 0],
      extras: { sourceNode: targetName, historicalRole: 'red_army', sourceScene: 'luding.glb' },
    }],
    meshes: [{ name: 'LiManCang_Soldier_Mesh', primitives: newPrims }],
    materials: newMaterials,
    accessors: newAccessors,
    bufferViews: newViews,
    buffers: [{ byteLength: newBin.length }],
  };
  if (withTexture) {
    newDoc.extensionsUsed = ['EXT_texture_webp'];
    newDoc.textures = newTextures;
    newDoc.images = newImages;
    if (doc.samplers) newDoc.samplers = doc.samplers;
  }
  return { doc: newDoc, bin: newBin };
}

async function main() {
  const args = process.argv.slice(2);
  const list = args.includes('--list');
  const noTex = args.includes('--no-texture');
  const suffixArg = args.indexOf('--suffix');
  const suffix = suffixArg >= 0 ? (args[suffixArg + 1] || '') : '';
  const outArg = args.indexOf('--out');
  const outName = outArg >= 0 ? args[outArg + 1] : null;

  if (!fs.existsSync(SRC)) throw new Error('找不到源文件: ' + SRC);
  const { json, bin } = readGlb(SRC);

  if (list) {
    console.log('可提取的红军节点：');
    json.nodes.forEach((n, i) => { if (n.name?.startsWith(BASE_NAME)) console.log(`  index=${i}  ${n.name}`); });
    return;
  }

  console.log('读取: ' + SRC);
  const withTexture = !noTex;
  const result = await extract(json, bin, suffix, withTexture);
  const name = outName || ('luding-soldier' + (suffix ? suffix.replace('.', '-') : '') + '.glb');
  const outPath = path.join(OUT_DIR, name);
  writeGlb(outPath, result.doc, result.bin);

  console.log('输出: ' + outPath);
  console.log(`  大小: ${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB`);
  console.log(`  贴图: ${withTexture ? '保留 WebP' : '无（纯几何）'}`);
  console.log('完成。可以把这个文件上传到 Tripo 做自动绑骨。');
}

main().catch(e => { console.error('提取失败:', e.message); process.exit(1); });
