import * as THREE from './vendor/three.module.min.js';

/**
 * 地表贴片（土路 / 碎石 / 开裂土 / 草皮）在烘焙时是「复制地形三角面 + 抬高 8mm」，
 * 但烘焙分辨率和地形一致，单块只有 2~89 个三角面。后果有两个：
 *   1. 顶点透明度（边缘淡出、避开人物）被稀释到几个大三角上，画面上读出成一块块硬边碎片；
 *   2. 部分贴片材质漏写 metallicFactor，glTF 默认按 1 处理，整块渲染成发黑的金属板。
 * 这里在加载后补一刀：等比细分、把新顶点重新压回地形、重算法线、并把金属度归零。
 * 只改渲染，不动 GLB 原始文件。
 */

const LIFT = .008;          // 与 tools/landscape_surfaces.py 的 base 参数一致
const TARGET_EDGE = .30;    // 目标三角边长（米）
const MAX_LEVELS = 3;
const SOFT_ASSETS = new Set(['gravel-surface', 'cracked-soil']);

/**
 * 土路（dirt-path）单独走「整条重建」，因为它的碎不是细分能救的那种碎。
 *
 * 烘焙脚本是按地形三角面逐块复制的：三角面重心必须落在 master 模型的
 * 几何范围里（tools/landscape_surfaces.py 的 sample() 里 ray_cast 命中才算），
 * 而 master 是 Tripo 转出来的、UV 图集上本身就带大片空洞。结果是单块贴片
 * 只覆盖了约 45% 的路面 —— 湘江这块 90 个地形面里 50 个是空的，中段空了
 * 一整片，画面上就是土路被横向截断。补洞补不干净（UV 是图集打包的，
 * 线性不可拟合，残差 0.1~0.3），所以整条按地形重新铺一遍。
 *
 * 贴图左侧那一条是完整连续的泥土带（u 约 0.02~0.29），拿它做 UV 源。
 */
const PATH_UV = { u0: .055, u1: .245, v0: .06, v1: .92 };
// 调试开关：?pathRebuild=0 关掉整条重建，用来看「原始烘焙」长什么样。
const PATH_REBUILD = new URL(location.href).searchParams.get('pathRebuild') !== '0';
const PATH_STEP_A = .30;    // 沿路长方向的网格步长（米）
const PATH_STEP_B = .26;    // 沿路宽方向

const edgeKey = (a, b) => (a < b ? a * 1e7 + b : b * 1e7 + a);

function makeHeightSampler(ground, box, pad = 1.2) {
  const geometry = ground.geometry;
  const position = geometry.attributes.position;
  const index = geometry.index;
  const world = ground.matrixWorld;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const triangles = [];
  const count = index ? index.count : position.count;
  const minX = box.min.x - pad, maxX = box.max.x + pad;
  const minZ = box.min.z - pad, maxZ = box.max.z + pad;
  for (let i = 0; i < count; i += 3) {
    const ia = index ? index.getX(i) : i;
    const ib = index ? index.getX(i + 1) : i + 1;
    const ic = index ? index.getX(i + 2) : i + 2;
    a.fromBufferAttribute(position, ia).applyMatrix4(world);
    b.fromBufferAttribute(position, ib).applyMatrix4(world);
    c.fromBufferAttribute(position, ic).applyMatrix4(world);
    const cx = (a.x + b.x + c.x) / 3, cz = (a.z + b.z + c.z) / 3;
    if (cx < minX || cx > maxX || cz < minZ || cz > maxZ) continue;
    triangles.push([a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z]);
  }
  return (x, z) => {
    for (const t of triangles) {
      const ax = t[0], ay = t[1], az = t[2];
      const bx = t[3], by = t[4], bz = t[5];
      const cx = t[6], cy = t[7], cz = t[8];
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
      const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
      return l1 * ay + l2 * by + l3 * cy;
    }
    return null;
  };
}

/**
 * 「顶面」采样：在 (x,z) 竖直向下打一条射线，返回不透明实体的最高交点。
 *
 * 用途是判断地表贴片是不是本来就压在铺装/建筑下面。遵义的石板广场就是这样：
 * 土路贴片比铺装低 2~4mm，本来被盖住、肉眼看不见，重建时一抬就凭空多出一条土路。
 */
function makeTopSampler(model) {
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const origin = new THREE.Vector3();
  const targets = [];
  model.updateMatrixWorld(true);
  model.traverse(object => {
    if (!object.isMesh || object.userData.landscapeSurface) return;
    const material = object.material;
    // 树冠、水面这类半透/镂空的东西不参与遮挡判定，否则一丛树影就能把路判成「被埋」。
    if (material && (material.transparent || material.alphaTest > 0)) return;
    targets.push(object);
  });
  return (x, z) => {
    if (!targets.length) return null;
    let top = null;
    for (const object of targets) {
      ray.set(origin.set(x, 60, z), down);
      const hits = ray.intersectObject(object, false);
      for (const hit of hits) if (top === null || hit.point.y > top) top = hit.point.y;
    }
    return top;
  };
}

function averageEdge(geometry) {
  const position = geometry.attributes.position;
  const index = geometry.index;
  const count = index ? index.count : position.count;
  let total = 0, n = 0;
  for (let i = 0; i < count; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = index ? index.getX(i + k) : i + k;
      const b = index ? index.getX(i + (k + 1) % 3) : i + (k + 1) % 3;
      const dx = position.getX(a) - position.getX(b);
      const dy = position.getY(a) - position.getY(b);
      const dz = position.getZ(a) - position.getZ(b);
      total += Math.hypot(dx, dy, dz);
      n++;
    }
  }
  return n ? total / n : 0;
}

function weld(P, U, C, indices) {
  // 烘焙时每个三角面各写 3 个独立顶点，法线因此是逐面硬边，贴片的法线贴图会把每个面放大成一块「铁皮」。
  // 这里按位置 + UV 合并重复顶点，法线才能跨面平均。
  const map = new Map();
  const remap = new Int32Array(P.length / 3);
  const P2 = [], U2 = [], C2 = [];
  for (let i = 0; i < P.length / 3; i++) {
    const key = Math.round(P[i * 3] * 1e4) + ',' + Math.round(P[i * 3 + 1] * 1e4) + ',' + Math.round(P[i * 3 + 2] * 1e4)
      + ',' + Math.round(U[i * 2] * 1024) + ',' + Math.round(U[i * 2 + 1] * 1024);
    let target = map.get(key);
    if (target === undefined) {
      target = P2.length / 3;
      map.set(key, target);
      P2.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      U2.push(U[i * 2], U[i * 2 + 1]);
      C2.push(C[i * 4], C[i * 4 + 1], C[i * 4 + 2], C[i * 4 + 3]);
    }
    remap[i] = target;
  }
  return { P: P2, U: U2, C: C2, I: indices.map(index => remap[index]) };
}

function subdivide(geometry, sample, levels) {
  const position = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  const color = geometry.attributes.color;
  const P = [], U = [], C = [];
  for (let i = 0; i < position.count; i++) P.push(position.getX(i), position.getY(i), position.getZ(i));
  for (let i = 0; i < uv.count; i++) U.push(uv.getX(i), uv.getY(i));
  for (let i = 0; i < color.count; i++) C.push(color.getX(i), color.getY(i), color.getZ(i), color.getW(i));
  const origin = geometry.index;
  const count = origin ? origin.count : position.count;
  let indices = [];
  for (let i = 0; i < count; i++) indices.push(origin ? origin.getX(i) : i);

  for (let level = 0; level < levels; level++) {
    const cache = new Map();
    const next = [];
    const midpoint = (i, j) => {
      const key = edgeKey(i, j);
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      const x = (P[i * 3] + P[j * 3]) / 2;
      const z = (P[i * 3 + 2] + P[j * 3 + 2]) / 2;
      const height = sample(x, z);
      const y = height === null ? (P[i * 3 + 1] + P[j * 3 + 1]) / 2 : height + LIFT;
      const vertex = P.length / 3;
      P.push(x, y, z);
      U.push((U[i * 2] + U[j * 2]) / 2, (U[i * 2 + 1] + U[j * 2 + 1]) / 2);
      C.push(
        (C[i * 4] + C[j * 4]) / 2, (C[i * 4 + 1] + C[j * 4 + 1]) / 2,
        (C[i * 4 + 2] + C[j * 4 + 2]) / 2, (C[i * 4 + 3] + C[j * 4 + 3]) / 2
      );
      cache.set(key, vertex);
      return vertex;
    };
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
      next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    indices = next;
  }

  const merged = weld(P, U, C, indices);
  const refined = new THREE.BufferGeometry();
  refined.setAttribute('position', new THREE.Float32BufferAttribute(merged.P, 3));
  refined.setAttribute('uv', new THREE.Float32BufferAttribute(merged.U, 2));
  refined.setAttribute('color', new THREE.Float32BufferAttribute(merged.C, 4));
  refined.setIndex(merged.I);
  refined.computeVertexNormals();
  refined.computeBoundingBox();
  refined.computeBoundingSphere();
  return refined;
}

function featherAlpha(geometry, feather = .3) {
  // 贴片是按地形三角面裁出来的，边界是硬切边，远看就像一条贴纸。
  // 找出只被一个三角面用到的边（即外轮廓），按顶点到外轮廓的距离把 alpha 收到 0。
  const position = geometry.attributes.position;
  const color = geometry.attributes.color;
  const index = geometry.index.array;
  const edges = new Map();
  for (let i = 0; i < index.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = index[i + k], b = index[i + (k + 1) % 3];
      const key = edgeKey(a, b);
      const entry = edges.get(key);
      if (entry) entry.count++;
      else edges.set(key, { a, b, count: 1 });
    }
  }
  const boundary = [...edges.values()].filter(edge => edge.count === 1);
  if (!boundary.length) return;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), z = position.getZ(i);
    let nearest = Infinity;
    for (const edge of boundary) {
      const ax = position.getX(edge.a), az = position.getZ(edge.a);
      const bx = position.getX(edge.b), bz = position.getZ(edge.b);
      const dx = bx - ax, dz = bz - az;
      const length = dx * dx + dz * dz;
      let t = length ? ((x - ax) * dx + (z - az) * dz) / length : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const distance = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
      if (distance < nearest) nearest = distance;
    }
    if (nearest < feather) {
      const t = nearest / feather;
      color.setW(i, color.getW(i) * t * t * (3 - 2 * t));
    }
  }
  color.needsUpdate = true;
}

const smoothstep = value => {
  const t = value < 0 ? 0 : value > 1 ? 1 : value;
  return t * t * (3 - 2 * t);
};

function worldPositions(mesh) {
  const position = mesh.geometry.attributes.position;
  const matrix = mesh.matrixWorld;
  const points = new Float32Array(position.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    v.fromBufferAttribute(position, i).applyMatrix4(matrix);
    points[i * 3] = v.x; points[i * 3 + 1] = v.y; points[i * 3 + 2] = v.z;
  }
  return points;
}

function surfaceArea(geometry) {
  const position = geometry.attributes.position;
  const index = geometry.index;
  const count = index ? index.count : position.count;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let area = 0;
  for (let i = 0; i < count; i += 3) {
    a.fromBufferAttribute(position, index ? index.getX(i) : i);
    b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1);
    c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2);
    area += b.sub(a).cross(c.sub(a)).length() * .5;
  }
  return area;
}

/**
 * 原始贴片相对地表的抬升量（中位数，抗离群）。
 *
 * 烘焙时 surface() 把地面三角面上抬 base（8~20mm），但有的站点贴片整体落在
 * 铺装/石板下面（遵义：土路比广场低 2~4mm），本来就被遮住看不见。
 * 重建时若统一按 8mm 抬，等于把它从广场里顶出来，凭空多一条土路。
 * 所以按原贴片自己的相对高度重建，原来藏着的还藏着。
 */
function originalLift(world, sample) {
  const total = world.length / 3;
  const step = Math.max(1, Math.floor(total / 64));
  const diffs = [];
  for (let i = 0; i < total; i += step) {
    const height = sample(world[i * 3], world[i * 3 + 2]);
    if (height === null) continue;
    const diff = world[i * 3 + 1] - height;
    if (Number.isFinite(diff)) diffs.push(diff);
  }
  if (!diffs.length) return LIFT;
  diffs.sort((a, b) => a - b);
  return Math.max(-.05, Math.min(.05, diffs[diffs.length >> 1]));
}

/**
 * 被埋比例：多少比例的贴片顶点位于其它实体表面以下（容差 0.4mm）。
 * 采样点最多 24 个，够判断，又不至于让加载变慢。
 */
function buriedRatio(world, top) {
  if (!top) return 0;
  const total = world.length / 3;
  const step = Math.max(1, Math.floor(total / 24));
  let tested = 0, buried = 0;
  for (let i = 0; i < total; i += step) {
    const height = top(world[i * 3], world[i * 3 + 2]);
    if (height === null) continue;
    tested++;
    if (height - world[i * 3 + 1] > .0004) buried++;
  }
  return tested ? buried / tested : 0;
}

function rebuildPath(mesh, sample, top) {
  const geometry = mesh.geometry;
  const position = geometry.attributes.position;
  if (!position || position.count < 3) return false;
  mesh.updateWorldMatrix(true, false);
  const world = worldPositions(mesh);

  // 这块贴片是不是本来就压在别的实体表面下面（遵义的石板广场就盖着一条土路贴片）。
  // 被盖住的就整个不重建：原样留着最安全，抬起来反而凭空多出一条路。
  // 阈值取 0.2 而不是 0.5：达维那种横跨河道的贴片只有 1/3 被桥台和水面压住，
  // 但剩下 2/3 一重建就会铺出一条浮在水上的土路，属于「宁可不动」的类型。
  const buried = buriedRatio(world, top);
  mesh.userData.pathBuriedRatio = buried;
  if (buried > .2) return false;

  // 主轴：路是 13×2.6 的长条，用二维协方差定长轴，不依赖原始法线或朝向。
  let cx = 0, cz = 0;
  const total = world.length / 3;
  for (let i = 0; i < total; i++) { cx += world[i * 3]; cz += world[i * 3 + 2]; }
  cx /= total; cz /= total;
  let sxx = 0, sxz = 0, szz = 0;
  for (let i = 0; i < total; i++) {
    const dx = world[i * 3] - cx, dz = world[i * 3 + 2] - cz;
    sxx += dx * dx; sxz += dx * dz; szz += dz * dz;
  }
  const theta = .5 * Math.atan2(2 * sxz, sxx - szz);
  const ax = Math.cos(theta), az = Math.sin(theta);   // 长轴
  const bx = -az, bz = ax;                            // 宽轴
  let halfLength = 0, halfWidth = 0;
  for (let i = 0; i < total; i++) {
    const dx = world[i * 3] - cx, dz = world[i * 3 + 2] - cz;
    halfLength = Math.max(halfLength, Math.abs(dx * ax + dz * az));
    halfWidth = Math.max(halfWidth, Math.abs(dx * bx + dz * bz));
  }
  // 不够长的（比如被裁成近圆形）不重建，交给原来的细分流程。
  if (halfLength < .8 || halfWidth < .25 || halfLength / halfWidth < 1.5) return false;
  // 少数站点的土路只有 2~12 个面、形状接近一团，套矩形会铺出一条不存在的长路。
  const original = surfaceArea(geometry);
  if (original > 0 && halfLength * halfWidth * 4 / original > 3.5) return false;

  const columns = Math.max(8, Math.round(halfLength * 2 / PATH_STEP_A));
  const rows = Math.max(3, Math.round(halfWidth * 2 / PATH_STEP_B));
  const stride = rows + 1;
  const count = (columns + 1) * stride;

  // 抬升量沿用原始贴片相对地表的高度，不要统一按 LIFT 抬。
  // 有的站点（遵义就是）土路贴片本来就比石板广场低 2~4mm、被铺装盖住看不见，
  // 统一抬高 8mm 会把它从广场里「顶」出来，凭空多出一条土路。
  const lift = originalLift(world, sample);
  mesh.userData.pathRebuildLift = lift;

  const heights = new Float32Array(count);
  const known = new Uint8Array(count);
  const local = new Float32Array(count * 3);
  for (let i = 0; i <= columns; i++) {
    const a = -halfLength + 2 * halfLength * i / columns;
    for (let j = 0; j <= rows; j++) {
      const b = -halfWidth + 2 * halfWidth * j / rows;
      const x = cx + ax * a + bx * b;
      const z = cz + az * a + bz * b;
      const height = sample(x, z);
      const k = i * stride + j;
      if (height !== null) { heights[k] = height; known[k] = 1; }
      local[k * 3] = x; local[k * 3 + 1] = 0; local[k * 3 + 2] = z;
    }
  }
  // 采样落在三角形之外的点，用邻近已知高度补，避免出现塌陷的洞。
  let missing = 0;
  for (let i = 0; i < count; i++) if (!known[i]) missing++;
  if (missing === count) return false;
  for (let pass = 0; pass < 8 && missing > 0; pass++) {
    for (let i = 0; i <= columns; i++) {
      for (let j = 0; j <= rows; j++) {
        const k = i * stride + j;
        if (known[k]) continue;
        let sum = 0, n = 0;
        for (let di = -1; di <= 1; di++) {
          for (let dj = -1; dj <= 1; dj++) {
            const ni = i + di, nj = j + dj;
            if (ni < 0 || ni > columns || nj < 0 || nj > rows) continue;
            const nk = ni * stride + nj;
            if (!known[nk]) continue;
            sum += heights[nk]; n++;
          }
        }
        if (n) { heights[k] = sum / n; known[k] = 2; missing--; }
      }
    }
    for (let i = 0; i < count; i++) if (known[i] === 2) known[i] = 1;
  }

  const inverse = mesh.matrixWorld.clone().invert();
  const P = [], U = [], C = [], I = [];
  const v = new THREE.Vector3();
  for (let i = 0; i <= columns; i++) {
    const a = -halfLength + 2 * halfLength * i / columns;
    for (let j = 0; j <= rows; j++) {
      const b = -halfWidth + 2 * halfWidth * j / rows;
      const k = i * stride + j;
      v.set(local[k * 3], heights[k] + lift, local[k * 3 + 2]).applyMatrix4(inverse);
      P.push(v.x, v.y, v.z);
      // UV 直接贴到图集左侧那条完整泥土带，沿长度铺满。
      U.push(
        PATH_UV.u0 + (b / halfWidth * .5 + .5) * (PATH_UV.u1 - PATH_UV.u0),
        PATH_UV.v0 + (a / halfLength * .5 + .5) * (PATH_UV.v1 - PATH_UV.v0)
      );
      // 宽度方向留 70% 的实处再渐隐，太宽的羽化会让整条路发虚像一层雾。
      const fadeOut = 1 - smoothstep((Math.abs(b) / halfWidth - .70) / .30);
      const fadeEnd = 1 - smoothstep((Math.abs(a) / halfLength - .82) / .18);
      C.push(1, 1, 1, fadeOut * fadeEnd);
    }
  }
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      const a0 = i * stride + j, a1 = a0 + 1;
      const b0 = a0 + stride, b1 = b0 + 1;
      I.push(a0, a1, b0, a1, b1, b0);
    }
  }
  // 绕序取决于长轴和宽轴的左右手关系，统一按第一个新的法线朝上校正。
  const p0 = I[0] * 3, p1 = I[1] * 3, p2 = I[2] * 3;
  const e1 = new THREE.Vector3(P[p1] - P[p0], P[p1 + 1] - P[p0 + 1], P[p1 + 2] - P[p0 + 2]);
  const e2 = new THREE.Vector3(P[p2] - P[p0], P[p2 + 1] - P[p0 + 1], P[p2 + 2] - P[p0 + 2]);
  if (e1.cross(e2).y < 0) {
    for (let i = 0; i < I.length; i += 3) { const swap = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = swap; }
  }

  const rebuilt = new THREE.BufferGeometry();
  rebuilt.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  rebuilt.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  rebuilt.setAttribute('color', new THREE.Float32BufferAttribute(C, 4));
  rebuilt.setIndex(I);
  rebuilt.computeVertexNormals();
  rebuilt.computeBoundingBox();
  rebuilt.computeBoundingSphere();
  geometry.dispose?.();
  mesh.geometry = rebuilt;
  return true;
}

function refine(mesh, sample, top) {
  const material = mesh.material;
  if (!material) return;
  if (PATH_REBUILD && mesh.userData.landscapeAsset === 'dirt-path' && rebuildPath(mesh, sample, top)) {
    if (material.metalness !== undefined && material.metalness > .2) material.metalness = 0;
    if (material.roughness !== undefined && material.roughness < .8) material.roughness = .85;
    material.needsUpdate = true;
    return;
  }
  const levels = Math.min(MAX_LEVELS, Math.max(0, Math.ceil(Math.log2(Math.max(1, averageEdge(mesh.geometry) / TARGET_EDGE)))));
  if (levels > 0 && mesh.geometry.index && mesh.geometry.attributes.uv && mesh.geometry.attributes.color) {
    const geometry = subdivide(mesh.geometry, sample, levels);
    mesh.geometry.dispose?.();
    mesh.geometry = geometry;
  }
  if (mesh.geometry.index && mesh.geometry.attributes.color) featherAlpha(mesh.geometry);
  // glTF 的 metallicFactor 缺省值是 1；地表贴片按金属渲染会整块发黑。
  if (material.metalness !== undefined && material.metalness > .2) material.metalness = 0;
  if (material.roughness !== undefined && material.roughness < .8) material.roughness = .85;
  // 碎石 / 开裂土这两类来自 Tripo 转换，贴图本身带大片「翻皮」色斑，铺到场景尺度会读成碎板。
  // 压成半透明的地表色调，让它退成地面本身的明暗变化，而不是压在草地上的异物。
  if (SOFT_ASSETS.has(mesh.userData.landscapeAsset)) {
    material.transparent = true;
    material.opacity = .62;
    material.normalScale?.setScalar(.06);
  }
  material.needsUpdate = true;
}

export function refineLandscapeSurfaces(model, ground) {
  const meshes = [];
  model.traverse(object => {
    if (object.isMesh && object.userData.landscapeSurface) meshes.push(object);
  });
  if (!meshes.length || !ground?.geometry?.attributes?.position) return 0;
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    mesh.geometry.computeBoundingBox();
    // box 必须是世界坐标，makeHeightSampler 按世界坐标筛地形三角面。
    if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
  }
  if (box.isEmpty()) return 0;
  ground.updateMatrixWorld();
  const sample = makeHeightSampler(ground, box);
  const top = makeTopSampler(model);
  for (const mesh of meshes) refine(mesh, sample, top);
  return meshes.length;
}
