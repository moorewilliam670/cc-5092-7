(function () {
  "use strict";

  var TD = window.TimeDebt;
  var engine = TD.createDefaultEngine({
    slowZones: [
      { from: 16, to: 30, factor: 0.5 },
      { from: 48, to: 62, factor: 0.5 }
    ]
  });

  var HOLD_TICKS = 4;          // beats held to arm overclock
  var BEAT_MS = 900;           // real time per beat for auto-run
  var activeChar = null;
  var filter = "all";
  var selectedTrace = null;
  var runTimer = null;
  var inputCounter = 0;

  var el = {
    clockTick: document.getElementById("clock-tick"),
    clockZone: document.getElementById("clock-zone"),
    tapBtn: document.getElementById("tap-btn"),
    runBtn: document.getElementById("run-btn"),
    pauseBtn: document.getElementById("pause-btn"),
    start: document.getElementById("start-screen"),
    stage: document.getElementById("stage"),
    picker: document.getElementById("character-picker"),
    characters: document.getElementById("characters"),
    ledgerList: document.getElementById("ledger-list"),
    traceBody: document.getElementById("trace-body"),
    traceEmpty: document.getElementById("trace-empty"),
    reconcile: document.getElementById("reconcile-body"),
    retryBtn: document.getElementById("retry-btn"),
    retryStrategy: document.getElementById("retry-strategy"),
    checkpointHint: document.getElementById("checkpoint-hint")
  };

  function nextInputId(prefix) {
    inputCounter += 1;
    return prefix + "-" + inputCounter;
  }

  function fmtTicks(n) {
    return (Math.round(n * 100) / 100).toString();
  }

  function clearRun() {
    if (runTimer) {
      clearInterval(runTimer);
      runTimer = null;
      el.runBtn.textContent = "自动";
    }
  }

  function syncControls() {
    var paused = engine.isPaused();
    el.pauseBtn.textContent = paused ? "继续" : "暂停";
    el.pauseBtn.classList.toggle("active", paused);
    el.retryBtn.disabled = engine.state.checkpoints.length === 0;
    el.checkpointHint.textContent = engine.state.checkpoints.length
      ? "检查点：" + engine.state.checkpoints.map(function (c, i) { return "#" + i + "@" + c.at; }).join("、")
      : "暂停后会产生检查点。";
    if (paused) {
      el.tapBtn.disabled = true;
      el.tapBtn.title = "世界时钟已暂停";
    } else {
      el.tapBtn.disabled = false;
      el.tapBtn.title = "推动世界时钟一拍";
    }
  }

  function renderClock() {
    el.clockTick.textContent = engine.now();
    var factor = engine.zoneAt();
    if (factor < 1) {
      el.clockZone.textContent = "慢时区 ×" + factor;
      el.clockZone.classList.add("slow");
    } else {
      el.clockZone.textContent = "正常流速";
      el.clockZone.classList.remove("slow");
    }
  }

  var EVENT_LABEL = {
    cast: "施放",
    borrow: "借时入库",
    repay: "偿还",
    "debt.closed": "债务结清",
    "debt.overdue": "债务逾期",
    accrue: "累积预算",
    gate: "施放校验",
    freeze: "冻结",
    "freeze.beat": "冻结一拍",
    exit: "退出",
    reconcile: "对账",
    pause: "暂停",
    resume: "继续",
    retry: "重试",
    strategy: "偿还策略",
    hold: "按住记录"
  };

  function describeEntry(e) {
    switch (e.type) {
      case "cast":
        return (e.kind === "overclock" ? "超频施放 · 借时 " : "预算施放 · ") + fmtTicks(e.units) + "u";
      case "borrow":
        return e.label + " 借 " + fmtTicks(e.units / 2) + "拍，到期 " + e.dueFrom + "–" + e.dueTo;
      case "repay":
        return e.borrowId + " 第" + e.segment + "段还 " + fmtTicks(e.units / 2) + "拍";
      case "debt.closed":
        return e.borrowId + " 结清";
      case "debt.overdue":
        return e.borrowId + " 逾期 " + fmtTicks(e.units / 2) + "拍";
      case "accrue":
        return "+" + fmtTicks(e.units / 2) + "拍预算" + (e.permille < 1000 ? "（慢区）" : "");
      case "gate":
        return e.accepted
          ? "通过 · " + (e.mode === "overclock" ? "超频" : "预算") + "施放"
          : "拒绝 · " + e.reasons.join(" / ");
      case "freeze":
        return "冻结一拍（至 " + e.until + "）";
      case "freeze.beat":
        return "冻结中，不累积";
      case "exit":
        return "角色退出";
      case "reconcile":
        return "对账快照";
      case "pause":
        return "世界时钟暂停";
      case "resume":
        return "世界时钟继续";
      case "retry":
        return "重试至检查点@" + e.at + "（" + e.strategy + "）";
      case "strategy":
        return "切换偿还策略 · " + e.strategy;
      case "hold":
        return "按住 " + e.holdMs + "ms";
      default:
        return e.type;
    }
  }

  function entryClass(e) {
    var cls = "ledger-entry t-" + e.type.replace(/\./g, "\\.");
    if (e.type === "gate" && !e.accepted) cls += " rejected";
    if (e.inputId) cls += " has-input";
    return cls;
  }

  function renderLedger() {
    var entries = engine.ledger({}).slice(-140);
    el.ledgerList.innerHTML = "";
    entries.slice().reverse().forEach(function (e) {
      if (filter !== "all" && e.characterId !== filter) return;
      var li = document.createElement("li");
      li.className = entryClass(e);
      li.dataset.seq = e.seq;
      if (e.inputId) li.dataset.inputId = e.inputId;
      var at = document.createElement("span");
      at.className = "at";
      at.textContent = e.at;
      var what = document.createElement("span");
      what.className = "what";
      var b = document.createElement("b");
      b.textContent = (EVENT_LABEL[e.type] || e.type) + (e.characterId ? " · " + e.characterId : "");
      var small = document.createElement("small");
      small.textContent = describeEntry(e);
      what.appendChild(b);
      what.appendChild(small);
      li.appendChild(at);
      li.appendChild(what);
      li.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (e.inputId) selectTrace(e.inputId);
      });
      li.addEventListener("mouseenter", function () {
        if (e.inputId) selectTrace(e.inputId);
      });
      el.ledgerList.appendChild(li);
    });
    if (!el.ledgerList.children.length) {
      el.ledgerList.innerHTML = '<li class="muted" style="padding:8px">尚无事件，推进一拍试试。</li>';
    }
  }

  function selectTrace(inputId) {
    selectedTrace = inputId;
    var trace = engine.trace(inputId);
    if (!trace) return;
    el.traceEmpty.classList.add("hidden");
    el.traceBody.classList.remove("hidden");
    el.traceBody.innerHTML = "";
    var card = document.createElement("div");
    card.className = "trace-card";
    var raw = document.createElement("div");
    raw.className = "raw";
    raw.textContent = JSON.stringify(trace.raw, null, 2);
    var meta = document.createElement("div");
    meta.className = "muted";
    meta.style.marginTop = "6px";
    meta.textContent = "角色：" + (trace.characterId || "—") + " · 时刻：" + trace.at + " · 事件 " + trace.entries.length + " 条";
    var list = document.createElement("div");
    list.className = "entries";
    trace.entries.forEach(function (e) {
      var row = document.createElement("div");
      row.className = "ledger-entry " + entryClass(e);
      var at = document.createElement("span");
      at.className = "at";
      at.textContent = e.at;
      var what = document.createElement("span");
      what.className = "what";
      what.innerHTML = "<b>" + (EVENT_LABEL[e.type] || e.type) + "</b><small>" + describeEntry(e) + "</small>";
      row.appendChild(at);
      row.appendChild(what);
      list.appendChild(row);
    });
    card.appendChild(raw);
    card.appendChild(meta);
    card.appendChild(list);
    el.traceBody.appendChild(card);
    renderLedger();
  }

  function renderPicker() {
    el.picker.innerHTML = "";
    engine.characterIds().forEach(function (id) {
      var spec = engine.spec(id);
      var card = document.createElement("button");
      card.className = "card";
      card.dataset.char = id;
      var h3 = document.createElement("h3");
      h3.textContent = spec.name;
      var sub = document.createElement("div");
      sub.className = "card-sub";
      sub.textContent = "债务上限 " + spec.debtCapTicks + " 拍 · 最多 " + spec.maxOpenBorrows + " 笔未结";
      var pills = document.createElement("div");
      pills.className = "pill-row";
      spec.skills.forEach(function (s) {
        var p = document.createElement("span");
        p.className = "pill";
        p.textContent = s.name + " " + s.durationTicks + "拍 / 冷却 " + s.cooldownTicks;
        pills.appendChild(p);
        if (s.overclock) {
          var pd = document.createElement("span");
          pd.className = "pill debt";
          pd.textContent = "借时 " + s.overclock.tranches.map(function (t) { return t.ticks; }).join("+");
          pills.appendChild(pd);
        }
      });
      var cta = document.createElement("div");
      cta.className = "start-cta";
      cta.textContent = "以此角色开始 ▸";
      card.appendChild(h3);
      card.appendChild(sub);
      card.appendChild(pills);
      card.appendChild(cta);
      card.addEventListener("click", function () { startWith(id); });
      el.picker.appendChild(card);
    });
  }

  function startWith(id) {
    activeChar = id;
    el.start.classList.add("hidden");
    el.stage.classList.remove("hidden");
    renderAll();
    startRun();
  }

  function startRun() {
    clearRun();
    runTimer = setInterval(function () {
      if (engine.isPaused()) return;
      step();
    }, BEAT_MS);
    el.runBtn.textContent = "暂停自动";
  }

  function step() {
    engine.advance(1);
    renderAll();
  }

  function chartFor(charId) {
    var s = engine.summary(charId);
    var rec = engine.reconcile(charId);
    var now = engine.now();
    var minTick = 0;
    var maxTick = Math.max(now + 8, 24);
    s.borrows.forEach(function (b) {
      maxTick = Math.max(maxTick, b.dueTo + 3, b.unitsTicks + b.dueFrom + 3);
    });
    var span = Math.max(1, maxTick - minTick);
    var pct = function (t) { return Math.max(0, Math.min(100, ((t - minTick) / span) * 100)); };

    var wrap = document.createElement("div");
    wrap.className = "chart";
    var title = document.createElement("div");
    title.className = "chart-title";
    title.innerHTML = "<span>时间收支轨道 <span class='muted'>（预算 / 债务到期区间）</span></span><span class='net'>净行动 " + fmtTicks(rec.actionTicks) + " 拍</span>";
    var rail = document.createElement("div");
    rail.className = "chart-rail";

    engine.slowZones.forEach(function (z) {
      var band = document.createElement("div");
      band.className = "zone-slow";
      band.style.left = pct(z.from) + "%";
      band.style.width = Math.max(0.5, pct(z.to) - pct(z.from)) + "%";
      rail.appendChild(band);
    });

    var axis = document.createElement("div");
    axis.className = "axis-ticks";
    for (var t = minTick; t <= maxTick; t++) {
      if (t % 2 !== 0 && t % 4 !== 0) continue;
      var tick = document.createElement("div");
      tick.className = "axis-tick" + (t % 4 === 0 ? " major" : "");
      tick.style.left = pct(t) + "%";
      axis.appendChild(tick);
    }
    rail.appendChild(axis);

    // budget pool lane at top
    s.casts.forEach(function (cast, idx) {
      var bar = document.createElement("div");
      bar.className = "borrow-bar";
      bar.style.left = pct(cast.at) + "%";
      bar.style.width = Math.max(0.8, (cast.units / 2 / span) * 100) + "%";
      bar.style.top = 6 + (idx % 2) * 0;
      var fill = document.createElement("div");
      fill.className = "filled";
      fill.style.width = "100%";
      fill.style.background = cast.funded === "budget" ? "var(--budget)" : "var(--debt)";
      bar.appendChild(fill);
      rail.appendChild(bar);
    });

    // debt lanes
    s.borrows.forEach(function (b, lane) {
      var bar = document.createElement("div");
      bar.className = "borrow-bar" + (b.status === "overdue" ? " overdue" : "");
      var startTick = b.dueFrom;
      var widthTicks = Math.max(1, b.dueTo - b.dueFrom);
      bar.style.left = pct(startTick) + "%";
      bar.style.width = Math.max(0.6, pct(b.dueTo) - pct(startTick)) + "%";
      bar.style.top = (20 + (lane % 4) * 6) + "px";
      var remainingPct = b.units > 0 ? ((b.units - b.repaidUnits) / b.units) * 100 : 0;
      var repaid = document.createElement("div");
      repaid.className = "seg-repaid";
      repaid.style.width = (100 - remainingPct) + "%";
      var unmatured = document.createElement("div");
      unmatured.className = "seg-unmatured";
      unmatured.style.width = remainingPct + "%";
      if (remainingPct > 0) bar.appendChild(unmatured);
      if (remainingPct < 100) bar.appendChild(repaid);
      var cap = document.createElement("div");
      cap.className = "due-cap";
      cap.style.left = "calc(100% - 1px)";
      bar.appendChild(cap);
      bar.title = b.id + " · " + b.label + " · 借 " + fmtTicks(b.unitsTicks) + " / 还 " + fmtTicks(b.repaidTicks) + " / 到期 " + b.dueFrom + "–" + b.dueTo + " · " + b.status;
      rail.appendChild(bar);
    });

    var marker = document.createElement("div");
    marker.className = "now-marker";
    marker.style.left = pct(now) + "%";
    rail.appendChild(marker);

    var legend = document.createElement("div");
    legend.className = "chart-legend";
    legend.innerHTML =
      "<span><i style='background:var(--budget)'></i>预算施放</span>" +
      "<span><i style='background:var(--debt)'></i>债务施放</span>" +
      "<span><i style='background:var(--repaid)'></i>已偿还</span>" +
      "<span><i style='background:var(--unmatured)'></i>未到期</span>" +
      "<span><i style='background:var(--overdue)'></i>逾期</span>";
    wrap.appendChild(title);
    wrap.appendChild(rail);
    wrap.appendChild(legend);
    return wrap;
  }

  function flowChartFor(charId) {
    var s = engine.summary(charId);
    var rec = engine.reconcile(charId);
    var box = document.createElement("div");
    box.className = "flow-chart";
    var h = document.createElement("h4");
    h.textContent = "时间收支图";
    box.appendChild(h);

    function row(k, v, colorCls) {
      var r = document.createElement("div");
      r.className = "flow-row";
      r.innerHTML = "<span class='k'>" + k + "</span><span class='val'>" + v + "</span>";
      box.appendChild(r);
    }
    row("预算池", fmtTicks(s.unitsTicks) + " 拍");
    row("累计行动", fmtTicks(rec.actionTicks) + " 拍");

    var bar = document.createElement("div");
    bar.className = "flow-bar";
    var total = Math.max(rec.actionUnits, 1);
    [["budget", rec.budgetFundedTicks], ["debt", rec.debtFundedTicks]].forEach(function (pair) {
      var seg = document.createElement("div");
      seg.className = "seg " + pair[0];
      seg.style.width = ((pair[1] / (total / 2)) * 100) + "%";
      bar.appendChild(seg);
    });
    box.appendChild(bar);
    row("预算行动", fmtTicks(rec.budgetFundedTicks) + " 拍");
    row("债务行动", fmtTicks(rec.debtFundedTicks) + " 拍");

    var debtBar = document.createElement("div");
    debtBar.className = "flow-bar";
    var totalDebt = Math.max(rec.debtFundedTicks, 1);
    [["repaid", rec.repaidTicks], ["unmatured", rec.unmaturedTicks + rec.dueUnpaidTicks], ["overdue", rec.overdueTicks]].forEach(function (pair) {
      var seg = document.createElement("div");
      seg.className = "seg " + pair[0];
      seg.style.width = ((pair[1] / totalDebt) * 100) + "%";
      debtBar.appendChild(seg);
    });
    box.appendChild(debtBar);
    row("已偿还", fmtTicks(rec.repaidTicks) + " 拍");
    row("未到期", fmtTicks(rec.unmaturedTicks) + " 拍");
    if (rec.overdueTicks > 0) row("逾期", fmtTicks(rec.overdueTicks) + " 拍");
    row("未结债务", fmtTicks(s.outstandingTicks) + " 拍");

    var formula = document.createElement("div");
    formula.className = "flow-formula";
    formula.innerHTML =
      "行动 = 预算 + 债务 <span class='" + (rec.identity.actionEqualsBudgetPlusDebt ? "ok" : "bad") + "'>" +
      (rec.identity.actionEqualsBudgetPlusDebt ? "✓" : "✗") + "</span><br>" +
      "债务 = 已偿 + 未结 <span class='" + (rec.identity.debtEqualsRepaidPlusOutstanding ? "ok" : "bad") + "'>" +
      (rec.identity.debtEqualsRepaidPlusOutstanding ? "✓" : "✗") + "</span>";
    box.appendChild(formula);
    return box;
  }

  function borrowListFor(charId) {
    var s = engine.summary(charId);
    var list = document.createElement("div");
    list.className = "mini-borrows";
    if (!s.borrows.length) {
      var empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = "暂无债务。按住技能按钮借时。";
      list.appendChild(empty);
      return list;
    }
    s.borrows.slice().reverse().forEach(function (b) {
      var row = document.createElement("div");
      row.className = "mini-borrow " + b.status;
      row.innerHTML =
        "<span>" + b.label + " <span class='due'>" + b.dueFrom + "–" + b.dueTo + "</span></span>" +
        "<span class='amt'>" + fmtTicks(b.repaidTicks) + "/" + fmtTicks(b.unitsTicks) + "</span>";
      row.addEventListener("click", function () { selectTrace(b.inputId); });
      list.appendChild(row);
    });
    return list;
  }

  function cooldownPct(readyAt, total) {
    var now = engine.now();
    if (readyAt == null || readyAt <= now || total <= 0) return 100;
    return Math.max(0, Math.min(100, ((total - (readyAt - now)) / total) * 100));
  }

  function renderCharacters() {
    el.characters.innerHTML = "";
    engine.characterIds().forEach(function (id) {
      var spec = engine.spec(id);
      var s = engine.summary(id);
      var rec = engine.reconcile(id);
      var card = document.createElement("div");
      card.className = "char-card" + (s.active ? "" : " exited") + (id === activeChar ? " focused" : "");
      card.dataset.char = id;

      var main = document.createElement("div");
      main.className = "char-main";
      var head = document.createElement("div");
      head.className = "char-head";
      var h3 = document.createElement("h3");
      h3.textContent = spec.name;
      var meta = document.createElement("div");
      meta.className = "meta";
      meta.innerHTML =
        "<span>预算 <span class='v'>" + fmtTicks(s.unitsTicks) + "</span> 拍</span>" +
        "<span>未结债务 <span class='v'>" + fmtTicks(s.outstandingTicks) + "</span> 拍</span>" +
        "<span>行动 <span class='v'>" + fmtTicks(rec.actionTicks) + "</span> 拍</span>" +
        (s.frozenUntil > engine.now() ? "<span class='freeze'>冻结中</span>" : "") +
        (!s.active ? "<span class='exit'>已退出</span>" : "");
      head.appendChild(h3);
      head.appendChild(meta);
      main.appendChild(head);

      var actions = document.createElement("div");
      actions.className = "char-actions";
      var freezeBtn = document.createElement("button");
      freezeBtn.className = "freeze-btn";
      freezeBtn.textContent = "冻结一拍";
      freezeBtn.disabled = !s.active || engine.isPaused() || engine.isFrozen(id);
      freezeBtn.addEventListener("click", function () {
        engine.freeze(id, 1);
        step();
      });
      var exitBtn = document.createElement("button");
      exitBtn.className = "exit-btn";
      exitBtn.textContent = "退出并对账";
      exitBtn.disabled = !s.active;
      exitBtn.addEventListener("click", function () {
        engine.exitCharacter(id);
        renderAll();
      });
      actions.appendChild(freezeBtn);
      actions.appendChild(exitBtn);
      main.appendChild(actions);

      var skills = document.createElement("div");
      skills.className = "skill-row";
      spec.skills.forEach(function (sk) {
        var engineSkill = engine.skill(id, sk.id);
        var box = document.createElement("div");
        box.className = "skill";
        var title = document.createElement("h4");
        var ring = document.createElement("div");
        ring.className = "cd-ring";
        var readyAt = s.readyAt[sk.id];
        var pct = cooldownPct(readyAt, sk.cooldownTicks);
        ring.style.background = "conic-gradient(var(--budget) " + (pct * 3.6) + "deg, #222a45 0deg)";
        ring.innerHTML = "<span>" + (engine.now() < (readyAt || 0) ? readyAt - engine.now() : "✓") + "</span>";
        title.appendChild(ring);
        var name = document.createElement("span");
        name.textContent = sk.name + " · " + sk.durationTicks + "拍";
        title.appendChild(name);
        box.appendChild(title);

        var buttons = document.createElement("div");
        buttons.className = "skill-buttons";
        var hold = document.createElement("button");
        hold.className = "hold-btn";
        hold.textContent = "按住超频（" + HOLD_TICKS + "拍）";
        hold.disabled = !s.active || engine.isPaused() || engine.isFrozen(id);
        var cast = document.createElement("button");
        cast.className = "tap-cast";
        cast.textContent = "轻点施放";
        cast.disabled = !s.active || engine.isPaused() || engine.isFrozen(id);
        buttons.appendChild(hold);
        buttons.appendChild(cast);
        box.appendChild(buttons);

        if (sk.overclock) {
          var hint = document.createElement("div");
          hint.className = "pill-row";
          sk.overclock.tranches.forEach(function (t) {
            var p = document.createElement("span");
            p.className = "pill debt";
            p.textContent = t.label + " " + t.ticks + "拍 · 到期 +" + t.dueDelayTicks + "~" + (t.dueDelayTicks + t.dueWindowTicks);
            hint.appendChild(p);
          });
          box.appendChild(hint);
        }
        skills.appendChild(box);

        bindHold(hold, id, sk.id, engineSkill);
        cast.addEventListener("click", function () {
          var inputId = nextInputId("tap");
          var res = engine.dispatch({ id: inputId, characterId: id, skillId: sk.id, kind: "budget", source: "click" });
          flash(res, id);
        });
      });
      main.appendChild(skills);
      main.appendChild(chartFor(id));

      var side = document.createElement("div");
      side.className = "char-side";
      side.appendChild(flowChartFor(id));
      side.appendChild(borrowListFor(id));

      card.appendChild(main);
      card.appendChild(side);
      el.characters.appendChild(card);
    });
  }

  function bindHold(button, charId, skillId, skill) {
    var startAt = null;
    var beats = 0;
    var holdStop = null;
    var resumeAuto = false;

    function reset() {
      if (holdStop) { clearInterval(holdStop); holdStop = null; }
      button.classList.remove("armed", "discharge");
      startAt = null;
      beats = 0;
    }

    function tickHold() {
      if (startAt == null) return;
      if (engine.isPaused()) return;
      engine.advance(1);
      beats = engine.now() - startAt;
      button.classList.remove("armed", "discharge");
      if (beats < HOLD_TICKS) {
        button.classList.add("armed");
        button.textContent = "按住超频 · " + (HOLD_TICKS - beats) + " 拍";
      } else {
        button.classList.add("discharge");
        button.textContent = "冷却就绪，松手施放";
      }
      renderAll();
    }

    button.addEventListener("pointerdown", function (ev) {
      if (button.disabled) return;
      ev.preventDefault();
      resumeAuto = runTimer != null;
      clearRun();
      startAt = engine.now();
      beats = 0;
      button.classList.add("armed");
      button.textContent = "按住超频 · " + HOLD_TICKS + " 拍";
      holdStop = setInterval(tickHold, BEAT_MS / 2);
    });

    function release() {
      if (startAt == null) return;
      beats = engine.now() - startAt;
      var heldMs = (beats * BEAT_MS) / 2;
      clearInterval(holdStop);
      holdStop = null;
      var canOverclock = beats >= HOLD_TICKS && !engine.isPaused();
      var inputId = nextInputId(canOverclock ? "hold" : "tap");
      var res = engine.dispatch({
        id: inputId,
        characterId: charId,
        skillId: skillId,
        kind: canOverclock ? "overclock" : "budget",
        source: "pointer",
        held: true,
        holdBeats: beats,
        holdMs: heldMs
      });
      if (res.accepted && canOverclock) engine.recordHold(inputId, heldMs);
      reset();
      button.textContent = "按住超频（" + HOLD_TICKS + "拍）";
      flash(res, charId);
      if (resumeAuto) startRun();
    }

    button.addEventListener("pointerup", release);
    button.addEventListener("pointerleave", function () { if (startAt != null && beats > 0) release(); });
    button.addEventListener("pointercancel", reset);
  }

  var flashTimer = null;
  function flash(res, charId) {
    renderAll();
    if (flashTimer) clearTimeout(flashTimer);
    var panel = document.getElementById("char-card-flash");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "char-card-flash";
      panel.style.cssText = "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);padding:10px 16px;border-radius:10px;background:#1c2138;border:1px solid #2a3150;font-size:12.5px;z-index:40;transition:opacity .3s";
      document.body.appendChild(panel);
    }
    panel.style.opacity = "1";
    if (res && res.accepted) {
      panel.textContent = "施放成功 · " + (res.funded === "overclock" ? "借时" : "预算") + " " + fmtTicks(res.castUnits / 2) + " 拍";
      panel.style.borderColor = res.funded === "overclock" ? "#7a5a32" : "#3f7f68";
    } else {
      panel.textContent = "未施放：" + (res && res.reasons ? res.reasons.join(" / ") : "原因未知");
      panel.style.borderColor = "#7a3550";
    }
    flashTimer = setTimeout(function () { panel.style.opacity = "0"; }, 1600);
  }

  function renderReconcile() {
    el.reconcile.innerHTML = "";
    var body = document.createElement("div");
    engine.characterIds().forEach(function (id) {
      var rec = engine.reconcile(id);
      var s = engine.summary(id);
      var block = document.createElement("div");
      block.className = "rec-hero";
      block.style.marginBottom = "12px";
      block.innerHTML =
        "<b>" + engine.spec(id).name + "</b>" +
        "<div class='rec-line'><span class='k'>累计行动时长</span><span>" + fmtTicks(rec.actionTicks) + " 拍</span></div>" +
        "<div class='rec-line'><span class='k'>预算行动</span><span>" + fmtTicks(rec.budgetFundedTicks) + " 拍</span></div>" +
        "<div class='rec-line'><span class='k'>债务行动</span><span>" + fmtTicks(rec.debtFundedTicks) + " 拍</span></div>" +
        "<div class='rec-line total'><span class='k'>分解恒等式</span><span>" +
        (rec.identity.actionEqualsBudgetPlusDebt ? "行动 = 预算 + 债务 ✓" : "分解不成立 ✗") + "</span></div>" +
        "<div class='rec-line'><span class='k'>已偿还 / 未到期 / 逾期</span><span>" +
        fmtTicks(rec.repaidTicks) + " / " + fmtTicks(rec.unmaturedTicks) + " / " + fmtTicks(rec.overdueTicks) + "</span></div>" +
        "<div class='rec-line'><span class='k'>未结笔数</span><span>" + rec.open + " 笔</span></div>" +
        "<div class='rec-ident'>行动 = 预算 + 债务 <span class='" + (rec.identity.actionEqualsBudgetPlusDebt ? "ok" : "bad") + "'>" +
        (rec.identity.actionEqualsBudgetPlusDebt ? "✓" : "✗") + "</span><br>" +
        "债务 = 已偿 + 未结 <span class='" + (rec.identity.debtEqualsRepaidPlusOutstanding ? "ok" : "bad") + "'>" +
        (rec.identity.debtEqualsRepaidPlusOutstanding ? "✓" : "✗") + "</span></div>";
      body.appendChild(block);
    });
    el.reconcile.appendChild(body);
  }

  function renderAll() {
    renderClock();
    syncControls();
    renderLedger();
    renderCharacters();
    renderReconcile();
  }

  el.tapBtn.addEventListener("click", function () { step(); });
  el.runBtn.addEventListener("click", function () {
    if (runTimer) {
      clearRun();
    } else {
      if (engine.isPaused()) return;
      startRun();
    }
  });
  el.pauseBtn.addEventListener("click", function () {
    if (engine.isPaused()) {
      engine.resume();
    } else {
      engine.pause();
      clearRun();
    }
    renderAll();
  });
  el.retryBtn.addEventListener("click", function () {
    if (!engine.state.checkpoints.length) return;
    engine.retry({ strategy: el.retryStrategy.value });
    renderAll();
    startRun();
  });
  document.querySelectorAll(".filter").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll(".filter").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      filter = btn.dataset.filter;
      renderLedger();
    });
  });

  renderPicker();
  renderAll();
  el.retryStrategy.value = engine.strategy();
  if (activeChar) el.start.classList.add("hidden");
})();
