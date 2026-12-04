#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
山河之路 · 视觉小说剧情配音预合成
========================================
把 assets/adv/story-<站点>.txt 里有配音的台词（行记员、李满仓、挑水夫等，
含选项回答）用 edge-tts 一次性合成 mp3，并生成 manifest.json，供前端直接播放。

各角色音色沿用 assets/agents/agents.json 里的配置，保证剧情与场景里同一人物声音一致。
旁白不配音，保持安静。

演示时不需要后端、不需要联网、零延迟。
剧本台词或音色改动后，重新跑一次本脚本即可。

运行：
    D:/red/.venv/Scripts/python.exe tools/build_adv_tts.py
"""

import asyncio
import json
import os
import re

import edge_tts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ADV_DIR = os.path.join(ROOT, "assets", "adv")
OUT_DIR = os.path.join(ROOT, "assets", "audio", "adv")

# 音色与 agents.json 保持一致：行记员是虚构向导，用晓晓女声（比卫生员的 -5% 再慢一点）
ROLE_VOICES = {
    "行记员": ("zh-CN-XiaoxiaoNeural", "-8%"),
    # 泸定
    "李满仓": ("zh-CN-YunjianNeural", "-10%"),
    "挑水夫": ("zh-CN-YunxiNeural", "-12%"),
    # 湘江
    "老艄公": ("zh-CN-YunxiNeural", "-12%"),
    "方玉英": ("zh-CN-XiaoxiaoNeural", "-5%"),
    "秦老汉": ("zh-CN-YunxiNeural", "-15%"),
    "赵团长": ("zh-CN-YunjianNeural", "-15%"),
}
PITCH = "+0Hz"
STATIONS = ["luding", "xiangjiang"]


def text_key(text):
    """台词文本 → 8 位十六进制 key，与前端 djb2 算法一致。"""
    h = 5381
    for b in text.encode("utf-8"):
        h = ((h << 5) + h + b) & 0xFFFFFFFF
    return f"{h:08x}"


def collect_lines(raw):
    """从剧本收集有配音角色的台词，返回 [(key, role, text)]，按出现顺序、去重。"""
    lines = []
    seen = set()
    for line in raw.splitlines():
        text = line.strip()
        if not text or text.startswith("#") or text.startswith("//") or text.startswith("@"):
            continue
        speakers = []
        if text.startswith("?"):
            # 选项回答：? 选项 | 行记员：回答台词
            answer = text.split("|", 1)[1].strip() if "|" in text else ""
            m = re.match(r"^([^：:]{1,10})[：:]\s*(.*)$", answer)
            if m:
                speakers.append((m.group(1).strip(), m.group(2).strip()))
        else:
            m = re.match(r"^([^：:]+)[：:]\s*(.*)$", text)
            if m:
                speakers.append((m.group(1).strip(), m.group(2).strip()))
        for role, utterance in speakers:
            if role in ROLE_VOICES and utterance and utterance not in seen:
                seen.add(utterance)
                lines.append((text_key(utterance), role, utterance))
    return lines


async def synth_one(text, out_path, voice, rate):
    comm = edge_tts.Communicate(text, voice, rate=rate, pitch=PITCH)
    audio = bytearray()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
    with open(out_path, "wb") as f:
        f.write(audio)
    return len(audio)


async def main_async():
    os.makedirs(OUT_DIR, exist_ok=True)
    manifest = {}
    total = 0
    for station in STATIONS:
        script_path = os.path.join(ADV_DIR, f"story-{station}.txt")
        with open(script_path, "r", encoding="utf-8") as f:
            raw = f.read()
        entries = collect_lines(raw)
        manifest[station] = {}
        print(f"\n=== {station}：{len(entries)} 句配音台词 ===", flush=True)
        for key, role, text in entries:
            voice, rate = ROLE_VOICES[role]
            stem = f"{station}-{key}"
            out_path = os.path.join(OUT_DIR, stem + ".mp3")
            size = await synth_one(text, out_path, voice, rate)
            total += 1
            manifest[station][key] = {
                "text": text,
                "role": role,
                "voice": voice,
                "src": f"assets/audio/adv/{stem}.mp3",
            }
            print(f"  [{key}] {role} {size} bytes: {text[:28]}…", flush=True)

    manifest_path = os.path.join(OUT_DIR, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print(f"\n完成：共合成 {total} 段 → {OUT_DIR}", flush=True)


if __name__ == "__main__":
    asyncio.run(main_async())
