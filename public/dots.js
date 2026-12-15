(() => {
  "use strict";

  const PALETTE_MAP = {
    "#5B7CFA": { hi: "#8CA4FF", base: "#5B7CFA", shade: "#3652C9" },
    "#2EC486": { hi: "#6CE5B1", base: "#2EC486", shade: "#188B5B" },
    "#FF8A5B": { hi: "#FFB494", base: "#FF8A5B", shade: "#CC5529" },
    "#FF6B8B": { hi: "#FFA0B5", base: "#FF6B8B", shade: "#C93B5B" },
    "#FFB03B": { hi: "#FFD17A", base: "#FFB03B", shade: "#C77806" },
    "#38BDF8": { hi: "#7DD8FF", base: "#38BDF8", shade: "#0F87BD" },
  };

  function getTone(color) {
    return PALETTE_MAP[color] || PALETTE_MAP["#5B7CFA"];
  }

  function renderSvg(avatar = {}, face = null, size = 44) {
    const color = avatar.color || "#5B7CFA";
    const shape = avatar.shape || "circle";
    const eyeStyle = avatar.eyes || "dot";
    const accessory = avatar.accessory || "blush";
    const tone = getTone(color);

    const gid = "g" + Math.random().toString(36).slice(2, 8);
    const activeFace = face && face.enabled;
    const dx = activeFace ? Math.max(-5, Math.min(5, (face.yaw || 0) * 6)) : 0;
    const dy = activeFace ? Math.max(-4, Math.min(4, (face.pitch || 0) * 5)) : 0;
    const eyesClosed = activeFace && Boolean(face.eyesClosed);
    const sleepy = activeFace && Boolean(face.sleepy);
    const absent = activeFace && face.present === false;
    const smile = activeFace ? Number(face.smile || 0) : 0.25;

    let bodyMarkup = "";
    if (shape === "squircle") {
      bodyMarkup = `<rect x="8" y="10" width="48" height="46" rx="18" fill="url(#${gid})"/>`;
    } else if (shape === "cat") {
      bodyMarkup = `
        <path d="M14 26 L12 8 L28 16 Z" fill="${tone.base}"/>
        <path d="M50 26 L52 8 L36 16 Z" fill="${tone.base}"/>
        <circle cx="32" cy="34" r="23" fill="url(#${gid})"/>
      `;
    } else if (shape === "sprout") {
      bodyMarkup = `
        <path d="M32 13 C32 7 38 4 43 6 C41 11 36 13 32 13 Z" fill="#2EC486"/>
        <path d="M32 13 C31 8 26 5 22 7 C24 11 28 13 32 13 Z" fill="#42D49B"/>
        <circle cx="32" cy="35" r="22" fill="url(#${gid})"/>
      `;
    } else {
      bodyMarkup = `<circle cx="32" cy="33" r="24" fill="url(#${gid})"/>`;
    }

    // Specular clay highlight
    const highlight = `<ellipse cx="24" cy="21" rx="9" ry="5" fill="#ffffff" opacity="0.34" transform="rotate(-18 24 21)"/>`;

    // Eyes
    let eyesMarkup = "";
    const lx = 24 + dx;
    const rx = 40 + dx;
    const ey = 32 + dy;
    if (eyesClosed || sleepy) {
      eyesMarkup = `
        <path d="M${lx - 4} ${ey} Q${lx} ${ey + 4} ${lx + 4} ${ey}" fill="none" stroke="#182033" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M${rx - 4} ${ey} Q${rx} ${ey + 4} ${rx + 4} ${ey}" fill="none" stroke="#182033" stroke-width="2.6" stroke-linecap="round"/>
      `;
    } else if (eyeStyle === "happy") {
      eyesMarkup = `
        <path d="M${lx - 4} ${ey + 1} Q${lx} ${ey - 4} ${lx + 4} ${ey + 1}" fill="none" stroke="#182033" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M${rx - 4} ${ey + 1} Q${rx} ${ey - 4} ${rx + 4} ${ey + 1}" fill="none" stroke="#182033" stroke-width="2.6" stroke-linecap="round"/>
      `;
    } else if (eyeStyle === "sparkle") {
      eyesMarkup = `
        <circle cx="${lx}" cy="${ey}" r="4.1" fill="#182033"/>
        <circle cx="${lx - 1.3}" cy="${ey - 1.4}" r="1.4" fill="#ffffff"/>
        <circle cx="${rx}" cy="${ey}" r="4.1" fill="#182033"/>
        <circle cx="${rx - 1.3}" cy="${ey - 1.4}" r="1.4" fill="#ffffff"/>
      `;
    } else if (eyeStyle === "glasses") {
      eyesMarkup = `
        <circle cx="${lx}" cy="${ey}" r="3.2" fill="#182033"/>
        <circle cx="${rx}" cy="${ey}" r="3.2" fill="#182033"/>
        <circle cx="${lx}" cy="${ey}" r="6.5" fill="none" stroke="#182033" stroke-width="2"/>
        <circle cx="${rx}" cy="${ey}" r="6.5" fill="none" stroke="#182033" stroke-width="2"/>
        <line x1="${lx + 6.5}" y1="${ey}" x2="${rx - 6.5}" y2="${ey}" stroke="#182033" stroke-width="2"/>
      `;
    } else {
      eyesMarkup = `
        <circle cx="${lx}" cy="${ey}" r="3.4" fill="#182033"/>
        <circle cx="${rx}" cy="${ey}" r="3.4" fill="#182033"/>
      `;
    }

    // Mouth
    const mx = 32 + dx;
    const my = 41 + dy;
    let mouthMarkup = "";
    if (sleepy) {
      mouthMarkup = `<circle cx="${mx}" cy="${my + 1}" r="2.6" fill="#182033" opacity="0.8"/>`;
    } else if (smile > 0.45) {
      mouthMarkup = `<path d="M${mx - 6} ${my - 1} Q${mx} ${my + 6} ${mx + 6} ${my - 1}" fill="none" stroke="#182033" stroke-width="2.4" stroke-linecap="round"/>`;
    } else {
      mouthMarkup = `<path d="M${mx - 4} ${my} Q${mx} ${my + 3.2} ${mx + 4} ${my}" fill="none" stroke="#182033" stroke-width="2.2" stroke-linecap="round"/>`;
    }

    // Accessory
    let accMarkup = "";
    if (accessory === "blush") {
      accMarkup = `
        <ellipse cx="${lx - 4}" cy="${ey + 6}" rx="3.4" ry="2" fill="#FF6B8B" opacity="0.45"/>
        <ellipse cx="${rx + 4}" cy="${ey + 6}" rx="3.4" ry="2" fill="#FF6B8B" opacity="0.45"/>
      `;
    } else if (accessory === "crown") {
      accMarkup = `<path d="M22 14 L25 5 L32 10 L39 5 L42 14 Z" fill="#FFB03B" stroke="#C77806" stroke-width="1.2" stroke-linejoin="round"/>`;
    } else if (accessory === "headphones") {
      accMarkup = `
        <path d="M10 33 C10 15 54 15 54 33" fill="none" stroke="#1E293B" stroke-width="3.6" stroke-linecap="round"/>
        <rect x="6" y="27" width="6" height="13" rx="3" fill="#1E293B"/>
        <rect x="52" y="27" width="6" height="13" rx="3" fill="#1E293B"/>
      `;
    } else if (accessory === "halo") {
      accMarkup = `<ellipse cx="32" cy="8" rx="12" ry="3.2" fill="none" stroke="#FFB03B" stroke-width="2.4"/>`;
    }

    const sleepBadge = sleepy
      ? `<text x="48" y="16" font-size="11" font-weight="800" fill="#5273f9" font-family="sans-serif">zZ</text>`
      : "";

    return `
      <svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true" style="display:block;${absent ? "opacity:0.45;filter:grayscale(0.5);" : ""}">
        <defs>
          <radialGradient id="${gid}" cx="34%" cy="28%" r="72%">
            <stop offset="0%" stop-color="${tone.hi}"/>
            <stop offset="62%" stop-color="${tone.base}"/>
            <stop offset="100%" stop-color="${tone.shade}"/>
          </radialGradient>
        </defs>
        ${bodyMarkup}
        ${highlight}
        ${accMarkup}
        ${eyesMarkup}
        ${mouthMarkup}
        ${sleepBadge}
      </svg>
    `;
  }

  // Open-Source On-Device MediaPipe Face Landmarker
  const FaceTracker = {
    enabled: false,
    loading: false,
    landmarker: null,
    stream: null,
    video: null,
    timer: null,
    eyesClosedSince: 0,
    absentSince: 0,
    onUpdate: null,
    lastState: { enabled: false, present: true, eyesClosed: false, sleepy: false, smile: 0, yaw: 0, pitch: 0 },

    async start(onUpdate, onStatus) {
      if (this.enabled || this.loading) return true;
      this.loading = true;
      this.onUpdate = onUpdate;
      try {
        if (onStatus) onStatus("카메라 권한 확인 중...");
        this.stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 320, height: 240, facingMode: "user" },
          audio: false,
        });

        this.video = document.createElement("video");
        this.video.srcObject = this.stream;
        this.video.muted = true;
        this.video.playsInline = true;
        await this.video.play();

        if (!this.landmarker) {
          if (onStatus) onStatus("얼굴 인식 모델 로딩 중...");
          const vision = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm");
          const filesetResolver = await vision.FilesetResolver.forVisionTasks(
            "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
          );
          this.landmarker = await vision.FaceLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
              modelAssetPath:
                "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
              delegate: "GPU",
            },
            outputFaceBlendshapes: true,
            runningMode: "VIDEO",
            numFaces: 1,
          });
        }

        this.enabled = true;
        this.loading = false;
        this.eyesClosedSince = 0;
        this.absentSince = 0;
        if (onStatus) onStatus("얼굴 연동 켜짐 (기기 내 처리)");

        this.timer = setInterval(() => this.sample(), 260);
        return true;
      } catch (err) {
        this.loading = false;
        this.stop();
        if (onStatus) onStatus("카메라 또는 모델 로드 실패");
        console.warn("FaceTracker error:", err);
        return false;
      }
    },

    sample() {
      if (!this.enabled || !this.landmarker || !this.video || this.video.readyState < 2) return;
      const now = performance.now();
      let result;
      try {
        result = this.landmarker.detectForVideo(this.video, now);
      } catch {
        return;
      }

      const ts = Date.now();
      const hasFace = Boolean(result.faceLandmarks && result.faceLandmarks.length > 0);
      let eyesClosed = false;
      let sleepy = false;
      let smile = 0;
      let yaw = 0;
      let pitch = 0;

      if (hasFace) {
        this.absentSince = 0;
        const lm = result.faceLandmarks[0];
        const nose = lm[1];
        const leftEye = lm[33];
        const rightEye = lm[263];
        if (nose && leftEye && rightEye) {
          const midX = (leftEye.x + rightEye.x) / 2;
          const midY = (leftEye.y + rightEye.y) / 2;
          yaw = Math.max(-1, Math.min(1, (midX - nose.x) * 6));
          pitch = Math.max(-1, Math.min(1, (nose.y - midY - 0.06) * 6));
        }

        const cats = result.faceBlendshapes?.[0]?.categories || [];
        const score = (name) => cats.find((c) => c.categoryName === name)?.score || 0;
        const blinkAvg = (score("eyeBlinkLeft") + score("eyeBlinkRight")) / 2;
        const smileAvg = (score("mouthSmileLeft") + score("mouthSmileRight")) / 2;

        eyesClosed = blinkAvg > 0.5;
        smile = smileAvg;
        if (eyesClosed) {
          if (!this.eyesClosedSince) this.eyesClosedSince = ts;
          sleepy = ts - this.eyesClosedSince > 3200;
        } else {
          this.eyesClosedSince = 0;
        }
      } else {
        if (!this.absentSince) this.absentSince = ts;
      }

      const present = hasFace || ts - this.absentSince < 2500;
      const next = { enabled: true, present, eyesClosed, sleepy, smile, yaw, pitch };
      this.lastState = next;
      if (this.onUpdate) this.onUpdate(next);
    },

    stop() {
      this.enabled = false;
      this.loading = false;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }
      if (this.video) {
        this.video.srcObject = null;
        this.video = null;
      }
      this.lastState = { enabled: false, present: true, eyesClosed: false, sleepy: false, smile: 0, yaw: 0, pitch: 0 };
      if (this.onUpdate) this.onUpdate(this.lastState);
    },
  };

  window.DotsAvatar = { renderSvg };
  window.FaceTracker = FaceTracker;
})();
