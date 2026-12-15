(() => {
  "use strict";

  const STORAGE_KEY = "focus-vault.v3";
  const LEGACY_V2 = "focus-vault.v2";
  const GRACE_MS = 30_000;
  const EXCEPTION_MS = 180_000;
  const AVATAR_COLORS = ["#5B7CFA", "#2EC486", "#FF8A5B", "#FF6B8B", "#FFB03B", "#38BDF8"];

  const $ = (sel) => document.querySelector(sel);
  const numFmt = (n) =>
    new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(Math.max(0, Math.round(n || 0)));

  const timeText = (sec) => {
    const sTotal = Math.max(0, Math.floor(sec));
    const h = Math.floor(sTotal / 3600);
    const m = Math.floor((sTotal % 3600) / 60);
    const s = sTotal % 60;
    return (h ? [h, m, s] : [m, s]).map((v) => String(v).padStart(2, "0")).join(":");
  };

  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

  function comboMultiplier(streak) {
    if (streak >= 3) return 2.0;
    if (streak === 2) return 1.5;
    if (streak === 1) return 1.2;
    return 1.0;
  }

  function blankState() {
    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    return {
      version: 3,
      profile: {
        userId: uid(),
        nickname: "집중러" + Math.floor(10 + Math.random() * 89),
        avatarColor: color,
        avatar: { color, shape: "circle", eyes: "dot", accessory: "blush" },
        customized: false,
      },
      room: { code: "", name: "" },
      settings: {
        deposit: 300,
        durationMin: 25,
        rate: 30,
        awayRule: "overage",
        earlyRule: "ratio",
        recoveryRule: "saved",
      },
      wallet: {
        initialized: true,
        balance: 1000,
        streak: 0,
        losses: [],
        totalReturned: 0,
        totalDeducted: 0,
        totalRecovered: 0,
      },
      active: null,
      history: [],
      lastSeenAt: Date.now(),
    };
  }

  function loadState() {
    const base = blankState();
    try {
      const rawV3 = localStorage.getItem(STORAGE_KEY);
      if (rawV3) {
        const p = JSON.parse(rawV3);
        return {
          ...base,
          ...p,
          profile: {
            ...base.profile,
            ...(p.profile || {}),
            avatar: { ...base.profile.avatar, ...(p.profile?.avatar || {}) },
          },
          room: { ...base.room, ...(p.room || {}) },
          settings: { ...base.settings, ...(p.settings || {}) },
          wallet: { ...base.wallet, ...(p.wallet || {}) },
          history: Array.isArray(p.history) ? p.history : [],
        };
      }
      const rawV2 = localStorage.getItem(LEGACY_V2);
      if (rawV2) {
        const v2 = JSON.parse(rawV2);
        const col = v2.profile?.avatarColor || base.profile.avatarColor;
        return {
          ...base,
          profile: {
            ...base.profile,
            ...(v2.profile || {}),
            avatar: { ...base.profile.avatar, color: col },
          },
          room: { ...base.room, ...(v2.room || {}) },
        };
      }
    } catch {
      // ignore
    }
    return base;
  }

  let state = loadState();
  let ticker = null;
  let lastPaint = 0;
  let toastTimer = null;
  let selectedSubject = "국어";
  let myFaceState = { enabled: false, present: true, eyesClosed: false, sleepy: false, smile: 0, yaw: 0, pitch: 0 };
  let lastFaceSentAt = 0;

  const rt = {
    ws: null,
    connected: false,
    reconnectTimer: null,
    pingTimer: null,
    latencyMs: null,
    clockOffsetMs: 0,
    roomMeta: null,
    members: [],
    events: [],
    faceMap: new Map(),
    lastNudgeAt: 0,
  };

  function save() {
    state.lastSeenAt = Date.now();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
    renderLedger();
  }

  function flash(msg, tone = "") {
    const el = $("#toast");
    el.textContent = msg;
    el.dataset.tone = tone;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 3000);
  }

  function lossOutstanding() {
    return state.wallet.losses.reduce((sum, item) => sum + Math.max(0, item.amount - item.recovered), 0);
  }

  function addHistory(title, value = "", subject = "") {
    state.history.unshift({ id: uid(), at: Date.now(), title, value, subject });
    state.history = state.history.slice(0, 60);
  }

  // ---- Navigation (Floating Bottom Dock) ----

  function switchTab(tabName) {
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.hidden = panel.id !== `tab-${tabName}`;
    });
    document.querySelectorAll(".dock-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === tabName);
    });
    if (tabName === "character") renderStudio();
  }

  // ---- Profile & Dots Character Studio ----

  function renderProfile() {
    const p = state.profile;
    $("#my-nickname-label").textContent = p.nickname || "집중러";
    $("#top-points-label").textContent = `${numFmt(state.wallet.balance)}P`;
    if (window.DotsAvatar) {
      $("#my-avatar-mini").innerHTML = window.DotsAvatar.renderSvg(p.avatar, myFaceState, 26);
    }
  }

  function renderStudio() {
    const p = state.profile;
    $("#studio-nickname-input").value = p.nickname;
    $("#studio-nickname-preview").textContent = p.nickname;
    if (window.DotsAvatar) {
      $("#studio-avatar-preview").innerHTML = window.DotsAvatar.renderSvg(p.avatar, myFaceState, 102);
    }
    document.querySelectorAll("#studio-colors .swatch").forEach((el) => {
      el.classList.toggle("is-selected", el.dataset.color === p.avatar.color);
    });
    document.querySelectorAll("#studio-shapes [data-shape]").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.shape === p.avatar.shape);
    });
    document.querySelectorAll("#studio-eyes [data-eyes]").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.eyes === p.avatar.eyes);
    });
    document.querySelectorAll("#studio-accessories [data-acc]").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.acc === p.avatar.accessory);
    });
  }

  // ---- Open-Source Face Tracker Toggle ----

  async function toggleFaceTracking() {
    if (!window.FaceTracker) return;
    if (window.FaceTracker.enabled) {
      window.FaceTracker.stop();
      updateFaceChrome("얼굴 연동 꺼짐");
      wsSend({ type: "face", face: { enabled: false } });
      return;
    }

    updateFaceChrome("연결 중...");
    const ok = await window.FaceTracker.start(
      (face) => {
        myFaceState = face;
        renderProfile();
        if (!$("#tab-character").hidden) renderStudio();
        renderPresenceBoard();
        const now = Date.now();
        if (rt.connected && now - lastFaceSentAt > 250) {
          lastFaceSentAt = now;
          wsSend({ type: "face", face });
        }
      },
      (statusText) => updateFaceChrome(statusText)
    );
    if (!ok) {
      flash("카메라 권한을 허용해야 얼굴 연동을 쓸 수 있어요.", "error");
    }
  }

  function updateFaceChrome(statusText) {
    const on = Boolean(window.FaceTracker?.enabled);
    const btn = $("#face-toggle-btn");
    btn.classList.toggle("is-on", on);
    $("#face-toggle-label").textContent = on ? "얼굴 연동 ON" : "얼굴 연동 OFF";
    $("#studio-face-status").textContent = statusText || (on ? "얼굴 연동 켜짐" : "얼굴 연동 꺼짐");
    $("#studio-face-btn").textContent = on ? "얼굴 표정 테스트 끄기" : "얼굴 표정 테스트 켜기";
  }

  // ---- Ledger & Settings ----

  function syncSettingsForm() {
    const s = state.settings;
    if (document.activeElement?.id !== "deposit") $("#deposit").value = s.deposit;
    if (document.activeElement?.id !== "duration") $("#duration").value = s.durationMin;
    if (document.activeElement?.id !== "rate") $("#rate").value = s.rate;
    $("#away-rule").value = s.awayRule;
    $("#early-rule").value = s.earlyRule;
    $("#recovery-rule").value = s.recoveryRule;

    document.querySelectorAll(".dur-chip").forEach((el) => {
      el.classList.toggle("is-selected", Number(el.dataset.dur) === Number(s.durationMin));
    });
  }

  function renderHistory() {
    const host = $("#history-list");
    host.replaceChildren();
    $("#history-count").textContent = String(state.history.length);
    const items = state.history.slice(0, 20);
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "empty-copy";
      p.textContent = "아직 기록이 없습니다.";
      host.append(p);
      return;
    }
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "log-row";
      const title = document.createElement("strong");
      if (item.subject) {
        const badge = document.createElement("span");
        badge.className = "subject-badge";
        badge.textContent = item.subject;
        title.append(badge);
      }
      title.append(document.createTextNode(item.title));
      const right = document.createElement("b");
      right.textContent = item.value || "";
      row.append(title, right);
      host.append(row);
    }
  }

  function renderLedger() {
    const outLoss = lossOutstanding();
    $("#balance-value").textContent = `${numFmt(state.wallet.balance)}P`;
    $("#loss-value").textContent = `${numFmt(outLoss)}P`;
    $("#returned-value").textContent = `${numFmt(state.wallet.totalReturned)}P`;
    $("#top-points-label").textContent = `${numFmt(state.wallet.balance)}P`;

    const mult = comboMultiplier(state.wallet.streak);
    const comboEl = $("#combo-badge");
    comboEl.textContent = `연속 ${state.wallet.streak}회 · 보너스 x${mult.toFixed(1)}`;
    comboEl.classList.toggle("is-hot", state.wallet.streak >= 2);

    $("#recovery-start").hidden = Boolean(state.active) || outLoss < 1;
    $("#start-focus").disabled = Boolean(state.active);
    renderHistory();
  }

  // ---- Focus Timer & Bonus Mechanics ----

  function timerLeft(at = Date.now()) {
    return state.active ? Math.max(0, (state.active.endsAt - at) / 1000) : (state.settings.durationMin || 25) * 60;
  }

  function setView() {
    const active = Boolean(state.active);
    $("#setup-view").hidden = active;
    $("#session-view").hidden = !active;
    renderLedger();
    renderSession();
    renderPresenceBoard();
  }

  function sessionMessage(x) {
    if (x.status === "unverified") return "종료 기록이 끊겨 확인이 필요합니다.";
    if (x.status === "awaiting") return x.type === "recovery" ? "복구 완료! 인증하고 마무리하세요." : "목표 달성! 1줄 인증하고 보너스 포인트를 받으세요.";
    if (x.status === "failed") return "중도 종료되었습니다. 남은 포인트를 돌려받으세요.";
    if (x.type === "recovery") return `화면 유지 중 · 분당 +${numFmt(x.rate / 5)}P 복구`;
    if (x.exceptionArmed) return "예외권 켜짐 · 다음 이탈 1회 최대 3분 허용";
    const mult = comboMultiplier(state.wallet.streak);
    return `완주 보상 +${numFmt(Math.round((x.durationMs / 60_000) * 10 * mult))}P (x${mult.toFixed(1)})`;
  }

  function renderSession() {
    const x = state.active;
    const dial = $("#timer-ring");
    if (!x) {
      dial.dataset.tone = "idle";
      dial.style.setProperty("--progress", "0%");
      $("#timer-value").textContent = timeText((state.settings.durationMin || 25) * 60);
      $("#session-status").textContent = "휴식";
      const bonusEst = Math.round((state.settings.durationMin || 25) * 10 * comboMultiplier(state.wallet.streak));
      $("#timer-caption").textContent = `완주 시 +${numFmt(bonusEst)}P 보너스`;
      return;
    }

    const now = Date.now();
    const elapsed = Math.max(0, Math.min(x.durationMs, now - x.startedAt));
    const progress = x.durationMs ? Math.min(1, elapsed / x.durationMs) : 0;

    dial.style.setProperty("--progress", `${(progress * 100).toFixed(2)}%`);
    if (x.status === "failed" || x.status === "unverified") dial.dataset.tone = "danger";
    else if (x.exceptionArmed) dial.dataset.tone = "exception";
    else if (x.type === "recovery") dial.dataset.tone = "recovery";
    else dial.dataset.tone = "focus";

    $("#timer-value").textContent = timeText(timerLeft(now));
    $("#timer-caption").textContent = x.type === "recovery" ? "손실 포인트 복구 중" : `걸린 포인트 ${numFmt(x.remaining)}P`;

    $("#session-status").textContent =
      x.status === "running"
        ? x.type === "recovery"
          ? "복구 중"
          : x.exceptionArmed
            ? "예외권"
            : "집중 중"
        : x.status === "awaiting"
          ? "완료!"
          : x.status === "unverified"
            ? "미확인"
            : "종료";

    const exBtn = $("#exception-button");
    exBtn.hidden = x.type !== "focus" || x.status !== "running";
    exBtn.disabled = x.usedException;
    exBtn.textContent = x.usedException ? "예외권 사용됨" : x.exceptionArmed ? "예외권 켜짐" : "긴급 예외권 (3분)";

    $("#stop-focus").hidden = x.type !== "focus" || x.status !== "running";
    $("#stop-recovery").hidden = x.type !== "recovery" || x.status !== "running";
    $("#finish-focus").hidden = x.status !== "awaiting";
    $("#return-remainder").hidden = x.status !== "failed" || x.type !== "focus" || x.remaining <= 0;
    $("#confirm-unverified").hidden = x.status !== "unverified";
    $("#session-message").textContent = sessionMessage(x);
  }

  function startFocus() {
    const s = state.settings;
    const stake = Math.min(state.wallet.balance, s.deposit);
    if (state.wallet.balance < 10) {
      flash("포인트가 부족합니다. 설정에서 포인트를 충전하거나 복구하세요.", "error");
      return;
    }
    const actualStake = Math.max(10, stake);
    state.wallet.balance -= actualStake;
    const now = Date.now();
    state.active = {
      id: uid(),
      type: "focus",
      status: "running",
      deposit: actualStake,
      remaining: actualStake,
      durationMs: s.durationMin * 60_000,
      startedAt: now,
      endsAt: now + s.durationMin * 60_000,
      rate: s.rate,
      awayRule: s.awayRule,
      earlyRule: s.earlyRule,
      recoveryRule: s.recoveryRule,
      usedException: false,
      exceptionArmed: false,
      awayStartedAt: null,
      awayKind: null,
      awayLog: [],
      hadPenalty: false,
      penaltyTotal: 0,
      lastTickAt: now,
      recoveredAtStart: state.wallet.totalRecovered,
    };
    addHistory("집중 시작", `${s.durationMin}분 · ${numFmt(actualStake)}P`);
    save();
    setView();
    startTicker();
    syncRoomNow();
    sendRoomEvent("focus_start", `${state.profile.nickname} · ${s.durationMin}분 집중 시작!`, actualStake);
    flash("집중 시작! 완주하면 보너스 포인트를 받아요.", "success");
  }

  function startRecovery() {
    if (lossOutstanding() < 1) {
      flash("복구할 손실 포인트가 없습니다.");
      return;
    }
    const s = state.settings;
    const now = Date.now();
    state.active = {
      id: uid(),
      type: "recovery",
      status: "running",
      deposit: 0,
      remaining: 0,
      durationMs: s.durationMin * 60_000,
      startedAt: now,
      endsAt: now + s.durationMin * 60_000,
      rate: s.rate,
      recoveryRule: s.recoveryRule,
      awayStartedAt: null,
      awayLog: [],
      lastTickAt: now,
      recoveredAtStart: state.wallet.totalRecovered,
    };
    addHistory("손실 복구 시작", `${s.durationMin}분`);
    save();
    setView();
    startTicker();
    syncRoomNow();
    sendRoomEvent("recovery_start", `${state.profile.nickname} · 복구 집중 시작`);
    flash("손실 포인트 복구 시작!", "success");
  }

  function calcAwayLoss(x, ms, isException) {
    const count = isException ? Math.max(0, ms - EXCEPTION_MS) : ms;
    if (count <= 0) return 0;
    if (x.awayRule === "whole") return count > GRACE_MS ? (x.rate * count) / 60_000 : 0;
    return (x.rate * Math.max(0, count - GRACE_MS)) / 60_000;
  }

  function processAway(x, now) {
    if (!x.awayStartedAt) return;
    const duration = Math.max(0, now - x.awayStartedAt);
    const isEx = x.awayKind === "exception";
    const candidate = calcAwayLoss(x, duration, isEx);
    const loss = Math.min(x.remaining, Math.round(candidate));
    x.awayLog.push({ leftAt: x.awayStartedAt, returnedAt: now, durationMs: duration, kind: isEx ? "exception" : "normal", candidateLoss: loss });
    x.awayStartedAt = null;
    x.awayKind = null;
    x.exceptionArmed = false;

    if (loss > 0 && x.remaining > 0) {
      x.remaining -= loss;
      x.penaltyTotal += loss;
      x.hadPenalty = true;
      state.wallet.streak = 0;
      state.wallet.losses.push({ id: uid(), amount: loss, recovered: 0, rate: x.rate, at: now });
      state.wallet.totalDeducted += loss;
      addHistory("화면 이탈 차감", `-${numFmt(loss)}P`);
      if (x.remaining <= 0) {
        x.status = "failed";
        x.failedAt = now;
      }
      sendRoomEvent("penalty", `${state.profile.nickname} · 화면 이탈 -${numFmt(loss)}P`, loss);
      flash(`${numFmt(loss)}P 차감 (연속 콤보 초기화)`, "warning");
    } else if (duration > 0) {
      flash(isEx && duration <= EXCEPTION_MS ? "예외권으로 안전 복귀" : "30초 유예 내 복귀");
    }
    x.lastTickAt = now;
  }

  function stopEarly() {
    const x = state.active;
    if (!x || x.type !== "focus" || x.status !== "running") return;
    const rem = Math.max(0, x.endsAt - Date.now());
    const mins = rem / 60_000;
    const amount = x.earlyRule === "rate" ? x.rate * mins : x.deposit * (rem / x.durationMs);
    const loss = Math.min(x.remaining, Math.round(amount));
    if (loss > 0) {
      x.remaining -= loss;
      x.penaltyTotal += loss;
      x.hadPenalty = true;
      state.wallet.losses.push({ id: uid(), amount: loss, recovered: 0, rate: x.rate, at: Date.now() });
      state.wallet.totalDeducted += loss;
      addHistory("중도 종료", `-${numFmt(loss)}P`);
    }
    state.wallet.streak = 0;
    x.status = "failed";
    x.failedAt = Date.now();
    x.awayStartedAt = null;
    save();
    stopTicker();
    setView();
    syncRoomNow();
    sendRoomEvent("focus_fail", `${state.profile.nickname} · 중도 종료 (-${numFmt(loss)}P)`, loss);
    flash(`중도 종료로 ${numFmt(loss)}P 차감`, "warning");
  }

  function stopRecovery() {
    const x = state.active;
    if (!x || x.type !== "recovery" || x.status !== "running") return;
    const gained = Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
    addHistory("복구 종료", `+${numFmt(gained)}P`);
    sendRoomEvent("recovery_complete", `${state.profile.nickname} · ${numFmt(gained)}P 복구`, gained);
    closeSession();
    flash(gained > 0 ? `${numFmt(gained)}P 복구 완료!` : "복구를 종료했습니다.", "success");
  }

  function refundRemainder() {
    const x = state.active;
    if (!x || x.status !== "failed" || x.type !== "focus" || x.remaining <= 0) return;
    const amount = x.remaining;
    state.wallet.balance += amount;
    state.wallet.totalReturned += amount;
    x.remaining = 0;
    addHistory("잔여 반환", `+${numFmt(amount)}P`);
    closeSession();
    flash(`${numFmt(amount)}P 돌려받았습니다.`);
  }

  function openCompleteModal() {
    const x = state.active;
    if (!x || x.status !== "awaiting") return;
    const isFocus = x.type === "focus";
    const mins = Math.max(1, Math.round(x.durationMs / 60_000));
    const mult = comboMultiplier(state.wallet.streak);
    const bonus = isFocus ? Math.round(mins * 10 * mult) : 0;
    const reward = isFocus ? x.remaining + bonus : Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
    $("#complete-modal-title").textContent = isFocus ? "집중 완료! 뭐 공부했어?" : "복구 완료! 뭐 공부했어?";
    $("#complete-reward-chip").textContent = isFocus ? `+${numFmt(bonus)}P 보너스` : `+${numFmt(reward)}P`;
    $("#study-note-input").value = "";
    $("#complete-modal").hidden = false;
    $("#study-note-input").focus();
  }

  function finishSession(withCheckIn = true) {
    const x = state.active;
    if (!x || x.status !== "awaiting") return;
    $("#complete-modal").hidden = true;
    const mins = Math.max(1, Math.round(x.durationMs / 60_000));
    const note = withCheckIn ? $("#study-note-input").value.trim().slice(0, 48) : "";
    const subject = withCheckIn ? selectedSubject : "";

    if (x.type === "focus") {
      const mult = comboMultiplier(state.wallet.streak);
      const bonus = Math.round(mins * 10 * mult);
      const totalBack = x.remaining + bonus;
      state.wallet.balance += totalBack;
      state.wallet.totalReturned += totalBack;
      if (!x.hadPenalty) state.wallet.streak += 1;
      x.remaining = 0;

      const logTitle = note ? `${note} (${mins}분)` : `집중 완주 (${mins}분)`;
      addHistory(logTitle, `+${numFmt(bonus)}P`, subject);
      const feedText = note
        ? `[${subject}] ${state.profile.nickname}: "${note}" (+${numFmt(bonus)}P)`
        : `${state.profile.nickname} · ${mins}분 완주 (+${numFmt(bonus)}P, 연속 ${state.wallet.streak}회!)`;
      sendRoomEvent("focus_complete", feedText, bonus);
      closeSession();
      flash(`완주 보너스 +${numFmt(bonus)}P 획득! (연속 ${state.wallet.streak}회)`, "success");
    } else {
      const gained = Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
      const logTitle = note ? `${note} (${mins}분 복구)` : `복구 완료 (${mins}분)`;
      addHistory(logTitle, `+${numFmt(gained)}P`, subject);
      sendRoomEvent("recovery_complete", `${state.profile.nickname} · ${numFmt(gained)}P 복구 완료`, gained);
      closeSession();
      flash(`${numFmt(gained)}P 복구 완료!`, "success");
    }
  }

  function verifyUnconfirmed(outcome) {
    const x = state.active;
    if (!x || x.status !== "unverified") return;
    if (outcome === "success") {
      if (x.type === "focus") {
        state.wallet.balance += x.remaining;
        state.wallet.totalReturned += x.remaining;
        addHistory("완료 확인", `+${numFmt(x.remaining)}P`);
      }
      closeSession();
      flash("확인 완료", "success");
      return;
    }
    if (x.type === "focus") {
      const rem = Math.max(0, x.endsAt - Date.now());
      const amount = x.earlyRule === "rate" ? (x.rate * rem) / 60_000 : x.deposit * (rem / x.durationMs);
      const loss = Math.min(x.remaining, Math.round(amount));
      if (loss > 0) {
        x.remaining -= loss;
        state.wallet.losses.push({ id: uid(), amount: loss, recovered: 0, rate: x.rate, at: Date.now() });
        state.wallet.totalDeducted += loss;
      }
      state.wallet.streak = 0;
      x.status = "failed";
      save();
      stopTicker();
      setView();
      syncRoomNow();
    } else {
      closeSession();
    }
  }

  function closeSession() {
    state.active = null;
    save();
    stopTicker();
    setView();
    syncRoomNow();
  }

  function recoverStep(ms) {
    const x = state.active;
    if (!x || x.type !== "recovery" || ms <= 0) return;
    let minutes = ms / 60_000;
    if (x.recoveryRule === "saved") {
      for (const loss of state.wallet.losses) {
        if (minutes <= 0) break;
        const open = Math.max(0, loss.amount - loss.recovered);
        if (open <= 0) continue;
        const rate = loss.rate / 5;
        if (rate <= 0) continue;
        const amount = Math.min(open, rate * minutes);
        loss.recovered += amount;
        minutes -= amount / rate;
        state.wallet.totalRecovered += amount;
        state.wallet.balance += amount;
      }
    } else {
      let amount = (x.rate / 5) * minutes;
      for (const loss of state.wallet.losses) {
        if (amount <= 0) break;
        const open = Math.max(0, loss.amount - loss.recovered);
        const got = Math.min(open, amount);
        loss.recovered += got;
        amount -= got;
        state.wallet.totalRecovered += got;
        state.wallet.balance += got;
      }
    }
  }

  function tick() {
    const now = Date.now();
    const x = state.active;

    if (x && x.status === "running") {
      if (document.visibilityState === "visible") {
        const from = x.lastTickAt || now;
        const delta = Math.max(0, Math.min(2000, now - from));
        x.lastTickAt = now;
        if (x.type === "recovery") recoverStep(delta);
        if (now >= x.endsAt) {
          x.status = "awaiting";
          x.awaitingAt = now;
          save();
          syncRoomNow();
          flash("목표 시간 달성! 완료 인증을 눌러주세요.", "success");
        } else if (now - lastPaint > 900) {
          lastPaint = now;
          save();
        }
      } else {
        x.lastTickAt = now;
      }
      renderLedger();
      renderSession();
    }
    renderPresenceBoard();
  }

  function startTicker() {
    if (ticker) return;
    ticker = setInterval(tick, 1000);
    tick();
  }

  function stopTicker() {
    if (rt.connected) return;
    if (ticker) clearInterval(ticker);
    ticker = null;
  }

  function handleHidden() {
    if (!state.active || state.active.status !== "running") return;
    const x = state.active;
    x.awayStartedAt = Date.now();
    x.awayKind = x.type === "focus" && x.exceptionArmed ? "exception" : "normal";
    if (x.awayKind === "exception") {
      x.usedException = true;
      x.exceptionArmed = false;
    }
    x.lastTickAt = Date.now();
    save();
    syncRoomNow();
    sendRoomEvent(
      x.awayKind === "exception" ? "exception_use" : "away_start",
      x.awayKind === "exception" ? `${state.profile.nickname} · 예외권 사용` : `${state.profile.nickname} · 화면 이탈!`
    );
  }

  function handleVisible() {
    if (!state.active) return;
    const x = state.active;
    const now = Date.now();
    if (x.status === "running" && x.awayStartedAt) {
      processAway(x, now);
      if (x.status === "running" && now >= x.endsAt) x.status = "awaiting";
      save();
      setView();
      startTicker();
      syncRoomNow();
    } else {
      x.lastTickAt = now;
      save();
      renderSession();
    }
  }

  function toggleException() {
    const x = state.active;
    if (!x || x.type !== "focus" || x.usedException || x.status !== "running") return;
    x.exceptionArmed = !x.exceptionArmed;
    save();
    renderSession();
    syncRoomNow();
    flash(x.exceptionArmed ? "예외권 켜짐 (다음 이탈 3분 허용)" : "예외권 취소");
  }

  function checkInterrupted() {
    const x = state.active;
    const now = Date.now();
    const gap = now - (state.lastSeenAt || now);
    if (!x || x.status !== "running") return;
    if (gap > GRACE_MS || x.awayKind === "unknown") {
      x.status = "unverified";
      x.awayStartedAt = null;
      x.awayKind = null;
      x.lastTickAt = now;
      save();
      return;
    }
    if (x.awayStartedAt) {
      processAway(x, now);
      if (x.status === "running" && now >= x.endsAt) x.status = "awaiting";
      save();
    }
  }

  // ---- Top Live Presence Board (Dots Characters + Scores + Face Expressions) ----

  function buildMySyncPayload() {
    const x = state.active;
    let status = "idle";
    if (x) {
      if (x.awayStartedAt && x.status === "running") {
        status = x.awayKind === "exception" ? "exception" : "away";
      } else if (x.status === "running") {
        status = x.type === "recovery" ? "recovery" : "focus";
      } else {
        status = x.status;
      }
    }
    return {
      userId: state.profile.userId,
      nickname: state.profile.nickname,
      avatarColor: state.profile.avatar.color,
      avatar: state.profile.avatar,
      face: myFaceState,
      status,
      sessionType: x ? x.type : "idle",
      deposit: x ? x.deposit : 0,
      remaining: x ? x.remaining : 0,
      loss: Math.round(lossOutstanding()),
      points: Math.round(state.wallet.balance),
      streak: state.wallet.streak,
      startedAt: x ? x.startedAt : 0,
      endsAt: x ? x.endsAt : 0,
      durationMs: x ? x.durationMs : 0,
      awaySince: x?.awayStartedAt || 0,
      awayKind: x?.awayKind || "",
      usedException: Boolean(x?.usedException),
      online: true,
    };
  }

  function makeCapsule(m, nowServer) {
    const isMe = m.userId === state.profile.userId;
    const face = isMe ? myFaceState : rt.faceMap.get(m.userId) || m.face || null;
    const sleepy = Boolean(face?.enabled && face?.sleepy);
    const absent = Boolean(face?.enabled && face?.present === false);

    const cap = document.createElement("div");
    cap.className = "presence-capsule";
    if (m.status === "away") cap.classList.add("is-away");
    if (m.status === "recovery") cap.classList.add("is-recovery");
    if (sleepy) cap.classList.add("is-sleepy");
    if (!m.online) cap.classList.add("is-offline");

    const avWrap = document.createElement("span");
    avWrap.className = "cap-dots";
    const avObj = m.avatar && Object.keys(m.avatar).length ? m.avatar : { color: m.avatarColor || "#5B7CFA" };
    if (window.DotsAvatar) {
      avWrap.innerHTML = window.DotsAvatar.renderSvg(avObj, face, 34);
    }

    const info = document.createElement("div");
    info.className = "cap-info";
    const nameRow = document.createElement("span");
    nameRow.className = "cap-name";
    nameRow.textContent = isMe ? `${m.nickname} (나)` : m.nickname;

    const ptsTag = document.createElement("span");
    ptsTag.className = "cap-pts";
    ptsTag.textContent = `${numFmt(m.points ?? 1000)}P`;
    nameRow.append(ptsTag);

    const meta = document.createElement("span");
    meta.className = "cap-meta";
    const isActiveStatus = m.status === "focus" || m.status === "recovery" || m.status === "away" || m.status === "exception";
    if (sleepy) {
      meta.textContent = "졸음 감지 zZ";
    } else if (absent) {
      meta.textContent = "자리 비움";
    } else if (isActiveStatus && m.endsAt > 0) {
      const left = timeText(Math.max(0, (m.endsAt - nowServer) / 1000));
      if (m.status === "away") meta.textContent = `이탈! · ${left}`;
      else if (m.status === "exception") meta.textContent = `예외권 · ${left}`;
      else if (m.status === "recovery") meta.textContent = `복구 · ${left}`;
      else meta.textContent = `${left}${m.streak > 0 ? ` · x${comboMultiplier(m.streak).toFixed(1)}` : ""}`;
    } else if (!m.online) {
      meta.textContent = "오프라인";
    } else {
      meta.textContent = m.status === "awaiting" ? "완주 대기" : "휴식";
    }

    info.append(nameRow, meta);
    cap.append(avWrap, info);

    if (!isMe && m.online && rt.connected) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cap-nudge";
      btn.textContent = m.status === "away" || sleepy ? "깨우기" : "응원";
      btn.addEventListener("click", () =>
        sendNudge(m.userId, m.nickname, sleepy ? "눈 떠! 졸지 마!" : m.status === "away" ? "얼른 돌아와!" : "화이팅!")
      );
      cap.append(btn);
    }
    return cap;
  }

  function renderPresenceBoard() {
    const focusHost = $("#focus-zone-list");
    const restHost = $("#rest-zone-list");
    focusHost.replaceChildren();
    restHost.replaceChildren();

    const nowServer = rt.connected ? Date.now() + rt.clockOffsetMs : Date.now();
    const people = rt.connected && rt.members.length > 0 ? rt.members : [buildMySyncPayload()];

    const focusing = [];
    const resting = [];

    for (const m of people) {
      const inFocus =
        m.online &&
        (m.status === "focus" || m.status === "recovery" || m.status === "away" || m.status === "exception");
      if (inFocus) focusing.push(m);
      else resting.push(m);
    }

    $("#focus-zone-count").textContent = String(focusing.length);
    $("#rest-zone-count").textContent = String(resting.length);

    if (!focusing.length) {
      const empty = document.createElement("span");
      empty.className = "zone-empty";
      empty.textContent = "아직 없음";
      focusHost.append(empty);
    } else {
      for (const m of focusing) focusHost.append(makeCapsule(m, nowServer));
    }

    if (!resting.length) {
      const empty = document.createElement("span");
      empty.className = "zone-empty";
      empty.textContent = "모두 집중 중!";
      restHost.append(empty);
    } else {
      for (const m of resting) restHost.append(makeCapsule(m, nowServer));
    }
  }

  // ---- Real-Time WebSocket Room ----

  function wsSend(payload) {
    if (rt.ws && rt.ws.readyState === WebSocket.OPEN) {
      rt.ws.send(JSON.stringify(payload));
    }
  }

  function syncRoomNow() {
    if (!rt.connected) return;
    wsSend({ type: "sync", state: buildMySyncPayload() });
  }

  function sendRoomEvent(kind, text, amount = 0) {
    if (!rt.connected) return;
    wsSend({ type: "event", kind, text, amount, nickname: state.profile.nickname });
  }

  function sendNudge(targetUserId, targetName, label) {
    const now = Date.now();
    if (now - rt.lastNudgeAt < 1500) return;
    rt.lastNudgeAt = now;
    wsSend({ type: "nudge", targetUserId, targetName, fromName: state.profile.nickname, label, icon: "cheer" });
  }

  function updateRoomChrome() {
    const inRoom = Boolean(state.room.code);
    $("#open-room-modal-btn").hidden = inRoom;
    $("#room-toolbar").hidden = !inRoom;

    if (inRoom) {
      $("#active-room-code").textContent = state.room.code;
      $("#ws-latency-text").textContent = rt.connected && rt.latencyMs != null ? `${rt.latencyMs}ms` : "";
    }
  }

  function renderRoomFeed() {
    const host = $("#room-feed-list");
    host.replaceChildren();
    $("#feed-count").textContent = String(rt.events.length);
    if (!rt.events.length) {
      const p = document.createElement("p");
      p.className = "empty-copy";
      p.textContent = state.room.code ? "아직 방 활동이 없습니다." : "방에 참여하면 친구들의 활동이 실시간으로 쌓입니다.";
      host.append(p);
      return;
    }
    for (const ev of rt.events.slice(0, 20)) {
      const row = document.createElement("div");
      row.className = "log-row";
      const text = document.createElement("strong");
      text.textContent = ev.text;
      const time = document.createElement("span");
      time.textContent = new Date(ev.createdAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
      row.append(text, time);
      host.append(row);
    }
  }

  function disconnectRoom(clearStored = false) {
    clearTimeout(rt.reconnectTimer);
    clearInterval(rt.pingTimer);
    rt.reconnectTimer = null;
    rt.pingTimer = null;
    if (rt.ws) {
      try {
        if (clearStored && rt.ws.readyState === WebSocket.OPEN) rt.ws.send(JSON.stringify({ type: "leave" }));
        rt.ws.close(1000, "Client disconnect");
      } catch {
        // ignore
      }
      rt.ws = null;
    }
    rt.connected = false;
    rt.latencyMs = null;
    if (clearStored) {
      state.room = { code: "", name: "" };
      rt.roomMeta = null;
      rt.members = [];
      rt.events = [];
      rt.faceMap.clear();
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete("room");
      history.replaceState({}, "", cleanUrl.toString());
      save();
      stopTicker();
    }
    updateRoomChrome();
    renderPresenceBoard();
    renderRoomFeed();
  }

  function connectRoom(code, roomName = "") {
    const cleanCode = code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (cleanCode.length < 2) {
      flash("올바른 방 코드를 입력하세요.", "error");
      return;
    }
    disconnectRoom(false);
    state.room.code = cleanCode;
    if (roomName) state.room.name = roomName;
    save();

    const nextUrl = new URL(location.href);
    nextUrl.searchParams.set("room", cleanCode);
    history.replaceState({}, "", nextUrl.toString());
    updateRoomChrome();

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams({
      userId: state.profile.userId,
      nickname: state.profile.nickname,
      color: state.profile.avatar.color,
    });
    if (roomName) params.set("roomName", roomName);

    const ws = new WebSocket(`${proto}//${location.host}/ws/rooms/${encodeURIComponent(cleanCode)}?${params.toString()}`);
    rt.ws = ws;

    ws.addEventListener("open", () => {
      rt.connected = true;
      startTicker();
      syncRoomNow();
      wsSend({ type: "ping", t: Date.now() });
      clearInterval(rt.pingTimer);
      rt.pingTimer = setInterval(() => wsSend({ type: "ping", t: Date.now() }), 8000);
      updateRoomChrome();
    });

    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "pong" && typeof msg.t === "number") {
        const rtt = Math.max(1, Date.now() - msg.t);
        rt.latencyMs = rtt;
        if (typeof msg.serverNow === "number") rt.clockOffsetMs = msg.serverNow - (Date.now() - rtt / 2);
        updateRoomChrome();
        return;
      }
      if (msg.type === "face" && msg.userId && msg.face) {
        rt.faceMap.set(msg.userId, msg.face);
        renderPresenceBoard();
        return;
      }
      if (msg.type === "snapshot") {
        rt.roomMeta = msg.room || null;
        if (rt.roomMeta?.name) state.room.name = rt.roomMeta.name;
        rt.members = Array.isArray(msg.members) ? msg.members : [];
        rt.events = Array.isArray(msg.events) ? msg.events : [];
        updateRoomChrome();
        renderPresenceBoard();
        renderRoomFeed();
        return;
      }
      if (msg.type === "members") {
        rt.members = Array.isArray(msg.members) ? msg.members : [];
        updateRoomChrome();
        renderPresenceBoard();
        return;
      }
      if (msg.type === "event" && msg.event) {
        rt.events.unshift(msg.event);
        rt.events = rt.events.slice(0, 40);
        renderRoomFeed();
        return;
      }
      if (msg.type === "nudge" && msg.nudge) {
        if (msg.event) {
          rt.events.unshift(msg.event);
          rt.events = rt.events.slice(0, 40);
          renderRoomFeed();
        }
        const n = msg.nudge;
        if (n.targetUserId === state.profile.userId || n.targetUserId === "all") {
          flash(`${n.fromName}: "${n.label}"`, "success");
        }
      }
    });

    ws.addEventListener("close", () => {
      rt.connected = false;
      clearInterval(rt.pingTimer);
      updateRoomChrome();
      if (state.room.code === cleanCode) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = setTimeout(() => {
          if (state.room.code === cleanCode) connectRoom(cleanCode, state.room.name);
        }, 2000);
      }
    });
  }

  async function createNewRoom() {
    const nameInput = $("#create-room-name").value.trim();
    const btn = $("#create-room-btn");
    btn.disabled = true;
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nameInput || `${state.profile.nickname}의 집중방` }),
      });
      if (!res.ok) throw new Error("create failed");
      const info = await res.json();
      $("#room-modal").hidden = true;
      connectRoom(info.code, info.name);
      flash(`방 [${info.code}] 생성 완료!`, "success");
    } catch {
      flash("방 생성에 실패했습니다.", "error");
    } finally {
      btn.disabled = false;
    }
  }

  function currentShareUrl() {
    return `${location.origin}/?room=${encodeURIComponent(state.room.code)}`;
  }

  async function copyInviteLink() {
    if (!state.room.code) return;
    const shareUrl = currentShareUrl();
    try {
      await navigator.clipboard.writeText(shareUrl);
      flash(`초대 링크 복사됨 (${state.room.code})`, "success");
    } catch {
      prompt("초대 링크를 복사하세요:", shareUrl);
    }
  }

  function openQrModal() {
    if (!state.room.code) return;
    const url = currentShareUrl();
    $("#qr-modal-title").textContent = `방 [${state.room.code}] QR 초대`;
    $("#qr-url-text").textContent = url;
    const host = $("#qr-canvas-host");
    host.replaceChildren();
    if (typeof window.qrcode === "function") {
      const qr = window.qrcode(0, "M");
      qr.addData(url);
      qr.make();
      host.innerHTML = qr.createSvgTag({ scalable: true, margin: 2 });
    }
    $("#qr-modal").hidden = false;
  }

  function downloadQrPng() {
    if (!state.room.code || typeof window.qrcode !== "function") return;
    const qr = window.qrcode(0, "M");
    qr.addData(currentShareUrl());
    qr.make();
    const count = qr.getModuleCount();
    const scale = 12;
    const margin = 4 * scale;
    const size = count * scale + margin * 2;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "#1a2234";
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(margin + c * scale, margin + r * scale, scale, scale);
      }
    }
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = `focus-room-${state.room.code}.png`;
    a.click();
    flash("QR 이미지 저장됨!", "success");
  }

  // ---- Room Entry Nickname Modal ----

  let pendingEntry = null;

  function requestJoinRoom(rawCode, roomName = "") {
    const cleanCode = (rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (cleanCode.length < 2) {
      flash("올바른 방 코드를 입력하세요.", "error");
      return;
    }
    $("#room-modal").hidden = true;
    if (!state.profile.customized || state.room.code !== cleanCode) {
      pendingEntry = { kind: "join", code: cleanCode, roomName };
      $("#entry-room-badge").textContent = cleanCode;
      $("#entry-room-badge").hidden = false;
      $("#entry-nickname-input").value = state.profile.nickname;
      $("#entry-modal").hidden = false;
      $("#entry-nickname-input").focus();
      $("#entry-nickname-input").select();
    } else {
      connectRoom(cleanCode, roomName);
    }
  }

  function confirmEntry() {
    const nick = $("#entry-nickname-input").value.trim().slice(0, 16);
    if (!nick) {
      flash("닉네임을 입력하세요.", "error");
      return;
    }
    state.profile.nickname = nick;
    state.profile.customized = true;
    save();
    renderProfile();
    const act = pendingEntry;
    pendingEntry = null;
    $("#entry-modal").hidden = true;
    if (act?.kind === "create") createNewRoom();
    else if (act?.kind === "join") connectRoom(act.code, act.roomName || "");
  }

  function boot() {
    checkInterrupted();
    renderProfile();
    syncSettingsForm();
    setView();
    if (state.active?.status === "running") startTicker();

    // Bottom Dock Tabs
    document.querySelectorAll(".dock-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    $("#profile-btn").addEventListener("click", () => switchTab("character"));

    // Duration Quick Chips
    document.querySelectorAll(".dur-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.active) return;
        const mins = Number(btn.dataset.dur);
        state.settings.durationMin = mins;
        save();
        syncSettingsForm();
        renderSession();
      });
    });

    // Focus Controls
    $("#start-focus").addEventListener("click", startFocus);
    $("#recovery-start").addEventListener("click", startRecovery);
    $("#exception-button").addEventListener("click", toggleException);
    $("#stop-focus").addEventListener("click", stopEarly);
    $("#stop-recovery").addEventListener("click", stopRecovery);
    $("#finish-focus").addEventListener("click", openCompleteModal);
    $("#return-remainder").addEventListener("click", refundRemainder);
    $("#verify-success").addEventListener("click", () => verifyUnconfirmed("success"));
    $("#verify-failure").addEventListener("click", () => verifyUnconfirmed("failure"));

    // Face Tracking Toggles
    $("#face-toggle-btn").addEventListener("click", toggleFaceTracking);
    $("#studio-face-btn").addEventListener("click", toggleFaceTracking);

    // Character Studio Controls
    $("#studio-nickname-input").addEventListener("input", (e) => {
      $("#studio-nickname-preview").textContent = e.target.value.trim() || "집중러";
    });
    document.querySelectorAll("#studio-colors .swatch").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.profile.avatar.color = btn.dataset.color;
        state.profile.avatarColor = btn.dataset.color;
        renderStudio();
        renderProfile();
      });
    });
    document.querySelectorAll("#studio-shapes [data-shape]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.profile.avatar.shape = btn.dataset.shape;
        renderStudio();
        renderProfile();
      });
    });
    document.querySelectorAll("#studio-eyes [data-eyes]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.profile.avatar.eyes = btn.dataset.eyes;
        renderStudio();
        renderProfile();
      });
    });
    document.querySelectorAll("#studio-accessories [data-acc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.profile.avatar.accessory = btn.dataset.acc;
        renderStudio();
        renderProfile();
      });
    });
    $("#studio-save-btn").addEventListener("click", () => {
      const nick = $("#studio-nickname-input").value.trim().slice(0, 16);
      if (nick) state.profile.nickname = nick;
      state.profile.customized = true;
      save();
      renderProfile();
      renderPresenceBoard();
      syncRoomNow();
      flash("내 캐릭터가 저장되었습니다!", "success");
    });

    // Settings Controls
    $("#refill-balance-btn").addEventListener("click", () => {
      state.wallet.balance += 500;
      addHistory("포인트 충전", "+500P");
      save();
      syncRoomNow();
      flash("+500P 충전되었습니다!", "success");
    });
    $("#save-settings").addEventListener("click", () => {
      const dep = Math.max(10, Math.round(Number($("#deposit").value) || 300));
      const dur = Math.max(1, Math.round(Number($("#duration").value) || 25));
      const rate = Math.max(1, Math.round(Number($("#rate").value) || 30));
      state.settings = {
        deposit: dep,
        durationMin: dur,
        rate,
        awayRule: $("#away-rule").value,
        earlyRule: $("#early-rule").value,
        recoveryRule: $("#recovery-rule").value,
      };
      save();
      syncSettingsForm();
      renderSession();
      flash("설정이 저장되었습니다.", "success");
    });

    // Study Check-in Modal
    $("#complete-confirm").addEventListener("click", () => finishSession(true));
    $("#complete-skip").addEventListener("click", () => finishSession(false));
    $("#study-note-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") finishSession(true);
    });
    $("#complete-modal").addEventListener("click", (e) => {
      if (e.target === $("#complete-modal")) $("#complete-modal").hidden = true;
    });
    document.querySelectorAll("#subject-chips [data-subject]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedSubject = btn.dataset.subject;
        document.querySelectorAll("#subject-chips [data-subject]").forEach((el) => {
          el.classList.toggle("is-active", el === btn);
        });
      });
    });

    // Room Modal & Topbar Icons
    $("#open-room-modal-btn").addEventListener("click", () => {
      $("#room-modal").hidden = false;
      $("#join-room-code").focus();
    });
    $("#room-modal-close").addEventListener("click", () => { $("#room-modal").hidden = true; });
    $("#room-modal").addEventListener("click", (e) => {
      if (e.target === $("#room-modal")) $("#room-modal").hidden = true;
    });
    $("#create-room-btn").addEventListener("click", () => {
      if (!state.profile.customized) {
        $("#room-modal").hidden = true;
        pendingEntry = { kind: "create" };
        $("#entry-room-badge").hidden = true;
        $("#entry-nickname-input").value = state.profile.nickname;
        $("#entry-modal").hidden = false;
        $("#entry-nickname-input").focus();
      } else {
        createNewRoom();
      }
    });
    $("#join-room-btn").addEventListener("click", () => requestJoinRoom($("#join-room-code").value));
    $("#join-room-code").addEventListener("keydown", (e) => {
      if (e.key === "Enter") requestJoinRoom($("#join-room-code").value);
    });
    $("#copy-invite-btn").addEventListener("click", copyInviteLink);
    $("#open-qr-btn").addEventListener("click", openQrModal);
    $("#leave-room-btn").addEventListener("click", () => {
      disconnectRoom(true);
      flash("방에서 나왔습니다.");
    });

    // Entry Nickname Modal
    $("#entry-confirm").addEventListener("click", confirmEntry);
    $("#entry-cancel").addEventListener("click", () => { pendingEntry = null; $("#entry-modal").hidden = true; });
    $("#entry-nickname-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") confirmEntry();
    });

    // QR Modal
    $("#qr-modal-close").addEventListener("click", () => { $("#qr-modal").hidden = true; });
    $("#qr-modal").addEventListener("click", (e) => {
      if (e.target === $("#qr-modal")) $("#qr-modal").hidden = true;
    });
    $("#qr-copy-btn").addEventListener("click", copyInviteLink);
    $("#qr-download-btn").addEventListener("click", downloadQrPng);

    // Visibility & Lifecycle
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") handleHidden();
      else handleVisible();
    });
    window.addEventListener("pagehide", () => {
      if (state.active?.status === "running" && !state.active.awayStartedAt) {
        state.active.awayStartedAt = Date.now();
        state.active.awayKind = "unknown";
      }
      save();
    });

    const urlRoom = new URLSearchParams(location.search).get("room");
    if (urlRoom) {
      requestJoinRoom(urlRoom);
    } else if (state.room.code) {
      connectRoom(state.room.code, state.room.name);
    } else {
      updateRoomChrome();
      renderPresenceBoard();
      renderRoomFeed();
    }
  }

  boot();
})();
