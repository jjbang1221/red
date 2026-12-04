// 视觉小说式对话剧情层：叠在历史模型「行记员近景」画面之上。
// 纯 DOM，不依赖 three；剧本文本放在 assets/adv/story-<站点>.txt。
const STORY_URL = id => new URL(`./story-${id}.txt?v=bubble3-20261204`, import.meta.url).href;
const VOICE_MANIFEST_URL = new URL('../audio/adv/manifest.json?v=bubble3-20261204', import.meta.url).href;
const SAVE_KEY = id => `shanhe.adv.save.${id}`;
const VOICE_ROLE = '行记员';

// 与 tools/build_adv_tts.py 的 text_key 一致（djb2 / UTF-8 字节）
function textKey(text) {
  let h = 5381;
  for (const b of new TextEncoder().encode(text)) h = ((h << 5) + h + b) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// 剧本格式：
//   # 章节标题          → 顶部章节名
//   角色：台词            → 一句对话（「行记员」的台词自动配音）
//   ? 选项文字 | 角色：回答台词 → 微选项；点后由该角色回答，再继续主线
//   @动作 行             → 兼容旧剧本，直接忽略
function parseScript(raw) {
  const lines = [];
  let pendingChoices = [];
  const flush = () => {
    if (pendingChoices.length) {
      lines.push({ type: 'choice', choices: pendingChoices });
      pendingChoices = [];
    }
  };
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('//') || text.startsWith('#') || text.startsWith('@')) continue;
    if (text.startsWith('?')) {
      const body = text.replace(/^\?\s*/, '');
      const cut = body.split('|');
      const label = (cut[0] || '').trim();
      const answer = (cut.slice(1).join('|') || '').trim();
      if (label) pendingChoices.push({ label, answer });
      continue;
    }
    flush();
    const match = text.match(/^([^：:]+)[：:]\s*(.*)$/);
    lines.push({ type: 'line', role: match ? match[1].trim() : '', text: match ? match[2].trim() : text });
  }
  flush();
  return lines;
}

export class AdvDialogue {
  constructor(stage) {
    this.stage = stage;
    this.lines = [];
    this.index = 0;
    this.typing = false;
    this.fast = false;
    this.timer = 0;
    this.station = null;
    this.onClose = null;
    this.lastRole = '行记员';
    this.voiceOn = true;
    this.voiceMap = {};
    this.audio = null;
    this.build();
  }

  build() {
    const layer = document.createElement('div');
    layer.id = 'advLayer';
    layer.className = 'adv-layer';
    layer.hidden = true;
    layer.innerHTML = `
      <div class="adv-shade" data-adv="next"></div>
      <div class="adv-top">
        <div class="adv-title"><span class="adv-kicker">山河之路 · 剧情对话</span><strong id="advChapter"></strong></div>
        <div class="adv-tools">
          <button type="button" data-adv="save" title="保存当前进度">存档</button>
          <button type="button" data-adv="load" title="读取上次存档">读档</button>
          <button type="button" data-adv="fast" title="开关快速打字" aria-pressed="false">快进</button>
          <button type="button" data-adv="voice" title="开关剧情配音" aria-pressed="true" class="is-on">配音</button>
          <button type="button" data-adv="close" title="返回场景">关闭</button>
        </div>
      </div>
      <div class="adv-box" data-adv="next" role="button" tabindex="0" aria-label="点击继续对话">
        <div class="adv-side-actions">
          <button type="button" class="adv-exit" data-adv="close" title="随时退出剧情对话">✕ 退出对话</button>
          <button type="button" class="adv-finish" id="advFinish" data-adv="close" title="结束对话，返回场景" hidden>结束对话<br>返回场景</button>
        </div>
        <div class="adv-name" id="advName"></div>
        <p class="adv-text" id="advText"></p>
        <div class="adv-choices" id="advChoices" hidden></div>
        <span class="adv-more" id="advMore">点击继续 ▾</span>
      </div>
      <div class="adv-toast" id="advToast" role="status" aria-live="polite"></div>
    `;
    document.body.append(layer);
    this.layer = layer;
    this.nameEl = layer.querySelector('#advName');
    this.textEl = layer.querySelector('#advText');
    this.choicesEl = layer.querySelector('#advChoices');
    this.moreEl = layer.querySelector('#advMore');
    this.finishEl = layer.querySelector('#advFinish');
    this.chapterEl = layer.querySelector('#advChapter');
    this.toastEl = layer.querySelector('#advToast');
    this.fastBtn = layer.querySelector('[data-adv="fast"]');
    this.voiceBtn = layer.querySelector('[data-adv="voice"]');
    layer.addEventListener('click', event => {
      const option = event.target.closest('[data-choice]');
      if (option) {
        this.choose(Number(option.dataset.choice));
        return;
      }
      const action = event.target.closest('[data-adv]')?.dataset.adv;
      if (!action) return;
      if (action === 'next') this.next();
      else if (action === 'save') this.save();
      else if (action === 'load') this.load();
      else if (action === 'fast') this.toggleFast();
      else if (action === 'voice') this.toggleVoice();
      else if (action === 'close') this.close();
    });
    layer.addEventListener('keydown', event => {
      const choices = this.lines[this.index]?.choices;
      if (choices && /^[1-9]$/.test(event.key)) {
        event.preventDefault();
        this.choose(Number(event.key) - 1);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.next();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
  }

  async open(station, chapter = '') {
    this.close(true);
    this.station = station;
    this.chapterEl.textContent = chapter || station;
    // 预生成配音清单：加载失败就静音，不影响剧情
    try {
      const res = await fetch(VOICE_MANIFEST_URL);
      this.voiceMap = res.ok ? await res.json() : {};
    } catch {
      this.voiceMap = {};
    }
    try {
      const response = await fetch(STORY_URL(station));
      if (!response.ok) throw new Error(`剧本未找到（${response.status}）`);
      const raw = await response.text();
      const title = raw.split(/\r?\n/).find(line => line.trim().startsWith('#'));
      if (title) this.chapterEl.textContent = title.replace(/^#+\s*/, '').trim();
      this.lines = parseScript(raw);
      if (!this.lines.length) throw new Error('剧本为空');
    } catch (error) {
      this.lines = [{ role: '提示', text: `剧本暂时读不出来：${error.message}` }];
    }
    this.index = 0;
    this.layer.hidden = false;
    document.body.classList.add('adv-open');
    this.showLine();
  }

  showLine() {
    clearInterval(this.timer);
    this.stopVoice();
    this.choicesEl.hidden = true;
    this.choicesEl.replaceChildren();
    const line = this.lines[this.index];
    if (!line) return;
    this.finishEl.hidden = true;
    if (line.type === 'choice') {
      this.nameEl.textContent = '选一个方向';
      this.nameEl.hidden = false;
      this.textEl.textContent = '你想先问哪一句？';
      this.moreEl.hidden = true;
      this.typing = false;
      line.choices.forEach((choice, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.choice = String(i);
        button.textContent = `${i + 1}. ${choice.label}`;
        this.choicesEl.append(button);
      });
      this.choicesEl.hidden = false;
      return;
    }
    this.nameEl.textContent = line.role;
    this.nameEl.hidden = !line.role;
    if (line.role) this.lastRole = line.role;
    const full = line.text;
    // 有预生成音频的角色台词都会播（行记员、李满仓、挑水夫；旁白无音频保持安静）
    this.speak(full);
    this.textEl.textContent = '';
    this.typing = true;
    this.moreEl.hidden = true;
    if (this.fast || !full) {
      this.textEl.textContent = full;
      this.revealComplete();
      return;
    }
    let at = 0;
    this.timer = setInterval(() => {
      at += 1;
      this.textEl.textContent = full.slice(0, at);
      if (at >= full.length) {
        clearInterval(this.timer);
        this.revealComplete();
      }
    }, 42);
  }

  // 一句显示完：最后一句才在右侧露出「结束对话」按钮，其余只提示「点击继续」
  revealComplete() {
    this.typing = false;
    const last = this.index >= this.lines.length - 1;
    this.moreEl.hidden = last;
    this.finishEl.hidden = !last;
  }

  choose(index) {
    const line = this.lines[this.index];
    if (!line || line.type !== 'choice') return;
    const choice = line.choices[index];
    if (!choice) return;
    clearInterval(this.timer);
    // 回答插入主线：默认沿用上一句说话人，选项里写「角色：台词」则覆盖
    const answer = choice.answer || '（行记员点点头。）';
    const match = answer.match(/^([^：:]{1,10})[：:]\s*(.*)$/);
    const role = match ? match[1].trim() : (this.lastRole || '行记员');
    const text = match ? match[2].trim() : answer;
    const reply = { type: 'line', role, text };
    this.lines.splice(this.index + 1, 0, reply);
    this.index += 1;
    this.showLine();
  }

  next() {
    if (!this.layer || this.layer.hidden) return;
    if (this.lines[this.index]?.type === 'choice') return;
    if (this.typing) {
      clearInterval(this.timer);
      this.textEl.textContent = this.lines[this.index].text;
      this.revealComplete();
      return;
    }
    if (this.index >= this.lines.length - 1) return;
    this.index += 1;
    this.showLine();
  }

  // 角色台词：直接播预生成的本地 mp3（不依赖后端与网络）
  speak(text) {
    if (!this.voiceOn || !text) return;
    const entry = this.voiceMap?.[this.station]?.[textKey(text)];
    if (!entry?.src) return; // 台词改过但没重跑生成脚本时静音
    const audio = new Audio(entry.src);
    this.audio = audio;
    audio.play().catch(() => {}); // 浏览器没放开自动播放时也不影响剧情
  }

  stopVoice() {
    if (this.audio) {
      this.audio.pause();
      this.audio = null;
    }
  }

  toggleVoice() {
    this.voiceOn = !this.voiceOn;
    this.voiceBtn.setAttribute('aria-pressed', String(this.voiceOn));
    this.voiceBtn.classList.toggle('is-on', this.voiceOn);
    if (!this.voiceOn) this.stopVoice();
    else if (this.lines[this.index]?.type === 'line') this.speak(this.lines[this.index].text);
    this.toast(this.voiceOn ? '剧情配音已开' : '剧情配音已关');
  }

  toggleFast() {
    this.fast = !this.fast;
    this.fastBtn.setAttribute('aria-pressed', String(this.fast));
    this.fastBtn.classList.toggle('is-on', this.fast);
    this.toast(this.fast ? '快进已开' : '快进已关');
    if (this.typing && this.fast) {
      clearInterval(this.timer);
      this.textEl.textContent = this.lines[this.index].text;
      this.revealComplete();
    }
  }

  save() {
    if (!this.station) return;
    try {
      localStorage.setItem(SAVE_KEY(this.station), JSON.stringify({ index: this.index, at: Date.now() }));
      this.toast('已存档');
    } catch {
      this.toast('存档不可用');
    }
  }

  load() {
    if (!this.station) return;
    try {
      const raw = localStorage.getItem(SAVE_KEY(this.station));
      if (!raw) return this.toast('还没有存档');
      const data = JSON.parse(raw);
      if (!Number.isInteger(data.index) || data.index < 0 || data.index >= this.lines.length) {
        return this.toast('存档已过期');
      }
      this.index = data.index;
      this.showLine();
      this.toast('已读档');
    } catch {
      this.toast('读档失败');
    }
  }

  toast(message) {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('is-visible');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toastEl.classList.remove('is-visible'), 1600);
  }

  close(silent = false) {
    clearInterval(this.timer);
    this.stopVoice();
    if (!this.layer || this.layer.hidden) return;
    this.layer.hidden = true;
    document.body.classList.remove('adv-open');
    this.typing = false;
    if (!silent && typeof this.onClose === 'function') this.onClose();
  }
}
