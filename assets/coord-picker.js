import * as THREE from './vendor/three.module.min.js';

// 坐标拾取：页面右下角常驻"取坐标"按钮，点开后右键点击场景（或长按 0.45 秒）取世界坐标。
// 不依赖 URL 参数，避免缓存/参数位置导致功能不出现。正常演示时按钮极小，不影响使用。
export function initCoordPicker(view) {
  const stage = view.stage;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const points = [];
  let marker = null, active = false, raf = 0, lastAxis = 0;
  let down = null, timer = null, pickedThisPress = false;

  // 常驻开关按钮
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = '取坐标';
  Object.assign(toggle.style, {
    position:'fixed', right:'14px', bottom:'14px', zIndex:'99998',
    padding:'8px 14px', border:'1px solid rgba(226,201,152,.7)', borderRadius:'20px',
    background:'rgba(18,22,20,.9)', color:'#f1e8d2', cursor:'pointer',
    font:'13px "Microsoft YaHei",sans-serif', boxShadow:'0 4px 16px rgba(0,0,0,.4)'
  });
  document.body.appendChild(toggle);

  const panel = document.createElement('div');
  panel.setAttribute('aria-label', '坐标拾取');
  Object.assign(panel.style, {
    position:'fixed', top:'12px', right:'12px', zIndex:'99999',
    width:'272px', padding:'12px 14px', borderRadius:'12px',
    background:'rgba(18,22,20,.94)', color:'#f1e8d2',
    border:'1px solid rgba(226,201,152,.55)', boxShadow:'0 8px 28px rgba(0,0,0,.45)',
    font:'13px/1.6 "Microsoft YaHei",sans-serif', userSelect:'text', display:'none'
  });
  panel.innerHTML =
    '<div style="font-weight:700;color:#e9d19b;margin-bottom:4px">坐标拾取模式</div>' +
    '<div id="cp-tip" style="opacity:.82;font-size:12px;margin-bottom:8px"></div>' +
    '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">' +
      '<svg id="cp-compass" width="62" height="62" viewBox="0 0 62 62" style="flex:none">' +
        '<circle cx="31" cy="31" r="27" fill="#0e1210" stroke="#6c7568"/>' +
        '<line id="cp-ax" x1="31" y1="31" x2="54" y2="31" stroke="#ff7b6b" stroke-width="2.5"/>' +
        '<line id="cp-az" x1="31" y1="31" x2="31" y2="8" stroke="#7bb6ff" stroke-width="2.5"/>' +
        '<text x="56" y="34" fill="#ff7b6b" font-size="9">X</text>' +
        '<text x="31" y="7" fill="#7bb6ff" font-size="9" text-anchor="middle">Z</text>' +
      '</svg>' +
      '<div id="cp-axis" style="font-size:12px;color:#bcd3c4;line-height:1.7"></div>' +
    '</div>' +
    '<div id="cp-latest" style="font-family:Consolas,monospace;font-size:14px;color:#ffd479;margin-bottom:6px">右键点击画面取点（也可长按 0.45 秒）…</div>' +
    '<textarea id="cp-list" readonly rows="5" style="width:100%;box-sizing:border-box;background:#0e1210;color:#d8e6dc;border:1px solid #4a524c;border-radius:6px;font:12px/1.5 Consolas,monospace;padding:6px;resize:vertical"></textarea>' +
    '<div style="display:flex;gap:8px;margin-top:8px">' +
      '<button id="cp-copy" type="button" style="flex:1;padding:5px;border:0;border-radius:6px;background:#8d4b3e;color:#fff;cursor:pointer">复制全部坐标</button>' +
      '<button id="cp-clear" type="button" style="flex:1;padding:5px;border:0;border-radius:6px;background:#4a524c;color:#fff;cursor:pointer">清空</button>' +
    '</div>' +
    '<div id="cp-msg" style="font-size:11px;opacity:.7;margin-top:5px;min-height:14px"></div>';
  document.body.appendChild(panel);
  const $ = id => panel.querySelector('#' + id);

  const DIRS = ['右', '右上', '上', '左上', '左', '左下', '下', '右下'];
  function axisDirection(axis) {
    const forward = view.camera.getWorldDirection(new THREE.Vector3());
    const ref = view.camera.position.clone().addScaledVector(forward, 20);
    const a = ref.clone().project(view.camera);
    const b = ref.clone().add(axis).project(view.camera);
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const i = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
    return {angle, label: DIRS[i]};
  }

  function updateAxis() {
    const ax = axisDirection(new THREE.Vector3(1, 0, 0));
    const az = axisDirection(new THREE.Vector3(0, 0, 1));
    $('cp-axis').innerHTML =
      '<span style="color:#ff9b8e">红 = 世界 +X → 画面' + ax.label + '</span><br>' +
      '<span style="color:#9bcaff">蓝 = 世界 +Z → 画面' + az.label + '</span><br>' +
      '<span style="opacity:.75">箭头随视角转动</span>';
    const set = (id, r) => {
      const el = $('cp-compass').querySelector('#' + id);
      el.setAttribute('x2', (31 + Math.cos(r) * 23).toFixed(1));
      el.setAttribute('y2', (31 - Math.sin(r) * 23).toFixed(1));
    };
    set('cp-ax', ax.angle);
    set('cp-az', az.angle);
    $('cp-tip').textContent = '当前站点：' + (view.id || '—');
  }

  // 罗盘跟随视角转动：低频刷新，开销极小
  function compassLoop(t) {
    if (!active) return;
    if (t - lastAxis > 100) { lastAxis = t; updateAxis(); }
    raf = requestAnimationFrame(compassLoop);
  }

  function setActive(on) {
    active = on;
    panel.style.display = on ? '' : 'none';
    toggle.textContent = on ? '关闭拾取' : '取坐标';
    toggle.style.background = on ? 'rgba(141,75,62,.95)' : 'rgba(18,22,20,.9)';
    if (on) {
      updateAxis();
      raf = requestAnimationFrame(compassLoop);
      $('cp-msg').textContent = '右键点击场景取点，取到的坐标会累积在文本框';
    } else {
      cancelAnimationFrame(raf);
      clearTimeout(timer); down = null;
      if (marker) marker.visible = false;
    }
  }

  function putMarker(p) {
    if (!marker) {
      marker = new THREE.Group();
      const col = new THREE.MeshBasicMaterial({color:0xffd34d, depthTest:false, transparent:true, opacity:.95});
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(.025,.025,.9,8), col);
      pole.position.y = .45;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(.22,.022,6,20), col);
      ring.rotation.x = Math.PI/2;
      const cross = new THREE.Mesh(new THREE.BoxGeometry(.55,.012,.012), col);
      const cross2 = new THREE.Mesh(new THREE.BoxGeometry(.012,.012,.55), col);
      marker.add(pole, ring, cross, cross2);
      marker.renderOrder = 999;
      marker.traverse(o => { o.renderOrder = 999; });
    }
    marker.position.copy(p);
    if (marker.parent !== view.model && view.model) view.model.add(marker);
    marker.visible = true;
  }

  function updateList() {
    $('cp-list').value = points.map((p,i) =>
      (i+1) + '. [' + p.map(v => v.toFixed(2)).join(', ') + ']'
    ).join('\n');
  }

  function pick(clientX, clientY) {
    if (!view.model) { $('cp-latest').textContent = '场景还没加载好，请稍候再点'; return; }
    const rect = stage.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, view.camera);
    const hits = raycaster.intersectObject(view.model, true);
    const hit = hits.find(h => {
      const o = h.object;
      if (!o.isMesh || !o.visible) return false;
      const m = o.material;
      if (m && m.transparent && m.opacity < .55) return false;
      return true;
    });
    if (!hit) { $('cp-latest').textContent = '这里没有落到实体（点到天空？），换一处再按'; return; }
    const p = hit.point;
    points.push([p.x, p.y, p.z]);
    putMarker(p);
    $('cp-latest').textContent = '[' + [p.x,p.y,p.z].map(v => v.toFixed(2)).join(', ') + ']';
    updateList();
    updateAxis();
    $('cp-msg').textContent = '已记录 ' + points.length + ' 个点，可直接把文本框内容发给我';
  }

  toggle.addEventListener('click', e => {
    e.stopPropagation();
    setActive(!active);
  });

  // 右键取点：捕获阶段拦截，阻止浏览器菜单和场景其它交互
  stage.addEventListener('contextmenu', e => {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    pick(e.clientX, e.clientY);
  }, true);

  // 长按取点作为备选；拖动仍能正常旋转视角
  stage.addEventListener('pointerdown', e => {
    if (!active || e.button !== 0) return;
    down = {x:e.clientX, y:e.clientY};
    pickedThisPress = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (down) { pick(down.x, down.y); down = null; pickedThisPress = true; }
    }, 450);
  }, true);
  stage.addEventListener('pointermove', e => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
      down = null; clearTimeout(timer);
    }
  }, true);
  stage.addEventListener('pointerup', e => {
    down = null; clearTimeout(timer);
    if (pickedThisPress) { e.stopPropagation(); pickedThisPress = false; }
  }, true);

  $('cp-copy').addEventListener('click', async () => {
    const text = $('cp-list').value;
    try {
      await navigator.clipboard.writeText(text);
      $('cp-msg').textContent = '已复制到剪贴板';
    } catch (_) {
      $('cp-list').select();
      $('cp-msg').textContent = '请按 Ctrl+C 复制文本框内容';
    }
  });
  $('cp-clear').addEventListener('click', () => {
    points.length = 0;
    updateList();
    $('cp-latest').textContent = '右键点击画面取点（也可长按 0.45 秒）…';
    $('cp-msg').textContent = '';
    if (marker) marker.visible = false;
  });

  // 兼容旧用法：?pick=1 自动开启（参数需在 # 之前）
  if (new URL(location.href).searchParams.has('pick')) setActive(true);
  console.log('[coord-picker] 已就绪：右下角「取坐标」按钮开启，右键场景取点');
}
