(function () {
  "use strict";

  var el = {
    workSelect: document.getElementById("work-select"),
    clockTick: document.getElementById("clock-tick"),
    handoffTick: document.getElementById("handoff-handoff"),
    stepBtn: document.getElementById("step-btn"),
    autoBtn: document.getElementById("auto-btn"),
    retryBtn: document.getElementById("retry-btn"),
    replayBtn: document.getElementById("replay-btn"),
    approach: document.getElementById("approach-box"),
    ledger: document.getElementById("encore-ledger"),
    verdict: document.getElementById("verdict-body"),
    traceBody: document.getElementById("trace-body"),
    traceEmpty: document.getElementById("trace-empty")
  };

  var BEAT_MS = 700;
  var player = null;
  var fixture = null;
  var timer = null;

  var LABEL = {
    cast: "施放乐句",
    borrow: "借时入库",
    repay: "归还借时",
    "debt.closed": "借时结清",
    "debt.overdue": "归还逾期",
    accrue: "空拍累积",
    gate: "定拍门控",
    freeze: "冻结",
    "freeze.beat": "冻结拍",
    pause: "交接点暂停（检查点）",
    resume: "继续",
    retry: "回走到检查点",
    hold: "按住记录"
  };

  function fixturePath(id) {
    return "fixtures/" + id + ".json";
  }

  function loadFixture(id) {
    if (window.__ENCORE_FIXTURES__ && window.__ENCORE_FIXTURES__[id]) {
      return window.__ENCORE_FIXTURES__[id];
    }
    return fetch(fixturePath(id)).then(function (r) {
      if (!r.ok) throw new Error("作品读取失败：" + id);
      return r.json();
    });
  }

  function fmt(n) { return (Math.round(n * 100) / 100).toString(); }

  function clearTimer() {
    if (timer) { clearInterval(timer); timer = null; el.autoBtn.textContent = "自动走拍"; }
  }

  function describe(e) {
    switch (e.type) {
      case "cast":
        return (e.funded === "debt" ? "借时唱句 · " : "预算唱句 · ") + fmt(e.units / 2) + " 拍";
      case "borrow":
        return e.label + " 借 " + fmt(e.units / 2) + " 拍，到期 " + e.dueFrom + "–" + e.dueTo;
      case "repay":
        return e.borrowId + " 还 " + fmt(e.units / 2) + " 拍（" + e.strategy + "）";
      case "debt.closed": return e.borrowId + " 已结清";
      case "debt.overdue": return e.borrowId + " 逾期 " + fmt(e.units / 2) + " 拍";
      case "accrue": return "+" + fmt(e.units / 2) + " 拍";
      case "gate":
        return e.accepted
          ? "通过 · " + (e.mode === "overclock" ? "借时" : "预算") + " · " + (e.source || "")
          : "拒绝 · " + e.reasons.join(" / ") + " · " + (e.source || "");
      case "freeze": return "冻结至 " + e.until;
      case "freeze.beat": return "冻结中，不累积不归还";
      case "pause": return "世界时钟暂停，检查点@" + e.at;
      case "resume": return "世界时钟继续";
      case "retry": return "回走到检查点@" + e.at + "，策略 " + e.strategy;
      default: return e.type;
    }
  }

  function entryClass(e) {
    var cls = "ledger-entry t-" + e.type.replace(/\./g, "\\.");
    if (e.type === "gate" && !e.accepted) cls += " rejected";
    if (e.inputId) cls += " has-input";
    return cls;
  }

  function renderLedger() {
    var entries = player.engine.ledger({}).slice(-120);
    el.ledger.innerHTML = "";
    entries.slice().reverse().forEach(function (e) {
      var li = document.createElement("li");
      li.className = entryClass(e);
      li.dataset.inputId = e.inputId || "";
      var at = document.createElement("span");
      at.className = "at";
      at.textContent = e.at;
      var what = document.createElement("span");
      what.className = "what";
      var b = document.createElement("b");
      b.textContent = (LABEL[e.type] || e.type) + (e.characterId ? " · " + roleName(e.characterId) : "");
      var small = document.createElement("small");
      small.textContent = describe(e);
      what.appendChild(b);
      what.appendChild(small);
      li.appendChild(at);
      li.appendChild(what);
      if (e.inputId) {
        li.addEventListener("click", function () { showTrace(e.inputId); });
      }
      el.ledger.appendChild(li);
    });
    if (!el.ledger.children.length) {
      el.ledger.innerHTML = '<li class="muted" style="padding:8px">尚无事件，点击「推进一拍」。</li>';
    }
  }

  function roleName(id) {
    return id === "lead" ? "领唱" : id === "ensemble" ? "群演乐队" : id;
  }

  function showTrace(inputId) {
    var trace = player.engine.trace(inputId);
    if (!trace) return;
    el.traceEmpty.classList.add("hidden");
    el.traceBody.classList.remove("hidden");
    el.traceBody.innerHTML = "";
    var raw = document.createElement("pre");
    raw.className = "raw";
    raw.textContent = JSON.stringify(trace.raw, null, 2);
    var meta = document.createElement("div");
    meta.className = "muted";
    meta.textContent = "来源输入 " + trace.inputId + " · 角色 " + (trace.raw.characterId || "—") +
      " · 时刻 " + trace.at + " · 绑定事件 " + trace.entries.length + " 条";
    el.traceBody.appendChild(raw);
    el.traceBody.appendChild(meta);
  }

  function renderVerdict() {
    var fx = fixture;
    var verdict = window.Encore.review(player.engine, fx);
    var handoff = window.Encore.classifyAtHandoff(player.engine, fx);
    var audit = window.Encore.sourceAudit(player.engine, fx);

    el.clockTick.textContent = player.engine.now();
    el.handoffTick.textContent = fx.handoffTick;
    el.retryBtn.disabled = player.handoffCheckpointIndex() < 0;

    el.approach.innerHTML =
      "<div class='kv'><span>做法（交接点判定）</span><b>" + handoff.approach + "</b></div>" +
      "<div class='kv'><span>角色交接点</span><b>" + (handoff.handoffRole || "—") + " @t" + handoff.handoffTick + "</b></div>" +
      "<div class='kv'><span>来源核对</span><b class='" + (audit.ok ? "ok" : "bad") + "'>" +
      (audit.ok ? "通过" : "缺失 " + audit.missingInputIds.join(",")) + "</b></div>" +
      "<div class='kv'><span>逾期笔数</span><b>" + verdict.overdueCount + "</b></div>";

    el.verdict.innerHTML = "";
    verdict.phrases.forEach(function (p) {
      var card = document.createElement("div");
      card.className = "verdict-card " + p.status;
      var head = document.createElement("div");
      head.className = "verdict-head";
      head.innerHTML = "<b>" + p.label + "</b>" +
        (p.isFinale ? "<span class='tag finale'>压轴</span>" : "<span class='tag'>返场</span>") +
        "<span class='status " + p.status + "'>" + statusText(p.status) + "</span>";
      card.appendChild(head);
      p.parts.forEach(function (part) {
        var row = document.createElement("div");
        row.className = "verdict-row";
        row.innerHTML = "<span>" + roleName(part.characterId) + " · " + part.skillId + "</span>" +
          "<span class='muted'>" + fmt(part.coveredTicks) + "/" + part.requiredTicks + " 拍</span>";
        card.appendChild(row);
      });
      if (p.isFinale) {
        var fin = document.createElement("div");
        fin.className = "finale-check " + (p.status === "complete" ? "ok" : "bad");
        fin.textContent = p.status === "complete"
          ? "查到「完整唱完的尾句」— 复核完成"
          : "尚未查到「完整唱完的尾句」";
        card.appendChild(fin);
      }
      el.verdict.appendChild(card);
    });
  }

  function statusText(s) {
    return s === "complete" ? "完整可演" : s === "blocked" ? "被门控" : "证据不足";
  }

  function renderAll() {
    renderLedger();
    renderVerdict();
  }

  function loadWork(id) {
    clearTimer();
    var fx;
    try {
      fx = loadFixture(id);
    } catch (err) {
      el.verdict.textContent = String(err);
      return;
    }
    if (fx && typeof fx.then === "function") {
      fx.then(applyWork).catch(function (err) { el.verdict.textContent = String(err); });
    } else {
      applyWork(fx);
    }
  }

  function applyWork(fx) {
    window.Encore.validateFixture(fx);
    fixture = fx;
    player = window.Encore.createPlayer(fx);
    el.traceBody.classList.add("hidden");
    el.traceEmpty.classList.remove("hidden");
    renderAll();
  }

  el.stepBtn.addEventListener("click", function () { if (!player) return; player.step(); renderAll(); });
  el.autoBtn.addEventListener("click", function () {
    if (!player) return;
    if (timer) { clearTimer(); return; }
    timer = setInterval(function () {
      if (player.isDone()) { clearTimer(); return; }
      player.step();
      renderAll();
    }, BEAT_MS);
    el.autoBtn.textContent = "停止自动";
  });
  el.retryBtn.addEventListener("click", function () {
    if (player.handoffCheckpointIndex() < 0) return;
    player.retry("fifo");
    player.replayAll();
    renderAll();
  });
  el.replayBtn.addEventListener("click", function () { loadWork(el.workSelect.value); });
  el.workSelect.addEventListener("change", function () { loadWork(el.workSelect.value); });

  loadWork(el.workSelect.value);
})();
