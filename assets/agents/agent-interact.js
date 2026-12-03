import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';

// 街市人物智能体交互层
// ============================================================
// 统一网页卡片方案：人物名 + 内容 + 话题按钮 + 打字输入框
// 全部在一张卡片里，风格统一；卡片整体投影到人物头顶，每帧跟随。
// 大模型对话：打字 → 后端代理(tools/agent_server.py) → DeepSeek → 回答。
// ============================================================

const LLM_ENDPOINT = 'http://127.0.0.1:8874/chat';

export class AgentInteract {
  constructor(historyView) {
    this.view = historyView;
    this.config = null;
    this.agents = [];       // {cfg, object3d, localHeadY}
    this.raycaster = new THREE.Raycaster();
    this.activeAgent = null;
    this.pointerNDC = new THREE.Vector2();
    this._down = null;
    this._boundDown = this._onPointerDown.bind(this);
    this._boundUp = this._onPointerUp.bind(this);
    this._frame = 0;
    this._loop = this._animate.bind(this);

    this.dialog = { mode: 'topics', topic: null, answer: '', history: [] };
    this.card = null;       // {root, head, body, topics, inputWrap, input, send}

    // 文音协同：音频播放 + 逐句高亮
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this._audioOnTime = null;   // timeupdate 回调（切换时先解绑）
    this.ttsManifest = null;    // 固定台词预合成表（懒加载）
    this.currentLineId = null;  // 当前固定台词 id（重播用）

    // 卡片相对头顶的下压偏移（世界单位，负值往下贴近头顶）
    this.HEAD_OFFSET = -0.9;

    // 人物姿态：GLB 里的红军是静态 mesh（无骨骼、无动画），只能用代码转整个节点
    this.MOTION_ENABLED = true;
    // 实测校准：Tripo 这个红军模型的正面是局部 +X（不是 +Z），
    // 而 _turnToCamera 按 +Z 算，所以要补 -90° 才能让正脸对准相机。
    this.FACE_FRONT = 1;
    this.FACE_OFFSET = -Math.PI / 2;
    this.TURN_DURATION = 620;   // 转身时长（毫秒）
    this._motions = [];         // 可同时存在多个转身（切换人物时旧的还要转回去）

    // 待机小动作：静态 mesh 只做整体 Y 位移 + Z 微晃，绝不碰转身用的 rotation.y
    this.IDLE_ENABLED = true;
    this.BREATH_AMP = 0.02;     // 呼吸起伏幅度（世界单位）
    this.BREATH_SPEED = 1.8;    // rad/s，约 3.5 秒一轮
    this.SWAY_AMP = 0.015;      // 重心微晃幅度（rad，约 0.86°）
    this.SWAY_SPEED = 0.7;      // 约 9 秒一轮
    this.IDLE_STEP = 60;        // 节流：60ms 算一次
    this._idleAt = 0;
    this._idleT = 0;
    this._swayWeight = 1;       // 卡片打开时平滑降到 0（站定说话）

    // 骨骼动画（Tripo 导出）：挂到静态节点下面，隐藏原静态 mesh。
    // 这样转身/呼吸/射线点击/卡片跟随都自动继承，不改主流程。
    this.ANIM_ENABLED = true;
    this.ANIM_URL = './tripo_convert_walk.glb';   // 相对 agent-interact.js，同目录
    this.ANIM_TARGET = 'People_supplied_marcher-male'; // 只给李满仓换
    this.ANIM_HEIGHT = 2.6;     // 原静态人物世界高度约 2.56；导出模型本地高 1.0
    this.ANIM_FACE_OFFSET = 0;  // 待实测：若动画模型朝向不对，改这个值（弧度）
    this._mixers = [];          // {mixer, agent} 每个动画人物一个
    this._lastAnimAt = 0;

    // 麦克风 SVG 图标
    this.MIC_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3z"/><path d="M19 11a1 1 0 0 0-2 0 5 5 0 0 1-10 0 1 1 0 0 0-2 0 7 7 0 0 0 6 6.92V20H9a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2h-2v-2.08A7 7 0 0 0 19 11z"/></svg>';
  }

  // ---------- 动画：卡片跟随 + 人物转身 + 待机小动作 ----------
  _animate() {
    this._frame = 0;
    let needMore = this._updateMotions();
    if (this._updateMixers()) needMore = true;
    if (this.activeAgent && this.card) {
      this._updateCardPosition();
      needMore = true;
    }
    if (this._updateIdle()) needMore = true;
    if (needMore) this._frame = requestAnimationFrame(this._loop);
  }
  _startLoop() {
    if (!this._frame) this._frame = requestAnimationFrame(this._loop);
  }

  // 骨骼动画：每帧推进 AnimationMixer。动画模型只是静态节点的子节点，
  // 转身/呼吸改的是父节点，两者互不干扰。
  _updateMixers() {
    if (!this._mixers.length) return false;
    if (this.stationId && this.view.id !== this.stationId) return false;
    const now = performance.now();
    // 首帧或切站后 dt 会异常大，钳制到 0.1s 防止动画瞬间跳帧
    const dt = this._lastAnimAt ? Math.min(0.1, (now - this._lastAnimAt) / 1000) : 0;
    this._lastAnimAt = now;
    for (const item of this._mixers) item.mixer.update(dt);
    if (!this.view.needsAnimation || !this.view.needsAnimation()) this.view.render();
    return true;
  }

  // 待机小动作：呼吸上下 + 重心左右微晃。与转身（rotation.y）完全分离。
  _updateIdle() {
    if (!this.IDLE_ENABLED || !this.agents.length) return false;
    // 切到其他站点就停掉待机循环，不在无关场景里空转渲染
    if (this.stationId && this.view.id !== this.stationId) return false;
    // 尊重系统"减少动态效果"设置，也避免演示时不必要的性能开销
    if (this.view.reduced && this.view.reduced.matches) return false;
    const now = performance.now();
    if (now - this._idleAt < this.IDLE_STEP) return true; // 节流，但保持循环活着
    const dt = Math.min(0.25, (now - this._idleAt) / 1000);
    this._idleAt = now;
    this._idleT += dt;

    // 卡片打开时重心晃平滑归零，人站定说话；关闭后恢复
    const targetWeight = this.activeAgent ? 0 : 1;
    this._swayWeight += (targetWeight - this._swayWeight) * Math.min(1, dt * 3);

    const breath = Math.sin(this._idleT * this.BREATH_SPEED) * this.BREATH_AMP;
    const sway = Math.sin(this._idleT * this.SWAY_SPEED) * this.SWAY_AMP * this._swayWeight;
    for (const a of this.agents) {
      const obj = a.object3d;
      obj.position.y = a.baseY + breath;
      obj.rotation.z = a.baseRoll + sway;
    }
    // 泸定场景本身一直在渲染河水；仅在场景静止时手动刷新
    if (!this.view.needsAnimation || !this.view.needsAnimation()) this.view.render();
    return true;
  }

  // ---------- 人物姿态：转身面向观众 ----------
  // 静态 mesh 只能整体转 rotation.y。目标角度 = 从人物指向相机的水平方向。
  _turnToCamera(agent) {
    if (!this.MOTION_ENABLED) return;
    const obj = agent.object3d;
    const world = new THREE.Vector3();
    obj.getWorldPosition(world);
    const cam = this.view.camera.position;
    const dx = cam.x - world.x, dz = cam.z - world.z;
    // 人物默认正面朝 +Z（FACE_FRONT=1）；若模型实际朝 -Z，把 FACE_FRONT 改成 -1
    let target = Math.atan2(this.FACE_FRONT * dx, this.FACE_FRONT * dz);
    // 父节点若有旋转，折算到局部
    const parent = obj.parent;
    if (parent) {
      const pw = new THREE.Quaternion();
      parent.getWorldQuaternion(pw);
      const inv = pw.clone().invert();
      const local = new THREE.Vector3(dx, 0, dz).applyQuaternion(inv);
      target = Math.atan2(this.FACE_FRONT * local.x, this.FACE_FRONT * local.z);
    }
    target += this.FACE_OFFSET;
    console.log('[agent] 转身诊断：人物世界坐标=(' + world.x.toFixed(2) + ',' + world.z.toFixed(2) +
      ') 相机=(' + cam.x.toFixed(2) + ',' + cam.z.toFixed(2) +
      ') 方向角=' + Math.atan2(dz, dx).toFixed(3) +
      ' 最终目标y=' + target.toFixed(3) + '（初始 ' + agent.baseYaw.toFixed(3) + '）');
    this._startTurn(agent, target, this.TURN_DURATION);
  }

  _turnBack(agent) {
    if (!this.MOTION_ENABLED || agent.baseYaw == null) return;
    this._startTurn(agent, agent.baseYaw, this.TURN_DURATION * 0.7);
  }

  _startTurn(agent, to, duration) {
    const obj = agent.object3d;
    const from = obj.rotation.y;
    // 取最短弧，避免绕远路转一大圈
    let delta = to - from;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    if (Math.abs(delta) < 0.01) return;
    // 同一人物的旧动画先丢弃，避免打架；不同人物互不干扰
    this._motions = this._motions.filter(m => m.agent !== agent);
    this._motions.push({ agent, from, to: from + delta, start: performance.now(), duration });
    this._startLoop();
  }

  _updateMotions() {
    if (!this._motions.length) return false;
    const now = performance.now();
    this._motions = this._motions.filter(m => {
      const t = Math.min(1, (now - m.start) / m.duration);
      const e = t * t * (3 - 2 * t); // smoothstep 缓入缓出
      m.agent.object3d.rotation.y = m.from + (m.to - m.from) * e;
      return t < 1;
    });
    // 场景本身静止时也要手动触发渲染，否则看不到转身
    if (!this.view.needsAnimation || !this.view.needsAnimation()) this.view.render();
    return this._motions.length > 0;
  }

  // ---------- 骨骼动画：给李满仓挂上 Tripo 导出的 walk ----------
  async _attachWalkAnimation(agent) {
    if (!this.ANIM_ENABLED) return;
    try {
      const url = new URL(this.ANIM_URL, import.meta.url);
      const gltf = await new GLTFLoader().loadAsync(url.href);
      const model = gltf.scene;
      const clip = gltf.animations.find(a => a.name === 'walk') || gltf.animations[0];
      if (!clip) { console.warn('[agent] 动画 GLB 里没有动画片段，跳过'); return; }

      // 原静态人物本地高度：用包围盒 y / 世界缩放，得到未缩放高度
      const orig = agent.object3d;
      const box = new THREE.Box3().setFromObject(orig);
      const size = box.getSize(new THREE.Vector3());
      const ws = new THREE.Vector3();
      orig.getWorldScale(ws);
      const origLocalH = ws.y > 0 ? size.y / ws.y : this.ANIM_HEIGHT;

      // 幂等：切站回来若已有动画子节点，先移除旧的再挂（场景若被复用）
      if (agent.animModel && agent.animModel.parent === orig) {
        orig.remove(agent.animModel);
        const old = this._mixers.findIndex(m => m.agent === agent);
        if (old >= 0) { this._mixers[old].mixer.stopAllAction(); this._mixers.splice(old, 1); }
      }

      // 隐藏原静态人物（14 个部件），只留节点壳做点击/转身/卡片锚点。
      // Raycaster 不检查 visible，隐藏后仍能点中；子节点动画模型也能命中。
      orig.traverse(o => { if (o.isMesh) o.visible = false; });

      // 模型本地高 1.0 → 缩放到原人物高度；脚底对齐原节点原点
      const localBox = new THREE.Box3().setFromObject(model);
      const modelH = localBox.max.y - localBox.min.y || 1;
      const s = origLocalH / modelH;
      model.scale.setScalar(s);
      model.position.y = -localBox.min.y * s;   // 脚底落在 y=0
      model.rotation.y = this.ANIM_FACE_OFFSET;
      // 作为子节点挂上：继承父节点转身、呼吸、位移
      orig.add(model);

      const mixer = new THREE.AnimationMixer(model);
      const action = mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.play();
      this._mixers.push({ mixer, agent, action });
      agent.animated = true;
      agent.animModel = model;
      this._lastAnimAt = 0;
      console.log('[agent] 骨骼动画已挂上：clip=' + clip.name +
        '，原高=' + origLocalH.toFixed(2) + '，模型高=' + modelH.toFixed(2) +
        '，缩放=' + s.toFixed(2));
    } catch (e) {
      // 加载失败不影响静态版本演示
      console.warn('[agent] 骨骼动画加载失败，沿用静态人物：', e && e.message);
    }
  }

  // ---------- 加载 ----------
  async load(stationId) {
    this.dispose();
    this.stationId = stationId;
    if (!this.config) {
      const res = await fetch(new URL('./agents.json', import.meta.url));
      this.config = await res.json();
    }
    const station = this.config.stations[stationId];
    if (!station) return;
    const scene = this.view.scene;

    const peopleNodes = [];
    scene.traverse(obj => {
      if (obj.userData && (obj.userData.fieldSuppliedActor || obj.userData.historicalRole)) {
        peopleNodes.push(obj.name + '  (role=' + obj.userData.historicalRole + ')');
      }
    });
    console.log('[agent] 场景里找到的人物节点：', peopleNodes);

    for (const cfg of station.agents) {
      let object3d = null;
      scene.traverse(obj => {
        if (!object3d && obj.name === cfg.targetNode) object3d = obj;
      });
      if (object3d) {
        // 记录初始朝向，关闭卡片时转回去，不破坏原场景布局
        this.agents.push({
          cfg, object3d, localHeadY: null,
          baseYaw: object3d.rotation.y,
          baseY: object3d.position.y,
          baseRoll: object3d.rotation.z,
        });
        console.log('[agent] 人物 ' + cfg.name + ' 初始朝向 y=' + object3d.rotation.y.toFixed(3) +
          '，高度 y=' + object3d.position.y.toFixed(3));
        // 只给指定人物挂骨骼动画，异步进行，失败不影响静态版本
        if (cfg.targetNode === this.ANIM_TARGET) this._attachWalkAnimation(this.agents[this.agents.length - 1]);
      }
    }
    console.log('[agent] 成功匹配到的人物数量：', this.agents.length);

    if (this.agents.length) {
      const stage = this.view.stage;
      stage.addEventListener('pointerdown', this._boundDown);
      stage.addEventListener('pointerup', this._boundUp);
      // 待机动作不依赖卡片，场景加载后就把循环点起来
      this._idleAt = performance.now();
      this._startLoop();
    }
  }

  dispose() {
    const stage = this.view.stage;
    if (stage) {
      stage.removeEventListener('pointerdown', this._boundDown);
      stage.removeEventListener('pointerup', this._boundUp);
    }
    if (this._frame) { cancelAnimationFrame(this._frame); this._frame = 0; }
    this._hideCard();
    for (const item of this._mixers) item.mixer.stopAllAction();
    this._mixers = [];
    this._lastAnimAt = 0;
    this.agents = [];
    this.activeAgent = null;
    this._motions = [];
  }

  // ---------- 指针交互 ----------
  _onPointerDown(event) {
    if (event.button !== 0) return;
    this._down = { x: event.clientX, y: event.clientY };
  }
  _onPointerUp(event) {
    if (!this._down || event.button !== 0) return;
    const dx = event.clientX - this._down.x;
    const dy = event.clientY - this._down.y;
    this._down = null;
    if (Math.hypot(dx, dy) > 6) return;
    const stage = this.view.stage;
    const box = stage.getBoundingClientRect();
    this.pointerNDC.x = ((event.clientX - box.left) / box.width) * 2 - 1;
    this.pointerNDC.y = -((event.clientY - box.top) / box.height) * 2 + 1;
    this._pick();
  }

  _pick() {
    const camera = this.view.camera;
    this.raycaster.setFromCamera(this.pointerNDC, camera);
    const targets = this.agents.map(a => a.object3d);
    const hits = this.raycaster.intersectObjects(targets, true);
    if (hits.length) {
      const owner = this.agents.find(a => {
        let p = hits[0].object;
        while (p) { if (p === a.object3d) return true; p = p.parent; }
        return false;
      });
      if (owner) this._showCard(owner);
      else this._hideCard();
    } else {
      this._hideCard();
    }
  }

  // 走路动画平滑停下/恢复：点击后站定再转身，避免边走边转"画圆飘"
  _setWalking(agent, walking) {
    if (!agent) return;
    const item = this._mixers.find(m => m.agent === agent);
    if (!item) { console.log('[agent] 走路切换跳过：找不到 mixer', agent.cfg.name); return; }
    const { action } = item;
    console.log('[agent] 走路切换：' + agent.cfg.name + ' walking=' + walking +
      ' 当前权重=' + action.getEffectiveWeight().toFixed(3));
    if (walking) {
      // reset 清掉上次 fadeOut 的插值；显式设权重 1 + fadeIn 保证能恢复
      action.reset().setLoop(THREE.LoopRepeat, Infinity).setEffectiveWeight(1).fadeIn(0.25).play();
    } else {
      // 0.18 秒内把权重降到 0，骨骼回到静止姿态（不是硬暂停，避免定格在迈步瞬间）
      action.fadeOut(0.18);
    }
  }

  // ---------- 卡片显示/关闭 ----------
  _showCard(agent) {
    this._hideCard();
    this.activeAgent = agent;
    this.dialog = { mode: 'topics', topic: null, answer: '', history: [] };

    // 计算头顶局部高度
    const obj = agent.object3d;
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const scale = new THREE.Vector3();
    obj.getWorldScale(scale);
    agent.localHeadY = scale.y > 0 ? size.y / scale.y : 2.2;

    // 先让走路停下并站定，再转身。fadeOut 0.18s 后再启动转身，避免边走边转。
    this._setWalking(agent, false);
    setTimeout(() => { if (this.activeAgent === agent) this._turnToCamera(agent); }, 200);

    this._buildCard(agent);
    this._startLoop();
  }

  _hideCard() {
    const leaving = this.activeAgent;
    this._stopSpeech();
    if (this.card && this.card.root) this.card.root.remove();
    this.card = null;
    this.activeAgent = null;
    if (leaving) {
      console.log('[agent] 关闭卡片：转回原朝向 baseYaw=' +
        (leaving.baseYaw != null ? leaving.baseYaw.toFixed(3) : 'null'));
      this._turnBack(leaving);
      // 转回原朝向后（TURN_DURATION*0.7 ≈ 434ms）再恢复走路
      setTimeout(() => {
        // activeAgent===leaving 说明又被重新点开了，别再把人设回走路
        if (this.activeAgent !== leaving) {
          // 兜底：转身动画若被打断，强制归位到初始朝向，再恢复走路
          if (leaving.baseYaw != null) leaving.object3d.rotation.y = leaving.baseYaw;
          this._motions = this._motions.filter(m => m.agent !== leaving);
          console.log('[agent] 恢复走路：y=' + leaving.object3d.rotation.y.toFixed(3) +
            ' baseYaw=' + (leaving.baseYaw != null ? leaving.baseYaw.toFixed(3) : 'null'));
          this._setWalking(leaving, true);
          this._startLoop();
        }
      }, 460);
    }
    // 不再 cancel 主循环：待机/走路需要循环常驻，只在 dispose() 停
  }

  // 停掉当前朗读并解绑（切换话题/关闭卡片时调用）
  _stopSpeech() {
    this.audio.pause();
    if (this._audioOnTime) {
      this.audio.removeEventListener('timeupdate', this._audioOnTime);
      this._audioOnTime = null;
    }
    if (this.card && this.card.speakTip) this.card.speakTip.textContent = '';
  }

  // ---------- 构建卡片 DOM ----------
  _buildCard(agent) {
    const stage = this.view.stage;
    const root = document.createElement('div');
    root.className = 'agent-card';
    root.addEventListener('pointerdown', e => e.stopPropagation());
    root.addEventListener('pointerup', e => e.stopPropagation());
    root.addEventListener('click', e => e.stopPropagation());

    const head = document.createElement('div');
    head.className = 'agent-card-head';
    head.textContent = agent.cfg.name;
    root.appendChild(head);

    const body = document.createElement('div');
    body.className = 'agent-card-body';
    root.appendChild(body);

    // 朗读控制条：重播按钮 + 播放状态（有语音时才显示）
    const speakBar = document.createElement('div');
    speakBar.className = 'agent-card-speakbar';
    speakBar.style.display = 'none';
    const replay = document.createElement('button');
    replay.type = 'button';
    replay.className = 'agent-card-replay';
    replay.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M12 5V1L7 6l5 5V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg> 重播';
    replay.addEventListener('click', () => {
      if (this.currentLineId) this._speakLine(this.currentLineId, agent);
      else this._playAnswer(agent);
    });
    speakBar.appendChild(replay);
    const speakTip = document.createElement('span');
    speakTip.className = 'agent-card-speaktip';
    speakBar.appendChild(speakTip);
    root.appendChild(speakBar);

    const topics = document.createElement('div');
    topics.className = 'agent-card-topics';
    root.appendChild(topics);

    const inputWrap = document.createElement('div');
    inputWrap.className = 'agent-card-inputwrap';
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '打字问' + agent.cfg.name + '，回车发送';
    input.className = 'agent-card-input';
    const mic = document.createElement('button');
    mic.type = 'button';
    mic.className = 'agent-card-mic';
    mic.title = '语音输入';
    mic.setAttribute('aria-label', '语音输入');
    mic.innerHTML = this.MIC_SVG;
    const send = document.createElement('button');
    send.type = 'button';
    send.textContent = '发送';
    send.className = 'agent-card-send';
    inputWrap.appendChild(input);
    inputWrap.appendChild(mic);
    inputWrap.appendChild(send);
    root.appendChild(inputWrap);

    stage.appendChild(root);
    this.card = { root, head, body, speakBar, speakTip, topics, inputWrap, input, send, mic };

    const doSend = () => this._ask(agent, input.value);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); doSend(); }
    });
    send.addEventListener('click', doSend);
    mic.addEventListener('click', () => this._toggleMic(agent, input, mic));

    this._renderCard(agent);
    this._updateCardPosition();
  }

  // 根据当前 dialog 状态刷新卡片内容
  _renderCard(agent) {
    if (!this.card) return;
    const d = this.dialog;

    if (d.mode === 'topics') {
      this.card.body.textContent = agent.cfg.greeting;
      this._setSpeakBar(false);
    } else if (d.mode === 'telling') {
      this.card.body.textContent = d.topic.text;
      this._setSpeakBar(false);
    } else if (d.mode === 'answer') {
      // 有句边界就把回答拆成逐句 span（文音协同高亮用），否则纯文本
      if (d.boundaries && d.boundaries.length) {
        this.card.body.innerHTML = '';
        d.boundaries.forEach((b, i) => {
          const span = document.createElement('span');
          span.className = 'agent-sent';
          span.dataset.sent = String(i);
          span.textContent = b.text;
          this.card.body.appendChild(span);
        });
      } else {
        this.card.body.textContent = d.answer;
      }
      this._setSpeakBar(!!(d.audio && d.boundaries && d.boundaries.length));
    }

    this.card.topics.innerHTML = '';
    if (d.mode === 'topics') {
      agent.cfg.topics.forEach(t => {
        this.card.topics.appendChild(this._makeBtn(t.label, () => {
          this._stopSpeech();
          d.mode = 'telling'; d.topic = t;
          this._renderCard(agent);
          this._speakLine(t.id, agent);   // 朗读这条固定台词
        }));
      });
    } else if (d.mode === 'telling' && d.topic && d.topic.followUp) {
      d.topic.followUp.forEach(f => {
        this.card.topics.appendChild(this._makeBtn(f.label, () => {
          this._stopSpeech();
          d.mode = 'telling'; d.topic = f;
          this._renderCard(agent);
          this._speakLine(f.id, agent);   // 朗读这条追问
        }));
      });
    }
    if (d.mode !== 'topics') {
      this.card.topics.appendChild(this._makeBtn('↺ 换个话题', () => {
        this._stopSpeech();
        d.mode = 'topics'; d.topic = null;
        this._renderCard(agent);
      }, 'back'));
    }
  }

  _makeBtn(label, onClick, kind) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'agent-card-topic' + (kind === 'back' ? ' agent-card-topic-back' : '');
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  // 显示/隐藏朗读控制条
  _setSpeakBar(show) {
    if (!this.card || !this.card.speakBar) return;
    this.card.speakBar.style.display = show ? '' : 'none';
    if (!show) this.card.speakTip.textContent = '';
  }

  // 懒加载固定台词预合成表
  async _loadTtsManifest() {
    if (this.ttsManifest) return this.ttsManifest;
    try {
      // agent-interact.js 在 assets/agents/，../ 回到 assets/，再进 audio/agents/
      const res = await fetch(new URL('../audio/agents/manifest.json', import.meta.url));
      if (res.ok) this.ttsManifest = await res.json();
    } catch (e) {
      console.warn('[agent] 固定台词语音表加载失败：', e);
    }
    return this.ttsManifest;
  }

  // 播放固定台词（招呼语 / 话题 / 追问）：本地 mp3，零延迟
  async _speakLine(lineId, agent) {
    if (!lineId) return;
    this.currentLineId = lineId;
    const manifest = await this._loadTtsManifest();
    // 竞态保护：等待加载期间用户可能点了别的台词/关闭卡片
    if (this.currentLineId !== lineId || !this.card) return;
    const entry = manifest && manifest[lineId];
    if (!entry) {
      this._setSpeakBar(false);
      return;
    }
    // 渲染逐句 span（从台词文本拆句，用 manifest 的句边界高亮）
    this._renderSentences(entry.text, entry.boundaries);
    this._setSpeakBar(true);
    // entry.src 形如 assets/audio/agents/xxx.mp3（相对站点根）
    this._playAudioSrc('/' + entry.src, entry.boundaries);
  }

  // 播放大模型回答（base64 mp3）
  _playAnswer(agent) {
    if (!this.dialog.audio) return;
    this.currentLineId = null;  // 标记当前是大模型回答
    this._playAudioSrc('data:audio/mp3;base64,' + this.dialog.audio, this.dialog.boundaries);
  }

  // 通用播放核心：src + 句边界 → 播放 + 逐句高亮
  _playAudioSrc(src, boundaries) {
    // 停掉上一次播放，解绑旧回调
    this.audio.pause();
    if (this._audioOnTime) {
      this.audio.removeEventListener('timeupdate', this._audioOnTime);
      this._audioOnTime = null;
    }
    this.audio.src = src;

    const spans = this.card ? this.card.body.querySelectorAll('.agent-sent') : [];
    const clearHi = () => spans.forEach(s => s.classList.remove('speaking'));

    if (boundaries && boundaries.length) {
      this._audioOnTime = () => {
        const t = this.audio.currentTime;
        let active = -1;
        boundaries.forEach((b, i) => {
          if (t >= b.offset && t < b.offset + b.duration) active = i;
        });
        spans.forEach((s, i) => s.classList.toggle('speaking', i === active));
      };
      this.audio.addEventListener('timeupdate', this._audioOnTime);
      this.audio.onended = () => {
        clearHi();
        if (this.card) this.card.speakTip.textContent = '';
      };
      if (this.card) this.card.speakTip.textContent = '正在朗读…';
    }
    clearHi();
    this.audio.play().catch(() => {
      if (this.card) this.card.speakTip.textContent = '点「重播」朗读';
    });
  }

  // 把文本按句边界拆成 span，供逐句高亮
  _renderSentences(text, boundaries) {
    if (!this.card) return;
    const body = this.card.body;
    if (boundaries && boundaries.length) {
      body.innerHTML = '';
      boundaries.forEach((b, i) => {
        const span = document.createElement('span');
        span.className = 'agent-sent';
        span.dataset.sent = String(i);
        span.textContent = b.text;
        body.appendChild(span);
      });
    } else {
      body.textContent = text;
    }
  }

  // 把卡片投影到人物头顶
  _updateCardPosition() {
    if (!this.activeAgent || !this.card) return;
    const agent = this.activeAgent;
    const world = new THREE.Vector3();
    agent.object3d.getWorldPosition(world);
    world.y += agent.localHeadY + this.HEAD_OFFSET; // HEAD_OFFSET 下压偏移，控制与头顶的距离
    world.project(this.view.camera);
    if (world.z > 1 || world.z < -1) {
      this.card.root.style.display = 'none';
      return;
    }
    const w = this.view.stage.clientWidth, h = this.view.stage.clientHeight;
    const x = (world.x * 0.5 + 0.5) * w;
    const y = (0.5 - world.y * 0.5) * h;
    this.card.root.style.display = '';
    this.card.root.style.left = x + 'px';
    this.card.root.style.top = y + 'px';
  }

  // ---------- 大模型对话 ----------
  async _ask(agent, question) {
    question = (question || '').trim();
    if (!question) return;
    this.card.input.value = '';
    // 新提问先停掉上一段朗读
    this.audio.pause();
    if (this._audioOnTime) {
      this.audio.removeEventListener('timeupdate', this._audioOnTime);
      this._audioOnTime = null;
    }
    this.dialog.mode = 'answer';
    this.dialog.answer = '（正在想……）';
    this.dialog.audio = null;
    this.dialog.boundaries = null;
    this._renderCard(agent);
    try {
      const res = await fetch(LLM_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, history: this.dialog.history }),
      });
      const data = await res.json();
      if (data.answer) {
        this.dialog.answer = data.answer;
        this.dialog.audio = data.audio || null;
        this.dialog.boundaries = data.boundaries || null;
        this.dialog.history.push({ role: 'user', content: question });
        this.dialog.history.push({ role: 'assistant', content: data.answer });
      } else {
        this.dialog.answer = '（' + (data.error || '回答失败') + '）';
      }
    } catch (e) {
      this.dialog.answer = '（连不上大模型，请确认后端已启动）';
    }
    this._renderCard(agent);
    // 回答带配音就自动朗读
    if (this.dialog.audio) this._playAnswer(agent);
  }

  // ---------- 语音输入（浏览器原生 SpeechRecognition，优雅降级）----------
  _toggleMic(agent, input, mic) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      this._flashMicHint(agent, '当前浏览器不支持语音输入，请用打字');
      return;
    }
    // 若正在听，则停止
    if (this._recognition) {
      this._recognition.stop();
      return;
    }
    const rec = new SR();
    rec.lang = 'zh-CN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    this._recognition = rec;

    mic.classList.add('listening');

    rec.onresult = (e) => {
      const text = e.results[0][0].transcript.trim();
      if (text) {
        input.value = text;
        this._flashMicHint(agent, '已识别，回车或点发送');
      }
    };
    rec.onerror = (e) => {
      this._flashMicHint(agent, '没听清，请再试或改打字');
    };
    rec.onend = () => {
      mic.classList.remove('listening');
      this._recognition = null;
    };
    try {
      rec.start();
    } catch (err) {
      mic.classList.remove('listening');
      this._recognition = null;
      this._flashMicHint(agent, '语音启动失败，请用打字');
    }
  }

  // 在气泡里临时提示一句（不打断对话流程）
  _flashMicHint(agent, msg) {
    this.dialog.mode = 'answer';
    this.dialog.answer = msg;
    this._renderCard(agent);
    // 1.8 秒后恢复原内容
    setTimeout(() => {
      if (this.activeAgent === agent && this.dialog.mode === 'answer' && this.dialog.answer === msg) {
        this.dialog.mode = 'topics';
        this._renderCard(agent);
      }
    }, 1800);
  }

  tick() {}
}
