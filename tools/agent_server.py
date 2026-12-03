#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
山河之路 · 街市人物智能体 大模型后端代理
========================================
职责：接收前端发来的"观众问题"，拼上人物（李满仓）的系统提示词，
转发给 DeepSeek（OpenAI 兼容格式），把回答返回前端。

密钥 DEEPSEEK_API_KEY 从同目录 .env 读取，绝不进入前端或 git 仓库。

人设与音色从 assets/agents/agents.json 按 agentId 读取（配置驱动），
新增人物只需在 agents.json 里加配置，不用改本文件。

启动：
    python tools/agent_server.py
默认监听 127.0.0.1:8874。

零第三方依赖：只用标准库 http.server + urllib（edge-tts 可选）。
"""

import asyncio
import base64
import json
import os
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = 8874
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
AGENTS_JSON = os.path.join(ROOT, "assets", "agents", "agents.json")

DEEPSEEK_URL = "https://api.deepseek.com/chat/completions"
MODEL = "deepseek-chat"

TTS_PITCH = "+0Hz"
TTS_ENABLED = True  # 总开关：出问题可一键关掉配音，降级纯文字

# 默认音色：某个人物没配 voice 时用这个
DEFAULT_VOICE = "zh-CN-YunjianNeural"
DEFAULT_RATE = "-10%"

# 兜底人设：agents.json 读取失败或 agentId 找不到时用（保持李满仓可演示）
FALLBACK_AGENT = {
    "name": "李满仓",
    "system": (
        "你是李满仓，江西苏区老表，红一军团第四团的夺桥战士，二十岁出头。"
        "1935年5月29日清晨，你和战友们攀着铁索冲过泸定桥。\n"
        "你的性格：热血、直率、憨厚；回答用第一人称，控制在两句话以内。"
    ),
    "voice": "zh-CN-YunjianNeural",
    "rate": "-10%",
}


def load_agents():
    """从 agents.json 构造 {agentId: {name, system, voice, rate}}，按人设自动生成系统提示词。"""
    agents = {}
    try:
        with open(AGENTS_JSON, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:  # noqa: BLE001
        print(f"[agent-server] 读取 agents.json 失败：{e}", flush=True)
        return agents

    for station in data.get("stations", {}).values():
        for cfg in station.get("agents", []):
            p = cfg.get("persona", {})
            name = cfg.get("name", "同志")
            identity = p.get("identity", "")
            background = p.get("background", "")
            personality = p.get("personality", "")
            speech = p.get("speech", "")
            fallback = p.get("fallback", "这事我不晓得，同志你听我讲讲长征路上的事……")
            topics = "、".join(t.get("label", "") for t in cfg.get("topics", []))

            parts = [f"你是{name}，{identity}。"]
            if background:
                parts.append(background)
            if personality:
                parts.append(f"你的性格：{personality}。")
            if speech:
                parts.append(f"你的说话方式：{speech}。")
            if topics:
                parts.append(f"你能讲这些话题：{topics}。")
            parts.append(
                "重要约束：只讲和长征、你自己亲身经历相关的真实内容；"
                f"遇到不知道的或题外话，就憨厚地说：'{fallback}'，再自然把话题拉回来。"
            )
            parts.append("回答用第一人称，控制在两句话以内，别长篇大论。")

            agents[cfg["id"]] = {
                "name": name,
                "system": "\n".join(parts),
                "voice": p.get("voice", DEFAULT_VOICE),
                "rate": p.get("voiceRate", DEFAULT_RATE),
            }
    return agents


AGENTS = load_agents()
print(f"[agent-server] 已从 agents.json 载入 {len(AGENTS)} 个人物配置：{list(AGENTS.keys())}", flush=True)


def edge_tts_synthesize(text, voice=None, rate=None):
    """用 edge-tts 把文字合成 mp3 + 句边界。返回 (base64音频, boundaries)；失败返回 (None, [])。"""
    if not TTS_ENABLED or not text:
        return None, []
    voice = voice or DEFAULT_VOICE
    rate = rate or DEFAULT_RATE
    try:
        import edge_tts  # 延迟导入：没装也不影响文字对话

        async def _run():
            comm = edge_tts.Communicate(text, voice, rate=rate, pitch=TTS_PITCH)
            audio = bytearray()
            bounds = []
            async for chunk in comm.stream():
                if chunk["type"] == "audio":
                    audio.extend(chunk["data"])
                elif "Boundary" in chunk["type"]:
                    # 100ns → 秒
                    bounds.append({
                        "offset": round(chunk["offset"] / 1e7, 3),
                        "duration": round(chunk["duration"] / 1e7, 3),
                        "text": chunk["text"],
                    })
            return bytes(audio), bounds

        audio_bytes, bounds = asyncio.run(_run())
        if not audio_bytes:
            return None, []
        b64 = base64.b64encode(audio_bytes).decode("ascii")
        return b64, bounds
    except Exception as e:  # noqa: BLE001
        # TTS 失败绝不影响文字回答
        import traceback
        print(f"[agent-server] TTS 失败（降级为纯文字）：{e}", flush=True)
        traceback.print_exc()
        return None, []


def load_env(path):
    """极简 .env 解析：读取 KEY=VALUE 行。"""
    env = {}
    if not os.path.exists(path):
        return env
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env


# 李满仓的系统提示词：把人设、方言、史实边界都告诉大模型
SYSTEM_PROMPT = (
    "你是李满仓，江西苏区老表，红一军团第四团的夺桥战士，二十岁出头。"
    "1935年5月29日清晨，你和战友们攀着铁索冲过泸定桥。\n"
    "你的性格：热血、直率、憨厚；提起冲锋的战友眼睛发亮，讲到牺牲的弟兄声音会低下去。\n"
    "你的说话方式：带一点江西方言口语，比如用'老表''同志哥''晓得'；说话简短，一般一两句。\n"
    "你能讲三件事：夺桥那一夜（冲锋、铁索、战友）、自己为什么当红军（江西苏区、家里、翻身）、"
    "过了桥之后的日子（行军、纪律、对未来的念想）。\n"
    "重要约束：只讲和泸定桥、长征、你自己经历相关的真实内容；"
    "如果问到你不知道的、或与史实无关的题外话，就憨厚地一笑说："
    "'这事我不晓得，同志你要不听听我们过桥那会儿……'，然后自然地把话题拉回夺桥或当红军。\n"
    "回答用第一人称，控制在两句话以内，别长篇大论。"
)


def call_deepseek(api_key, user_question, history=None, system_prompt=None):
    """调用 DeepSeek，返回回答文本。history 为多轮对话列表 [{role, content}]。"""
    messages = [{"role": "system", "content": system_prompt or FALLBACK_AGENT["system"]}]
    if history:
        messages.extend(history)
    messages.append({"role": "user", "content": user_question})

    payload = json.dumps({
        "model": MODEL,
        "messages": messages,
        "temperature": 0.7,
        "max_tokens": 200,
        "stream": False,
    }).encode("utf-8")

    req = urllib.request.Request(
        DEEPSEEK_URL,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + api_key,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return data["choices"][0]["message"]["content"].strip()
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"DeepSeek HTTP {e.code}: {body[:300]}")
    except urllib.error.URLError as e:
        raise RuntimeError(f"无法连接 DeepSeek：{e.reason}")


class Handler(BaseHTTPRequestHandler):
    server_version = "ShanheAgentProxy/1.0"

    # 关掉默认日志，避免刷屏（保留错误）
    def log_message(self, fmt, *args):
        pass

    def _send_json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        # CORS：允许前端跨端口访问
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send_json(200, {"ok": True})

    def do_POST(self):
        # 读取请求体
        length = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(length).decode("utf-8", "replace")
        try:
            body = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            self._send_json(400, {"error": "请求体不是合法 JSON"})
            return

        question = (body.get("question") or "").strip()
        history = body.get("history") or []
        agent_id = (body.get("agentId") or "").strip()
        if not question:
            self._send_json(400, {"error": "缺少 question 字段"})
            return

        # 按 agentId 取人设/音色；找不到就退回兜底人物，绝不中断对话
        agent = AGENTS.get(agent_id, FALLBACK_AGENT)
        if agent_id and agent_id not in AGENTS:
            print(f"[agent-server] 未知 agentId={agent_id}，使用兜底人设", flush=True)

        env = load_env(ENV_PATH)
        api_key = env.get("DEEPSEEK_API_KEY", "").strip()
        if not api_key:
            self._send_json(
                500,
                {"error": "后端未配置 DEEPSEEK_API_KEY，请在 tools/.env 中填写"},
            )
            return

        try:
            answer = call_deepseek(api_key, question, history, agent["system"])
            # 实时配音：按该人物自己的音色合成（失败则降级纯文字）
            audio_b64, boundaries = edge_tts_synthesize(answer, agent["voice"], agent["rate"])
            result = {"answer": answer}
            if audio_b64:
                result["audio"] = audio_b64
                result["boundaries"] = boundaries
                result["voice"] = agent["voice"]
            self._send_json(200, result)
        except Exception as e:  # noqa: BLE001
            self._send_json(502, {"error": str(e)})


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[agent-server] 大模型代理已启动：http://{HOST}:{PORT}")
    print(f"[agent-server] 密钥文件：{ENV_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[agent-server] 已停止")


if __name__ == "__main__":
    main()
