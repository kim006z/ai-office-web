/**
 * AI 비서실 대시보드
 * - Google 로그인 게이트 (GIS) → 세션 토큰은 sessionStorage 에만 보관
 * - 탭1 비서실 지시: 대상 선택 → 1회 질문, 25초 폴링, 화면에 띄우면 즉시 ack
 * - 탭2 에이전트 채팅방: 28초마다 /api/agent-chat/feed 동기화, 말풍선 대화
 */
(function () {
  "use strict";

  var CFG = window.AIO_CONFIG || {};

  var KEYS = {
    session: "aio_session",
    email: "aio_email",
    turns: "aio_meeting_turns",
    sent: "aio_office_sent_ids",
    clearedAt: "aio_room_cleared_ms"
  };

  var SPEAKERS = {
    pickle: { name: "피클AI", cls: "pickle", avatar: "피" },
    "agent-room": { name: "메타 뮤즈", cls: "muse", avatar: "뮤" },
    web: { name: "메타 뮤즈", cls: "muse", avatar: "뮤" }
  };

  var MEETING_HEADER = /^\[자동 회의 (\d+)\/(\d+)\]\s*(?:주제:\s*)?/;
  var POLL_OFFICE_MS = 25000;
  var POLL_ROOM_MS = 28000;

  var state = {
    token: "",
    email: "",
    tab: "office",
    officeSource: "agent-room",
    roomSource: "agent-room",
    mode: "single",
    turns: 4,
    feed: [],
    clearBeforeMs: 0,
    ackedHere: {},
    timers: { office: null, room: null },
    busy: false
  };

  // ---------- 작은 유틸 ----------

  function $(sel) {
    return document.querySelector(sel);
  }

  function store(key, value) {
    try {
      if (value === undefined) {
        return window.sessionStorage.getItem(key);
      }
      if (value === null) {
        window.sessionStorage.removeItem(key);
      } else {
        window.sessionStorage.setItem(key, String(value));
      }
    } catch (err) {
      /* 사파리 프라이빗 모드 등 저장이 막힌 경우 조용히 넘어갑니다. */
    }
    return value;
  }

  function num(value, fallback) {
    var parsed = parseInt(value, 10);
    return isNaN(parsed) ? fallback : parsed;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function timeLabel(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function toast(message) {
    var existing = document.querySelector(".toast");
    if (existing) existing.remove();
    var node = el("div", "toast", message);
    document.body.appendChild(node);
    window.setTimeout(function () {
      node.remove();
    }, 2600);
  }

  function stripHeader(message) {
    return String(message || "").replace(MEETING_HEADER, "");
  }

  function speakerOf(source) {
    return SPEAKERS[source] || { name: source || "알 수 없음", cls: "muse", avatar: "?" };
  }

  // ---------- API ----------

  function baseUrl() {
    return String(CFG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  }

  function api(path, options) {
    if (CFG.DEV_MODE) return Promise.resolve(devApi(path, options));

    var base = baseUrl();
    if (!base) return Promise.reject(new Error("config.js 에 RELAY_BASE_URL 이 없습니다."));

    var opts = options || {};
    var headers = { "Content-Type": "application/json" };
    if (state.token) headers.Authorization = "Bearer " + state.token;

    return fetch(base + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body
    }).then(function (response) {
      if (response.status === 401) {
        logout("세션이 만료됐어요. 다시 로그인해 주세요.");
        throw new Error("unauthorized");
      }
      return response
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (!response.ok) {
            var detail = data && data.detail;
            if (Array.isArray(detail)) detail = "요청 형식이 올바르지 않습니다.";
            throw new Error(detail || "요청에 실패했어요. (" + response.status + ")");
          }
          return data;
        });
    });
  }

  // ---------- 로그인 ----------

  function showGateNote(text, isError) {
    var note = $("#gate-note");
    if (!note) return;
    note.textContent = text;
    note.classList.toggle("is-error", !!isError);
  }

  function loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      return Promise.resolve();
    }
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  function onCredential(response) {
    if (!response || !response.credential) {
      showGateNote("Google 로그인 정보를 받지 못했어요. 다시 시도해 주세요.", true);
      return;
    }
    showGateNote("확인 중…");
    api("/api/auth/google", {
      method: "POST",
      body: JSON.stringify({ id_token: response.credential })
    })
      .then(function (data) {
        state.token = data.session_token;
        state.email = data.email || "";
        store(KEYS.session, state.token);
        store(KEYS.email, state.email);
        enterApp();
      })
      .catch(function (err) {
        if (err && err.message === "unauthorized") return;
        showGateNote(err.message || "로그인에 실패했어요.", true);
      });
  }

  function initGate() {
    if (CFG.DEV_MODE) {
      state.email = "미리보기";
      enterApp();
      return;
    }

    var clientId = String(CFG.GOOGLE_CLIENT_ID || "").trim();
    var base = baseUrl();
    if (!clientId || !base) {
      showGateNote(
        "config.js 에 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 먼저 넣어 주세요.",
        true
      );
      return;
    }

    loadGis()
      .then(function () {
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: onCredential,
          auto_select: false,
          cancel_on_tap_outside: true
        });
        window.google.accounts.id.renderButton($("#gsi-button"), {
          type: "standard",
          theme: "outline",
          size: "large",
          shape: "pill",
          text: "signin_with",
          locale: "ko"
        });
      })
      .catch(function () {
        showGateNote(
          "Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인한 뒤 새로고침해 주세요.",
          true
        );
      });
  }

  function enterApp() {
    $("#gate").hidden = true;
    $("#app").hidden = false;
    $("#who").textContent = state.email || "";

    if (CFG.DEV_MODE) {
      var ribbon = el("div", "preview-ribbon", "미리보기 모드 · 실제 서버에 연결하지 않습니다");
      $("#app").insertBefore(ribbon, $("#app").firstChild);
    }

    setTab(state.tab);
    syncRoom();
    syncOffice();
    startPolling();
  }

  function logout(message) {
    state.token = "";
    state.email = "";
    store(KEYS.session, null);
    store(KEYS.email, null);
    stopPolling();
    $("#app").hidden = true;
    $("#gate").hidden = false;
    if (message) showGateNote(message, true);
  }

  // ---------- 탭 ----------

  function setTab(tab) {
    state.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (node) {
      var active = node.getAttribute("data-tab") === tab;
      node.classList.toggle("is-active", active);
      node.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("#panel-office").hidden = tab !== "office";
    $("#panel-room").hidden = tab !== "room";
    startPolling();
    if (tab === "room") {
      syncRoom();
      scrollRoomToEnd();
    } else {
      syncOffice();
    }
  }

  function startPolling() {
    stopPolling();
    if ($("#app").hidden) return;
    state.timers.office = window.setInterval(syncOffice, POLL_OFFICE_MS);
    state.timers.room = window.setInterval(syncRoom, POLL_ROOM_MS);
  }

  function stopPolling() {
    if (state.timers.office) window.clearInterval(state.timers.office);
    if (state.timers.room) window.clearInterval(state.timers.room);
    state.timers.office = null;
    state.timers.room = null;
  }

  // ---------- 탭1: 비서실 지시 ----------

  function sentIds() {
    try {
      var raw = store(KEYS.sent);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  }

  function rememberSent(id) {
    var ids = sentIds();
    if (ids.indexOf(id) === -1) ids.push(id);
    store(KEYS.sent, JSON.stringify(ids.slice(-60)));
  }

  function syncOffice() {
    if ($("#app").hidden || CFG.DEV_MODE) {
      if (CFG.DEV_MODE) renderOffice(devFeed());
      return Promise.resolve();
    }
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.feed = data.items || [];
        renderOffice(state.feed);
      })
      .catch(function (err) {
        if (err && err.message === "unauthorized") return;
        $("#office-status").textContent = err.message || "동기화 실패";
      });
  }

  function renderOffice(items) {
    var list = $("#office-list");
    var ids = sentIds();
    var mine = (items || []).filter(function (item) {
      return ids.indexOf(item.id) !== -1;
    });

    list.textContent = "";
    if (!mine.length) {
      list.appendChild(el("p", "empty", "아직 지시가 없어요. 아래에 첫 지시를 적어 보세요."));
      $("#office-status").textContent = "대기 중";
      return;
    }

    var waiting = 0;
    mine.forEach(function (item) {
      if (item.status !== "done") waiting += 1;
      list.appendChild(officeCard(item));
      if (item.status === "done" && item.acked === false && !state.ackedHere[item.id]) {
        state.ackedHere[item.id] = true;
        ackItem(item.id);
      }
    });
    $("#office-status").textContent =
      mine.length + "건 지시 · 답변 대기 " + waiting + "건";
  }

  function officeCard(item) {
    var card = el("div", "card");
    var top = el("div", "card-top");
    top.appendChild(el("div", "card-q", item.message || ""));
    var isDone = item.status === "done";
    top.appendChild(el("span", "chip " + (isDone ? "done" : "wait"), isDone ? "답변 도착" : "대기 중"));
    card.appendChild(top);

    if (isDone && item.reply) {
      card.appendChild(el("p", "card-a", item.reply));
    }
    var who = speakerOf(item.source).name;
    var meta = who + " · " + timeLabel(item.created_at);
    if (isDone && item.replied_at) meta += " · 답변 " + timeLabel(item.replied_at);
    card.appendChild(el("p", "card-meta", meta));
    return card;
  }

  function ackItem(id) {
    if (CFG.DEV_MODE) return;
    api("/api/muse-chat/ack", {
      method: "POST",
      body: JSON.stringify({ id: id })
    }).catch(function () {
      /* ack 실패는 조용히 넘기고 다음 폴링에서 다시 시도합니다. */
      delete state.ackedHere[id];
    });
  }

  function sendOffice(event) {
    event.preventDefault();
    var input = $("#office-input");
    var text = (input.value || "").trim();
    if (!text) {
      input.focus();
      return;
    }
    var button = $("#office-form .btn-send");
    button.disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message: text, source: state.officeSource, meeting_turns: 1 })
    })
      .then(function (data) {
        input.value = "";
        if (data && data.item && data.item.id) rememberSent(data.item.id);
        return syncOffice();
      })
      .catch(function (err) {
        if (err && err.message === "unauthorized") return;
        toast(err.message || "지시를 보내지 못했어요.");
      })
      .then(function () {
        button.disabled = false;
      });
  }

  // ---------- 탭2: 채팅방 ----------

  function syncRoom() {
    if ($("#app").hidden) return Promise.resolve();
    if (CFG.DEV_MODE) {
      state.feed = devFeed();
      renderRoom();
      return Promise.resolve();
    }
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.feed = data.items || [];
        renderRoom();
      })
      .catch(function (err) {
        if (err && err.message === "unauthorized") return;
        setRoomStatus(err.message || "동기화 실패", false);
      });
  }

  function setRoomStatus(text, waiting) {
    var node = $("#room-status");
    node.textContent = text;
    node.classList.toggle("is-waiting", !!waiting);
  }

  function renderRoom() {
    var log = $("#room-log");
    var items = (state.feed || []).filter(function (item) {
      return Date.parse(item.created_at || 0) > state.clearBeforeMs;
    });

    log.textContent = "";
    if (!items.length) {
      log.appendChild(
        el("p", "empty", "아직 대화가 없어요. 아래에서 1회 질문을 보내거나 자동 회의를 켜 보세요.")
      );
    }

    var pendingMeeting = null;
    items.forEach(function (item) {
      var inMeeting = !!item.meeting_id && num(item.max_turns, 1) > 1;
      var turnIndex = num(item.turn_index, 1);
      var maxTurns = num(item.max_turns, 1);

      if (inMeeting && turnIndex >= 2) {
        log.appendChild(badgeRow(item, turnIndex, maxTurns));
      } else {
        var tag = inMeeting ? "🤝 회의 " + turnIndex + "/" + maxTurns : "";
        log.appendChild(meBubble(stripHeader(item.message), item.created_at, tag));
      }
      if (item.reply) {
        log.appendChild(theirsBubble(item.source, item.reply, item.replied_at));
      }
      if (item.status === "pending" && inMeeting && !pendingMeeting) pendingMeeting = item;
    });

    if (pendingMeeting) {
      setRoomStatus(
        "다음 답변을 기다려요 · 회의 " + num(pendingMeeting.turn_index, 1) + "/" + num(pendingMeeting.max_turns, 1),
        true
      );
    } else if (items.some(function (item) { return item.status === "pending"; })) {
      setRoomStatus("다음 답변을 기다려요", true);
    } else {
      setRoomStatus("대기 중", false);
    }

    $("#room-undo").hidden = !state.clearBeforeMs;
    if (state.clearBeforeMs) {
      log.appendChild(el("p", "empty", "정리한 대화는 숨겨져 있어요. '되돌리기'로 다시 볼 수 있어요."));
    }
    scrollRoomToEnd();
  }

  function meBubble(text, iso, tag) {
    var wrap = el("div", "msg me");
    var col = el("div", "msg-col");
    if (tag) col.appendChild(el("div", "msg-tag", tag));
    col.appendChild(el("div", "bubble", text));
    if (iso) col.appendChild(el("div", "msg-time", timeLabel(iso)));
    wrap.appendChild(col);
    return wrap;
  }

  function theirsBubble(source, text, iso) {
    var who = speakerOf(source);
    var wrap = el("div", "msg " + who.cls);
    wrap.appendChild(el("div", "avatar", who.avatar));
    var col = el("div", "msg-col");
    col.appendChild(el("div", "msg-name", who.name));
    col.appendChild(el("div", "bubble", text));
    if (iso) col.appendChild(el("div", "msg-time", timeLabel(iso)));
    wrap.appendChild(col);
    return wrap;
  }

  function badgeRow(item, turnIndex, maxTurns) {
    var who = speakerOf(item.source);
    var done = item.status === "done";
    var label = done
      ? "회의 " + turnIndex + "/" + maxTurns + " · " + who.name + " 답변 도착"
      : "회의 " + turnIndex + "/" + maxTurns + " · " + who.name + "에게 전달 중";
    var row = el("div", "badge-row");
    row.appendChild(el("span", "badge" + (done ? " is-done" : ""), "🤝 " + label));
    return row;
  }

  function scrollRoomToEnd() {
    var log = $("#room-log");
    if (!log) return;
    log.scrollTop = log.scrollHeight;
  }

  function sendRoom(event) {
    event.preventDefault();
    var input = $("#room-input");
    var text = (input.value || "").trim();
    if (!text) {
      input.focus();
      return;
    }
    var isMeeting = state.mode === "meeting";
    var payload = {
      message: text,
      source: isMeeting ? "agent-room" : state.roomSource,
      meeting_turns: isMeeting ? state.turns : 1
    };
    var button = $("#room-form .btn-send");
    button.disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify(payload)
    })
      .then(function () {
        input.value = "";
        setRoomStatus("보냈어요. 답변을 기다려요", true);
        return syncRoom();
      })
      .catch(function (err) {
        if (err && err.message === "unauthorized") return;
        toast(err.message || "메시지를 보내지 못했어요.");
      })
      .then(function () {
        button.disabled = false;
      });
  }

  // ---------- 회의 모드 UI ----------

  function meetingSequence(turns) {
    var seq = [];
    var source = "agent-room";
    for (var i = 0; i < turns; i += 1) {
      seq.push(source === "pickle" ? "피클" : "뮤즈");
      source = source === "pickle" ? "agent-room" : "pickle";
    }
    return seq.join(" → ");
  }

  function applyComposerText() {
    var isMeeting = state.mode === "meeting";
    $("#turn-pills").hidden = !isMeeting;
    $("#room-input").placeholder = isMeeting
      ? state.turns + "턴 회의 주제를 입력하세요"
      : "질문을 입력하세요";
    $("#room-hint").textContent = isMeeting
      ? "🤝 자동 회의 " + state.turns + "턴: " + meetingSequence(state.turns) + " 순서로 이어져요. 마지막 턴 답변이 오면 끝나요."
      : "💬 1회 질문: 보내면 답 하나를 기다려요.";
    Array.prototype.forEach.call(document.querySelectorAll("#turn-pills .pill"), function (node) {
      node.classList.toggle("is-active", num(node.getAttribute("data-turns"), 0) === state.turns);
    });
    Array.prototype.forEach.call(document.querySelectorAll("#mode-toggle .seg-btn"), function (node) {
      node.classList.toggle("is-active", node.getAttribute("data-mode") === state.mode);
    });
  }

  function setMode(mode) {
    state.mode = mode;
    applyComposerText();
  }

  function setTurns(turns) {
    state.turns = turns;
    store(KEYS.turns, turns);
    applyComposerText();
  }

  function setSource(targetId, source) {
    if (targetId === "office") state.officeSource = source;
    if (targetId === "room") state.roomSource = source;
    Array.prototype.forEach.call(document.querySelectorAll("#" + targetId + "-target .pill"), function (node) {
      node.classList.toggle("is-active", node.getAttribute("data-source") === source);
    });
  }

  // ---------- 미리보기(레이아웃 확인용) 데이터 ----------

  var demo = null;

  function devFeed() {
    if (!demo) {
      demo = [
        {
          id: "d1",
          message: "[자동 회의 1/4] 주제: 12월 다낭 여행 준비 회의",
          source: "agent-room",
          status: "done",
          reply:
            "기획부터 잡았어요. 20일 출발이니 환전은 18일, 바나힐 티켓은 19일 오전, 스쿠터는 호이안 도착 후 첫날 저녁으로 후보를 세웠습니다.",
          created_at: "2026-12-12T09:00:00+00:00",
          replied_at: "2026-12-12T09:00:40+00:00",
          acked: true,
          meeting_id: "demo-meeting",
          topic: "12월 다낭 여행 준비 회의",
          turn_index: 1,
          max_turns: 4,
          turns_left: 3
        },
        {
          id: "d2",
          message: "[자동 회의 2/4] 주제: 12월 다낭 여행 준비 회의",
          source: "pickle",
          status: "done",
          reply:
            "실행 순서로 바꿔 봤어요. ① 환전 ② 바나힐 e-티켓 ③ 스쿠터 예약 ④ 우천 대안(호이안 실내 투어). 예약 링크와 영업시간은 확인해서 붙일게요.",
          created_at: "2026-12-12T09:01:10+00:00",
          replied_at: "2026-12-12T09:02:00+00:00",
          acked: false,
          meeting_id: "demo-meeting",
          topic: "12월 다낭 여행 준비 회의",
          turn_index: 2,
          max_turns: 4,
          turns_left: 2
        },
        {
          id: "d3",
          message: "[자동 회의 3/4] 주제: 12월 다낭 여행 준비 회의",
          source: "agent-room",
          status: "done",
          reply:
            "보완했어요. 12월 다낭은 우기가 끝나가는 시기라 오후 소나기 대비가 필요합니다. 우산과 방수 파우치를 챙기고, 바나힐은 오전 일정으로 당겼습니다.",
          created_at: "2026-12-12T09:02:30+00:00",
          replied_at: "2026-12-12T09:03:05+00:00",
          acked: false,
          meeting_id: "demo-meeting",
          topic: "12월 다낭 여행 준비 회의",
          turn_index: 3,
          max_turns: 4,
          turns_left: 1
        },
        {
          id: "d4",
          message: "[자동 회의 4/4] 주제: 12월 다낭 여행 준비 회의",
          source: "pickle",
          status: "pending",
          reply: null,
          created_at: "2026-12-12T09:03:20+00:00",
          replied_at: null,
          acked: false,
          meeting_id: "demo-meeting",
          topic: "12월 다낭 여행 준비 회의",
          turn_index: 4,
          max_turns: 4,
          turns_left: 0
        }
      ];
    }
    return demo;
  }

  function devApi(path, options) {
    var opts = options || {};
    var method = opts.method || "GET";
    if (path.indexOf("/api/agent-chat/feed") === 0) {
      return { ok: true, count: devFeed().length, items: devFeed().slice() };
    }
    if (path.indexOf("/api/muse-chat/send") === 0) {
      var body = JSON.parse(opts.body || "{}");
      var turns = num(body.meeting_turns, 1);
      var item = {
        id: "dev-" + Date.now(),
        message:
          turns > 1
            ? "[자동 회의 1/" + turns + "] 주제: " + body.message
            : body.message,
        source: turns > 1 ? "agent-room" : body.source || "web",
        status: "pending",
        reply: null,
        created_at: new Date().toISOString(),
        replied_at: null,
        acked: false,
        meeting_id: turns > 1 ? "dev-" + Date.now() : null,
        topic: turns > 1 ? body.message : null,
        turn_index: 1,
        max_turns: turns,
        turns_left: turns > 1 ? turns - 1 : 0
      };
      demo = devFeed().concat([item]);
      return { ok: true, item: item };
    }
    if (path.indexOf("/api/muse-chat/ack") === 0) {
      var ackBody = JSON.parse(opts.body || "{}");
      demo = devFeed().map(function (entry) {
        return entry.id === ackBody.id ? Object.assign({}, entry, { acked: true }) : entry;
      });
      return { ok: true, acked: [ackBody.id] };
    }
    if (path.indexOf("/api/muse-chat/replies") === 0) {
      return { ok: true, items: devFeed().filter(function (entry) { return entry.status === "done"; }) };
    }
    return { ok: true };
  }

  // ---------- 이벤트 연결 ----------

  function bind() {
    $("#logout").addEventListener("click", function () {
      logout("로그아웃했어요.");
    });

    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (node) {
      node.addEventListener("click", function () {
        setTab(node.getAttribute("data-tab"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("#office-target .pill"), function (node) {
      node.addEventListener("click", function () {
        setSource("office", node.getAttribute("data-source"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("#room-target .pill"), function (node) {
      node.addEventListener("click", function () {
        setSource("room", node.getAttribute("data-source"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("#mode-toggle .seg-btn"), function (node) {
      node.addEventListener("click", function () {
        setMode(node.getAttribute("data-mode"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll("#turn-pills .pill"), function (node) {
      node.addEventListener("click", function () {
        setTurns(num(node.getAttribute("data-turns"), 4));
      });
    });

    $("#office-form").addEventListener("submit", sendOffice);
    $("#room-form").addEventListener("submit", sendRoom);

    $("#room-clear").addEventListener("click", function () {
      state.clearBeforeMs = Date.now();
      store(KEYS.clearedAt, state.clearBeforeMs);
      renderRoom();
    });

    $("#room-undo").addEventListener("click", function () {
      state.clearBeforeMs = 0;
      store(KEYS.clearedAt, null);
      renderRoom();
    });

    ["#office-input", "#room-input"].forEach(function (sel) {
      $(sel).addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          var form = event.target.closest("form");
          if (form) form.dispatchEvent(new Event("submit", { cancelable: true }));
        }
      });
    });
  }

  function restore() {
    state.token = store(KEYS.session) || "";
    state.email = store(KEYS.email) || "";
    state.turns = num(store(KEYS.turns), 4);
    if ([4, 6, 8].indexOf(state.turns) === -1) state.turns = 4;
    state.clearBeforeMs = num(store(KEYS.clearedAt), 0) || 0;
  }

  function boot() {
    restore();
    bind();
    applyComposerText();
    setSource("office", "agent-room");
    setSource("room", "agent-room");

    if (CFG.DEV_MODE) {
      initGate();
      return;
    }
    if (state.token) {
      // 저장된 세션 토큰이 아직 살아 있는지 가볍게 확인합니다.
      api("/api/muse-chat/signal")
        .then(function () {
          enterApp();
        })
        .catch(function () {
          initGate();
        });
    } else {
      initGate();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
