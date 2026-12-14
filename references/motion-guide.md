# AI 영상 연출 가이드(Motion Guide)

촬영 전 구도와 타이밍을 확인하거나 동영상 참조를 받는 생성 모델에 전달할 때 쓴다. 기존 장면이 있으면 원래 엔진에서 아래 숏 설계를 적용한다. 기존 장면을 단순 상자로 대체하지 않는다.

## 연출 설계

1. 대본에서 장소, 주 피사체, 이동 방향, 장면 전환 시점을 추린다. 각 숏의 시작과 끝에서 화면에 남아야 하는 대상과 크기를 정하고, 같은 동작을 이어 찍으면 앞 숏의 마지막 위치를 다음 숏의 시작에 맞춘다.
2. [예제](../assets/motion-guide.json)를 프로젝트에 `plan.json`으로 복사한다. `subject`에 최종 외형, 공간과 동작을, 각 `prompt`에 구도, 카메라 이동, 속도, 전환과 유지할 특징을 사용자 언어로 적는다. 카메라와 피사체 중 무엇이 움직이는지 명시한다. 추상 도형의 색과 모양은 최종 외형을 지정하지 않는다.
3. 단위는 m, Y축이 위다. `size`는 주 피사체 상자의 전체 폭, 높이, 깊이다. `set`은 배경 상자별 [중심, 크기] 목록이다. 각 숏은 `frames`(양의 정수), `lens`(36 mm 가로 기준 초점거리, mm), `camera`(카메라 위치), `target`(바라보는 지점), `lead`(피사체 중심)를 가진다. 세 경로는 각각 시작과 끝의 [x,y,z]를 직선으로 잇는다. 고정은 같은 좌표를 두 번 쓴다. 시선이 수직이 되지 않게 한다.
4. 공통 견본은 16:9, 이동 피사체 하나와 고정 배경을 지원한다. 곡선 이동, 회전, 여러 배우, 세로 화면이나 물리 동작은 해당 엔진에서 장면을 확장한다. 부드러운 회전을 여러 컷으로 바꾸지 않는다.

## 출력 선택

아래 명령은 프로젝트 폴더 기준이다. `<skill>`은 설치 경로로 바꾼다. 필요한 경로만 실행하고 매번 새 출력 폴더를 준다. [생성기](../scripts/motion-guide.mjs)는 공통으로 `shots.json`(0부터 시작하는 first와 frames), `prompt.txt`를 쓴다. 실행 중 외부 서비스로 전송하지 않는다.

[내레이션](narrated-video.md)이 있으면 생성기 명령 끝에 `--narration recorded/timed-script.json`을 붙인다. Fish Audio나 VoxCPM2의 실제 테이크로 만든 시간표 또는 durationMs가 있는 [견본 형식](../assets/narration-demo.json)을 쓴다. fps를 일치시킨다. 대사 하나당 숏 하나로 frames를 재계산하고 첫 숏에 시작 여백, 각 숏에 발화 뒤 쉼을 포함한다. 대사와 컷이 다르면 시간표를 참고해 직접 frames를 정하고 옵션을 생략한다. 음성 변경 후에는 재생성하고 최종 편집에서 소리를 맞춘다.

### Windows C++로 반복 작업

Windows x64, Direct3D 11 기능 수준 11.0 이상의 GPU, MSVC x64와 Windows SDK, Python 3.9 이상, FFmpeg(libx264), FFprobe가 필요하다. [원본](https://github.com/cth9191/cpp-motion-guide/tree/403e0307ba543220ca6b02c73b3afb8576f13a12)의 엔진, 빌드 도구와 starter를 [MIT 고지](../assets/cpp-motion-guide/LICENSE)와 함께 프로젝트에 복사한다. 생성된 코드와 수정한 소스를 확인하고 신뢰하는 프로젝트에서만 컴파일한다.

```text
node "<skill>/scripts/motion-guide.mjs" plan.json take01 --cpp
python take01/guide.py preview --info
python take01/guide.py preview --shot 2 --out take01/shot02.mp4
python take01/guide.py preview --out take01/guide.mp4
```

숏 번호는 1부터 시작한다. 구간은 --shot 대신 `--start 0 --frames 24`로 지정한다. `--pass clean`은 주 피사체를 숨기고, wire는 윤곽, depth는 상대 깊이, ids는 그룹별 색을 표시한다. 각 패스에 고유한 --out을 준다. 기본 출력은 재실행 시 덮어쓴다. 결과는 1920×1080 무음 H.264와 JSON이다. 압축된 깊이와 그룹 색 영상은 시각 참조용이다. 정밀 거리나 픽셀 단위 마스크로 해석하지 않는다. 반복 수정은 프로젝트의 `films/preview/film.cpp`에서 하고 변경한 컷과 프롬프트도 맞춘다.

### three.js로 웹 미리보기

[three.js](threejs.md)의 로컬 패키지 build 폴더를 지정한다. 생성된 폴더에서 로컬 서버로 preview.html을 열거나 [렌더러](rendering.md)로 출력한다. 아래 숫자는 예제 기준이며 실제 shots.json의 fps와 totalFrames로 바꾼다.

```text
node "<skill>/scripts/motion-guide.mjs" plan.json web01 --three node_modules/three/build
node "<skill>/scripts/render-html.mjs" web01/preview.html web01/guide.mp4 --width 1280 --height 720 --fps 24 --frames 96
```

### Blender에서 편집

이미 생성한 shots.json이 있으면 첫 명령은 생략한다. [Blender 도구](../assets/motion-guide-blender.py)는 새 백그라운드 세션에서 1부터 시작하는 프레임과 컷 마커, 카메라 및 피사체 키프레임을 만든다. 추가 제작과 출력은 [3D 제작](blender.md)을 따른다.

```text
node "<skill>/scripts/motion-guide.mjs" plan.json blend01
blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python "<skill>/assets/motion-guide-blender.py" -- blend01/shots.json blend01/guide.blend
```

## 검토와 전달

처음과 끝, 각 컷 직전과 직후의 피사체 크기, 화면 밖 이탈, 가림, 좌우 방향과 움직임 속도를 확인한다. 대사가 있으면 발화 시점과 비교한다. prompt.txt를 읽고 실제 영상과 일치하도록 고친다. 모델이 영상 참조를 받으면 가이드의 구도와 동선을 따르고 외형은 별도 참조와 설명을 따르도록 명시한다. 컷을 놓치면 숏별로 분리해 [편집](editing.md)에서 연결한다. 외부 업로드와 유료 생성은 사용자 승인 범위에서만 수행한다.
