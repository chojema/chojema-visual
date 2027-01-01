# three.js 3D 장면

HTML 장면, 제품 영상, 발표 자료에 넣는 가벼운 실시간 3D를 three.js로 만든다. 회전하는 로고, 제품 턴테이블, 3D 차트와 파티클, 카메라 이동이 대상이다. 실사 재질, 정밀한 그림자와 반사, 복잡한 장면, `.blend` 납품은 [3D 제작](blender.md)을 쓴다. 이미 React Three Fiber나 다른 three.js 구조가 있는 프로젝트는 그 구조와 버전을 유지하고 아래의 결정적 렌더 규칙만 적용한다.

## 라이브러리 준비

three.js는 프로젝트 안의 로컬 파일로 읽는다. [렌더러](rendering.md)는 오프라인으로 실행하므로 CDN 주소는 렌더에서 실패한다. 기존 Node 프로젝트는 `npm install three`를 쓰고, 그 밖에는 패키지의 `build/three.module.js`, `build/three.core.js`와 실제로 쓰는 `examples/jsm` 파일을 `vendor/three/`에 같은 상대 구조로 복사한다. 애드온은 `../utils/` 등 다른 애드온을 가져오므로 해당 파일도 함께 둔다. 배포 파일 구성은 버전마다 다르므로 `build` 폴더에서 실제 이름을 확인한다. 예를 들어 0.188에는 `.min.js` 파일이 없고, `three.core.js`가 없는 이전 버전도 있다. three.js의 MIT `LICENSE`를 같은 폴더에 넣고 버전을 고정한다.

```html
<script type="importmap">
{ "imports": { "three": "./vendor/three/build/three.module.js",
               "three/addons/": "./vendor/three/examples/jsm/" } }
</script>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
</script>
```

## 결정적 렌더 계약

[렌더링](rendering.md)의 장면 계약을 그대로 따른다. 3D에서는 다음을 추가로 지킨다.

- 카메라, 물체, 조명, 재질 값을 모두 시간 `t = frame / fps`의 함수로 계산한다. `mesh.rotation.y += 0.01` 같은 누적 변형과 `THREE.Clock`, `getDelta()`는 프레임 출력에 쓰지 않는다. 임의의 프레임을 어떤 순서로 불러도 같은 화면이어야 한다.
- glTF 애니메이션은 `mixer.update(delta)` 대신 `mixer.setTime(t)`로 위치를 정한다. 물리 시뮬레이션은 [미리 계산한 프레임별 값](#물리-동작)을 읽는다.
- 무작위 배치는 시드 고정 난수로 한 번만 만든다. `Math.random()`을 그리기 함수 안에서 부르지 않는다.
- `new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })`, `renderer.setPixelRatio(1)`, `renderer.outputColorSpace = THREE.SRGBColorSpace`를 쓴다. 크기는 `innerWidth`, `innerHeight`에 맞춘다.
- 모델과 텍스처 읽기를 하나의 Promise로 모으고 `renderFrame`에서 기다린 뒤 그린다. 읽기 실패는 예외로 알린다.
- 미리보기는 `window.__CHOJEMA_RENDER__`가 거짓일 때만 `renderer.setAnimationLoop`로 같은 그리기 함수를 부른다. `OrbitControls` 같은 조작은 미리보기 전용으로 두고 렌더 때 만들지 않는다.

```js
const ready = Promise.all([loadGLB('model.glb')]).then(([gltf]) => scene.add(gltf.scene));
function draw(t) {
  camera.position.set(Math.sin(t * 0.8) * 4, 1.2, Math.cos(t * 0.8) * 4);
  camera.lookAt(0, 0, 0);
  renderer.render(scene, camera);
}
window.renderFrame = async (frame, fps) => { await ready; draw(frame / fps); };
if (!window.__CHOJEMA_RENDER__) {
  const start = performance.now();
  ready.then(() => renderer.setAnimationLoop(() => draw((performance.now() - start) / 1000)));
}
```

## 로컬 모델 읽기

렌더러는 `file://`의 ES 모듈과 XHR 읽기를 허용한다. `fetch`는 `file://`에서 허용되지 않으므로 `GLTFLoader.load()`와 `FileLoader`는 실패한다. 모델은 텍스처를 담은 단일 `.glb`로 두고 XHR로 읽어 `parse`에 넘긴다. `TextureLoader`는 이미지 요소를 쓰므로 그대로 읽힌다.

```js
function loadGLB(url) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.onload = () => (xhr.status === 0 || xhr.status === 200) && xhr.response
      ? new GLTFLoader().parse(xhr.response, '', resolve, reject)
      : reject(new Error(`Could not load ${url}`));
    xhr.onerror = () => reject(new Error(`Could not load ${url}`));
    xhr.send();
  });
}
```

일반 브라우저는 파일을 두 번 눌러 연 페이지의 ES 모듈을 막는다. 사람이 미리볼 때는 프로젝트 폴더에서 `python -m http.server`처럼 로컬 서버로 연다. HTML 자체를 납품하면 받는 쪽에도 로컬 서버가 필요하다는 점을 알리거나, 프로젝트에 이미 있는 번들러로 한 파일에 묶는다.

## 물리 동작

낙하, 충돌, 쌓임, 진자, 용수철처럼 물체끼리 힘을 주고받는 장면에만 쓴다. 공 하나가 떨어지거나 튀는 정도는 시간 함수로 직접 그린다. 물리는 앞 상태에서 다음 상태를 계산하므로 `renderFrame` 안에서 돌리지 않는다. 렌더 전에 [Rapier](https://rapier.rs/docs/user_guides/javascript/getting_started_js)로 한 번 계산해 프레임별 자세와 충돌 시각을 파일로 저장하고, 장면은 그 값만 읽는다. Rapier는 이런 장면이 있는 프로젝트에만 `npm install @dimforge/rapier3d-compat`로 설치하고 버전을 고정한다. 출력한 `physics.js`만 있으면 장면을 렌더할 수 있다.

```js
// bake-physics.mjs
import { writeFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
await RAPIER.init();

const FPS = 30, FRAMES = 150, SUBSTEPS = 8;
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.timestep = 1 / (FPS * SUBSTEPS);
world.integrationParameters.numSolverIterations = 64; // 기본값 4는 용수철과 진자의 흔들림을 눈에 띄게 줄인다
const events = new RAPIER.EventQueue(true);
const bodies = {}, names = new Map(), still = { x: 0, y: 0, z: 0 };
const spinners = [], length = v => Math.hypot(v.x, v.y, v.z);
let maxSpin = 0;

function add(name, desc, shape, { restitution = 0.2, friction = 0.6, report = false } = {}) {
  const body = world.createRigidBody(desc);
  shape.setRestitution(restitution).setFriction(friction);
  if (report) shape.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
  names.set(world.createCollider(shape, body).handle, name);
  if (body.isDynamic()) bodies[name] = body;
  if (shape.shape.type !== RAPIER.ShapeType.Ball) spinners.push(body);
  return body;
}

const { RigidBodyDesc: Body, ColliderDesc: Shape } = RAPIER;
add('floor', Body.fixed().setTranslation(0, -0.5, 0), Shape.cuboid(10, 0.5, 10));
add('ball', Body.dynamic().setTranslation(-1.5, 3, 0), Shape.ball(0.4), { restitution: 0.8, report: true });
add('box', Body.dynamic().setTranslation(1, 0.3, 0), Shape.cuboid(0.3, 0.3, 0.3));
const pivot = add('pivot', Body.fixed().setTranslation(2.6, 2.5, 0), Shape.ball(0.05));
const bob = add('bob', Body.dynamic().setTranslation(4.6, 2.5, 0), Shape.ball(0.3), { report: true });
world.createImpulseJoint(RAPIER.JointData.spherical({ x: 0, y: 0, z: 0 }, { x: -2, y: 0, z: 0 }), pivot, bob, true);
const hook = add('hook', Body.fixed().setTranslation(-3.5, 4, 0), Shape.ball(0.05));
const weight = add('weight', Body.dynamic().setTranslation(-3.5, 3, 0), Shape.ball(0.2).setMass(1));
// 자연 길이(m), 강성(N/m), 감쇠(N·s/m), 두 물체의 연결점
world.createImpulseJoint(RAPIER.JointData.spring(1, 40, 0, still, still), hook, weight, true);

const round = value => +value.toFixed(5);
const tracks = Object.fromEntries(Object.keys(bodies).map(name => [name, []]));
const contacts = [];
function record() {
  for (const [name, body] of Object.entries(bodies)) {
    const p = body.translation(), q = body.rotation();
    tracks[name].push([p.x, p.y, p.z, q.x, q.y, q.z, q.w].map(round));
  }
}

record();
for (let step = 1; step <= (FRAMES - 1) * SUBSTEPS; step++) {
  const before = Object.fromEntries(Object.entries(bodies).map(([name, body]) => [name, body.linvel()]));
  // 한 스텝에 움직일 거리만큼 앞을 살펴 빠른 물체가 얇은 물체를 뚫지 않게 한다
  for (const name in bodies) bodies[name].setSoftCcdPrediction(length(before[name]) * world.timestep * 2);
  for (const body of spinners) maxSpin = Math.max(maxSpin, length(body.angvel()));
  world.step(events);
  events.drainCollisionEvents((h1, h2, started) => {
    if (!started) return;
    const a = names.get(h1), b = names.get(h2), va = before[a] ?? still, vb = before[b] ?? still;
    const speed = Math.hypot(va.x - vb.x, va.y - vb.y, va.z - vb.z);
    contacts.push({ time: round(step * world.timestep), frame: Math.ceil(step / SUBSTEPS), a, b, speed: round(speed) });
  });
  if (step % SUBSTEPS === 0) record();
}
writeFileSync('physics.js', `export default ${JSON.stringify({ fps: FPS, tracks, contacts })};\n`);
console.table(contacts);
const needed = Math.ceil(maxSpin / (FPS * 0.08));
if (needed > SUBSTEPS) console.warn(`회전이 빠릅니다. 도는 물체가 다른 물체를 지나치지 않도록 SUBSTEPS를 ${needed} 이상으로 올리세요.`);
```

장면에서는 시간으로 저장된 자세를 고른다. 메시 이름과 원점을 물리 물체와 맞춘다.

```js
import physics from './physics.js';

function applyPose(mesh, name, t) {
  const track = physics.tracks[name];
  const v = track[Math.min(Math.round(t * physics.fps), track.length - 1)];
  mesh.position.set(v[0], v[1], v[2]);
  mesh.quaternion.set(v[3], v[4], v[5], v[6]);
}
```

- 계산 fps와 길이를 최종 영상에 맞춘다. 값을 고치면 다시 계산한 뒤 렌더한다.
- 충돌 형상은 상자, 공, 볼록 껍질(`convexHull`)처럼 단순하게 둔다. `cuboid`에는 전체 크기의 절반을 넣는다.
- 빠르게 움직이는 물체의 관통은 기본 코드가 막는다. 시험에서는 초속 20~1000 m로 던진 공이 마주 오는 2 mm 판도 뚫지 못했다. `setCcdEnabled(true)`는 대신 쓰지 않는다. 부딪히는 두 물체에 모두 켜면 막지 못하고, 한쪽에만 켜도 상대가 움직이면 일부가 뚫었다.
- 빠르게 도는 막대나 날개는 위 방법으로 막히지 않는다. 계산 끝에 경고가 나오면 표시된 값까지 `SUBSTEPS`를 올린다.
- 반발 계수는 기본으로 맞닿은 두 물체의 평균을 쓴다. 공만 높이면 기대보다 덜 튀므로 바닥 값도 함께 정한다.
- 관절은 `JointData`의 `spherical`(진자, 사슬), `revolute`(경첩, 바퀴), `spring`(용수철)을 쓴다. `revolute`에는 두 연결점 다음에 회전축을 넣는다.
- `numSolverIterations`가 작으면 흔들림이 저절로 줄어든다. 감쇠 없는 용수철(1 kg, 40 N/m)을 6초 계산했을 때 기본값 4는 진폭의 89%, 64는 99.3%, 256은 99.8%를 유지했다. 이론값과의 최대 차이는 각각 29 mm, 1.9 mm, 0.8 mm였다. 물체가 수백 개라 계산이 너무 느릴 때만 값을 낮춘다.
- 용수철 하나가 흔들리는 장면은 물리 엔진 없이 시간 함수로 그리면 누적 오차가 없다. 평형 위치에서 `A`만큼 당겼다 놓은 추의 변위는 감쇠가 없을 때 `A * Math.cos(Math.sqrt(k / m) * t)`다.
- 같은 모양이 수십 개를 넘으면 메시를 따로 만들지 않고 `InstancedMesh`에 프레임별 자세를 넣는다.
- 떠 있거나 파고드는 물체는 충돌 형상과 같은 크기의 와이어프레임을 미리보기에만 겹쳐 찾는다.

`contacts`는 `report`를 켠 물체의 충돌 시각(초), 충돌이 처음 반영된 프레임, 부딪히기 직전의 상대 속도(m/s)다. 효과음은 `time`을 밀리초로 바꿔 [오디오](audio.md)의 `adelay`에 넣고, 자막과 화면 효과는 `frame`에 맞춘다. 구르거나 잘게 튀는 접촉까지 소리를 내지 않도록 `speed`가 작은 항목은 버리고, 음량은 `speed`에 따라 조절한다.

### 용수철 그리기

물리 엔진은 물체의 위치만 계산하므로 코일은 따로 그린다. 메시를 `scale`로 늘이면 철사 굵기까지 찌그러진다. 아래처럼 두 끝점의 거리로 나선을 다시 만들면 굵기와 감은 수가 유지된다.

```js
class CoilCurve extends THREE.Curve {
  constructor(length, { radius, turns, lead }) {
    super();
    Object.assign(this, { length, radius, turns, lead, arcLengthDivisions: turns * 48 });
  }
  getPoint(u, target = new THREE.Vector3()) {
    const end = 0.06, v = THREE.MathUtils.clamp((u - end) / (1 - 2 * end), 0, 1);
    const y = u < end ? this.lead * u / end
      : u > 1 - end ? this.length - this.lead * (1 - u) / end
      : this.lead + (this.length - 2 * this.lead) * v;
    const r = this.radius * THREE.MathUtils.smoothstep(Math.min(v, 1 - v) * this.turns, 0, 0.75);
    const angle = v * this.turns * Math.PI * 2;
    return target.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
  }
}

const UP = new THREE.Vector3(0, 1, 0);
function makeSpring(material, { radius = 0.16, wire = 0.022, turns = 9, lead = 0.2, axis = new THREE.Vector3(0, -1, 0) } = {}) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
  const base = new THREE.Quaternion().setFromUnitVectors(UP, axis), dir = new THREE.Vector3();
  mesh.userData.stretch = (from, to) => {
    dir.subVectors(to, from);
    const length = Math.max(dir.length(), 2 * lead + turns * 2 * wire);
    mesh.geometry.dispose();
    mesh.geometry = new THREE.TubeGeometry(new CoilCurve(length, { radius, turns, lead }), turns * 32, wire, 8);
    mesh.position.copy(from);
    mesh.quaternion.setFromUnitVectors(axis, dir.normalize()).multiply(base);
  };
  return mesh;
}
```

`scene.add(makeSpring(material))`로 한 번 만들고, 그리기 함수에서 `applyPose`로 추를 옮긴 다음 `spring.userData.stretch(고정점, 추.position)`을 부른다. `axis`에는 평소 놓이는 방향을 넣는다. 반대 방향을 넣으면 조금만 흔들려도 코일이 축을 중심으로 돈다. `lead`는 양 끝의 곧은 철사 길이이며, 추의 반지름보다 길게 두어야 코일이 추에 파묻히지 않는다. 코일은 감은 부분이 서로 닿는 길이(`2 * lead + turns * 2 * wire`)보다 짧아지지 않는다. 계산한 최소 길이가 이보다 길도록 감은 수와 굵기를 정한다.

## Blender 모델 가져오기

Blender에서 만든 모델은 glTF 2.0 바이너리(`.glb`)로 내보낸다. 재질은 Principled BSDF 기준으로 만들고 절차적 노드 텍스처는 이미지로 굽는다. glTF는 Y축이 위이고 Blender 내보내기가 축을 자동으로 바꾼다. 애니메이션은 액션 단위로 넘어가므로 three.js에서 이름으로 고른다.

```text
blender -b scene.blend --python-expr "import bpy; bpy.ops.export_scene.gltf(filepath='model.glb', export_format='GLB', export_apply=True, export_cameras=True)"
```

- `export_apply=True`가 없으면 베벨 같은 수정자가 빠진 원래 형상이 나간다. 카메라와 조명은 기본으로 내보내지 않는다. Blender 구도를 그대로 쓰려면 `export_cameras=True`로 내보내고 `gltf.cameras[0]`의 `aspect`를 화면 비율로 바꾼 뒤 `updateProjectionMatrix()`를 부른다.
- glTF에는 면 조명(Area)이 없고 그림자, 월드 배경, 렌더 설정도 넘어가지 않는다. 조명과 배경은 three.js에서 다시 만들고, Blender 렌더와 같은 명암을 기대하지 않는다.
- 내보낸 키 시간은 `Blender 프레임 / fps`다. Blender 시작 프레임이 1이면 첫 키가 0이 아니라 `1 / fps`에 있다. 렌더 프레임 번호를 Blender 프레임과 맞추려면 `mixer.setTime((frame + 시작 프레임) / fps)`를 쓴다. 빼먹으면 모든 동작이 한 프레임씩 늦다.

가져온 뒤 같은 프레임을 Blender와 나란히 렌더해 크기, 원점, 자세, 카메라 구도와 재질 색을 비교한다. 형상과 재질 작업 자체는 [3D 제작](blender.md)을 따른다.

## 렌더링과 확인

MP4는 [렌더링](rendering.md)의 `render-html.mjs`로 그대로 출력한다. 렌더러는 WebGL을 소프트웨어(SwiftShader)로 그려 컴퓨터마다 같은 결과를 내는 대신 GPU보다 느리다. 해상도, 안티에일리어싱, 그림자 맵 크기, 후처리가 시간을 크게 늘리므로 최종 크기로 몇 프레임을 먼저 출력해 프레임당 시간을 확인한다.

첫 프레임, 중간, 마지막 프레임을 추출해 모델이 실제로 보이는지, 색과 노출이 맞는지 확인한다. 같은 프레임을 다른 순서로 두 번 출력해 같은지도 본다. 첫 프레임만 비어 있으면 자산을 기다리지 않았거나 그리기가 `renderFrame` 밖에서 일어난 것이다.

## 발표 자료에 넣을 때

[HTML 발표 자료](presentations.md)에서는 해당 장이 보일 때만 `setAnimationLoop`를 켜고 장을 떠나면 `setAnimationLoop(null)`로 끈다. 브라우저의 WebGL 컨텍스트 수에는 한도가 있으므로 여러 장이 3D를 쓰면 캔버스 하나를 옮겨 쓰거나 떠난 장의 렌더러를 `dispose()`한다. 모션 감소 설정에서는 회전을 멈춘 정지 화면을 보여 준다. PowerPoint에는 three.js를 넣을 수 없으므로 MP4나 정지 이미지로 렌더해 삽입한다.

공식 자료: [three.js 설치](https://threejs.org/manual/#en/installation), [GLTFLoader](https://threejs.org/docs/#examples/en/loaders/GLTFLoader), [Blender glTF 내보내기](https://docs.blender.org/manual/en/latest/addons/import_export/scene_gltf2.html).
