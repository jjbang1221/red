#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
山河之路 · 人物固定台词预合成
========================================
把 agents.json 里写死的台词（招呼语 / 话题 / 追问）用 edge-tts 一次性合成 mp3，
并生成 manifest.json（台词 id → 音频文件 + 句边界），供前端逐句高亮。

好处：演示时固定台词直接播放本地文件，不需后端、不需联网、零延迟。
台词改动后重新跑一次本脚本即可。

运行：
    python tools/build_agent_tts.py
音色：zh-CN-YunjianNeural（云健，沉稳磁性男声）。
"""

import asyncio
import json
import os

import edge_tts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AGENTS_JSON = os.path.join(ROOT, "assets", "agents", "agents.json")
OUT_DIR = os.path.join(ROOT, "assets", "audio", "agents")

VOICE = "zh-CN-YunjianNeural"
RATE = "-10%"
PITCH = "+0Hz"


def collect_lines(cfg):
    """收集一个人物的所有固定台词，返回 [(id, text)]。"""
    lines = [("greeting", cfg["greeting"])]
    for topic in cfg.get("topics", []):
        lines.append((topic["id"], topic["text"]))
        for f in topic.get("followUp", []):
            lines.append((f["id"], f["text"]))
    return lines


async def synth_one(text, out_path):
    """合成一段台词，返回 (bytes, boundaries)。"""
    comm = edge_tts.Communicate(text, VOICE, rate=RATE, pitch=PITCH)
    audio = bytearray()
    bounds = []
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
        elif "Boundary" in chunk["type"]:
            bounds.append({
                "offset": round(chunk["offset"] / 1e7, 3),
                "duration": round(chunk["duration"] / 1e7, 3),
                "text": chunk["text"],
            })
    with open(out_path, "wb") as f:
        f.write(audio)
    return len(audio), bounds


async def main_async():
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(AGENTS_JSON, "r", encoding="utf-8") as f:
        data = json.load(f)

    manifest = {}
    total = 0
    for station in data.get("stations", {}).values():
        for cfg in station.get("agents", []):
            for line_id, text in collect_lines(cfg):
                out_path = os.path.join(OUT_DIR, line_id + ".mp3")
                size, bounds = await synth_one(text, out_path)
                total += 1
                # src 用相对项目根的路径，前端可直接 fetch/播放
                manifest[line_id] = {
                    "text": text,
                    "src": "assets/audio/agents/" + line_id + ".mp3",
                    "boundaries": bounds,
                }
                print(f"[{line_id}] {size} bytes, {len(bounds)} 句: {text[:24]}…", flush=True)

    manifest_path = os.path.join(OUT_DIR, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print(f"\n完成：共合成 {total} 段台词 → {OUT_DIR}", flush=True)


if __name__ == "__main__":
    asyncio.run(main_async())
