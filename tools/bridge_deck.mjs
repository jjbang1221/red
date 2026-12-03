#!/usr/bin/env node
/**
 * 从 luding.glb 解码桥板几何（节点 "Supplied hewn boards / 325 crosswise planks"），
 * 沿 X 轴采样出真实的桥面高度曲线 y(x) 与宽度范围 z(x)。
 *
 * luding.glb 用 EXT_meshopt_compression 压缩顶点，必须解码。
 * 复用项目自带 assets/vendor/meshopt_decoder.js（与 extract_soldier.mjs 同套逻辑）。
 *
 * 输出：assets/agents/bridge-deck.json
 *   { samples: [{x, y, zCenter, zMin, zMax}], meta: {...} }
 *   y = 该 x 处桥板的顶面高度（人物脚底应落在这里）
 *
 * 用法：node tools/bridge_deck.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from '../assets/vendor/meshopt_decoder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'assets', 'models', 'landscapes', 'luding.glb');
const OUT = path.join(ROOT, 'assets', 'agents', 'bridge-deck.json');
const DECK_NAME = 'Supplied hewn boards / 325 crosswise planks';

function readGlb(file) {
  const buf = fs.readFileSync(file);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('不是合法 GLB: ' + file);
  let off = 12;
  const jlen = dv.getUint32(off, true); off += 8;
  const json = JSON.parse(buf.subarray(off, off + jlen).toString('utf8')); off += jlen;
  const blen = dv.getUint32(off, true); off += 8;
  const bin = buf.subarray(off, off + blen);
  return { json, bin };
}

// 反量化/解码某个 accessor 的 POSITION，返回 Float32Array(x,y,z,...)
async function decodePositions(doc, bin, accIndex, binOffsets) {
  const acc = doc.accessors[accIndex];
  const view = doc.bufferViews[acc.bufferView];
  const ext = view.extensions?.EXT_meshopt_compression;
  const count = acc.count;
  const stride = 12; // VEC3 float32
  const out = new Float32Array(count * 3);

  if (ext) {
    const srcOff = binOffsets[ext.buffer] + ext.byteOffset;
    const compressed = bin.subarray(srcOff, srcOff + ext.byteLength);
    const target = new Uint8Array(out.buffer);
    await MeshoptDecoder.ready;
    MeshoptDecoder.decodeGltfBuffer(target, count, stride, compressed, ext.mode, ext.filter);
  } else {
    const bv = view;
    const srcOff = binOffsets[bv.buffer] + (bv.byteOffset || 0) + (acc.byteOffset || 0);
    for (let i = 0; i < count * 3; i++) out[i] = new DataView(bin.buffer, bin.byteOffset + srcOff + i * 4).getFloat32(0, true);
  }
  return out;
}

async function main() {
  const { json: doc, bin } = readGlb(SRC);
  const binOffsets = [];
  let accOff = 0;
  for (const b of doc.buffers) { binOffsets.push(accOff); accOff += b.byteLength; }

  const nodeIndex = doc.nodes.findIndex(n => n.name === DECK_NAME);
  if (nodeIndex < 0) {
    console.error('找不到桥板节点:', DECK_NAME);
    console.error('可用的 Luding craft 节点:', doc.nodes.filter(n => n.name?.includes('plank')).map(n => n.name));
    process.exit(1);
  }
  const node = doc.nodes[nodeIndex];
  console.log('桥板节点 index=' + nodeIndex + ' name=' + node.name);
  console.log('  translation=', node.translation, 'scale=', node.scale, 'rotation=', node.rotation,
    'children=', node.children?.length);

  const t = node.translation || [0, 0, 0];
  const s = node.scale || [1, 1, 1];
  const prs = doc.meshes[node.mesh].primitives;
  console.log('  primitives=', prs.length);

  // 解码所有 POSITION，转到世界坐标（本节点通常无父级变换；有.children时子节点另算）
  const all = [];
  for (const pr of prs) {
    const pa = pr.attributes.POSITION;
    const v = await decodePositions(doc, bin, pa, binOffsets);
    for (let i = 0; i < v.length; i += 3) {
      all.push({
        x: v[i] * s[0] + t[0],
        y: v[i + 1] * s[1] + t[1],
        z: v[i + 2] * s[2] + t[2],
      });
    }
  }
  console.log('  顶点数=', all.length);
  if (!all.length) { console.error('桥板无顶点'); process.exit(1); }

  // 26 万顶点，不能用 Math.min(...arr)（栈溢出），改循环
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of all) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
  }
  console.log('  世界包围盒: X[' + minX.toFixed(2) + ',' + maxX.toFixed(2) + '] Y[' +
    minY.toFixed(2) + ',' + maxY.toFixed(2) + '] Z[' + minZ.toFixed(2) + ',' + maxZ.toFixed(2) + ']');

  // 沿 X 分桶（0.5 米一格），每桶取顶面 y（最大 y）与 z 范围
  const binW = 0.5;
  const buckets = new Map();
  for (const p of all) {
    const k = Math.round(p.x / binW);
    let b = buckets.get(k);
    if (!b) { b = { x: k * binW, top: -Infinity, bot: Infinity, zMin: Infinity, zMax: -Infinity, n: 0 }; buckets.set(k, b); }
    b.top = Math.max(b.top, p.y);
    b.bot = Math.min(b.bot, p.y);
    b.zMin = Math.min(b.zMin, p.z);
    b.zMax = Math.max(b.zMax, p.z);
    b.n++;
  }
  const samples = [...buckets.values()].sort((a, b) => a.x - b.x)
    .filter(b => b.n >= 2)
    .map(b => ({
      x: +b.x.toFixed(3),
      y: +b.top.toFixed(3),          // 脚底应落的桥面顶面
      zCenter: +((b.zMin + b.zMax) / 2).toFixed(3),
      zMin: +b.zMin.toFixed(3),
      zMax: +b.zMax.toFixed(3),
      n: b.n,
    }));

  // 输出采样（每 2 米打印一行，便于核对下垂曲线）
  console.log('\n=== 桥面高度曲线（每 2 米）===');
  for (const smp of samples) {
    if (Math.abs(smp.x % 2) < 0.01) {
      console.log('  x=' + smp.x.toFixed(0).padStart(4) + '  y=' + smp.y.toFixed(2) +
        '  z=[' + smp.zMin.toFixed(2) + ',' + smp.zMax.toFixed(2) + ']');
    }
  }

  const out = {
    meta: {
      source: 'luding.glb',
      node: DECK_NAME,
      nodeIndex,
      yMeaning: '桥板顶面高度 = 人物脚底世界 y',
      binWidth: binW,
      xRange: [minX, maxX],
      generatedAt: new Date().toISOString(),
    },
    samples,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log('\n输出: ' + OUT);
  console.log('采样点 ' + samples.length + ' 个');
}

main().catch(e => { console.error('失败:', e.stack); process.exit(1); });
