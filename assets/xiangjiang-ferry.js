import * as THREE from './vendor/three.module.min.js';
import { loadModel } from './scene-models.js';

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

function makeBoat(parent,x,z,angle=0) {
  const boat=new THREE.Group();boat.position.set(x,.25,z);boat.rotation.y=angle;parent.add(boat);
  const hull=mat(0x554635);
  // 两端上翘的简化木船。
  const bottom=box(boat,1.8,.28,4.8,hull,0,0,0);
  bottom.geometry.translate(0,0,0);
  const sideL=box(boat,.18,.62,4.9,hull,-.94,.26,0);sideL.rotation.z=-.13;
  const sideR=box(boat,.18,.62,4.9,hull,.94,.26,0);sideR.rotation.z=.13;
  const bow=box(boat,1.9,.55,.28,hull,0,.25,-2.42);bow.rotation.x=-.32;
  const stern=box(boat,1.9,.55,.28,hull,0,.25,2.42);stern.rotation.x=.32;
  box(boat,1.65,.12,.42,mat(C.woodLight),0,.43,-1.25);
  box(boat,1.65,.12,.42,mat(C.woodLight),0,.43,1.25);
  beam(boat,[-1,.15,.7],[1.35,1.65,-2.6],.035,mat(C.rope));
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

function makeStretcher(parent,x,z) {
  const g=new THREE.Group();g.position.set(x,.62,z);g.rotation.y=-.12;parent.add(g);
  const canvas=mat(0x9b947e);
  box(g,.78,.08,1.9,canvas);
  for(const a of [-.42,.42])for(const b of [-.95,.95])beam(g,[a,-.32,b],[a,.02,b],.035,mat(C.wood));
  return g;
}

function disposeAsset(root) {
  const geometries=new Set(),materials=new Set();
  root.traverse(o=>{if(o.isMesh){geometries.add(o.geometry);for(const m of [].concat(o.material))materials.add(m);}});
  geometries.forEach(g=>g.dispose());
  materials.forEach(m=>{for(const value of Object.values(m))if(value?.isTexture)value.dispose();m.dispose();});
}

async function replaceGreybox(root,placeholder,file,height=1.7) {
  try {
    const model=await loadModel(file,'xiangjiang-agents-1');
    if(!root.parent){disposeAsset(model);return;}
    model.updateMatrixWorld(true);
    const bounds=new THREE.Box3().setFromObject(model);
    const size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
    if(!Number.isFinite(size.y)||size.y<=0)throw Error('人物模型高度无效');
    const scale=height/size.y;
    const wrapper=new THREE.Group();
    const source=placeholder.group||placeholder;
    wrapper.name='正式人物-'+placeholder.name;
    wrapper.position.copy(source.position);wrapper.rotation.copy(source.rotation);
    model.scale.setScalar(scale);
    model.position.set(-center.x*scale,-bounds.min.y*scale,-center.z*scale);
    wrapper.add(model);root.add(wrapper);
    model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;o.frustumCulled=false;}});
    // 百姓肩上的门板跟随正式模型，但保留原来的世界位置。
    const plank=source.children.find(o=>o.isMesh&&o.geometry?.type==='BoxGeometry');
    if(plank){root.attach(plank);plank.castShadow=true;}
    source.visible=false;
    root.userData.refreshShadows?.();
    console.log('[xiangjiang] 正式人物已接入',file,'原始高度',size.y.toFixed(3),'缩放',scale.toFixed(3));
  } catch(error) {
    console.warn('[xiangjiang] 人物加载失败，保留灰盒',file,error);
  }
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
  const boats=[makeBoat(root,8.7,-4.8),makeBoat(root,11.3,-8.8)];
  // 岸边木料与门板。
  for(let i=0;i<4;i++)box(root,2.2,.10,.42,i%2?wood:light,6.9+i*.12,.49+i*.11,2.4);
  const door=box(root,1.05,2.05,.10,wood,7.8,1.35,2.9);door.rotation.z=-.13;
  for(const z of [1.4,3.3])beam(root,[6.8,.44,z],[6.8,1.7,z],.045,wood);
  beam(root,[6.8,1.7,1.4],[6.8,1.7,3.3],.045,wood);
  // 救护点整体右移，让出沿岸道路；遮棚、担架与药箱保持成组。
  for(const x of [5.6,8.2])for(const z of [3.5,6.1])beam(root,[x,.45,z],[x,2.35,z],.045,wood);
  const canopy=mesh(new THREE.PlaneGeometry(3.2,3.2),mat(0xb8b09a,{side:THREE.DoubleSide}),root,6.9,2.4,4.8);
  canopy.rotation.x=-Math.PI/2;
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
  // 江边系船柱。
  for(const x of [7.4,12.8])mesh(new THREE.CylinderGeometry(.10,.13,.8,8),wood,root,x,.72,.4);

  const civilian=makePerson(root,{name:'百姓',x:7.5,z:1.8,color:0x777364,angle:-.45});
  // 扛在肩上的门板。
  const plank=box(civilian.group,2.15,.11,.40,light,0,1.51,0);plank.rotation.z=.08;
  const medic=makePerson(root,{name:'卫生员',x:6.4,z:5.2,color:C.medic,angle:2.7});
  medic.leftArm.rotation.x=-.85;medic.rightArm.rotation.x=-1.05;
  const boatman=makePerson(root,{name:'船工',x:8.7,z:-4.1,color:0x686c61,y:.48,angle:.1});
  const commander=makePerson(root,{name:'指挥员',x:11.3,z:1.5,color:C.red,angle:-.5});
  commander.rightArm.rotation.z=-1.65;commander.rightArm.rotation.x=-.25;
  const wounded=makePerson(root,{name:'伤员',x:6.95,z:4.7,color:0x777b6d,seated:true,angle:.3});
  wounded.torso.rotation.x=.18;
  // 两名固定哨兵：一名持枪看守道路，一名背行囊等待指令。
  const sentry=makePerson(root,{name:'固定士兵',x:5.0,z:1.2,color:C.red,angle:-.8});
  beam(sentry.group,[.24,.72,.08],[.24,1.63,.30],.025,mat(0x4a4034));
  const guard=makePerson(root,{name:'固定士兵',x:12.8,z:.7,color:C.red,angle:-.4});
  box(guard.group,.40,.46,.22,mat(0x6b6c55),0,1.2,-.25);
  beam(guard.group,[-.2,1.4,-.22],[.2,.91,-.22],.025,mat(C.rope));
  const people=[civilian,medic,boatman,commander,wounded,sentry,guard];
  // 正式模型异步接入失败时保留灰盒；卫生员暂不播放 Tripo 的错误动作。
  void replaceGreybox(root,civilian,'../agents/people');
  void replaceGreybox(root,medic,'../agents/nurse',1.68);
  void replaceGreybox(root,boatman,'field-supplied/farmer-greeting');
  label(root,'临时救护点',6.9,2.95,4.8);
  label(root,'浮桥',10,1.55,-1.4);
  // 远处光华铺方向的低强度硝烟，不做爆炸与血腥表现。
  const smoke=new THREE.Group();smoke.position.set(-8,1,-18);root.add(smoke);
  const smokeMat=mat(C.smoke,{transparent:true,opacity:.18,depthWrite:false});
  for(let i=0;i<6;i++){
    const puff=mesh(new THREE.IcosahedronGeometry(1,1),smokeMat,smoke,i*.7,1+i*.55,Math.sin(i)*.5);
    puff.scale.set(1.5+i*.25,.9+i*.15,1.3);puff.castShadow=false;puff.receiveShadow=false;
  }
  const labels=root.children.filter(o=>o.isSprite);
  root.userData.update=(time)=>{
    boats[0].position.y=.25+Math.sin(time*.8)*.025;boats[1].position.y=.25+Math.sin(time*.8+1.4)*.025;
    for(let i=0;i<people.length;i++){
      const p=people[i];p.head.rotation.y=Math.sin(time*.45+i)*.08;
      if(p.name!=='伤员')p.torso.scale.y=1+Math.sin(time*1.3+i)*.006;
    }
    medic.rightArm.rotation.x=-1.05+Math.sin(time*1.2)*.12;
    boatman.leftArm.rotation.x=-.7+Math.sin(time*1.1)*.22;boatman.rightArm.rotation.x=-.7-Math.sin(time*1.1)*.22;
    smoke.position.x=-8+Math.sin(time*.08)*.6;
    for(const l of labels)l.material.opacity=.88+Math.sin(time*.7)*.08;
  };
  return root;
}
