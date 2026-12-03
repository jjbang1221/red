#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
山河之路 · 街市人物智能体 大模型后端代理
========================================
职责：接收前端发来的"观众问题"，拼上人物（李满仓）的系统提示词，
转发给 DeepSeek（OpenAI 兼容格式），把回答返回前端。

密钥 DEEPSEEK_API_KEY 从同目录 .env 读取，绝不进入前端或 git 仓库。

启动：
    python tools/agent_server.py
默认监听 127.0.0.1:8874。

零第三方依赖：只用标准库 http.server + urllib。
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
ENV_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")

DEEPSEEK_URL = "https://api.deepseek.com/chat/completions"
MODEL = "deepseek-chat"

# edge-tts 配音配置（音色：云健 YunjianNeural，沉稳磁性男声）
TTS_VOICE = "zh-CN-YunjianNeural"
TTS_RATE = "-10%"   # 略放慢，更像沉稳说话
TTS_PITCH = "+0Hz"
TTS_ENABLED = True  # 总开关：出问题可一键关掉配音，降级纯文字


def edge_tts_synthesize(text):
    """用 edge-tts 把文字合成 mp3 + 句边界。返回 (base64音频, boundaries)；失败返回 (None, [])。"""
    if not TTS_ENABLED or not text:
        return None, []
    try:
        import edge_tts  # 延迟导入：没装也不影响文字对话

        async def _run():
            comm = edge_tts.Communicate(text, TTS_VOICE, rate=TTS_RATE, pitch=TTS_PITCH)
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


def call_deepseek(api_key, user_question, history=None):
    """调用 DeepSeek，返回回答文本。history 为多轮对话列表 [{role, content}]。"""
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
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
        if not question:
            self._send_json(400, {"error": "缺少 question 字段"})
            return

        env = load_env(ENV_PATH)
        api_key = env.get("DEEPSEEK_API_KEY", "").strip()
        if not api_key:
            self._send_json(
                500,
                {"error": "后端未配置 DEEPSEEK_API_KEY，请在 tools/.env 中填写"},
            )
            return

        try:
            answer = call_deepseek(api_key, question, history)
            # 实时配音：把回答合成 mp3 + 句边界（失败则降级纯文字）
            audio_b64, boundaries = edge_tts_synthesize(answer)
            result = {"answer": answer}
            if audio_b64:
                result["audio"] = audio_b64
                result["boundaries"] = boundaries
                result["voice"] = TTS_VOICE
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
