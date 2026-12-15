(() => {
  "use strict";

  const STORAGE_KEY = "focus-vault.v2";
  const LEGACY_KEY = "focus-vault.v1";
  const GRACE_MS = 30_000;
  const EXCEPTION_MS = 180_000;
  const AVATAR_COLORS = ["#5B7CFA", "#2EC486", "#FF8A5B", "#FF6B8B", "#FFB03B", "#38BDF8"];

  const $ = (sel) => document.querySelector(sel);
  const money = (n) =>
    new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(Math.max(0, Math.round(n || 0)));

  const timeText = (sec) => {
    const sTotal = Math.max(0, Math.floor(sec));
    const h = Math.floor(sTotal / 3600);
    const m = Math.floor((sTotal % 3600) / 60);
    const s = sTotal % 60;
    return (h ? [h, m, s] : [m, s]).map((v) => String(v).padStart(2, "0")).join(":");
  };

  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

  function blankState() {
    return {
      version: 2,
      profile: {
        userId: uid(),
        nickname: "집중러" + Math.floor(10 + Math.random() * 89),
        avatarColor: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
        customized: false,
      },
      room: { code: "", name: "" },
      settings: {
        deposit: 5000,
        durationMin: 25,
        rate: 500,
        awayRule: "overage",
        earlyRule: "ratio",
        recoveryRule: "saved",
      },
      wallet: {
        initialized: false,
        balance: 0,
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
      const rawV2 = localStorage.getItem(STORAGE_KEY);
      if (rawV2) {
        const parsed = JSON.parse(rawV2);
        return {
          ...base,
          ...parsed,
          profile: { ...base.profile, ...(parsed.profile || {}) },
          room: { ...base.room, ...(parsed.room || {}) },
          settings: { ...base.settings, ...(parsed.settings || {}) },
          wallet: { ...base.wallet, ...(parsed.wallet || {}) },
          history: Array.isArray(parsed.history) ? parsed.history : [],
        };
      }
      const rawV1 = localStorage.getItem(LEGACY_KEY);
      if (rawV1) {
        const v1 = JSON.parse(rawV1);
        return {
          ...base,
          settings: {
            ...base.settings,
            ...(v1.settings || {}),
            awayRule: v1.settings?.awayRule || "overage",
            earlyRule: v1.settings?.earlyRule || "ratio",
            recoveryRule: v1.settings?.recoveryRule || "saved",
          },
          wallet: { ...base.wallet, ...(v1.wallet || {}) },
          active: v1.active || null,
          history: Array.isArray(v1.history) ? v1.history : [],
          lastSeenAt: v1.lastSeenAt || Date.now(),
        };
      }
    } catch {
      // ignore storage parse failure
    }
    return base;
  }

  let state = loadState();
  let ticker = null;
  let lastPaint = 0;
  let toastTimer = null;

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
    }, 3200);
  }

  function lossOutstanding() {
    return state.wallet.losses.reduce((sum, item) => sum + Math.max(0, item.amount - item.recovered), 0);
  }

  function addHistory(title, value = "", subject = "") {
    state.history.unshift({ id: uid(), at: Date.now(), title, value, subject });
    state.history = state.history.slice(0, 60);
  }

  function formSettings() {
    return {
      deposit: Number($("#deposit").value),
      durationMin: Number($("#duration").value),
      rate: Number($("#rate").value),
      awayRule: $("#away-rule").value || "overage",
      earlyRule: $("#early-rule").value || "ratio",
      recoveryRule: $("#recovery-rule").value || "saved",
    };
  }

  function validateSettings(s) {
    if (!Number.isSafeInteger(s.deposit) || s.deposit <= 0) {
      flash("가상 보증금은 1원 이상 정수로 입력하세요.", "error");
      $("#deposit").focus();
      return false;
    }
    if (!Number.isSafeInteger(s.durationMin) || s.durationMin <= 0) {
      flash("집중 시간은 1분 이상 정수로 입력하세요.", "error");
      $("#duration").focus();
      return false;
    }
    if (!Number.isSafeInteger(s.rate) || s.rate <= 0) {
      flash("분당 차감률은 1원 이상 정수로 입력하세요.", "error");
      $("#rate").focus();
      return false;
    }
    return true;
  }

  function syncForm() {
    const s = state.settings;
    if (document.activeElement?.id !== "deposit") $("#deposit").value = s.deposit || "";
    if (document.activeElement?.id !== "duration") $("#duration").value = s.durationMin || "";
    if (document.activeElement?.id !== "rate") $("#rate").value = s.rate || "";
    $("#away-rule").value = s.awayRule || "overage";
    $("#early-rule").value = s.earlyRule || "ratio";
    $("#recovery-rule").value = s.recoveryRule || "saved";
    if (!state.active) {
      $("#timer-value").textContent = timeText((s.durationMin || 25) * 60);
    }
  }

  function renderProfile() {
    const p = state.profile;
    const dot = $("#my-avatar-dot");
    dot.style.background = p.avatarColor;
    dot.textContent = (p.nickname || "나").slice(0, 1);
    $("#my-nickname-label").textContent = p.nickname || "집중러";
  }

  function renderHistory() {
    const host = $("#history-list");
    host.replaceChildren();
    $("#history-count").textContent = String(state.history.length);
    const items = state.history.slice(0, 12);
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
    $("#balance-value").textContent = `${money(state.wallet.balance)}원`;
    $("#loss-value").textContent = `${money(outLoss)}원`;
    $("#returned-value").textContent = `${money(state.wallet.totalReturned)}원`;
    $("#balance-caption").textContent = state.wallet.initialized ? "가용 잔액" : "가용 잔액";
    $("#recovery-start").disabled = Boolean(state.active) || outLoss < 1;
    $("#start-focus").disabled = Boolean(state.active);
    $("#refill-balance-btn").hidden = !state.wallet.initialized || state.wallet.balance > 0 || Boolean(state.active);
    renderHistory();
  }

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
    if (x.status === "awaiting") return x.type === "recovery" ? "복구 완료! 확정 버튼을 눌러주세요." : "목표 달성! 완료를 확정해 반환받으세요.";
    if (x.status === "failed") return "중도 종료되었습니다. 남은 예치액을 반환받을 수 있어요.";
    if (x.type === "recovery") return `화면 유지 중 · 분당 +${money(x.rate / 5)}원 복구`;
    if (x.exceptionArmed) return "예외권 켜짐 · 다음 이탈 1회 최대 3분 허용";
    return x.hadPenalty ? "중간 차감이 있었습니다. 끝까지 완주해 보세요." : "화면 이탈 시 30초 유예 후 차감됩니다.";
  }

  function renderSession() {
    const x = state.active;
    const dial = $("#timer-ring");
    if (!x) {
      dial.dataset.tone = "idle";
      dial.style.setProperty("--progress", "0%");
      $("#timer-value").textContent = timeText((state.settings.durationMin || 25) * 60);
      $("#session-status").textContent = "휴식";
      $("#timer-caption").textContent = `${money(state.settings.deposit || 5000)}원 예치 예정`;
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
    $("#timer-caption").textContent =
      x.type === "recovery" ? "손실 복구 중" : `예치 ${money(x.remaining)}원`;

    $("#session-status").textContent =
      x.status === "running"
        ? x.type === "recovery"
          ? "복구 중"
          : x.exceptionArmed
            ? "예외권"
            : "집중 중"
        : x.status === "awaiting"
          ? "완료 확인"
          : x.status === "unverified"
            ? "미확인"
            : "중도 종료";

    $("#mode-label-live").textContent =
      x.type === "recovery" ? "복구 중" : x.status === "unverified" ? "미확인" : "진행 중";
    $("#session-heading").textContent = x.type === "recovery" ? "손실 복구" : "집중 중";
    $("#session-deposit").textContent = x.type === "recovery" ? "복구 모드" : `${money(x.remaining)}원`;
    $("#session-loss").textContent = `${money(lossOutstanding())}원`;
    $("#session-rate-info").textContent =
      x.type === "recovery" ? `+${money(x.rate / 5)}원/분` : `-${money(x.rate)}원/분`;

    const exBtn = $("#exception-button");
    exBtn.hidden = x.type !== "focus";
    exBtn.disabled = x.type !== "focus" || x.usedException || x.status !== "running";
    exBtn.textContent = x.usedException ? "예외권 사용됨" : x.exceptionArmed ? "예외권 켜짐" : "긴급 예외권 (3분)";

    $("#stop-focus").hidden = x.type !== "focus" || x.status !== "running";
    $("#stop-recovery").hidden = x.type !== "recovery" || x.status !== "running";
    $("#finish-focus").hidden = x.status !== "awaiting";
    $("#return-remainder").hidden = x.status !== "failed" || x.type !== "focus" || x.remaining <= 0;
    $("#confirm-unverified").hidden = x.status !== "unverified";

    const msgEl = $("#session-message");
    msgEl.textContent = sessionMessage(x);
    msgEl.dataset.tone = x.status === "unverified" ? "warning" : x.status === "failed" ? "danger" : "";
  }

  // ---- Core Focus Logic ----

  function startFocus() {
    const s = formSettings();
    if (!validateSettings(s)) return;
    state.settings = s;
    if (!state.wallet.initialized) {
      state.wallet.initialized = true;
      state.wallet.balance = s.deposit;
    }
    if (state.wallet.balance < s.deposit) {
      save();
      flash("가용 잔액이 부족합니다. 보증금을 낮추거나 복구하세요.", "error");
      return;
    }
    state.wallet.balance -= s.deposit;
    const now = Date.now();
    state.active = {
      id: uid(),
      type: "focus",
      status: "running",
      deposit: s.deposit,
      remaining: s.deposit,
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
    addHistory("집중 시작", `${money(s.deposit)}원 예치`);
    save();
    setView();
    startTicker();
    syncRoomNow();
    sendRoomEvent("focus_start", `${state.profile.nickname} · ${money(s.deposit)}원 ${s.durationMin}분 시작`, s.deposit);
    flash("집중 시작!", "success");
  }

  function startRecovery() {
    const s = formSettings();
    if (!validateSettings(s)) return;
    state.settings = s;
    if (lossOutstanding() < 1) {
      flash("복구할 손실이 없습니다.");
      return;
    }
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
    sendRoomEvent("recovery_start", `${state.profile.nickname} · ${s.durationMin}분 복구 시작`);
    flash("손실 복구 집중 시작!", "success");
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
      state.wallet.losses.push({ id: uid(), amount: loss, recovered: 0, rate: x.rate, at: now });
      state.wallet.totalDeducted += loss;
      addHistory("화면 이탈 차감", `-${money(loss)}원`);
      if (x.remaining <= 0) {
        x.status = "failed";
        x.failedAt = now;
      }
      sendRoomEvent("penalty", `${state.profile.nickname} · 이탈 차감 -${money(loss)}원`, loss);
      flash(`${money(loss)}원이 차감되었습니다.`, "warning");
    } else if (duration > 0) {
      flash(isEx && duration <= EXCEPTION_MS ? "예외권으로 차감 없이 복귀" : "30초 유예 내 복귀");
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
      addHistory("중도 종료", `-${money(loss)}원`);
    }
    x.status = "failed";
    x.failedAt = Date.now();
    x.awayStartedAt = null;
    save();
    stopTicker();
    setView();
    syncRoomNow();
    sendRoomEvent("focus_fail", `${state.profile.nickname} · 중도 종료 (-${money(loss)}원)`, loss);
    flash(`중도 종료로 ${money(loss)}원 차감`, "warning");
  }

  function stopRecovery() {
    const x = state.active;
    if (!x || x.type !== "recovery" || x.status !== "running") return;
    const gained = Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
    addHistory("복구 집중 종료", `+${money(gained)}원 복구`);
    sendRoomEvent("recovery_complete", `${state.profile.nickname} · ${money(gained)}원 복구 완료`, gained);
    closeSession("복구 집중 종료");
    flash(gained > 0 ? `${money(gained)}원 복구 후 돌아왔습니다!` : "복구 세션을 종료했습니다.", "success");
  }

  function refundRemainder() {
    const x = state.active;
    if (!x || x.status !== "failed" || x.type !== "focus" || x.remaining <= 0) return;
    const amount = x.remaining;
    state.wallet.balance += amount;
    state.wallet.totalReturned += amount;
    x.remaining = 0;
    x.refunded = amount;
    addHistory("잔여 반환", `+${money(amount)}원`);
    closeSession("잔여 예치액 반환");
    flash(`${money(amount)}원 반환 완료`);
  }

  let selectedSubject = "국어";

  function openCompleteModal() {
    const x = state.active;
    if (!x || x.status !== "awaiting") return;
    const isFocus = x.type === "focus";
    const reward = isFocus ? x.remaining : Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
    $("#complete-modal-title").textContent = isFocus ? "집중 완료! 뭐 공부했어?" : "복구 완료! 뭐 공부했어?";
    $("#complete-reward-chip").textContent = `+${money(reward)}원`;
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
      const amount = x.remaining;
      state.wallet.balance += amount;
      state.wallet.totalReturned += amount;
      x.remaining = 0;
      x.refunded = amount;
      const baseTitle = x.hadPenalty ? "집중 완주" : "집중 성공";
      const logTitle = note ? `${note} (${mins}분)` : `${baseTitle} (${mins}분)`;
      addHistory(logTitle, `+${money(amount)}원`, subject);
      const feedText = note
        ? `[${subject}] ${state.profile.nickname}: "${note}" (${mins}분 완주!)`
        : subject
          ? `[${subject}] ${state.profile.nickname} · ${mins}분 집중 완주!`
          : `${state.profile.nickname} · ${mins}분 집중 완주 (+${money(amount)}원)`;
      sendRoomEvent("focus_complete", feedText, amount);
      closeSession(logTitle);
      flash(note ? `[${subject}] 인증 완료! ${money(amount)}원 반환` : `${money(amount)}원이 반환되었습니다!`, "success");
    } else {
      const gained = Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
      const logTitle = note ? `${note} (${mins}분 복구)` : `복구 완료 (${mins}분)`;
      addHistory(logTitle, `+${money(gained)}원`, subject);
      const feedText = note
        ? `[${subject}] ${state.profile.nickname}: "${note}" (${money(gained)}원 복구!)`
        : `${state.profile.nickname} · ${money(gained)}원 복구 완료`;
      sendRoomEvent("recovery_complete", feedText, gained);
      closeSession(logTitle);
      flash(`${money(gained)}원 복구 완료!`, "success");
    }
  }

  function verifyUnconfirmed(outcome) {
    const x = state.active;
    if (!x || x.status !== "unverified") return;
    if (outcome === "success") {
      if (x.type === "focus") {
        const amount = x.remaining;
        state.wallet.balance += amount;
        state.wallet.totalReturned += amount;
        x.remaining = 0;
        x.refunded = amount;
        addHistory("완료 확인", `+${money(amount)}원`);
      } else {
        const gained = Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
        addHistory("복구 확인", `+${money(gained)}원`);
      }
      closeSession("확인 완료");
      flash("확인 완료", "success");
      return;
    }
    if (x.type === "focus") {
      const rem = Math.max(0, x.endsAt - Date.now());
      const amount = x.earlyRule === "rate" ? (x.rate * rem) / 60_000 : x.deposit * (rem / x.durationMs);
      const loss = Math.min(x.remaining, Math.round(amount));
      if (loss > 0) {
        x.remaining -= loss;
        x.penaltyTotal += loss;
        x.hadPenalty = true;
        state.wallet.losses.push({ id: uid(), amount: loss, recovered: 0, rate: x.rate, at: Date.now() });
        state.wallet.totalDeducted += loss;
      }
      x.status = "failed";
      x.failedAt = Date.now();
      addHistory("실패 판정", `-${money(loss)}원`);
      save();
      stopTicker();
      setView();
      syncRoomNow();
      flash("실패로 판정했습니다.", "warning");
    } else {
      closeSession("복구 종료");
    }
  }

  function closeSession(title) {
    const x = state.active;
    if (!x) return;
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
          flash("목표 시간이 끝났습니다!", "success");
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
      x.unverifiedGapMs = gap;
      x.unverifiedAt = now;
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

  // ---- Top Live Presence Board (집중 중 vs 휴식) ----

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
      avatarColor: state.profile.avatarColor,
      status,
      sessionType: x ? x.type : "idle",
      deposit: x ? x.deposit : 0,
      remaining: x ? x.remaining : 0,
      loss: Math.round(lossOutstanding()),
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
    const cap = document.createElement("div");
    cap.className = "presence-capsule";
    if (m.status === "away") cap.classList.add("is-away");
    if (m.status === "recovery") cap.classList.add("is-recovery");
    if (!m.online) cap.classList.add("is-offline");

    const av = document.createElement("span");
    av.className = "cap-avatar";
    av.style.background = m.avatarColor || "#5B7CFA";
    av.textContent = (m.nickname || "나").slice(0, 1);

    const info = document.createElement("div");
    info.className = "cap-info";
    const name = document.createElement("span");
    name.className = "cap-name";
    name.textContent = isMe ? `${m.nickname} (나)` : m.nickname;

    const meta = document.createElement("span");
    meta.className = "cap-meta";
    const isActiveStatus = m.status === "focus" || m.status === "recovery" || m.status === "away" || m.status === "exception";
    if (isActiveStatus && m.endsAt > 0) {
      const left = timeText(Math.max(0, (m.endsAt - nowServer) / 1000));
      if (m.status === "away") meta.textContent = `이탈! · ${left}`;
      else if (m.status === "exception") meta.textContent = `예외권 · ${left}`;
      else if (m.status === "recovery") meta.textContent = `복구 · ${left}`;
      else meta.textContent = `${left} · ${money(m.remaining)}원`;
    } else if (!m.online) {
      meta.textContent = "오프라인";
    } else {
      meta.textContent = m.status === "awaiting" ? "완주 대기" : "휴식 중";
    }

    info.append(name, meta);
    cap.append(av, info);

    if (!isMe && m.online && rt.connected) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cap-nudge";
      btn.textContent = m.status === "away" ? "돌아와!" : "응원";
      btn.addEventListener("click", () =>
        sendNudge(m.userId, m.nickname, m.status === "away" ? "얼른 돌아와!" : "화이팅!")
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
      empty.textContent = "집중을 시작하면 여기로 이동해요";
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
    wsSend({
      type: "nudge",
      targetUserId,
      targetName,
      fromName: state.profile.nickname,
      label,
      icon: "cheer",
    });
  }

  function updateRoomChrome() {
    const inRoom = Boolean(state.room.code);
    const actionBtn = $("#room-action-btn");
    actionBtn.classList.toggle("is-online", rt.connected);

    $("#copy-invite-btn").hidden = !inRoom;
    $("#active-room-code").hidden = !inRoom;
    $("#ws-latency-text").hidden = !inRoom || !rt.connected;
    $("#quick-cheer-btn").hidden = !inRoom;
    $("#leave-room-btn").hidden = !inRoom;
    $("#open-room-modal-btn").hidden = inRoom;

    if (!inRoom) {
      $("#top-room-text").textContent = "친구 방 참여";
      $("#active-room-name").textContent = "내 집중 보드";
    } else {
      const ms = rt.latencyMs != null ? `${rt.latencyMs}ms` : "연결됨";
      $("#top-room-text").textContent = rt.connected ? `방 ${state.room.code}` : `재연결 중`;
      $("#active-room-name").textContent = rt.roomMeta?.name || state.room.name || `${state.room.code} 방`;
      $("#active-room-code").textContent = state.room.code;
      $("#ws-latency-text").textContent = ms;
    }
  }

  function renderRoomFeed() {
    const host = $("#room-feed-list");
    host.replaceChildren();
    $("#feed-count").textContent = String(rt.events.length);
    if (!rt.events.length) {
      const p = document.createElement("p");
      p.className = "empty-copy";
      p.textContent = state.room.code ? "아직 방 활동이 없습니다." : "방에 참여하면 친구들의 기록이 표시됩니다.";
      host.append(p);
      return;
    }
    for (const ev of rt.events.slice(0, 15)) {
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
        if (clearStored && rt.ws.readyState === WebSocket.OPEN) {
          rt.ws.send(JSON.stringify({ type: "leave" }));
        }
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
      color: state.profile.avatarColor,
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

  async function copyInviteLink() {
    if (!state.room.code) return;
    const shareUrl = `${location.origin}/?room=${encodeURIComponent(state.room.code)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      flash(`초대 링크 복사됨 (${state.room.code})`, "success");
    } catch {
      prompt("초대 링크를 복사하세요:", shareUrl);
    }
  }

  // ---- Modals ----

  let selectedColor = state.profile.avatarColor;
  let pendingRoomAction = null;

  function openProfileModal(entryOptions = null) {
    pendingRoomAction = entryOptions;
    const isEntry = Boolean(entryOptions);
    $("#profile-modal-title").textContent = isEntry ? "입장 닉네임 설정" : "프로필 설정";
    const badge = $("#profile-modal-room-badge");
    if (isEntry && entryOptions.code) {
      badge.textContent = entryOptions.code;
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
    $("#profile-save").textContent = isEntry ? "입장하기" : "저장";
    $("#profile-cancel").textContent = isEntry ? "취소" : "닫기";

    $("#profile-nickname-input").value = state.profile.nickname;
    selectedColor = state.profile.avatarColor;
    document.querySelectorAll("#color-swatches .swatch").forEach((btn) => {
      btn.classList.toggle("is-selected", btn.dataset.color === selectedColor);
    });
    $("#profile-modal").hidden = false;
    $("#profile-nickname-input").focus();
    $("#profile-nickname-input").select();
  }

  function closeProfileModal() {
    pendingRoomAction = null;
    $("#profile-modal").hidden = true;
  }

  function saveProfile() {
    const nick = $("#profile-nickname-input").value.trim().slice(0, 16);
    if (!nick) {
      flash("닉네임을 입력하세요.", "error");
      return;
    }
    state.profile.nickname = nick;
    state.profile.avatarColor = selectedColor;
    state.profile.customized = true;
    save();
    renderProfile();
    renderPresenceBoard();
    const action = pendingRoomAction;
    closeProfileModal();

    if (action) {
      if (action.kind === "create") createNewRoom();
      else if (action.kind === "join") connectRoom(action.code, action.roomName || "");
      return;
    }
    syncRoomNow();
    flash("프로필 저장됨", "success");
  }

  function requestJoinRoom(rawCode, roomName = "") {
    const cleanCode = (rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (cleanCode.length < 2) {
      flash("올바른 방 코드를 입력하세요.", "error");
      return;
    }
    $("#room-modal").hidden = true;
    if (!state.profile.customized || state.room.code !== cleanCode) {
      openProfileModal({ kind: "join", code: cleanCode, roomName });
    } else {
      connectRoom(cleanCode, roomName);
    }
  }

  function openRoomModal() {
    $("#room-modal").hidden = false;
    $("#join-room-code").focus();
  }

  function boot() {
    checkInterrupted();
    renderProfile();
    syncForm();
    setView();
    if (state.active?.status === "running") startTicker();

    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.active) return;
        const [dep, dur, rate] = btn.dataset.preset.split(",").map(Number);
        $("#deposit").value = dep;
        $("#duration").value = dur;
        $("#rate").value = rate;
        state.settings = { ...state.settings, deposit: dep, durationMin: dur, rate };
        save();
        syncForm();
        renderSession();
      });
    });

    $("#start-focus").addEventListener("click", startFocus);
    $("#recovery-start").addEventListener("click", startRecovery);
    $("#exception-button").addEventListener("click", toggleException);
    $("#stop-focus").addEventListener("click", stopEarly);
    $("#stop-recovery").addEventListener("click", stopRecovery);
    $("#finish-focus").addEventListener("click", openCompleteModal);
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
    $("#return-remainder").addEventListener("click", refundRemainder);
    $("#verify-success").addEventListener("click", () => verifyUnconfirmed("success"));
    $("#verify-failure").addEventListener("click", () => verifyUnconfirmed("failure"));

    $("#refill-balance-btn").addEventListener("click", () => {
      if (state.active) return;
      const amount = Math.max(1000, Number($("#deposit").value) || 5000);
      state.wallet.balance += amount;
      addHistory("잔액 채우기", `+${money(amount)}원`);
      save();
      flash(`${money(amount)}원 충전`, "success");
    });

    $("#save-settings").addEventListener("click", () => {
      const s = formSettings();
      if (!validateSettings(s)) return;
      state.settings = s;
      save();
      syncForm();
      renderSession();
      flash("설정 저장됨", "success");
    });

    ["deposit", "duration", "rate", "away-rule", "early-rule", "recovery-rule"].forEach((id) => {
      $("#" + id).addEventListener("change", () => {
        const s = formSettings();
        if (validateSettings(s)) {
          state.settings = s;
          save();
          syncForm();
          renderSession();
        }
      });
    });

    // Room modal & actions
    $("#room-action-btn").addEventListener("click", () => {
      if (state.room.code) copyInviteLink();
      else openRoomModal();
    });
    $("#open-room-modal-btn").addEventListener("click", openRoomModal);
    $("#room-modal-close").addEventListener("click", () => { $("#room-modal").hidden = true; });
    $("#room-modal").addEventListener("click", (e) => {
      if (e.target === $("#room-modal")) $("#room-modal").hidden = true;
    });

    $("#create-room-btn").addEventListener("click", () => {
      if (!state.profile.customized) {
        $("#room-modal").hidden = true;
        openProfileModal({ kind: "create" });
      } else {
        createNewRoom();
      }
    });
    $("#join-room-btn").addEventListener("click", () => requestJoinRoom($("#join-room-code").value));
    $("#join-room-code").addEventListener("keydown", (e) => {
      if (e.key === "Enter") requestJoinRoom($("#join-room-code").value);
    });
    $("#copy-invite-btn").addEventListener("click", copyInviteLink);
    $("#leave-room-btn").addEventListener("click", () => {
      disconnectRoom(true);
      flash("방에서 나왔습니다.");
    });
    $("#quick-cheer-btn").addEventListener("click", () => {
      if (rt.connected) sendNudge("all", "방 친구들", "다들 화이팅!");
    });

    // Profile modal
    $("#profile-btn").addEventListener("click", () => openProfileModal(null));
    $("#profile-cancel").addEventListener("click", closeProfileModal);
    $("#profile-save").addEventListener("click", saveProfile);
    $("#profile-nickname-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveProfile();
    });
    $("#profile-modal").addEventListener("click", (e) => {
      if (e.target === $("#profile-modal")) closeProfileModal();
    });
    document.querySelectorAll("#color-swatches .swatch").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedColor = btn.dataset.color;
        document.querySelectorAll("#color-swatches .swatch").forEach((el) => {
          el.classList.toggle("is-selected", el === btn);
        });
      });
    });

    // Help modal
    $("#open-help-btn").addEventListener("click", () => { $("#help-modal").hidden = false; });
    $("#help-modal-close").addEventListener("click", () => { $("#help-modal").hidden = true; });
    $("#help-modal").addEventListener("click", (e) => {
      if (e.target === $("#help-modal")) $("#help-modal").hidden = true;
    });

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

    window.addEventListener("pageshow", () => {
      checkInterrupted();
      if (state.active?.status === "running" && document.visibilityState === "visible") {
        if (state.active.awayStartedAt && state.active.awayKind === "unknown") {
          state.active.status = "unverified";
          save();
          setView();
        } else {
          startTicker();
        }
      }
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
