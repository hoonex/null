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
      room: {
        code: "",
        name: "",
      },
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
      // Migrate existing v1 user data cleanly if present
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
      // fallback to clean state
    }
    return base;
  }

  let state = loadState();
  let ticker = null;
  let lastPaint = 0;
  let toastTimer = null;

  // Real-time Multiplayer Socket State
  const rt = {
    ws: null,
    connected: false,
    connecting: false,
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
      // ignore quota error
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
    }, 3400);
  }

  function lossOutstanding() {
    return state.wallet.losses.reduce((sum, item) => sum + Math.max(0, item.amount - item.recovered), 0);
  }

  function addHistory(title, value = "") {
    state.history.unshift({ id: uid(), at: Date.now(), title, value });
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
      flash("가상 보증금은 1원 이상의 정수로 입력하세요.", "error");
      $("#deposit").focus();
      return false;
    }
    if (!Number.isSafeInteger(s.durationMin) || s.durationMin <= 0) {
      flash("집중 시간은 1분 이상의 정수로 입력하세요.", "error");
      $("#duration").focus();
      return false;
    }
    if (!Number.isSafeInteger(s.rate) || s.rate <= 0) {
      flash("분당 차감률은 1원 이상의 정수로 입력하세요.", "error");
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
    $("#saved-settings").textContent = s.deposit
      ? `저장됨 · ${money(s.deposit)}원 · ${s.durationMin}분 · ${money(s.rate)}원/분`
      : "저장된 설정이 없습니다.";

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
    $("#history-count").textContent = `${state.history.length}건`;
    const items = state.history.slice(0, 8);
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "empty-copy";
      p.textContent = "아직 집중 기록이 없습니다.";
      host.append(p);
      return;
    }
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "history-row";
      const left = document.createElement("div");
      const title = document.createElement("strong");
      const date = document.createElement("span");
      const val = document.createElement("b");
      title.textContent = item.title;
      date.textContent = new Date(item.at).toLocaleString("ko-KR", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      val.textContent = item.value || "";
      left.append(title, date);
      row.append(left, val);
      host.append(row);
    }
  }

  function renderLedger() {
    const outLoss = lossOutstanding();
    $("#balance-value").textContent = `${money(state.wallet.balance)}원`;
    $("#loss-value").textContent = `${money(outLoss)}원`;
    $("#returned-value").textContent = `${money(state.wallet.totalReturned)}원`;
    $("#balance-caption").textContent = state.wallet.initialized ? "가용 가상 잔액" : "첫 시작 시 자동 생성";
    $("#recovery-start").disabled = Boolean(state.active) || outLoss < 1;
    $("#start-focus").disabled = Boolean(state.active);
    $("#refill-balance-btn").hidden = !state.wallet.initialized || state.wallet.balance > 0 || Boolean(state.active);
    $("#deposit-help").textContent = state.wallet.initialized
      ? `현재 가용 잔액 ${money(state.wallet.balance)}원 안에서 예치할 수 있어요.`
      : "첫 시작 시 입력한 금액이 가상 잔액의 시작값이 됩니다.";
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
  }

  function sessionMessage(x) {
    if (x.status === "unverified") {
      return "브라우저가 종료되었거나 기록이 끊겨 종료 여부를 확인할 수 없습니다. 직접 결과를 선택해 주세요.";
    }
    if (x.status === "awaiting") {
      return x.type === "recovery"
        ? "복구 시간이 끝났습니다! 완료를 확정해 기록을 저장하세요."
        : "목표 집중 시간이 끝났습니다! 완료를 확정하면 남은 보증금이 반환됩니다.";
    }
    if (x.status === "failed") {
      return "세션이 중도 종료되었습니다. 남은 예치액을 잔액으로 돌려받을 수 있어요.";
    }
    if (x.type === "recovery") {
      return `이 화면을 유지하는 동안 분당 ${money(x.rate / 5)}원 속도로 손실을 복구합니다.`;
    }
    if (x.exceptionArmed) {
      return "긴급 예외권 준비됨: 다음 화면 이탈 1회는 최대 3분까지 차감되지 않습니다.";
    }
    return x.hadPenalty
      ? "중간 차감이 기록되었습니다. 남은 시간까지 흔들리지 않고 완주해 보세요!"
      : "화면을 벗어나면 30초 유예 후 차감이 적용됩니다. 긴급할 땐 예외권을 켜세요.";
  }

  function renderSession() {
    const x = state.active;
    const dial = $("#timer-ring");
    if (!x) {
      dial.dataset.tone = "idle";
      dial.style.setProperty("--progress", "0%");
      $("#timer-value").textContent = timeText((state.settings.durationMin || 25) * 60);
      $("#session-status").textContent = "시작 전";
      $("#timer-caption").textContent = "집중 준비 완료";
      return;
    }

    const now = Date.now();
    const elapsed = Math.max(0, Math.min(x.durationMs, now - x.startedAt));
    const progress = x.durationMs ? Math.min(1, elapsed / x.durationMs) : 0;

    dial.style.setProperty("--progress", `${(progress * 100).toFixed(2)}%`);
    if (x.status === "failed" || x.status === "unverified") {
      dial.dataset.tone = "danger";
    } else if (x.exceptionArmed) {
      dial.dataset.tone = "exception";
    } else if (x.type === "recovery") {
      dial.dataset.tone = "recovery";
    } else {
      dial.dataset.tone = "focus";
    }

    $("#timer-value").textContent = timeText(timerLeft(now));
    $("#timer-caption").textContent =
      x.type === "recovery"
        ? "손실 복구 집중 중"
        : x.status === "unverified"
          ? "종료 상태 확인 필요"
          : x.status === "awaiting"
            ? "목표 시간 달성!"
            : "남은 집중 시간";

    $("#session-status").textContent =
      x.status === "running"
        ? x.type === "recovery"
          ? "복구 중"
          : x.exceptionArmed
            ? "예외권 대기"
            : "집중 중"
        : x.status === "awaiting"
          ? "완료 확인"
          : x.status === "unverified"
            ? "미확인"
            : "중도 종료";

    $("#mode-label-live").textContent =
      x.type === "recovery" ? "손실 복구" : x.status === "unverified" ? "미확인 세션" : "진행 중";
    $("#session-heading").textContent = x.type === "recovery" ? "손실 복구 집중" : "집중 세션 진행 중";
    $("#session-deposit").textContent = x.type === "recovery" ? "복구 모드 (예치 없음)" : `${money(x.remaining)}원`;
    $("#session-loss").textContent = `${money(lossOutstanding())}원`;
    $("#session-rate-info").textContent =
      x.type === "recovery" ? `복구 +${money(x.rate / 5)}원/분` : `차감 -${money(x.rate)}원/분`;

    const exBtn = $("#exception-button");
    exBtn.disabled = x.type !== "focus" || x.usedException || x.status !== "running";
    exBtn.textContent = x.usedException
      ? "예외권 사용 완료"
      : x.exceptionArmed
        ? "예외권 켜짐 · 이탈 허용"
        : "긴급 예외권 (1회 · 3분)";

    $("#stop-focus").hidden = x.type !== "focus" || x.status !== "running";
    $("#finish-focus").hidden = x.status !== "awaiting";
    $("#return-remainder").hidden = x.status !== "failed" || x.type !== "focus" || x.remaining <= 0;
    $("#confirm-unverified").hidden = x.status !== "unverified";

    const msgEl = $("#session-message");
    msgEl.textContent = sessionMessage(x);
    msgEl.dataset.tone = x.status === "unverified" ? "warning" : x.status === "failed" ? "danger" : "";
  }

  // ---- Core Focus Deposit Logic ----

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
      flash("가용 잔액이 보증금보다 적습니다. 보증금을 낮추거나 손실을 복구하세요.", "error");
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
    sendRoomEvent("focus_start", `${state.profile.nickname}님이 ${money(s.deposit)}원 예치 · ${s.durationMin}분 집중 시작!`, s.deposit);
    flash("보증금을 예치했습니다. 지금부터 집중 시작!", "success");
  }

  function startRecovery() {
    const s = formSettings();
    if (!validateSettings(s)) return;
    state.settings = s;
    if (lossOutstanding() < 1) {
      flash("복구할 미복구 손실액이 없습니다.");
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
    sendRoomEvent("recovery_start", `${state.profile.nickname}님이 ${s.durationMin}분 손실 복구 집중을 시작했어요!`);
    flash("손실 복구 집중을 시작했습니다!", "success");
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
    x.awayLog.push({
      leftAt: x.awayStartedAt,
      returnedAt: now,
      durationMs: duration,
      kind: isEx ? "exception" : "normal",
      candidateLoss: loss,
    });
    x.awayStartedAt = null;
    x.awayKind = null;
    x.exceptionArmed = false;

    if (duration > 0) {
      addHistory(isEx ? "예외권 이탈 복귀" : "화면 이탈 복귀", `${Math.round(duration / 1000)}초`);
    }
    if (loss > 0 && x.remaining > 0) {
      x.remaining -= loss;
      x.penaltyTotal += loss;
      x.hadPenalty = true;
      state.wallet.losses.push({ id: uid(), amount: loss, recovered: 0, rate: x.rate, at: now });
      state.wallet.totalDeducted += loss;
      addHistory("가상 보증금 차감", `-${money(loss)}원`);
      if (x.remaining <= 0) {
        x.status = "failed";
        x.failedAt = now;
      }
      sendRoomEvent("penalty", `${state.profile.nickname}님 화면 이탈로 ${money(loss)}원 차감`, loss);
      flash(`${money(loss)}원이 가상 보증금에서 차감되었습니다.`, "warning");
    } else if (duration > 0) {
      sendRoomEvent("away_return", `${state.profile.nickname}님이 유예시간 내 복귀했어요 (${Math.round(duration / 1000)}초)`);
      flash(isEx && duration <= EXCEPTION_MS ? "긴급 예외권으로 차감 없이 복귀했습니다." : "30초 유예 내 복귀해 차감되지 않았습니다.");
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
      addHistory("중도 종료 차감", `-${money(loss)}원`);
    }
    x.status = "failed";
    x.failedAt = Date.now();
    x.awayStartedAt = null;
    save();
    stopTicker();
    setView();
    syncRoomNow();
    sendRoomEvent("focus_fail", `${state.profile.nickname}님이 중도 종료 (${money(loss)}원 차감)`, loss);
    flash(`중도 종료로 ${money(loss)}원이 차감되었습니다.`, "warning");
  }

  function refundRemainder() {
    const x = state.active;
    if (!x || x.status !== "failed" || x.type !== "focus" || x.remaining <= 0) return;
    const amount = x.remaining;
    state.wallet.balance += amount;
    state.wallet.totalReturned += amount;
    x.remaining = 0;
    x.refunded = amount;
    addHistory("잔여 예치액 반환", `+${money(amount)}원`);
    closeSession("실패 · 잔여 예치액 반환");
    flash(`${money(amount)}원을 가용 잔액으로 돌려받았습니다.`);
  }

  function finishSession() {
    const x = state.active;
    if (!x || x.status !== "awaiting") return;
    if (x.type === "focus") {
      const amount = x.remaining;
      state.wallet.balance += amount;
      state.wallet.totalReturned += amount;
      x.remaining = 0;
      x.refunded = amount;
      const title = x.hadPenalty ? "집중 완주 · 중간 차감 있음" : "집중 성공!";
      addHistory(title, `+${money(amount)}원 반환`);
      sendRoomEvent("focus_complete", `${state.profile.nickname}님이 집중 완주! ${money(amount)}원 반환 🎉`, amount);
      closeSession(title);
      flash(`집중 성공! ${money(amount)}원이 반환되었습니다.`, "success");
    } else {
      const gained = Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
      addHistory("복구 집중 완료", `+${money(gained)}원 복구`);
      sendRoomEvent("recovery_complete", `${state.profile.nickname}님이 손실 ${money(gained)}원을 복구했어요!`, gained);
      closeSession("복구 집중 완료");
      flash(`손실 ${money(gained)}원을 복구했습니다!`, "success");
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
        addHistory("미확인 세션 · 성공 확인", `+${money(amount)}원 반환`);
      } else {
        const gained = Math.round(state.wallet.totalRecovered - x.recoveredAtStart);
        addHistory("미확인 복구 · 확인 완료", `+${money(gained)}원 복구`);
      }
      closeSession("사용자 확인 완료");
      flash("확인 결과를 반영했습니다.", "success");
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
      addHistory("미확인 세션 · 실패 판정", `-${money(loss)}원 차감`);
      save();
      stopTicker();
      setView();
      syncRoomNow();
      flash("실패로 판정했습니다. 남은 예치액을 반환할 수 있어요.", "warning");
    } else {
      closeSession("복구 미확인 종료");
      flash("복구 세션을 종료했습니다.");
    }
  }

  function closeSession(title) {
    const x = state.active;
    if (!x) return;
    state.history.unshift({
      id: x.id,
      at: Date.now(),
      title,
      value:
        x.type === "focus"
          ? `${money(x.penaltyTotal || 0)}원 차감`
          : `${money(state.wallet.totalRecovered - x.recoveredAtStart)}원 복구`,
    });
    state.history = state.history.slice(0, 60);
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
          addHistory(x.type === "focus" ? "집중 시간 종료 · 확인 대기" : "복구 시간 종료 · 확인 대기");
          save();
          syncRoomNow();
          flash("목표 시간이 끝났습니다! 완료 확정 버튼을 눌러주세요.", "success");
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

    // Smoothly tick all connected friends' live timers locally
    if (rt.connected && rt.members.length > 0) {
      renderMembers();
    }
  }

  function startTicker() {
    if (ticker) return;
    ticker = setInterval(tick, 1000);
    tick();
  }

  function stopTicker() {
    // Keep ticker alive if connected to a room so friends' timers tick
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
      x.awayKind === "exception"
        ? `${state.profile.nickname}님이 긴급 예외권을 사용했어요`
        : `${state.profile.nickname}님이 화면을 벗어났어요! (유예 30초)`
    );
  }

  function handleVisible() {
    if (!state.active) return;
    const x = state.active;
    const now = Date.now();
    if (x.status === "running" && x.awayStartedAt) {
      processAway(x, now);
      if (x.status === "running" && now >= x.endsAt) {
        x.status = "awaiting";
      }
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
    flash(x.exceptionArmed ? "다음 화면 이탈 1회에 최대 3분 예외권이 적용됩니다." : "긴급 예외권 준비를 취소했습니다.");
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
      addHistory("세션 미확인", `${Math.round(gap / 1000)}초 기록 공백`);
      save();
      flash("이전 세션의 종료 상태를 확인해 주세요.", "warning");
      return;
    }
    if (x.awayStartedAt) {
      processAway(x, now);
      if (x.status === "running" && now >= x.endsAt) {
        x.status = "awaiting";
        addHistory(x.type === "focus" ? "집중 시간 종료 · 확인 대기" : "복구 시간 종료 · 확인 대기");
      }
      save();
    }
  }

  // ---- Real-Time Cloudflare Durable Object WebSocket Client ----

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
    };
  }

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
    wsSend({
      type: "event",
      kind,
      text,
      amount,
      nickname: state.profile.nickname,
    });
  }

  function sendNudge(targetUserId, targetName, label, icon = "cheer") {
    const now = Date.now();
    if (now - rt.lastNudgeAt < 1800) {
      flash("잠시 후 다시 응원해 주세요!");
      return;
    }
    rt.lastNudgeAt = now;
    wsSend({
      type: "nudge",
      targetUserId,
      targetName,
      fromName: state.profile.nickname,
      label,
      icon,
    });
  }

  function updateRoomChrome() {
    const inRoom = Boolean(state.room.code);
    $("#room-entry-view").hidden = inRoom;
    $("#room-active-view").hidden = !inRoom;
    $("#room-live-meta").hidden = !inRoom;

    const topPill = $("#top-room-pill");
    topPill.classList.toggle("is-online", rt.connected);
    if (!inRoom) {
      $("#top-room-text").textContent = "친구 방 연결하기";
    } else if (rt.connected) {
      const msText = rt.latencyMs != null ? ` · ${rt.latencyMs}ms` : "";
      $("#top-room-text").textContent = `방 ${state.room.code}${msText}`;
    } else {
      $("#top-room-text").textContent = `방 ${state.room.code} 재연결 중`;
    }

    if (inRoom) {
      $("#active-room-name").textContent = rt.roomMeta?.name || state.room.name || `${state.room.code} 스터디룸`;
      $("#active-room-code").textContent = state.room.code;
      const onlineCount = rt.members.filter((m) => m.online).length || 1;
      $("#active-room-count").textContent = `접속 ${onlineCount}명`;
      $("#ws-latency-text").textContent = rt.connected
        ? rt.latencyMs != null
          ? `실시간 연결 · ${rt.latencyMs}ms`
          : "실시간 연결됨"
        : "재연결 중...";
    }
  }

  function statusBadgeInfo(member) {
    if (!member.online) return { text: "오프라인", cls: "status-idle", bar: "" };
    switch (member.status) {
      case "focus":
        return { text: "집중 중", cls: "status-focus", bar: "" };
      case "recovery":
        return { text: "손실 복구", cls: "status-recovery", bar: "bar-mint" };
      case "away":
        return { text: "화면 이탈!", cls: "status-away", bar: "bar-coral" };
      case "exception":
        return { text: "예외권 사용", cls: "status-exception", bar: "" };
      case "awaiting":
        return { text: "완주 대기", cls: "status-recovery", bar: "bar-mint" };
      case "failed":
        return { text: "중도 종료", cls: "status-away", bar: "bar-coral" };
      default:
        return { text: "대기 중", cls: "status-idle", bar: "" };
    }
  }

  function renderMembers() {
    const host = $("#members-grid");
    host.replaceChildren();
    const nowServer = Date.now() + rt.clockOffsetMs;

    const focusingCount = rt.members.filter((m) => m.online && (m.status === "focus" || m.status === "recovery")).length;
    $("#members-focus-summary").textContent = `${focusingCount}명 집중 중 · 총 ${rt.members.length}명`;

    if (!rt.members.length) {
      const p = document.createElement("p");
      p.className = "empty-copy";
      p.textContent = "초대 링크를 복사해 친구를 불러보세요!";
      host.append(p);
      return;
    }

    for (const m of rt.members) {
      const isMe = m.userId === state.profile.userId;
      const badge = statusBadgeInfo(m);

      const card = document.createElement("article");
      card.className = "member-card";
      if (m.status === "away") card.classList.add("is-away");
      if (!m.online) card.classList.add("is-offline");

      // Top row
      const top = document.createElement("div");
      top.className = "member-top";

      const idWrap = document.createElement("div");
      idWrap.className = "member-id";

      const avatar = document.createElement("span");
      avatar.className = "member-avatar";
      avatar.style.background = m.avatarColor || "#5B7CFA";
      avatar.textContent = (m.nickname || "친").slice(0, 1);

      const nameWrap = document.createElement("div");
      nameWrap.className = "member-name-wrap";
      const nameEl = document.createElement("strong");
      nameEl.className = "member-name";
      nameEl.textContent = isMe ? `${m.nickname} (나)` : m.nickname;
      const subEl = document.createElement("span");
      subEl.className = "member-sub";
      subEl.textContent = m.loss > 0 ? `미복구 손실 ${money(m.loss)}원` : "손실 없음";
      nameWrap.append(nameEl, subEl);
      idWrap.append(avatar, nameWrap);

      const pill = document.createElement("span");
      pill.className = `member-status-pill ${badge.cls}`;
      pill.textContent = badge.text;
      top.append(idWrap, pill);

      // Timer & Deposit row
      const timerRow = document.createElement("div");
      timerRow.className = "member-timer-row";

      let leftSec = 0;
      let pct = 0;
      if (m.endsAt > 0 && m.durationMs > 0 && (m.status === "focus" || m.status === "recovery" || m.status === "away" || m.status === "exception")) {
        leftSec = Math.max(0, (m.endsAt - nowServer) / 1000);
        const elapsed = Math.max(0, Math.min(m.durationMs, nowServer - m.startedAt));
        pct = Math.min(100, (elapsed / m.durationMs) * 100);
      }

      const timerEl = document.createElement("strong");
      timerEl.className = "member-timer";
      timerEl.textContent = leftSec > 0 ? timeText(leftSec) : "--:--";

      const moneyEl = document.createElement("span");
      moneyEl.className = "member-money";
      moneyEl.textContent = m.deposit > 0 ? `예치 ${money(m.remaining)}원` : m.status === "recovery" ? "복구 진행 중" : "예치 대기";
      timerRow.append(timerEl, moneyEl);

      // Progress bar
      const prog = document.createElement("div");
      prog.className = "clay-progress";
      const bar = document.createElement("div");
      bar.className = `clay-progress-bar ${badge.bar}`.trim();
      bar.style.width = `${pct.toFixed(1)}%`;
      prog.append(bar);

      card.append(top, timerRow, prog);

      // Nudge / Cheer buttons for friends
      if (!isMe && m.online) {
        const actions = document.createElement("div");
        actions.className = "member-actions";

        const cheerBtn = document.createElement("button");
        cheerBtn.type = "button";
        cheerBtn.className = "clay-chip";
        cheerBtn.textContent = "응원하기";
        cheerBtn.addEventListener("click", () => sendNudge(m.userId, m.nickname, "끝까지 화이팅!", "cheer"));

        const pokeBtn = document.createElement("button");
        pokeBtn.type = "button";
        pokeBtn.className = "clay-chip";
        pokeBtn.textContent = m.status === "away" ? "돌아와!" : "폰 내려놔";
        pokeBtn.addEventListener("click", () =>
          sendNudge(m.userId, m.nickname, m.status === "away" ? "얼른 화면으로 돌아와!" : "폰 내려놓고 집중!", "poke")
        );

        actions.append(cheerBtn, pokeBtn);
        card.append(actions);
      }

      host.append(card);
    }
  }

  function renderRoomFeed() {
    const host = $("#room-feed-list");
    host.replaceChildren();
    $("#feed-count").textContent = `${rt.events.length}건`;
    if (!rt.events.length) {
      const p = document.createElement("p");
      p.className = "empty-copy";
      p.textContent = "방에 입장한 친구들의 집중 기록이 실시간으로 표시됩니다.";
      host.append(p);
      return;
    }

    for (const ev of rt.events.slice(0, 25)) {
      const row = document.createElement("div");
      row.className = "feed-item";
      const text = document.createElement("span");
      text.className = "feed-item-text";
      text.textContent = ev.text;
      const time = document.createElement("span");
      time.className = "feed-item-time";
      time.textContent = new Date(ev.createdAt).toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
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
    rt.connecting = false;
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
  }

  function connectRoom(code, roomName = "") {
    const cleanCode = code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (cleanCode.length < 2) {
      flash("올바른 방 코드를 입력해 주세요.", "error");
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

    const wsUrl = `${proto}//${location.host}/ws/rooms/${encodeURIComponent(cleanCode)}?${params.toString()}`;
    rt.connecting = true;
    const ws = new WebSocket(wsUrl);
    rt.ws = ws;

    ws.addEventListener("open", () => {
      rt.connected = true;
      rt.connecting = false;
      startTicker();
      syncRoomNow();
      // Immediate ping for RTT
      wsSend({ type: "ping", t: Date.now() });
      clearInterval(rt.pingTimer);
      rt.pingTimer = setInterval(() => {
        wsSend({ type: "ping", t: Date.now() });
      }, 8000);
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
        if (typeof msg.serverNow === "number") {
          rt.clockOffsetMs = msg.serverNow - (Date.now() - rtt / 2);
        }
        updateRoomChrome();
        return;
      }

      if (msg.type === "snapshot") {
        rt.roomMeta = msg.room || null;
        if (rt.roomMeta?.name) state.room.name = rt.roomMeta.name;
        rt.members = Array.isArray(msg.members) ? msg.members : [];
        rt.events = Array.isArray(msg.events) ? msg.events : [];
        updateRoomChrome();
        renderMembers();
        renderRoomFeed();
        return;
      }

      if (msg.type === "members") {
        rt.members = Array.isArray(msg.members) ? msg.members : [];
        updateRoomChrome();
        renderMembers();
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
          flash(`${n.fromName}님: "${n.label}"`, "success");
        }
      }
    });

    ws.addEventListener("close", () => {
      rt.connected = false;
      rt.connecting = false;
      clearInterval(rt.pingTimer);
      updateRoomChrome();
      if (state.room.code === cleanCode) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = setTimeout(() => {
          if (state.room.code === cleanCode) connectRoom(cleanCode, state.room.name);
        }, 2000);
      }
    });

    ws.addEventListener("error", () => {
      rt.connected = false;
      updateRoomChrome();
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
      connectRoom(info.code, info.name);
      flash(`스터디룸 [${info.code}]이 생성되었습니다! 링크를 공유해 보세요.`, "success");
    } catch {
      flash("방을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.", "error");
    } finally {
      btn.disabled = false;
    }
  }

  async function copyInviteLink() {
    if (!state.room.code) return;
    const shareUrl = `${location.origin}/?room=${encodeURIComponent(state.room.code)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      flash(`초대 링크 복사 완료! (${state.room.code})`, "success");
    } catch {
      prompt("아래 초대 링크를 복사해 친구에게 보내세요:", shareUrl);
    }
  }

  // ---- Profile & Room-Entry Nickname Modal ----

  let selectedColor = state.profile.avatarColor;
  let pendingRoomAction = null;

  function openProfileModal(entryOptions = null) {
    pendingRoomAction = entryOptions;
    const isEntry = Boolean(entryOptions);
    $("#profile-modal-title").textContent = isEntry ? "스터디룸 입장 닉네임" : "내 프로필 설정";
    $("#profile-modal-desc").textContent = isEntry
      ? "방 친구들에게 보일 닉네임과 클레이 컬러를 설정하고 바로 입장해요."
      : "친구 스터디룸에 표시될 닉네임과 클레이 컬러를 골라요.";
    const badge = $("#profile-modal-room-badge");
    if (isEntry && entryOptions.code) {
      badge.textContent = entryOptions.code;
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
    $("#profile-save").textContent = isEntry ? "이 닉네임으로 입장하기" : "저장하기";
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
      flash("닉네임을 1글자 이상 입력해 주세요.", "error");
      return;
    }
    state.profile.nickname = nick;
    state.profile.avatarColor = selectedColor;
    state.profile.customized = true;
    save();
    renderProfile();
    const action = pendingRoomAction;
    closeProfileModal();

    if (action) {
      if (action.kind === "create") {
        createNewRoom();
      } else if (action.kind === "join") {
        connectRoom(action.code, action.roomName || "");
      }
      return;
    }
    syncRoomNow();
    flash("프로필을 저장했습니다.", "success");
  }

  function requestJoinRoom(rawCode, roomName = "") {
    const cleanCode = (rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (cleanCode.length < 2) {
      flash("올바른 방 코드를 입력해 주세요.", "error");
      return;
    }
    // Prompt nickname on entering a new room (or if nickname not customized yet)
    if (!state.profile.customized || state.room.code !== cleanCode) {
      openProfileModal({ kind: "join", code: cleanCode, roomName });
    } else {
      connectRoom(cleanCode, roomName);
    }
  }

  // ---- Boot & Event Wiring ----

  function boot() {
    checkInterrupted();
    renderProfile();
    syncForm();
    setView();
    if (state.active?.status === "running") startTicker();

    // Presets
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
        flash(`${dur}분 · ${money(dep)}원 프리셋을 적용했습니다.`);
      });
    });

    $("#start-focus").addEventListener("click", startFocus);
    $("#recovery-start").addEventListener("click", startRecovery);
    $("#exception-button").addEventListener("click", toggleException);
    $("#stop-focus").addEventListener("click", stopEarly);
    $("#finish-focus").addEventListener("click", finishSession);
    $("#return-remainder").addEventListener("click", refundRemainder);
    $("#verify-success").addEventListener("click", () => verifyUnconfirmed("success"));
    $("#verify-failure").addEventListener("click", () => verifyUnconfirmed("failure"));

    $("#refill-balance-btn").addEventListener("click", () => {
      if (state.active) return;
      const amount = Math.max(1000, Number($("#deposit").value) || 5000);
      state.wallet.balance += amount;
      addHistory("가상 보증금 재충전", `+${money(amount)}원`);
      save();
      flash(`가상 잔액 ${money(amount)}원을 다시 채웠습니다.`, "success");
    });

    $("#save-settings").addEventListener("click", () => {
      const s = formSettings();
      if (!validateSettings(s)) return;
      state.settings = s;
      save();
      syncForm();
      flash("설정을 저장했습니다.", "success");
    });

    $("#reset-settings").addEventListener("click", () => {
      if (state.active) return;
      syncForm();
      flash("저장된 설정을 불러왔습니다.");
    });

    ["deposit", "duration", "rate", "away-rule", "early-rule", "recovery-rule"].forEach((id) => {
      $("#" + id).addEventListener("change", () => {
        const s = formSettings();
        if (validateSettings(s)) {
          state.settings = s;
          save();
          syncForm();
        }
      });
    });

    // Multiplayer controls
    $("#create-room-btn").addEventListener("click", () => {
      if (!state.profile.customized) {
        openProfileModal({ kind: "create" });
      } else {
        createNewRoom();
      }
    });
    $("#join-room-btn").addEventListener("click", () => {
      requestJoinRoom($("#join-room-code").value);
    });
    $("#join-room-code").addEventListener("keydown", (e) => {
      if (e.key === "Enter") requestJoinRoom($("#join-room-code").value);
    });
    $("#copy-invite-btn").addEventListener("click", copyInviteLink);
    $("#leave-room-btn").addEventListener("click", () => {
      disconnectRoom(true);
      flash("스터디룸에서 나왔습니다.");
    });

    document.querySelectorAll("[data-room-cheer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!rt.connected) return;
        sendNudge("all", "방 친구들", btn.dataset.roomCheer, "cheer");
      });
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

    // Auto-join room from URL (?room=CODE) with nickname entry prompt, or reconnect saved room
    const urlRoom = new URLSearchParams(location.search).get("room");
    if (urlRoom) {
      requestJoinRoom(urlRoom);
    } else if (state.room.code) {
      connectRoom(state.room.code, state.room.name);
    } else {
      updateRoomChrome();
    }
  }

  boot();
})();
