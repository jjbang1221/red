#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从 luding.glb 中提取单个红军战士，导出为独立干净的 GLB。
用途：上传到 Tripo 做自动绑骨 + 动画，再导回项目。

原理：
  luding.glb 用了 EXT_meshopt_compression 压缩顶点，但同时保留了
  buffer[1] 作为未压缩 fallback。本脚本直接读 fallback 裸数据，
  重建一个不压缩、只含目标人物的标准 GLB，避免依赖 meshopt 解码库。

用法：
  python tools/extract_soldier.py                    # 提取李满仓（节点 94）
  python tools/extract_soldier.py --suffix .001      # 提取第二名红军
  python tools/extract_soldier.py --list             # 列出所有可选人物
  python tools/extract_soldier.py --no-texture       # 只导几何（绑定最稳，文件最小）
"""

import argparse
import json
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'assets', 'models', 'landscapes', 'luding.glb')
OUT_DIR = os.path.join(ROOT, 'assets', 'models', 'agents')

BASE_NAME = 'People supplied marcher-male'
GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942


def read_glb(path):
    with open(path, 'rb') as f:
        magic, version, total = struct.unpack('<III', f.read(12))
        if magic != GLB_MAGIC:
            raise ValueError('不是合法的 GLB 文件: ' + path)
        jlen, jtype = struct.unpack('<II', f.read(8))
        if jtype != CHUNK_JSON:
            raise ValueError('第一个 chunk 不是 JSON')
        document = json.loads(f.read(jlen).decode('utf-8'))
        blen, btype = struct.unpack('<II', f.read(8))
        if btype != CHUNK_BIN:
            raise ValueError('第二个 chunk 不是 BIN')
        binary = f.read(blen)
    return document, binary


def write_glb(path, document, binary):
    js = json.dumps(document, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    while len(js) % 4:
        js += b' '
    while len(binary) % 4:
        binary += b'\x00'
    total = 12 + 8 + len(js) + 8 + len(binary)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', GLB_MAGIC, 2, total))
        f.write(struct.pack('<II', len(js), CHUNK_JSON))
        f.write(js)
        f.write(struct.pack('<II', len(binary), CHUNK_BIN))
        f.write(binary)


def collect_texture_indices(material, out):
    for key in ('normalTexture', 'emissiveTexture', 'occlusionTexture'):
        if key in material and material[key]:
            out.add(material[key]['index'])
    pbr = material.get('pbrMetallicRoughness', {})
    for key in ('baseColorTexture', 'metallicRoughnessTexture'):
        if key in pbr and pbr[key]:
            out.add(pbr[key]['index'])


def extract(doc, binary, suffix='', with_texture=True):
    # 1. 定位目标节点
    target_name = BASE_NAME + suffix
    node_index = None
    for i, node in enumerate(doc['nodes']):
        if node.get('name') == target_name:
            node_index = i
            break
    if node_index is None:
        raise ValueError('找不到节点: ' + target_name)
    node = doc['nodes'][node_index]
    mesh_index = node['mesh']
    prims = doc['meshes'][mesh_index]['primitives']
    print('  目标节点: index=%d name=%s' % (node_index, target_name))
    print('  网格: %d 个部件, 材质 %d 个' % (
        len(prims), len(set(p.get('material') for p in prims if 'material' in p))))

    # 2. 收集依赖
    accessors = set()
    materials = set()
    for prim in prims:
        accessors.update(prim['attributes'].values())
        if 'indices' in prim:
            accessors.add(prim['indices'])
        if 'material' in prim:
            materials.add(prim['material'])

    textures = set()
    if with_texture:
        for mi in materials:
            collect_texture_indices(doc['materials'][mi], textures)

    images = set()
    if with_texture:
        for ti in textures:
            tex = doc['textures'][ti]
            if 'extensions' in tex and 'EXT_texture_webp' in tex['extensions']:
                images.add(tex['extensions']['EXT_texture_webp']['source'])
            if 'source' in tex:
                images.add(tex['source'])

    # 3. 收集 bufferView，标记来源（顶点来自 buffer1 裸数据，图片来自 buffer0）
    buffer_views = {}
    for ai in accessors:
        acc = doc['accessors'][ai]
        if 'bufferView' in acc:
            buffer_views[acc['bufferView']] = 'vertex'
    if with_texture:
        for ii in images:
            img = doc['images'][ii]
            if 'bufferView' in img:
                buffer_views[img['bufferView']] = 'image'

    # 4. 重建二进制块：先顶点（buffer1 fallback），后贴图（buffer0）
    buf0_start = 0
    buf1_start = doc['buffers'][0]['byteLength']
    new_bin = bytearray()
    new_views = []
    view_map = {}

    ordered = sorted(buffer_views, key=lambda k: (buffer_views[k] != 'vertex', k))
    for old in ordered:
        src_view = doc['bufferViews'][old]
        kind = buffer_views[old]
        base = buf1_start if kind == 'vertex' else buf0_start
        offset = base + src_view.get('byteOffset', 0)
        length = src_view['byteLength']
        if offset + length > len(binary):
            raise ValueError('bufferView %d 数据越界' % old)
        while len(new_bin) % 4:
            new_bin.append(0)
        new_offset = len(new_bin)
        new_bin.extend(binary[offset:offset + length])
        new_view = {'buffer': 0, 'byteOffset': new_offset, 'byteLength': length}
        if 'target' in src_view:
            new_view['target'] = src_view['target']
        # 不复制 EXT_meshopt_compression：我们已经取的是裸数据
        new_views.append(new_view)
        view_map[old] = len(new_views) - 1

    # 5. 重映射 accessors
    acc_map = {}
    new_accessors = []
    for old in sorted(accessors):
        acc = dict(doc['accessors'][old])
        if 'bufferView' in acc:
            acc['bufferView'] = view_map[acc['bufferView']]
        new_accessors.append(acc)
        acc_map[old] = len(new_accessors) - 1

    # 6. 重映射 images / textures / materials
    img_map, tex_map, mat_map = {}, {}, {}
    new_images, new_textures, new_materials = [], [], []

    if with_texture:
        for old in sorted(images):
            img = dict(doc['images'][old])
            if 'bufferView' in img:
                img['bufferView'] = view_map[img['bufferView']]
            new_images.append(img)
            img_map[old] = len(new_images) - 1

        for old in sorted(textures):
            tex = json.loads(json.dumps(doc['textures'][old]))
            if 'extensions' in tex and 'EXT_texture_webp' in tex['extensions']:
                src = tex['extensions']['EXT_texture_webp']['source']
                tex['extensions']['EXT_texture_webp']['source'] = img_map[src]
            if 'source' in tex:
                tex['source'] = img_map[tex['source']]
            new_textures.append(tex)
            tex_map[old] = len(new_textures) - 1

    for old in sorted(materials):
        mat = json.loads(json.dumps(doc['materials'][old]))
        if with_texture:
            for key in ('normalTexture', 'emissiveTexture', 'occlusionTexture'):
                if key in mat and mat[key]:
                    mat[key]['index'] = tex_map[mat[key]['index']]
            pbr = mat.get('pbrMetallicRoughness', {})
            for key in ('baseColorTexture', 'metallicRoughnessTexture'):
                if key in pbr and pbr[key]:
                    pbr[key]['index'] = tex_map[pbr[key]['index']]
        new_materials.append(mat)
        mat_map[old] = len(new_materials) - 1

    # 7. 重映射 mesh primitives
    new_prims = []
    for prim in prims:
        np = dict(prim)
        np['attributes'] = {k: acc_map[v] for k, v in prim['attributes'].items()}
        if 'indices' in prim:
            np['indices'] = acc_map[prim['indices']]
        if 'material' in prim:
            np['material'] = mat_map[prim['material']]
        new_prims.append(np)

    # 8. 计算整体最低点，把脚底放到 y=0（底部中心轴，Tripo 绑骨更稳）
    min_y = None
    for ai in accessors:
        acc = doc['accessors'][ai]
        key = 'POSITION'
        # 只有 POSITION accessor 才有 min/max，通过 primitive 反查
    for prim in prims:
        pos_acc = doc['accessors'][prim['attributes']['POSITION']]
        if 'min' in pos_acc:
            y = pos_acc['min'][1]
            min_y = y if min_y is None else min(min_y, y)
    scale = node.get('scale', [1, 1, 1])[1]
    lift = -(min_y * scale) if min_y is not None else 0.0

    new_node = {
        'name': 'LiManCang_Soldier',
        'mesh': 0,
        'rotation': node.get('rotation', [0, 0, 0, 1]),
        'scale': scale if isinstance(scale, list) else node.get('scale', [1, 1, 1]),
        'translation': [0.0, round(lift, 6), 0.0],
        'extras': {
            'sourceNode': target_name,
            'historicalRole': 'red_army',
            'sourceScene': 'luding.glb',
        },
    }

    new_doc = {
        'asset': {'version': '2.0', 'generator': 'shanhe-extract-soldier'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [new_node],
        'meshes': [{'name': 'LiManCang_Soldier_Mesh', 'primitives': new_prims}],
        'materials': new_materials,
        'accessors': new_accessors,
        'bufferViews': new_views,
        'buffers': [{'byteLength': len(new_bin)}],
    }
    if with_texture:
        new_doc['extensionsUsed'] = ['EXT_texture_webp']
        new_doc['textures'] = new_textures
        new_doc['images'] = new_images
        if doc.get('samplers'):
            new_doc['samplers'] = doc['samplers']

    return new_doc, new_bin, len(new_accessors), len(new_views)


def main():
    parser = argparse.ArgumentParser(description='从 luding.glb 提取独立红军模型')
    parser.add_argument('--suffix', default='', help='节点后缀，如 .001 / .002 / .003')
    parser.add_argument('--list', action='store_true', help='列出所有可提取的红军节点')
    parser.add_argument('--no-texture', action='store_true', help='只导几何不带贴图（绑定最稳）')
    parser.add_argument('--out', default=None, help='自定义输出文件名')
    args = parser.parse_args()

    if not os.path.exists(SRC):
        raise SystemExit('找不到源文件: ' + SRC)
    doc, binary = read_glb(SRC)

    if args.list:
        print('可提取的红军节点：')
        for i, n in enumerate(doc['nodes']):
            if n.get('name', '').startswith(BASE_NAME):
                print('  index=%d  %s' % (i, n['name']))
        return

    with_texture = not args.no_texture
    print('读取: %s' % SRC)
    new_doc, new_bin, n_acc, n_view = extract(doc, binary, args.suffix, with_texture)

    name = args.out or ('luding-soldier%s.glb' % args.suffix.replace('.', '-'))
    out_path = os.path.join(OUT_DIR, name)
    write_glb(out_path, new_doc, new_bin)

    size_mb = os.path.getsize(out_path) / 1024 / 1024
    print('输出: %s' % out_path)
    print('  大小: %.2f MB  accessors: %d  bufferViews: %d' % (size_mb, n_acc, n_view))
    print('  贴图: %s' % ('保留 WebP' if with_texture else '无（纯几何）'))
    print('完成。可以把这个文件上传到 Tripo 做自动绑骨。')


if __name__ == '__main__':
    main()
