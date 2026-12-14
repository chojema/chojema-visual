# 대본·녹음 기반 설명 영상

강의 오프닝이나 설명 영상에서 말과 자막, 화면 강조를 함께 맞출 때 사용한다. 기존 프로젝트는 그 엔진을 유지한다. 새 로컬 HTML 영상은 [2D 모션](motion.md), [렌더링](rendering.md), [오디오](audio.md)를 필요한 순서로 연결한다.

## 원고와 장면

1. 제공된 대본은 원본으로 보존한다. 문장을 주제별로 묶고 대사마다 고유한 ID를 붙인다. 자막으로 표시할 `text`는 원문을 옮기고, 숫자나 영문 약어의 읽는 법은 필요할 때 `say`로 따로 적는다. 주제만 받았다면 확인한 자료를 바탕으로 청자가 처음 들어도 따라갈 수 있는 대본을 쓴다. 장이 바뀔 때는 앞 내용과 다음 질문이 어떻게 이어지는지 들려준다.
2. 장면마다 무엇을 보여 줄지, 어느 대목에 등장할지 정한다. 대사 시작과 끝으로 충분한 전환은 그 경계를 사용한다. 특정 단어에서 숫자나 그래프를 강조해야 할 때만 `marks`에 구절 시점을 추가한다. 긴 영상은 장별로 장면을 나누되 대사 ID는 전체에서 고유하게 유지한다.
3. 사용자 녹음이 있으면 실제 발화 길이와 사이의 쉼을 측정한다. 연속 녹음은 [로컬 전사와 편집](editing.md)의 시간표를 보조 자료로 쓰고, 강조에 쓰는 구절의 시작은 재생해서 확인한다. 자동 생성을 요청하면 아래 승인 절차를 따른다. 기본은 Fish Audio이고, 사용자가 로컬 생성이나 VoxCPM을 지정한 경우에만 VoxCPM2를 쓴다.

## Fish Audio로 자동 내레이션

1. 사용자가 Fish Audio에서 본인 또는 사용 허락을 받은 클론 보이스를 준비한다. `FISH_API_KEY`와 `FISH_VOICE`를 환경 변수나 Git에서 제외한 스킬 폴더의 `.env`에 설정한다. 프로젝트와 상위 폴더의 `.env`도 환경 변수 다음 순서로 읽는다. `script.json`의 `voice`는 `FISH_VOICE`에 우선한다. 키를 대화, 대본, 출력 또는 작업 기록에 적지 않는다. [음성 복제](https://docs.fish.audio/features/voice-cloning)와 [API 요금](https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits)을 확인한다.
2. 프로젝트의 `script.json`을 작성한다. `text`는 자막으로 들어갈 원문이고, `say`는 Fish Audio에 보낼 문장이다. 읽는 법과 쉼이 필요하면 `say`에만 표시한다. 대사별 `id`는 영문자로 시작하고 영문, 숫자, `_`, `-`를 쓴다. `model`의 기본값은 원본과 같은 `drama-3`이다. `leadIn`, `gap`, `tail`의 기본은 각각 0.3초, 0.25초, 1.5초이고 `gapAfter`로 대사 뒤 쉼을 조정할 수 있다. 기존 `leadInMs`, `gapAfterMs`도 사용할 수 있다. 속도는 기본 1배이며 특정 대사를 명시적으로 다른 속도로 요청한 경우에만 그 대사에 `speedBy: "user"`와 `speed`를 기록한다.
3. `--approved` 없이 실행하고 장면, 자막, 대사가 들어간 무음 초안을 완성한다. 새 대사의 길이는 문장 길이에서 추정하거나 기존 `durationMs`를 쓴다. 이미 생성된 동일한 대사만 캐시에서 재생할 수 있다. 사용자가 초안과 `script.txt`를 확인해 **Fish Audio 전송과 음성 생성을 승인하면** `--approved`로 실행한다. 특정 대사 재녹음에는 `--approved --only c02,c03`을 쓴다. 전부 다시 생성하라는 명시적 요청에는 `--approved --force`를 쓴다. `narration: false`는 음성 없이 제작한다.

```json
{
  "cues": [
    { "id": "c01", "text": "빛 에너지로 당을 만들어요.", "say": "[차분하게] 빛 에너지로 당을 만들어요.", "marks": [{ "label": "당", "offsetMs": 1000 }] }
  ]
}
```

```text
node "<skill>/scripts/fish-narration.mjs" . --out-dir preview
node "<skill>/scripts/fish-narration.mjs" . --out-dir recorded --approved
```

각 실행은 새 폴더에 `script.txt`, `timeline.js`, `narration-state.json`, 대사별 `audio/cues/<id>.wav`와 `audio/narration.wav`를 쓴다. FFmpeg에 MP3 인코더가 있으면 `audio/narration.mp3`도 만든다. 생성된 원본 테이크는 프로젝트의 `.tts-cache/`에 저장된다. 동일한 대사와 설정을 다시 실행하면 캐시를 쓴다. 출력 폴더에는 API 키가 포함되지 않는다. 연결 실패로 생성 여부가 불확실하면 재시도 전에 Fish Audio 사용 내역을 확인한다.

HTML 견본으로 확인할 때는 출력 폴더에 [견본 장면](../assets/narration-demo.html)과 `assets/fonts`를 같은 이름으로 복사한다. `timeline.js`를 읽어 무음으로 미리 보고, 녹음이 있는 판은 “음성과 함께 재생”을 눌러 듣는다.

## 로컬 VoxCPM2로 자동 내레이션

이 PC에서 실행 중인 [VoxCPM2](https://github.com/OpenBMB/VoxCPM) 웹 앱으로 음성을 만든다. 초안, 승인, 캐시, `--only`, `--force`, `cut`, `at`과 출력은 위의 Fish Audio 절차와 같다. 다른 점은 다음과 같다.

1. `script.json`에 `"engine": "voxcpm"`을 적는다. 적지 않으면 Fish Audio를 쓴다. 이때 `voice`, `model`, `temperature`, `top_p`는 사용하지 않는다.
2. 본인 또는 사용 허락을 받은 참조 음성과 그 대본을 준비한다. 한 사람이 또렷하게 말한 10~15초를 문장 경계에서 자르고, 대본은 들리는 말과 정확히 맞춘다. 환경 변수나 Git에서 제외한 `.env`에 아래 값을 설정한다. 경로는 절대 경로로 적고 `/`를 쓴다. 상대 경로는 프로젝트 폴더를 기준으로 한다. `VOXCPM_URL`은 이 PC의 루프백 주소만 받으며 기본값은 `http://127.0.0.1:8808`이다.

```text
VOXCPM_URL=http://127.0.0.1:8808
VOXCPM_REFERENCE_AUDIO=<참조 음성 파일>
VOXCPM_REFERENCE_TEXT=<참조 대본 UTF-8 텍스트 파일>
```

3. 앱을 먼저 실행하고, 사용자가 초안을 승인하면 `--approved`로 생성한다. 받은 음성을 변환하므로 FFmpeg가 필요하다. 앱이 꺼져 있거나 생성에 실패하면 완료된 테이크를 남기고 멈춘다. 원인을 해결한 뒤 같은 명령을 새 출력 폴더로 실행하면 남은 대사부터 생성한다. Fish Audio로 자동 전환하지 않는다.
4. 참조 음성의 말투를 이어받는 Ultimate Cloning으로 생성한다. `say`의 `[차분하게]` 같은 태그는 제거하고 보내므로 말투는 참조 음성으로 정한다. 숫자와 약어는 `say`에 읽는 대로 적는다. 속도 입력이 없어 `speed`가 1이 아니면 오류로 멈춘다.
5. `seed`(기본 42), `cfg_value`(1~3, 기본 2), `dit_steps`(1~50, 기본 10)를 `script.json`에 적을 수 있다. 시드가 같으면 `--only`나 `--force`로 다시 생성해도 같은 음성이 나올 수 있다. 특정 대사를 다르게 녹음하려면 그 대사의 `seed`를 바꾸고 `--approved`로 실행한다. 참조 음성이나 대본, 시드, 설정이 바뀐 대사는 새로 생성된다.
6. 시드에 따라 마지막 음절이 잘릴 수 있으므로 대사마다 끝부분을 듣고, 잘렸으면 시드를 바꾼다. 테이크마다 최대 음량이 맞춰져 나오므로 대사 사이 음량 차이도 확인한다.

### 실제 녹음 확인과 시간표 갱신

- `narration-state.json`의 `take`를 확인한 뒤 `audio/cues/<id>.wav`를 듣는다. 잘라낼 쉼은 `script.json` 해당 대사의 `cut`에 `[시작 초, 끝 초]`로 적는다. 그대로 둘 때는 `"ranges": []`로 테이크를 확인했음을 표시한다. 화면 강조가 필요한 구절의 시점은 `at.phrases`에 원본 테이크의 초 단위로 적는다. 두 항목의 `take`에는 확인한 테이크 ID를 넣는다.
- 예를 들어 테이크 시작 0.12초를 자르고 1.04초에 “당”이 들리면, 같은 테이크에 `"cut": {"take":"<테이크 ID>","ranges":[[0,0.12]]}`와 `"at": {"take":"<테이크 ID>","phrases":{"당":1.04}}`를 지정한다. 도구가 잘라낸 시간을 빼서 0.92초에 강조를 맞춘다. 발화 위치는 직접 확인하며, 테이크가 바뀌면 이전 `cut`과 `at`는 적용되지 않는다.
- 변경한 `script.json`으로 새 폴더에 `--approved` 없이 다시 실행한다. 캐시된 테이크만 사용해 자막과 장면 프레임을 갱신한다. 녹음이 필요한 영상은 `ready: true`를 확인한 뒤 최종 MP4를 만든다. 기존 HTML 화면에서 갱신한 `timeline.js`를 읽고 `audio/narration.wav`를 믹스에 사용한다. 렌더러에 주는 `fps`와 `--frames`는 도구가 출력한 값을 사용한다.

## 시간표 만들기

입력은 [견본 대본](../assets/narration-demo.json)과 같은 `cues` 배열이다. `durationMs`는 대사의 길이, `gapAfterMs`는 이어지는 쉼이다. 둘 다 정수 밀리초를 쓰고, 첫 대사는 0에서 시작한다. 연속 녹음에 첫 발화 전 여백이 있으면 작업용 복제본에서 잘라 시간 기준을 맞춘다. `marks`에는 `label`과 해당 대사 시작부터 잰 `offsetMs`를 적는다. `say`는 녹음용 메모로 쓰며 화면에는 `text`가 들어간다. 대사별 파일의 길이는 `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 take.wav`로 확인할 수 있다. WAV를 이을 때는 원본을 보존하고 시간표와 같은 순서로 파일과 쉼을 배치한다.

```text
node "<skill>/scripts/narration-timeline.mjs" script.json --fps 30 --out timeline.js
```

출력 `window.narrationTimeline`에는 `fps`, `totalMs`, `totalFrames`와 대사별 `startMs`, `endMs`, `startFrame`, `endFrame`, `marks`가 들어간다. 강조 표시는 절대 시각(`timeMs`)과 `frame`을 함께 가진다. 화면에 적용할 프레임은 각 시각에 도달한 첫 프레임으로 계산하며 자막 범위는 `[startFrame, endFrame)`이다. 원고나 녹음이 바뀌면 원본과 이전 출력은 보존하고 새 작업 경로에 시간표를 생성한다. 먼저 바뀐 대사의 길이와 구절 시점을 확인한 뒤, 이후 장면이 새 시간표를 따라가는지 확인한다.

## HTML 견본과 MP4

별도 작업 폴더에 [견본 장면](../assets/narration-demo.html), [견본 대본](../assets/narration-demo.json), `assets/fonts`를 `fonts` 폴더로 복사한다. 견본 대본으로 `timeline.js`를 만든 뒤 HTML을 열면 소리 없이 자막과 강조의 순서를 볼 수 있다. 견본은 30 fps에서 117프레임이다. 대본이나 fps가 바뀌면 시간표 도구가 출력한 값을 쓴다.

```text
node "<skill>/scripts/narration-timeline.mjs" narration-demo.json --fps 30 --out timeline.js
node "<skill>/scripts/render-html.mjs" narration-demo.html silent.mp4 --width 960 --height 540 --fps 30 --frames 117
```

렌더 환경과 `--playwright` 및 `--browser` 옵션은 [HTML 렌더링](rendering.md)을 따른다. 완성 음성이 있을 때는 영상의 0초에 맞추고 [오디오 합성](audio.md)의 방식으로 새 MP4에 붙인다. 음성만 넣을 때는 아래처럼 영상 길이까지 소리를 채울 수 있다. `-shortest` 사용 전에 마지막 발화가 영상 길이 안에 들어가는지 확인한다.

```text
ffmpeg -n -i silent.mp4 -i narration.wav -map 0:v:0 -map 1:a:0 -c:v copy -af apad -c:a aac -shortest -movflags +faststart narrated.mp4
```

요청한 형식으로 납품한다. 자막과 강조가 같은 대사를 따라가는지, 쉼과 장면 경계에서 어긋나지 않는지, 마지막 발화가 완전히 들리는지 실제 결과로 확인한다.

원본 제작 방식과 코드는 `script-to-motion`의 커밋 `90d84ee`를 바탕으로 Chojema Visual의 시간표 형식과 렌더러에 맞췄다. [원본 내레이션 코드](https://github.com/kstost/script-to-motion/blob/90d84eeda82099bea7ccbada4283836fa557d034/scripts/tts.mjs), [구절 시점 처리](https://github.com/kstost/script-to-motion/blob/90d84eeda82099bea7ccbada4283836fa557d034/scripts/sync.mjs), [MIT 고지](../licenses/script-to-motion-MIT.txt).
