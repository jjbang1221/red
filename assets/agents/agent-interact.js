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

    // 卡片相对头顶的向上偏移（世界单位）：保留约 20cm 间距，既不遮挡人物也不悬空过远
    this.HEAD_OFFSET = 0.2;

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
    // 四名红军的共同节点名前缀。GLTFLoader 转义实测：空格→下划线，点号直接删除：
    // 'People supplied marcher-male.001' → 'People_supplied_marcher-male001'
    // 所以用前缀模糊匹配，不写死完整名字（写 _001 会匹配失败）
    this.ANIM_TARGETS = ['People_supplied_marcher-male'];
    this.ANIM_HEIGHT = 1.7;     // 统一世界高度：所有人一样大，近大远小全交给透视相机
                                // （原4红军缩放 0.62~0.68 不一致，会导致大小混乱）
    this.ANIM_FACE_OFFSET = 0;  // 待实测：若动画模型朝向不对，改这个值（弧度）
    this.ANIM_STAGGER = 0.45;   // 每人错开 0.45s，避免四人动作整齐划一像机器人
    // 沿桥来回踱步（世界 X 轴，桥的走向）
    this.PATROL_ENABLED = true;
    this.PATROL_RANGE = 5;      // 一般人物：左右各 5 米 = 来回 10 米
    this.PATROL_RANGE_HERO = 3; // 李满仓：左右各 3 米 = 来回 6 米，留在画面中心当主角
    this.PATROL_SPEED = 0.42;   // 正弦角速度，一个来回约 15 秒（慢速踱步）
    this.PATROL_PHASE_STEP = 0.35; // 相邻人物相位错开；实测最小间距 4.59m，不穿模
    // 场景只有 4 个红军节点，新增 4 名路人用空 Group 锚点补位
    // 位置沿桥面轨迹安排：y 不写死，运行时从 bridge-deck.json 插值取桥面真实高度。
    // 不放 x=-45（西桥头）：那里比李满仓更靠近镜头，会抢主角位置。
    this.EXTRA_WALKERS = [
      { x: -10 },   // 桥中段
      { x: 5 },     // 桥中段
      { x: 42 },    // 东桥头
    ];
    this.CLOSE_PAIR_SHIFT = 2;  // 李满仓与 .001 原本相距 5 米，.001 右移 2 米
    this.DECK_URL = './bridge-deck.json';  // 桥面真实高度轨迹（从 GLB 桥板解码）
    this._deck = null;          // {samples} 桥面采样点，用于按 x 插值高度
    this._extraAnchors = [];    // 新建的空锚点，dispose 时移除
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
    if (this._updatePatrol()) needMore = true;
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
      // 挂了骨骼动画的人：Y 由 _updatePatrol 按桥面轨迹每帧控制（贴地行走）。
      // 若这里再写 baseY+breath 会和它抢同一个 Y，产生上下抖动——必须跳过。
      // 呼吸交给骨骼动画本身，静态 mesh 才用代码模拟呼吸。
      if (!a.animated) obj.position.y = a.baseY + breath;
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
    // 不同模型的正面不一样：泸定红军是 +X，湘江人物可在 agents.json 单独校准 faceOffset。
    const faceOffset = agent.cfg && Number.isFinite(agent.cfg.faceOffset)
      ? agent.cfg.faceOffset : this.FACE_OFFSET;
    target += faceOffset;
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
  async _attachWalkAnimation(agent, staggerIndex = 0) {
    if (!this.ANIM_ENABLED) return;
    try {
      const url = new URL(this.ANIM_URL, import.meta.url);
      const gltf = await new GLTFLoader().loadAsync(url.href);
      const model = gltf.scene;
      const clip = gltf.animations.find(a => a.name === 'walk') || gltf.animations[0];
      if (!clip) { console.warn('[agent] 动画 GLB 里没有动画片段，跳过'); return; }

      const orig = agent.object3d;
      // 统一高度：所有人（含原4红军、新增路人）都用 ANIM_HEIGHT，不读各自原始缩放。
      // 原4红军缩放 0.62~0.68 不一致，若沿用会导致同排人物大小混乱。
      // 近大远小完全由透视相机按距离自然产生。
      const origLocalH = this.ANIM_HEIGHT;

      // 幂等：切站回来若已有动画子节点，先移除旧的再挂（场景若被复用）
      if (agent.animModel && agent.animModel.parent === orig) {
        orig.remove(agent.animModel);
        const old = this._mixers.findIndex(m => m.agent === agent);
        if (old >= 0) { this._mixers[old].mixer.stopAllAction(); this._mixers.splice(old, 1); }
      }

      // 隐藏原静态人物（14 个部件），只留节点壳做点击/转身/卡片锚点。
      // Raycaster 不检查 visible，隐藏后仍能点中；子节点动画模型也能命中。
      // 记录原本可见的 mesh，dispose 时精确恢复，避免重复加载后静态人物消失。
      agent.hiddenMeshes = [];
      orig.traverse(o => {
        if (o.isMesh && o.visible) {
          o.visible = false;
          agent.hiddenMeshes.push(o);
        }
      });

      // 模型本地高 1.0 → 统一世界高度 1.7；脚底对齐原节点原点。
      // 关键：原4红军节点自带 scale 0.62~0.68，模型作为子节点会继承该缩放，
      // 必须除以父节点世界缩放来抵消，否则同样设 1.7 实际只有 ~1.1 米。
      const localBox = new THREE.Box3().setFromObject(model);
      const modelH = localBox.max.y - localBox.min.y || 1;
      const worldScale = new THREE.Vector3();
      orig.getWorldScale(worldScale);
      const parentS = worldScale.y > 0.01 ? worldScale.y : 1;
      const s = (origLocalH / modelH) / parentS;  // 抵消父级缩放 → 世界高度统一
      model.scale.setScalar(s);
      model.position.y = -localBox.min.y * s;   // 脚底落在 y=0（局部）
      model.rotation.y = this.ANIM_FACE_OFFSET;
      // 作为子节点挂上：继承父节点转身、呼吸、位移
      orig.add(model);

      const mixer = new THREE.AnimationMixer(model);
      const action = mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.play();
      // 错峰：让八人的行走循环起点不同，看起来不像复制粘贴
      action.time = (staggerIndex * this.ANIM_STAGGER) % clip.duration;
      this._mixers.push({ mixer, agent, action });
      agent.animated = true;
      agent.animModel = model;
      // 踱步：记住出生点 X（节点无父级变换，局部=世界），各自独立相位。
      // 李满仓行程短（来回6米）留在画面中心当主角，其余来回10米。
      agent.homeX = orig.position.x;
      agent.patrolRange = agent.cfg ? this.PATROL_RANGE_HERO : this.PATROL_RANGE;
      agent.patrolPhase = staggerIndex * this.PATROL_PHASE_STEP;
      this._lastAnimAt = 0;
      console.log('[agent] 骨骼动画已挂上：' + (agent.cfg ? agent.cfg.name : agent.nodeName) +
        ' clip=' + clip.name + '，缩放=' + s.toFixed(2) + '，错峰=' + action.time.toFixed(2) + 's');
    } catch (e) {
      // 加载失败不影响静态版本演示
      console.warn('[agent] 骨骼动画加载失败，沿用静态人物：', e && e.message);
    }
  }

  // ---------- 桥面轨迹 ----------
  // 从 bridge-deck.json 加载真实桥面高度曲线（GLB 桥板解码所得）。
  // 失败时返回 null，前端退化为「Y 保持原值」，不会崩。
  async _loadBridgeDeck() {
    if (this._deck) return this._deck;
    try {
      const res = await fetch(new URL(this.DECK_URL, import.meta.url));
      const data = await res.json();
      if (data && Array.isArray(data.samples) && data.samples.length) {
        this._deck = data.samples;
        console.log('[agent] 桥面轨迹已载入：' + data.samples.length + ' 个采样点，' +
          'x∈[' + data.meta.xRange[0].toFixed(1) + ',' + data.meta.xRange[1].toFixed(1) + ']');
      }
    } catch (e) {
      console.warn('[agent] 桥面轨迹加载失败，人物高度沿用静态值：', e && e.message);
    }
    return this._deck;
  }

  // 按世界 x 查桥面横向中心 z（线性插值）
  _deckZCenterAt(x) {
    const s = this._deck;
    if (!s || !s.length) return null;
    if (x <= s[0].x) return s[0].zCenter;
    if (x >= s[s.length - 1].x) return s[s.length - 1].zCenter;
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (s[mid].x <= x) lo = mid; else hi = mid;
    }
    const a = s[lo], b = s[hi];
    const t = (x - a.x) / (b.x - a.x || 1);
    return a.zCenter + (b.zCenter - a.zCenter) * t;
  }

  // 按世界 x 查桥面顶面高度 y（线性插值）；超出桥两端则钳到端点
  _deckYAt(x) {
    const s = this._deck;
    if (!s || !s.length) return null;
    if (x <= s[0].x) return s[0].y;
    if (x >= s[s.length - 1].x) return s[s.length - 1].y;
    // 采样点按 x 排序且均匀（0.5m），二分查找
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (s[mid].x <= x) lo = mid; else hi = mid;
    }
    const a = s[lo], b = s[hi];
    const t = (x - a.x) / (b.x - a.x || 1);
    return a.y + (b.y - a.y) * t;
  }

  // ---------- 加载 ----------
  async load(stationId) {
    this.dispose();
    this.stationId = stationId;
    if (!this.config) {
      const res = await fetch(new URL('./agents.json?v=bubble3-20261204', import.meta.url));
      this.config = await res.json();
    }
    const station = this.config.stations[stationId];
    if (!station) return;
    // 泸定站才需要桥面轨迹：预加载真实高度曲线，供新增人物定位和每帧贴地
    // 湘江等站没有桥面 JSON，也不该生成泸定的“新增路人”锚点。
    if (stationId === 'luding') await this._loadBridgeDeck();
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
      }
    }
    console.log('[agent] 可对话人物数量：', this.agents.length);

    // 以下整段是泸定桥专属的“沿桥踱步 + 补路人”，其他站点不能执行，
    // 否则会在湘江渡口凭空多出 3 个悬空红军锚点（跨场景残留的老坑）。
    if (stationId === 'luding') {
    // 红军都挂骨骼动画：李满仓用可对话 agent，其余用轻量壳（只走路，不点击）
    // 不用精确节点名匹配——GLTFLoader 对空格/点的转义不确定，用前缀模糊匹配更稳
    const namePrefix = this.ANIM_TARGETS[0];
    const walkNodes = [];
    scene.traverse(obj => {
      if (obj.name && obj.name.startsWith(namePrefix) && !walkNodes.includes(obj)) walkNodes.push(obj);
    });
    console.log('[agent] 找到红军节点 ' + walkNodes.length + ' 个：' +
      walkNodes.map(n => n.name).join(' | '));

    // 统一朝向：桥对面两人（002/003）原生旋转约 180°（四元数 |w|≈0），
    // 改成与李满仓一致，所有人都朝同一面。
    const reference = walkNodes.find(n => n.name === this.ANIM_TARGETS[0]) || walkNodes[0];
    if (reference) {
      for (const node of walkNodes) {
        if (node === reference) continue;
        const q = node.quaternion;
        if (Math.abs(q.w) < 0.3) {   // 接近 180° 旋转
          node.quaternion.copy(reference.quaternion);
          console.log('[agent] 统一朝向：' + node.name + ' 已对齐 ' + reference.name);
        }
      }
    }

    // 把最近的一对（李满仓 x=-32 与 .001 x=-27）拉开 2 米：.001 右移到 -25。
    // 场景可能被缓存复用，用 userData 标记防重复位移。
    const closeNode = walkNodes.find(n => n.name === 'People_supplied_marcher-male001');
    if (closeNode && !closeNode.userData.agentShifted) {
      closeNode.position.x += this.CLOSE_PAIR_SHIFT;
      closeNode.userData.agentShifted = true;
      console.log('[agent] .001 右移 ' + this.CLOSE_PAIR_SHIFT + ' 米 → x=' + closeNode.position.x.toFixed(1));
    }

    // 新增 4 名路人：场景里没有多余红军节点，用空 Group 当锚点摆到桥面空档，
    // 再挂同一套骨骼动画。幂等：已存在则复用，不重复创建。
    this.EXTRA_WALKERS.forEach((spec, i) => {
      const name = 'AgentExtraWalker' + i;
      let anchor = null;
      scene.traverse(obj => { if (obj.name === name) anchor = obj; });
      if (!anchor) {
        const deckY = this._deckYAt(spec.x);
        const zCenter = this._deckZCenterAt(spec.x);
        const y = deckY != null ? deckY : 8.0;  // 桥面真实高度；加载失败才用兜底
        anchor = new THREE.Group();
        anchor.name = name;
        anchor.position.set(spec.x, y, zCenter != null ? zCenter : -0.85);
        if (reference) anchor.quaternion.copy(reference.quaternion);
        scene.add(anchor);
        console.log('[agent] 新增路人 ' + name + ' 落位 x=' + spec.x + ' y=' + y.toFixed(2) +
          ' z=' + anchor.position.z.toFixed(2));
      }
      this._extraAnchors.push(anchor);
      walkNodes.push(anchor);
    });

    // 按世界 X 排序后再分配相位/错峰，保证数值模拟验证过的防穿模布局
    walkNodes.sort((a, b) => a.position.x - b.position.x);
    console.log('[agent] 走路人数 ' + walkNodes.length + '，X 顺序：' +
      walkNodes.map(n => n.name + '(' + n.position.x.toFixed(1) + ')').join(' | '));

    walkNodes.forEach((object3d, walkIndex) => {
      // 复用已匹配的可对话 agent，否则造一个轻量壳
      let agent = this.agents.find(a => a.object3d === object3d);
      if (!agent) {
        agent = {
          cfg: null, object3d, nodeName: object3d.name, localHeadY: null,
          baseYaw: object3d.rotation.y, baseY: object3d.position.y, baseRoll: object3d.rotation.z,
        };
      }
      this._attachWalkAnimation(agent, walkIndex);
    });
    } // end of 泸定专属段落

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

    // 轻量路人只存在于 _mixers 中，不在 this.agents；两者都要清理。
    const animatedAgents = new Set([
      ...this.agents,
      ...this._mixers.map(item => item.agent),
    ]);
    for (const item of this._mixers) item.mixer.stopAllAction();
    this._mixers = [];
    for (const agent of animatedAgents) {
      if (agent.animModel) {
        agent.animModel.removeFromParent();
        agent.animModel = null;
      }
      if (agent.hiddenMeshes) {
        agent.hiddenMeshes.forEach(mesh => { mesh.visible = true; });
        agent.hiddenMeshes = null;
      }
      agent.animated = false;
    }

    // 移除新增的空锚点（连同挂在其下的动画模型），否则切站后别的场景也会看到。
    for (const anchor of this._extraAnchors) {
      if (anchor.parent) anchor.parent.remove(anchor);
    }
    this._extraAnchors = [];
    // 兜底：清理可能由旧版本残留的场景直挂锚点。
    if (this.view && this.view.scene) {
      const stray = [];
      this.view.scene.traverse(obj => {
        if (obj.name && obj.name.startsWith('AgentExtraWalker')) stray.push(obj);
      });
      stray.forEach(obj => obj.removeFromParent());
    }
    this._lastAnimAt = 0;
    this._patrolAt = 0;
    this._idleAt = 0;
    this._down = null;
    this.stationId = null;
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

  // 沿桥来回踱步：正弦波驱动 X 位移。只在走路状态下移动，
  // 点开卡片后 _setWalking(false) 会冻结位置，避免边转身边平移。
  _updatePatrol() {
    if (!this.PATROL_ENABLED || !this._mixers.length) return false;
    if (this.stationId && this.view.id !== this.stationId) return false;
    const now = performance.now();
    if (!this._patrolAt) this._patrolAt = now;
    const dt = Math.min(0.1, (now - this._patrolAt) / 1000);
    this._patrolAt = now;
    this._patrolT = (this._patrolT || 0) + dt;
    for (const item of this._mixers) {
      const a = item.agent;
      if (a.homeX == null || a.walking === false) continue;
      const range = a.patrolRange != null ? a.patrolRange : this.PATROL_RANGE;
      const newX = a.homeX + Math.sin(this._patrolT * this.PATROL_SPEED + a.patrolPhase) * range;
      a.object3d.position.x = newX;
      // 贴着真实桥面走：Y 随 x 变化，人物自然爬坡下坡，不再悬空/陷入桥板
      const deckY = this._deckYAt(newX);
      if (deckY != null) a.object3d.position.y = deckY;
    }
    return true;
  }

  // 走路动画平滑停下/恢复：点击后站定再转身，避免边走边转"画圆飘"
  _setWalking(agent, walking) {
    if (!agent) return;
    const item = this._mixers.find(m => m.agent === agent);
    // 湘江等站点的人物动画由场景自己驱动，没有这里的走路 mixer，静默跳过。
    if (!item) return;
    const { action } = item;
    agent.walking = walking;   // 同步给踱步：停下时冻结 X 位移
    console.log('[agent] 走路切换：' + (agent.cfg ? agent.cfg.name : agent.nodeName) +
      ' walking=' + walking + ' 当前权重=' + action.getEffectiveWeight().toFixed(3));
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

    // 计算头顶相对节点原点的高度。
    // 【坑·反复出现过 3 次】旧写法 size.y / scale.y 会把已含缩放的世界盒高再除一次，
    // 缩放人物（如湘江静态船夫 scale.y=1.542）算出的头顶比真实顶面低约 0.3m，气泡因此盖住头。
    // 正确做法：直接用世界包围盒顶面 box.max.y 减去节点当前世界 y，得到「相对原点高度」；
    // 每帧 _updateCardPosition 仍取实时 world.y 相加，走路/浮沉时气泡照样跟随。
    const obj = agent.object3d;
    const box = new THREE.Box3().setFromObject(obj);
    const origin = new THREE.Vector3();
    obj.getWorldPosition(origin);
    agent.localHeadY = Math.max(0.4, box.max.y - origin.y);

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
    // 气泡大小可按人物单独校准：agents.json 里配 cardScale（默认 1）
    const scale = Number(agent.cfg?.cardScale);
    if (Number.isFinite(scale) && scale > 0 && scale !== 1) {
      root.style.transform = `translate(-50%, -100%) scale(${scale})`;
      root.style.transformOrigin = '50% 100%'; // 以底部尖角为锚，仍指向头顶
    }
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
    // manifest 的 key 是 "agentId::lineId"，不同人物同名台词不会串
    const key = (agent && agent.cfg ? agent.cfg.id : '') + '::' + lineId;
    const entry = manifest && (manifest[key] || manifest[lineId]);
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
    // 默认头顶上方 0.2m；不同模型可在 agents.json 用 bubbleOffset 单独校准。
    const headOffset = agent.cfg && Number.isFinite(agent.cfg.bubbleOffset)
      ? agent.cfg.bubbleOffset
      : this.HEAD_OFFSET;
    world.y += agent.localHeadY + headOffset;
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
        body: JSON.stringify({
          question,
          history: this.dialog.history,
          agentId: agent.cfg.id,   // 后端据此选该人物的人设与音色
        }),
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
