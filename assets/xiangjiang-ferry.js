import * as THREE from './vendor/three.module.min.js';
import { loadModel } from './scene-models.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { MeshoptDecoder } from './vendor/meshopt_decoder.js';

// 界首渡口灰盒：先验证构图、尺度与人物关系，正式模型后续逐人替换。
const C = {
  earth: 0x8b8067, wood: 0x796044, woodLight: 0xa0845c, rope: 0xb6a077,
  cloth: 0x777b6d, red: 0x8d4b3e, skin: 0xb99a78, water: 0x6f8178,
  smoke: 0x77756c, medic: 0xb9b5a3
};

function mat(color, extra={}) {
  return new THREE.MeshStandardMaterial({color, roughness:.92, metalness:0, ...extra});
}
function mesh(geometry, material, parent, x=0, y=0, z=0) {
  const m=new THREE.Mesh(geometry,material);
  m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;parent.add(m);return m;
}
function box(parent,w,h,d,material,x=0,y=0,z=0) {
  return mesh(new THREE.BoxGeometry(w,h,d),material,parent,x,y,z);
}
function capsule(parent,radius,length,material,x,y,z) {
  return mesh(new THREE.CapsuleGeometry(radius,length,4,8),material,parent,x,y,z);
}
function beam(parent,a,b,r,material) {
  const start=new THREE.Vector3(...a),end=new THREE.Vector3(...b),delta=end.clone().sub(start);
  const m=mesh(new THREE.CylinderGeometry(r,r,delta.length(),7),material,parent);
  m.position.copy(start.add(end).multiplyScalar(.5));
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),delta.normalize());
  return m;
}
function label(parent,text,x,y,z) {
  const canvas=document.createElement('canvas');canvas.width=384;canvas.height=96;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='rgba(29,32,29,.82)';ctx.roundRect(5,5,374,86,16);ctx.fill();
  ctx.strokeStyle='rgba(238,229,204,.65)';ctx.lineWidth=2;ctx.stroke();
  ctx.fillStyle='#f1e8d2';ctx.font='500 34px "Microsoft YaHei",sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.fillText(text,192,49);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false,depthWrite:false}));
  sprite.position.set(x,y,z);sprite.scale.set(2.5,.625,1);sprite.renderOrder=20;parent.add(sprite);return sprite;
}

function storyCard(parent,title,lines,x,y,z,width=4.3,height=1.12) {
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=268;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='rgba(28,31,28,.86)';ctx.roundRect(6,6,1012,256,24);ctx.fill();
  ctx.strokeStyle='rgba(226,201,152,.78)';ctx.lineWidth=3;ctx.stroke();
  ctx.fillStyle='#e9d19b';ctx.font='600 42px "Microsoft YaHei",sans-serif';ctx.textAlign='left';ctx.textBaseline='top';
  ctx.fillText(title,36,27);
  ctx.fillStyle='#f3ead8';ctx.font='400 34px "Microsoft YaHei",sans-serif';
  lines.forEach((line,i)=>ctx.fillText(line,36,91+i*48));
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false,depthWrite:false}));
  sprite.position.set(x,y,z);sprite.scale.set(width,height,1);sprite.renderOrder=22;parent.add(sprite);return sprite;
}

function makeBoat(parent,x,z,y=.25,angle=0) {
  const boat=new THREE.Group();boat.position.set(x,y,z);boat.rotation.y=angle;parent.add(boat);
  boat.userData.baseY=y;
  const hull=mat(0x554635),rim=mat(0x786446),seat=mat(C.woodLight);
  // 收窄首尾的船身，比四方盒更接近渡船剪影。
  const body=mesh(new THREE.CylinderGeometry(.94,.42,4.7,12,1),hull,boat,0,0,0);
  body.rotation.x=Math.PI/2;body.scale.y=.46;
  const rimCurve=new THREE.CatmullRomCurve3([
    new THREE.Vector3(0,.42,-2.45),new THREE.Vector3(.72,.32,-1.55),
    new THREE.Vector3(.94,.28,0),new THREE.Vector3(.72,.32,1.55),new THREE.Vector3(0,.42,2.45),
    new THREE.Vector3(-.72,.32,1.55),new THREE.Vector3(-.94,.28,0),new THREE.Vector3(-.72,.32,-1.55),
    new THREE.Vector3(0,.42,-2.45)
  ]);
  mesh(new THREE.TubeGeometry(rimCurve,40,.055,6,false),rim,boat);
  for(const zSeat of [-1.35,1.35])box(boat,1.55,.09,.36,seat,0,.30,zSeat);
  // 船桨斜搭在船沿，强化“正在渡江”的动作感。
  beam(boat,[-1.05,.62,-1.8],[1.0,.16,1.9],.045,seat);
  box(boat,.26,.06,.5,seat,.95,.18,1.82);
  beam(boat,[-1,.15,.7],[1.35,1.65,-2.6],.028,mat(C.rope));
  return boat;
}

function makePerson(parent,{name,x,z,color=C.cloth,y=0.45,angle=0,seated=false}) {
  const g=new THREE.Group();g.name='xiangjiang-greybox-'+name;g.position.set(x,y,z);g.rotation.y=angle;parent.add(g);
  const cloth=mat(color),skin=mat(C.skin),dark=mat(0x49483f),red=mat(C.red);
  const torsoY=seated?.83:1.18,headY=seated?1.35:1.67;
  const torso=mesh(new THREE.CylinderGeometry(.23,.28,seated?.48:.62,8),cloth,g,0,torsoY,0);
  const head=mesh(new THREE.SphereGeometry(.145,12,8),skin,g,0,headY,0);
  // 军帽或布帽，让人物剪影在灰盒阶段也能区分。
  const hat=mesh(new THREE.CylinderGeometry(.17,.18,.10,10),name==='百姓'?dark:red,g,0,headY+.12,0);
  if(name==='卫生员'){hat.material=mat(C.medic);box(g,.16,.035,.08,mat(0x9e4c40),0,headY+.17,.13);}
  const leftArm=new THREE.Group(),rightArm=new THREE.Group();
  leftArm.position.set(-.29,torsoY+.2,0);rightArm.position.set(.29,torsoY+.2,0);g.add(leftArm,rightArm);
  capsule(leftArm,.075,.42,cloth,0,-.22,0);capsule(rightArm,.075,.42,cloth,0,-.22,0);
  mesh(new THREE.SphereGeometry(.078,8,6),skin,leftArm,0,-.49,0);
  mesh(new THREE.SphereGeometry(.078,8,6),skin,rightArm,0,-.49,0);
  const legs=[];
  if(seated){
    for(const side of [-1,1]){
      const leg=new THREE.Group();leg.position.set(side*.13,.62,0);g.add(leg);
      capsule(leg,.09,.42,dark,0,-.13,.17).rotation.x=-1.05;legs.push(leg);
    }
  }else{
    for(const side of [-1,1]){
      const leg=new THREE.Group();leg.position.set(side*.13,.87,0);g.add(leg);
      capsule(leg,.09,.62,dark,0,-.4,0);legs.push(leg);
    }
  }
  return {group:g,torso,head,leftArm,rightArm,legs,name,baseY:y};
}

// 躺卧伤员灰盒兜底：外部模型加载失败时也能显示合理的躺姿，而不是坐姿。
function makeLyingWounded(parent,x,z) {
  const g=new THREE.Group();g.name='xiangjiang-greybox-伤员';g.position.set(x,0,z);parent.add(g);
  const cloth=mat(0x6f7366),skin=mat(C.skin),dark=mat(0x49483f),band=mat(0xd6d0ba);
  const y=.80;
  const torso=mesh(new THREE.CapsuleGeometry(.24,.62,4,10),cloth,g,0,y,0);
  torso.rotation.x=Math.PI/2;
  const head=mesh(new THREE.SphereGeometry(.16,12,9),skin,g,0,y+.03,-.72);
  mesh(new THREE.CylinderGeometry(.10,.10,.07,10),mat(C.red),head,0,.13,0);
  for(const side of [-1,1]){
    const arm=mesh(new THREE.CapsuleGeometry(.08,.40,4,8),cloth,g,side*.29,y,-.12);
    arm.rotation.x=Math.PI/2;arm.rotation.z=side*.12;
    const leg=mesh(new THREE.CapsuleGeometry(.10,.62,4,8),dark,g,side*.13,y,.66);
    leg.rotation.x=Math.PI/2;
  }
  mesh(new THREE.TorusGeometry(.13,.035,6,14),band,g,0,y+.24,-.18).rotation.x=Math.PI/2;
  return {group:g,torso,head,name:'伤员',baseY:0};
}

function makeStretcher(parent,x,z) {
  const g=new THREE.Group();g.position.set(x,.62,z);g.rotation.y=-.12;parent.add(g);
  const canvas=mat(0x9b947e),cloth=mat(0xb9b3a1,{side:THREE.DoubleSide});
  box(g,.82,.08,1.92,canvas);
  const sheet=mesh(new THREE.PlaneGeometry(.74,1.75,3,6),cloth,g,0,.055,0);
  sheet.rotation.x=-Math.PI/2;
  const pos=sheet.geometry.getAttribute('position');
  for(let i=0;i<pos.count;i++)pos.setZ(i,Math.sin(pos.getY(i)*4)*.018);
  pos.needsUpdate=true;sheet.geometry.computeVertexNormals();
  for(const a of [-.44,.44])beam(g,[a,-.02,-1.02],[a,-.02,1.02],.034,mat(C.wood));
  for(const b of [-1.02,1.02])beam(g,[-.44,-.02,b],[.44,-.02,b],.034,mat(C.wood));
  // 卷起的绷带放在担架边缘。
  for(const [bx,bz] of [[-.26,.68],[.24,-.55]])mesh(new THREE.TorusGeometry(.09,.028,6,14),mat(0xd8d1bc),g,bx,.11,bz);
  return g;
}

function makeDoorPanel(parent,x,z,angle=0,lean=0) {
  const g=new THREE.Group();g.position.set(x,0,z);g.rotation.y=angle;g.rotation.x=lean;parent.add(g);
  const frame=mat(0x6b5339),a=mat(0x8a6d4a),b=mat(0x7c5f41),iron=mat(0x4b4a45);
  const W=1.02,H=1.86,T=.075;
  const n=4,pw=(W-.16)/n;
  for(let i=0;i<n;i++){
    const slat=box(g,pw-.014,H-.18,T,i%2?a:b,-W/2+.08+pw*(i+.5),H/2,0);
    slat.rotation.z=(i%2?1:-1)*.007;
  }
  for(const sx of [-1,1])box(g,.095,H,T+.022,frame,sx*(W/2-.048),H/2,0);
  for(const y of [.07,H-.07])box(g,W,.095,T+.022,frame,0,y,0);
  box(g,W-.12,.115,T+.028,frame,0,H*.56,.006);
  for(const y of [H*.24,H*.79])for(const s of [-1,1])box(g,.14,.055,.022,iron,W/2-.13,y,s*(T/2+.014));
  return g;
}

function disposeAsset(root) {
  const geometries=new Set(),materials=new Set();
  root.traverse(o=>{if(o.isMesh){geometries.add(o.geometry);for(const m of [].concat(o.material))materials.add(m);}});
  geometries.forEach(g=>g.dispose());
  materials.forEach(m=>{for(const value of Object.values(m))if(value?.isTexture)value.dispose();m.dispose();});
}

// 统一模型地址：loadModel() 以 assets/models/ 为根，'../agents/x' 指到 assets/agents/x.glb。
// 需要动画片段时必须用 GLTFLoader 直接读，loadModel 只返回 scene 会丢掉 animations。
function assetURL(file,revision='xiangjiang-agents-1') {
  const url=new URL(file+'.glb',new URL('./models/',import.meta.url));
  if(revision)url.searchParams.set('v',revision);
  return url.href;
}
async function loadAsset(file,revision,withClips) {
  const url=assetURL(file,revision);
  if(withClips){
    const gltf=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);
    return {scene:gltf.scene,animations:gltf.animations};
  }
  return {scene:await loadModel(file,revision),animations:[]};
}

function makeCareAnimation(model) {
  const tracks=[];
  const add=(name,deltas)=>{
    const bone=model.getObjectByName(name);
    if(!bone)return;
    const rest=bone.quaternion.clone(),times=[0,1.4,2.8],values=[];
    for(const delta of deltas){
      const q=rest.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...delta)));
      values.push(q.x,q.y,q.z,q.w);
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(name+'.quaternion',times,values));
  };
  add('R_Upperarm',[[0,0,0],[-.42,.05,-.16],[0,0,0]]);
  add('R_Forearm',[[0,0,0],[-.55,0,.08],[0,0,0]]);
  add('L_Upperarm',[[0,0,0],[-.16,0,.12],[0,0,0]]);
  add('Head',[[0,0,0],[.12,-.12,0],[0,0,0]]);
  add('Spine02',[[0,0,0],[.06,0,0],[0,0,0]]);
  if(!tracks.length)return null;
  const mixer=new THREE.AnimationMixer(model);
  mixer.clipAction(new THREE.AnimationClip('nurse-care',2.8,tracks)).play();
  return mixer;
}

async function replaceGreybox(root,placeholder,file,height=1.7,options={}) {
  try {
    const wantClip=options.clip;
    const {scene:model,animations}=await loadAsset(file,'xiangjiang-agents-1',!!wantClip);
    if(!root.parent){disposeAsset(model);return null;}
    // 始终按模型“原始站立高度”缩放，躺卧旋转放到缩放之后，
    // 否则旋转后的厚度会被当成身高，把人物放大近两倍。
    model.updateMatrixWorld(true);
    const bounds=new THREE.Box3().setFromObject(model);
    const size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
    if(!Number.isFinite(size.y)||size.y<=0)throw Error('人物模型高度无效');
    const scale=height/size.y;
    const wrapper=new THREE.Group();
    const source=placeholder.group||placeholder;
    wrapper.name='正式人物-'+placeholder.name;
    wrapper.position.copy(source.position);wrapper.rotation.copy(source.rotation);
    // Tripo 自动绑骨模型正面是局部 +X，而灰盒正面是 +Z；
    // 换成骨骼模型时补 -90°，人才不会侧着身子站在画面里。
    if(options.frontOffset)wrapper.rotation.y+=options.frontOffset;
    placeholder.replacement=wrapper; // 供后续代码挂位移动作，不必再按名字找
    model.scale.setScalar(scale);
    model.position.set(-center.x*scale,-bounds.min.y*scale,-center.z*scale);
    if(options.lying){
      // 躺卧：先按站立高度缩放并让脚底落在局部 y=0，
      // 再绕 X 轴放倒，用局部几何把身体中心对回 wrapper 原点。
      // 注意不能用世界 Box3 调整，否则会把 wrapper 的平移/旋转也算进去。
      const layer=new THREE.Group();
      layer.rotation.x=options.faceDown ? Math.PI/2 : -Math.PI/2;
      // 抬到担架布面高度（约 0.68），否则躺卧模型会落到担架下方。
      layer.position.set(0,size.z*scale/2+(options.layHeight||0),height/2);
      layer.add(model);wrapper.add(layer);
    }else{
      wrapper.add(model);
    }
    root.add(wrapper);
    model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;o.frustumCulled=false;}});
    source.visible=false;
    root.userData.refreshShadows?.();
    let mixer=options.animation==='care'?makeCareAnimation(model):null;
    if(wantClip&&!mixer){
      const clip=animations.find(a=>a.name.toLowerCase().startsWith(String(wantClip).toLowerCase()))||animations[0];
      if(clip){
        mixer=new THREE.AnimationMixer(model);
        const action=mixer.clipAction(clip);
        action.setLoop(THREE.LoopRepeat,Infinity);
        action.time=(options.phase||0)%clip.duration; // 错峰，避免一群人像复制粘贴
        action.play();
        console.log('[xiangjiang] 骨骼动画已接入',placeholder.name,clip.name,'时长',clip.duration.toFixed(2));
      }else{
        console.warn('[xiangjiang] 模型没有可用动画片段',file,wantClip);
      }
    }
    console.log('[xiangjiang] 正式人物已接入',file,'原始高度',size.y.toFixed(3),'缩放',scale.toFixed(3));
    return mixer;
  } catch(error) {
    console.warn('[xiangjiang] 人物加载失败，保留灰盒',file,error);
    return null;
  }
}

// ---------- 小男孩 NPC：三类原地动作 + 代码驱动按实测点位循环跑动 ----------
// 用户实测的 4 个地面点，首尾相连成闭环。之前 run 阶段往返 + 结束瞬移回 home，
// 造成"向前跑完突然从原点向后跑"，这里改为沿闭环连续跑、落点即下一轮起点。
const BOY_ROUTE=[
  {x:7.38,y:.59,z:7.07},
  {x:4.99,y:.59,z:7.47},
  {x:5.21,y:.64,z:9.54},
  {x:9.54,y:.66,z:9.44}
];
const BOY_SEGS=BOY_ROUTE.map((p,i)=>{
  const q=BOY_ROUTE[(i+1)%BOY_ROUTE.length];
  const dx=q.x-p.x,dz=q.z-p.z;
  return {p,q,len:Math.hypot(dx,dz),yaw:Math.atan2(dx,dz)};
});
const BOY_ROUTE_LEN=BOY_SEGS.reduce((s,g)=>s+g.len,0);
// t∈[0,1]：按弧长在闭环上取位置与朝向，保证各段速度一致。
function boyRoutePoint(t){
  let d=(((t%1)+1)%1)*BOY_ROUTE_LEN;
  for(const g of BOY_SEGS){
    if(d<=g.len){
      const u=d/g.len;
      return {x:g.p.x+(g.q.x-g.p.x)*u,y:g.p.y+(g.q.y-g.p.y)*u,
        z:g.p.z+(g.q.z-g.p.z)*u,yaw:g.yaw};
    }
    d-=g.len;
  }
  const g=BOY_SEGS[0];
  return {x:g.q.x,y:g.q.y,z:g.q.z,yaw:g.yaw};
}
const BOY_STAGES=[
  {clip:'greet',dur:3.6},   // 打招呼：面向路人挥手
  {clip:'jump',dur:2.25},   // 原地跳：孩子的活泼
  {clip:'run',dur:8.0,tag:'run'} // 沿 4 点闭环小跑一圈（约 12m / 8s）
];

async function loadBoy(root,placeholder) {
  try {
    // 带动画的 GLB 必须直接用 GLTFLoader，loadModel 只返回 scene 会丢失动画片段。
    const url=new URL('./agents/小男孩.glb',import.meta.url);url.searchParams.set('v','xiangjiang-boy-1');
    const gltf=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url.href);
    if(!root.parent)return null;
    const model=gltf.scene;
    model.updateMatrixWorld(true);
    const bounds=new THREE.Box3().setFromObject(model);
    const size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
    if(!Number.isFinite(size.y)||size.y<=0)throw Error('小男孩模型高度无效');
    const scale=1.05/size.y; // 儿童身高约 1.05 米，约为成人的六成
    const source=placeholder.group||placeholder;
    const wrapper=new THREE.Group();wrapper.name='正式人物-小男孩';
    wrapper.position.copy(source.position);wrapper.rotation.copy(source.rotation);
    model.scale.setScalar(scale);
    model.position.set(-center.x*scale,-bounds.min.y*scale,-center.z*scale);
    model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;o.frustumCulled=false;}});
    wrapper.add(model);root.add(wrapper);
    source.visible=false;
    root.userData.refreshShadows?.();

    const pick=(prefix)=>gltf.animations.find(a=>a.name.toLowerCase().startsWith(prefix));
    const greet=pick('greet'),jump=pick('jump'),run=pick('run');
    if(!greet||!jump||!run){console.warn('[xiangjiang] 小男孩动画片段缺失',gltf.animations.map(a=>a.name));return null;}
    const mixer=new THREE.AnimationMixer(model);
    const actions={
      greet:mixer.clipAction(greet),
      jump:mixer.clipAction(jump),
      run:mixer.clipAction(run)
    };
    for(const action of Object.values(actions))action.setLoop(THREE.LoopRepeat,Infinity);
    actions.greet.play();
    // 起始点就是路线第 1 个点：从灰盒位置平滑过渡到实测位置。
    // 注意 yaw 要由 boyRoutePoint 计算，BOY_ROUTE 原始点只有 x/y/z；
    // 直接取 BOY_ROUTE[0].yaw 会得到 undefined，rotation.y=NaN 会让整个模型消失。
    const first=boyRoutePoint(0);
    wrapper.position.set(first.x,first.y,first.z);
    let facing=first.yaw; // 当前朝向，跑动时按路线方向平滑追随
    console.log('[xiangjiang] 小男孩已接入：3 类动作，身高 1.05m，原始高度',size.y.toFixed(3),'闭环路线',BOY_ROUTE_LEN.toFixed(2)+'m');
    let stage=0,stageTime=0,current='greet';
    return {
      update(delta,time){
        if(!wrapper.parent)return;
        stageTime+=delta;
        const s=BOY_STAGES[stage];
        if(stageTime>=s.dur){stageTime=0;stage=(stage+1)%BOY_STAGES.length;}
        const now=BOY_STAGES[stage],key=now.clip;
        if(key!==current){actions[current].fadeOut(.18);actions[key].reset().fadeIn(.18).play();current=key;}
        if(now.tag==='run'){
          const phase=stageTime/now.dur;
          const pt=boyRoutePoint(phase);
          wrapper.position.set(pt.x,pt.y,pt.z);
          // 朝向沿路线方向平滑追随；把角度差限制在 ±π，避免转身时绕远路。
          let diff=pt.yaw-facing;
          while(diff>Math.PI)diff-=Math.PI*2;
          while(diff<-Math.PI)diff+=Math.PI*2;
          facing+=diff*Math.min(1,delta*5);
          wrapper.rotation.y=facing;
        }else{
          // 挥手/跳跃在跑步落点原地做，不再瞬移回 home——这是之前"突然回原点"的根因。
          const rest=boyRoutePoint(0);
          wrapper.position.set(rest.x,rest.y,rest.z);
          let diff=rest.yaw-facing;
          while(diff>Math.PI)diff-=Math.PI*2;
          while(diff<-Math.PI)diff+=Math.PI*2;
          facing+=diff*Math.min(1,delta*3);
          wrapper.rotation.y=facing+Math.sin(time*.5)*.05;
        }
        mixer.update(delta);
      }
    };
  } catch(error){
    console.warn('[xiangjiang] 小男孩加载失败，保留灰盒',error);
    return null;
  }
}

// 没有骨骼的静态模型：用整体小幅姿态变化体现"在忙"，不碰脚底高度。
function makeStaticMotion(placeholder,kind,seed=0){
  // 动内层模型而不是 wrapper：wrapper 还要给 AgentInteract 做呼吸/转身，
  // 两边同时写 rotation/position 会打架，人物会抖。
  const obj=placeholder.replacement?.children[0];
  if(!obj)return null;
  const baseRotY=obj.rotation.y,baseRotX=obj.rotation.x,baseY=obj.position.y;
  return {
    update(time){
      if(!obj.parent)return;
      if(kind==='commander'){
        obj.rotation.y=baseRotY+Math.sin(time*.55+seed)*.20;
        obj.rotation.z=Math.sin(time*.85+seed)*.022;
        obj.position.y=baseY+Math.sin(time*1.5+seed)*.012;
      }else if(kind==='boatman'){
        // 人在船里，跟着船身小幅前后摇，像在撑桨
        obj.rotation.x=baseRotX+Math.sin(time*1.15+seed)*.10;
        obj.rotation.z=Math.sin(time*.72+seed)*.045;
        obj.position.y=baseY+Math.sin(time*.8+seed)*.02;
      }else if(kind==='wounded'){
        // 坐着的伤员只做很轻的呼吸，不晃身体，避免喧宾夺主
        obj.scale.y=1+Math.sin(time*1.25+seed)*.010;
      }
    }
  };
}

// 浮桥远端的过江队伍：用真人的骨骼行走动画替换原来的深色剪影。
// 之前那 6 个胶囊人形远看像悬空黑影，分不清是什么，故收敛成 3 名可辨认的士兵。
function makeAnchor(parent,name,x,y,z,angle){
  const g=new THREE.Group();g.name='xiangjiang-greybox-'+name;
  g.position.set(x,y,z);g.rotation.y=angle;parent.add(g);
  return {group:g,name,baseY:y};
}
function farSoldierMotion(placeholder,{range=2.6,speed=.075,seed=0,dir=-1}={}){
  const obj=placeholder.replacement;
  if(!obj)return null;
  const home=obj.position.clone();
  return {
    update(time){
      if(!obj.parent)return;
      const p=(time*speed+seed)%1;
      // dir=-1 向对岸(-Z)，dir=+1 回近岸(+Z)；x 锁在桥中线 10 附近，绝不横着走进河里。
      obj.position.z=home.z+dir*p*range;
      obj.position.x=home.x+Math.sin(p*Math.PI*2+seed)*.035;
    }
  };
}

// 岸边搬运：从门板堆走到浮桥桥头，再折返，重复劳动动作。
// 朝向随行进方向切换，避免"陆地上乱走"——每一步都有明确起终点。
function carryMotion(placeholder,{from,to,speed=.16,phase=0}={}){
  const obj=placeholder.replacement;
  if(!obj)return null;
  const [fx,fz]=from,[tx,tz]=to;
  const dx=tx-fx,dz=tz-fz;
  // carryMotion 直接写 wrapper 朝向，必须自己补上 Tripo 模型正面 +X → +Z 的 -90°，
  // 否则搬运兵会侧着身子走（replaceGreybox 的 frontOffset 会被这里覆盖）。
  const FACING=-Math.PI/2;
  const yawGo=Math.atan2(dx,dz)+FACING,yawBack=Math.atan2(-dx,-dz)+FACING;
  return {
    update(time){
      if(!obj.parent)return;
      const cycle=(time*speed+phase)%2;
      const going=cycle<1;
      const t=going?cycle:2-cycle;
      const eased=t*t*(3-2*t); // 起步/折返处平滑减速
      obj.position.x=fx+dx*eased;
      obj.position.z=fz+dz*eased;
      obj.rotation.y=going?yawGo:yawBack;
    }
  };
}

export function createXiangjiangFerry() {
  const root=new THREE.Group();root.name='界首渡口浮桥灰盒';
  const wood=mat(C.wood),light=mat(C.woodLight),rope=mat(C.rope),earth=mat(C.earth);
  // 浮桥从近岸向江中延伸；这是可实现的局部画面，不冒充完整百舸争渡。
  box(root,3.2,.18,15,wood,10,.38,-6.6);
  for(let i=0;i<25;i++)box(root,3.3,.08,.5,i%3?wood:light,10,.51,.6-i*.59);
  for(const z of [-2.6,-6.7,-10.8]){
    beam(root,[8.5,.61,z],[11.5,.61,z],.025,rope);
    beam(root,[8.5,.61,z],[9.5,-.05,z-.8],.022,rope);
    beam(root,[11.5,.61,z],[10.5,-.05,z-.8],.022,rope);
  }
  // 新加的两艘渡船移到江面远处 (8.74,-20.26) 一带，避免遮挡近景静态老船夫与浮桥桥头。
  // 用户实测坐标 y=0.23 是船身基准高度，浮沉动画围绕它小幅起伏。
  const boats=[makeBoat(root,8.74,-20.26,.23),makeBoat(root,11.2,-21.6,.23)];
  // 岸边木料与门板：门板改成带边框、门芯板和合页的旧木门，不再是一块纯色方板。
  for(let i=0;i<4;i++){
    const strip=box(root,2.2,.085,.40,i%2?wood:light,6.9+i*.12,.49+i*.095,2.4);
    strip.rotation.y=(i%2?1:-1)*.035;
  }
  const door=makeDoorPanel(root,9.0,3.2,-.28,-.09);
  for(const z of [1.4,3.3])beam(root,[6.8,.44,z],[6.8,1.7,z],.045,wood);
  beam(root,[6.8,1.7,1.4],[6.8,1.7,3.3],.045,wood);
  // 救护点整体右移，让出沿岸道路；遮棚、担架与药箱保持成组。
  for(const x of [5.6,8.2])for(const z of [3.5,6.1])beam(root,[x,.45,z],[x,2.35,z],.045,wood);
  const canopy=mesh(new THREE.PlaneGeometry(3.2,3.2,8,8),mat(0xb8b09a,{side:THREE.DoubleSide}),root,6.9,2.4,4.8);
  canopy.rotation.x=-Math.PI/2;
  const canopyPos=canopy.geometry.getAttribute('position');
  for(let i=0;i<canopyPos.count;i++){
    const px=canopyPos.getX(i),py=canopyPos.getY(i);
    canopyPos.setZ(i,-.18*(1-Math.abs(px)/1.6)*(1-Math.abs(py)/1.6)+Math.sin(px*3)*.025);
  }
  canopyPos.needsUpdate=true;canopy.geometry.computeVertexNormals();
  for(const x of [5.6,8.2])for(const z of [3.5,6.1])beam(root,[x,2.35,z],[6.9,2.22,4.8],.012,mat(C.rope));
  const stretcher=makeStretcher(root,6.9,4.5);
  box(root,.65,.42,.48,mat(0x6d624e),7.75,.68,3.8);
  box(root,.16,.09,.13,mat(0xb5aa8c),7.75,.92,3.8);
  // 道路旁的沙袋、弹药箱、水壶与木料，交代忙碌而有序的渡口。
  const sandbagMat=mat(0x91866b),crateMat=mat(0x6f6047),metal=mat(0x55594f);
  for(let row=0;row<2;row++)for(let i=0;i<4-row;i++){
    const bag=mesh(new THREE.CapsuleGeometry(.16,.34,3,7),sandbagMat,root,2.7+i*.38+row*.12,.58+row*.22,1.1);
    bag.rotation.z=Math.PI/2;bag.rotation.y=.08*(i%2?1:-1);
  }
  for(const [x,z,h] of [[13.4,3.2,.48],[13.4,4.05,.48],[12.6,3.6,.38]]){
    box(root,.72,h,.56,crateMat,x,.45+h/2,z);
    box(root,.76,.06,.60,light,x,.45+h+.03,z);
    beam(root,[x-.27,.48,z-.29],[x+.27,.45+h,z-.29],.018,metal);
  }
  for(let i=0;i<3;i++){
    const flask=mesh(new THREE.SphereGeometry(.14,10,7),metal,root,5.2+i*.34,.60,1.0+i*.12);
    flask.scale.set(1,.8,.7);
    mesh(new THREE.CylinderGeometry(.055,.055,.08,8),metal,flask,0,.14,0);
  }
  // 两盏不投影的暖色马灯，避免增加实时阴影开销。
  for(const [x,z] of [[5.0,.5],[12.4,5.7]]){
    beam(root,[x,.45,z],[x,2.05,z],.035,wood);
    beam(root,[x,2.05,z],[x+.35,2.05,z],.03,wood);
    const lanternMat=mat(0xd7ad63,{emissive:0xd78e35,emissiveIntensity:.55});
    box(root,.24,.34,.24,lanternMat,x+.35,1.82,z);
    box(root,.30,.05,.30,metal,x+.35,2.01,z);
  }
  const lamp=new THREE.PointLight(0xffbd70,.7,7,2);lamp.position.set(5.35,1.85,.5);root.add(lamp);
  // 路边小旗与盘绳，作为低成本的渡口氛围标记。
  beam(root,[13.6,.45,1.0],[13.6,2.7,1.0],.032,wood);
  const flag=mesh(new THREE.PlaneGeometry(.72,.46),mat(0x8d4b3e,{side:THREE.DoubleSide}),root,13.96,2.42,1.0);
  flag.rotation.y=-.15;
  for(let i=0;i<3;i++){
    const coil=mesh(new THREE.TorusGeometry(.25+i*.055,.022,5,20),rope,root,12.5,.49+i*.025,2.15);
    coil.rotation.x=Math.PI/2;
  }
  // 江边系船柱、木桶、竹篮与担架旁药品，提升近景细节密度。
  for(const x of [7.4,12.8])mesh(new THREE.CylinderGeometry(.10,.13,.8,8),wood,root,x,.72,.4);
  for(const [x,z] of [[12.1,1.55],[2.35,2.7]]){
    const barrel=mesh(new THREE.CylinderGeometry(.26,.22,.48,12),wood,root,x,.69,z);
    for(const y of [.52,.84])mesh(new THREE.TorusGeometry(.255,.022,6,18),metal,barrel,0,y-.69,0).rotation.x=Math.PI/2;
  }
  const basket=mesh(new THREE.CylinderGeometry(.30,.22,.28,10,1,true),mat(0x8e7c56,{side:THREE.DoubleSide}),root,2.35,.60,4.7);
  for(let i=0;i<5;i++)beam(root,[2.35+Math.cos(i*1.26)*.24,.74,4.7+Math.sin(i*1.26)*.24],
    [2.35+Math.cos(i*1.26)*.18,.50,4.7+Math.sin(i*1.26)*.18],.014,mat(0xb2a078));
  box(root,.34,.09,.24,mat(0xb5aa8c),7.75,1.05,3.8);
  for(let i=0;i<3;i++)box(root,.11,.035,.18,mat(0xd8d1bc),7.65+i*.10,1.11,3.8);
  beam(root,[8.15,.48,1.3],[8.15,1.12,1.3],.018,metal);
  const lantern=mesh(new THREE.OctahedronGeometry(.15),mat(0xc9a45f,{emissive:0x6a4a17,emissiveIntensity:.4}),root,8.15,1.0,1.3);

  // 位置按用户在场景里实测的世界坐标摆放。桥头(10.34,1.31)→江心(-Z)，
  // 门板堆(6.34,1.91)在桥头左侧，指挥员(12.94,1.01)在右侧，百姓(6.73,8.06)在岸上后方。
  const civilian=makePerson(root,{name:'百姓',x:6.73,z:8.06,y:.61,color:0x777364,angle:2.65});
  // 门板改为斜扛在肩侧、明显低于头顶，避免与正式人物头部穿模。
  const plank=box(civilian.group,1.42,.085,.34,light,.02,1.17,.02);plank.rotation.z=-.19;
  // 卫生员在救护点，面向伤员(6.9,4.6)。
  const medic=makePerson(root,{name:'卫生员',x:6.0,z:5.4,color:C.medic,angle:2.30});
  medic.leftArm.rotation.x=-.85;medic.rightArm.rotation.x=-1.05;
  // 新船工跟着新船挪到远处船上（原 8.7,-4.1 会让近景出现两个船夫）；近景对话交给静态老船夫。
  const boatman=makePerson(root,{name:'船工',x:8.74,z:-20.0,color:0x686c61,y:.46,angle:2.9});
  // 用户实测此位置指挥员面朝方向相反，回正：angle -1.46 → +π（1.68）。
  const commander=makePerson(root,{name:'指挥员',x:12.94,z:1.01,y:.38,color:C.red,angle:1.68});
  commander.rightArm.rotation.z=-1.65;commander.rightArm.rotation.x=-.25;
  // 伤员：坐立伤员模型，面向渡口方向。
  const wounded=makePerson(root,{name:'伤员',x:6.9,z:4.6,color:0x777b6d,seated:true,angle:2.33});
  wounded.group.position.y=.45;
  // 两名士兵改为门板搬运：从门板堆(6.34,1.91)往返桥头(10.34,1.31)，有明确任务不再乱走。
  const sentry=makePerson(root,{name:'固定士兵',x:6.34,z:1.91,y:.39,color:C.red,angle:1.72});
  const guard=makePerson(root,{name:'固定士兵',x:8.4,z:1.6,y:.39,color:C.red,angle:1.72});
  // 小男孩跟在百姓侧前方，同样面向渡口。
  const boy=makePerson(root,{name:'小男孩',x:7.6,z:7.3,y:.61,color:0x6f736a,angle:2.71});
  boy.group.scale.setScalar(.62);
  const people=[civilian,medic,boatman,commander,wounded,sentry,guard,boy];
  // 全部占位人物替换为真实模型；任一加载失败时保留灰盒，保证演示不中断。
  const mixers=[],motions=[],pending=[];
  const load=(placeholder,file,height,options)=>{
    const task=replaceGreybox(root,placeholder,file,height,options).then(mixer=>{if(mixer)mixers.push(mixer);});
    pending.push(task);
    return task;
  };
  // 百姓用自带的 bow 动画循环做致意，比只有灰盒呼吸更像活人。
  void load(civilian,'../agents/people',1.7,{clip:'bow',phase:.3});
  void load(medic,'../agents/nurse',1.68,{animation:'care'});
  void load(boatman,'field-supplied/farmer-greeting');
  void load(commander,'../agents/指挥员');
  // 坐立伤员：模型自身高约 0.98（坐姿），按 0.95 缩放，直接坐地面，不旋转。
  void load(wounded,'../agents/坐立伤员',.95);
  // 岸边两名搬运兵改为静态站定（不播放 walk、不往返），降低同时运行的动画数，缓解卡顿。
  void load(sentry,'../agents/tripo_convert_walk',1.7,{frontOffset:-Math.PI/2});
  void load(guard,'../agents/tripo_convert_walk',1.7,{frontOffset:-Math.PI/2});
  let boyMotion=null;
  const boyTask=loadBoy(root,boy).then(motion=>{if(motion)boyMotion=motion;});
  pending.push(boyTask);
  // 静态模型（无骨骼）的整体微动作，加载成功才有 replacement，故挂在 load 之后。
  Promise.all(pending).then(()=>{
    for(const [p,kind,seed] of [[commander,'commander',0],[boatman,'boatman',1.2],[wounded,'wounded',2.1]]){
      const m=makeStaticMotion(p,kind,seed);if(m)motions.push(m);
    }
  });
  // 浮桥上的过江队伍：默认 3 名向对岸(-Z)、2 名回近岸(+Z)，一去一回有渡江感。
  // 为缓解卡顿，可对话的「过江战士甲」与一名返程战士设为静态站定（static:true），
  // 只保留 3 名走动；静态者仍保留骨骼模型与朝向，只是不播 walk、不做位移。
  // rot=π→模型正面朝 -Z；rot=0→朝 +Z；frontOffset 补偿 Tripo 模型正面 +X。
  const farSpecs=[
    {name:'过江战士甲',x:10.2,z:-1.0,rot:Math.PI,dir:-1,phase:0,static:true},
    {name:'过江战士乙',x:10.1,z:-3.6,rot:Math.PI,dir:-1,phase:.38},
    {name:'过江战士丙',x:10.0,z:-6.2,rot:Math.PI,dir:-1,phase:.71},
    {name:'返程战士甲',x:10.35,z:-5.0,rot:0,dir:1,phase:.2,static:true},
    {name:'返程战士乙',x:10.4,z:-8.0,rot:0,dir:1,phase:.58}
  ];
  for(const spec of farSpecs){
    const anchor=makeAnchor(root,spec.name,spec.x,.55,spec.z,spec.rot);
    const task=replaceGreybox(root,anchor,'../agents/tripo_convert_walk',1.42,
      {clip:spec.static?null:'walk',phase:spec.phase*2,frontOffset:-Math.PI/2}).then(mixer=>{
        if(mixer)mixers.push(mixer);
        if(spec.static)return; // 静态者不挂位移动画
        const m=farSoldierMotion(anchor,{seed:spec.phase,dir:spec.dir});if(m)motions.push(m);
      });
    pending.push(task);
  }
  // 对话卡片要等人物 wrapper 建好才挂；否则 AgentInteract 找不到 targetNode。
  root.userData.ready=Promise.allSettled(pending).then(()=>root);
  label(root,'临时救护点',6.9,2.95,4.8);
  label(root,'浮桥',10,1.55,-1.4);
  const quote=storyCard(root,'百姓 · 湘江记忆',
    ['“三年不饮湘江水，十年不食湘江鱼。”','百姓记住的不是江水，是那些没能过江的人。'],
    6.73,3.35,8.06,2.3,.625);
  quote.userData.story=true;
  // 江面水波：浮桥两侧半透明细波，缓慢横向漂移，让静止的江面有流动感。
  const waves=[];
  const waveMat=mat(0xaebbb2,{transparent:true,opacity:.28,depthWrite:false,roughness:1});
  for(const side of [-1,1])for(let i=0;i<7;i++){
    const w=mesh(new THREE.PlaneGeometry(1.6+i*.18,.055),waveMat,root,
      10+side*(2.0+i*.42),.09,-1.6-i*1.9);
    w.rotation.x=-Math.PI/2;w.castShadow=false;w.receiveShadow=false;
    w.userData.baseX=w.position.x;w.userData.phase=i*.8+side;
    waves.push(w);
  }
  // 远处过江队伍已改为 3 名带行走动画的真实士兵（见上方 farSpecs），不再用暗色胶囊剪影。
  // 渡口生活杂物：斗笠、布包袱、草鞋、竹竿堆，让岸边有人停留过的痕迹。
  // 斗笠：锥形顶 + 草色边沿，放在木料旁。
  const hatMat=mat(0x9c8a5f),clothMat=mat(0x6c6658);
  const hat=mesh(new THREE.ConeGeometry(.34,.20,12),hatMat,root,6.6,.66,2.6);
  hat.rotation.z=.18;
  mesh(new THREE.CylinderGeometry(.34,.34,.025,12),hatMat,root,6.6,.57,2.6);
  // 蓝布包袱：方块 + 系带，放在沙袋旁。
  const bundle=mesh(new THREE.BoxGeometry(.46,.34,.38),clothMat,root,4.2,.72,2.4);
  bundle.rotation.y=.3;
  beam(root,[4.05,.72,2.21],[4.36,.72,2.59],.018,mat(C.rope));
  // 草鞋：两双扁平椭圆，丢在道路边。
  for(const [sx,sz,rot] of [[5.4,3.2,.4],[5.62,3.0,-.3],[3.6,3.6,1.1]]){
    const shoe=mesh(new THREE.SphereGeometry(.16,8,5),mat(0x8a7d5a),root,sx,.52,sz);
    shoe.scale.set(1,.28,.55);shoe.rotation.y=rot;
  }
  // 竹竿堆：几根细长竹料斜靠在弹药箱旁，交代搭桥取材。
  for(let i=0;i<4;i++){
    const pole=mesh(new THREE.CylinderGeometry(.035,.045,2.2,6),mat(0x8b9461),root,12.0+i*.10,.9,4.4);
    pole.rotation.z=(i-1.5)*.12;pole.rotation.x=.15;
  }
  // 天空飞鸟：三只 V 形剪影在高空缓慢盘旋，给静态天空一点生机。
  // 用三角形面片而非细圆柱，避免远看变成断开的线段。
  const birds=[];
  const birdMat=mat(0x4a524c,{side:THREE.DoubleSide,transparent:true,opacity:.7,depthWrite:false});
  for(let i=0;i<3;i++){
    const bird=new THREE.Group();root.add(bird);
    const wingShape=new THREE.Shape();
    wingShape.moveTo(-.40,.09);wingShape.lineTo(0,-.03);wingShape.lineTo(-.38,.02);wingShape.lineTo(-.40,.09);
    const wingL=mesh(new THREE.ShapeGeometry(wingShape),birdMat,bird);
    const wingR=mesh(new THREE.ShapeGeometry(wingShape),birdMat,bird);
    wingR.scale.x=-1;
    wingL.castShadow=false;wingR.castShadow=false;
    bird.userData.phase=i*1.8;bird.userData.baseX=0+i*1.5;
    bird.position.set(bird.userData.baseX,7.2+i*.6,-16-i*.8);
    birds.push({bird,wingL,wingR});
  }
  // 远处光华铺方向的低强度硝烟，不做爆炸与血腥表现。
  const smoke=new THREE.Group();smoke.position.set(-8,1,-18);root.add(smoke);
  const smokeMat=mat(C.smoke,{transparent:true,opacity:.18,depthWrite:false});
  for(let i=0;i<6;i++){
    const puff=mesh(new THREE.IcosahedronGeometry(1,1),smokeMat,smoke,i*.7,1+i*.55,Math.sin(i)*.5);
    puff.scale.set(1.5+i*.25,.9+i*.15,1.3);puff.castShadow=false;puff.receiveShadow=false;
    puff.userData.baseY=puff.position.y;puff.userData.phase=i*.8;
  }
  // 一缕近处细烟柱：远处江对岸，缓慢上升，强化战地氛围但不做爆炸。
  const plume=new THREE.Group();plume.position.set(-8,.4,-15);root.add(plume);
  const plumeMat=mat(0x6f6d66,{transparent:true,opacity:.10,depthWrite:false});
  for(let i=0;i<5;i++){
    const puff=mesh(new THREE.IcosahedronGeometry(.7,1),plumeMat,plume,
      Math.sin(i*1.2)*.25,1.1+i*.72,Math.cos(i)*.2);
    puff.scale.set(.8+i*.14,1.1+i*.10,.8);puff.castShadow=false;puff.receiveShadow=false;
    puff.userData.baseY=puff.position.y;puff.userData.phase=i*.9;
  }
  const labels=root.children.filter(o=>o.isSprite&&!o.userData.story);
  let lastTime=0;
  root.userData.update=(time)=>{
    const delta=lastTime?Math.min(.1,Math.max(0,time-lastTime)):0;lastTime=time;
    for(const mixer of mixers)mixer.update(delta);
    for(const motion of motions)motion.update(time);
    boyMotion?.update(delta,time);
    boats[0].position.y=boats[0].userData.baseY+Math.sin(time*.8)*.025;
    boats[1].position.y=boats[1].userData.baseY+Math.sin(time*.8+1.4)*.025;
    // 灰盒只在模型加载失败时才可见；此时仍给它一点生气，保证兜底画面不僵。
    for(let i=0;i<people.length;i++){
      const p=people[i];if(!p.group.visible)continue;
      p.head.rotation.y=Math.sin(time*.45+i)*.08;
      if(p.name!=='伤员')p.torso.scale.y=1+Math.sin(time*1.3+i)*.006;
    }
    if(medic.group.visible)medic.rightArm.rotation.x=-1.05+Math.sin(time*1.2)*.12;
    if(boatman.group.visible){
      boatman.leftArm.rotation.x=-.7+Math.sin(time*1.1)*.22;
      boatman.rightArm.rotation.x=-.7-Math.sin(time*1.1)*.22;
    }
    waveMat.opacity=.24+Math.sin(time*1.2)*.06;
    for(const w of waves){
      w.position.x=w.userData.baseX+Math.sin(time*.7+w.userData.phase)*.18;
    }
    flag.rotation.y=-.15+Math.sin(time*.6)*.07;
    lantern.material.emissiveIntensity=.4+Math.sin(time*2.1)*.12;
    smoke.position.x=-8+Math.sin(time*.08)*.6;
    for(const puff of smoke.children){
      puff.position.y=puff.userData.baseY+((time*.18+puff.userData.phase)%3)*.6;
    }
    for(const puff of plume.children){
      puff.position.y=puff.userData.baseY+((time*.32+puff.userData.phase)%3.6)*.8;
    }
    for(const {bird,wingL,wingR} of birds){
      bird.position.x=bird.userData.baseX+Math.sin(time*.16+bird.userData.phase)*1.0;
      bird.position.y=7.2+bird.userData.phase*.4+Math.sin(time*.5+bird.userData.phase)*.18;
      const flap=Math.sin(time*3.2+bird.userData.phase)*.30;
      wingL.rotation.z=flap;wingR.rotation.z=-flap;
    }
    for(const l of labels)l.material.opacity=.88+Math.sin(time*.7)*.08;
  };
  return root;
}
