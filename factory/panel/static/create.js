// Photo → topics → four editable texts. All writes use the existing same-origin boundary.
(function () {
  "use strict";
  const root = document.querySelector("[data-create]");
  if (!root) { return; }
  const C = JSON.parse(root.dataset.create), T = C.strings;
  const $ = (selector, inRoot = root) => inRoot.querySelector(selector);
  const all = (selector, inRoot = root) => Array.from(inRoot.querySelectorAll(selector));
  let busy = false, recording = false, disposed = false, activeVoice = null;
  let navigate = url => window.location.assign(url);
  let reload = () => window.location.reload();
  const report = (el, message) => { el.textContent = message; };
  function error(message, retry, op) {
    let el = $(".create-error") || $(".create-status");
    if (!el) { return; }
    el.hidden = false;
    el.replaceChildren();
    const p = document.createElement("p");
    p.textContent = message;
    el.appendChild(p);
    el.classList.add("k-bad");
    el.setAttribute("role", "alert");
    if (retry) {
      const button = document.createElement("button");
      button.className = "btn"; button.type = "button";
      button.textContent = T.repeat + (op && C.bounds[op] ? " · " + C.bounds[op] : "");
      button.addEventListener("click", retry); el.appendChild(button);
    }
  }
  async function post(path, data, type = "application/json") {
    let resp;
    try {
      resp = await fetch(path, {method: "POST", credentials: "same-origin",
        headers: {"Content-Type": type, "X-CSRF-Token": C.csrf},
        body: type === "application/json" ? JSON.stringify(data) : data});
    } catch (_) { throw new Error(T.network); }
    let result;
    try { result = await resp.json(); } catch (_) { throw new Error(T.network); }
    if (result.month) {
      const m = document.getElementById("ai-month");
      m.textContent = result.month;
    }
    if (!resp.ok) {
      const failure = new Error(result.error || String(resp.status));
      if (result.bound) { failure.bound = result.bound; }
      throw failure;
    }
    return result;
  }
  function setBusy(value) {
    busy = value;
    all("button, input", root).forEach(b => {
      if (b.matches("[data-op]")) {
        b.disabled = value || (recording && (b.dataset.op !== "voice" || b !== activeVoice)) || !!C.why[b.dataset.op] || (b.dataset.op === "expand" && !$("#topic").value.trim());
      } else if (b.matches(".topic-card, [data-recent], #create-file, [data-nophoto], #attach-file, [data-case-remove]")) { b.disabled = value; }
    });
    root.setAttribute("aria-busy", String(value));
    if (C.draft) { goRow(); }   // the start page has no draft (D is not initialised there)
    const hint = $(".topic-hint");
    if (hint) { hint.hidden = !!$("#topic").value.trim(); }
    const drop = $(".create-drop") || $(".create-attach");
    if (drop) { drop.classList.toggle("busy", value); }
  }
  async function newDraft(folder, photo) {
    report($(".create-status"), T.drafting);
    const result = await post("/create/new", {folder, photo});
    navigate(result.url);
    return result;
  }
  async function drop(files) {
    if (busy) { return; }
    if (files.length !== 1) { error(T.many); return; }
    setBusy(true); report($(".create-status"), T.uploading);
    try {
      const p = await window.MFAuthor.uploadFile("my-photos", C.csrf, files[0]);
      await newDraft("my-photos", p.id);
    } catch (err) { error(err.message); }
    finally { setBusy(false); }
  }
  window.MFCreate = {drop, navigate: fn => { navigate = fn; }, reload: fn => { reload = fn; }};
  // One file on «Перетащите»/«Выбрать» (B′) or on «Добавить фото» (§19.7); the same refusals.
  function zoneFiles(zone, input, take) {
    window.addEventListener("dragover", e => e.preventDefault());
    window.addEventListener("drop", e => e.preventDefault());
    zone.addEventListener("dragover", e => { e.preventDefault(); if (!busy) { zone.classList.add("dragover"); } });
    zone.addEventListener("dragleave", () => zone.classList.remove("dragover"));
    zone.addEventListener("drop", e => {
      e.preventDefault(); zone.classList.remove("dragover"); take(Array.from(e.dataTransfer.files));
    });
    input.addEventListener("change", () => { if (input.files.length) { take(Array.from(input.files)); } input.value = ""; });
  }
  if (!C.draft) {
    const zone = $(".create-drop"), file = $("#create-file"), hint = $(".drop-hint");
    const originalHint = hint.innerHTML;
    window.addEventListener("dragover", e => e.preventDefault());
    window.addEventListener("drop", e => e.preventDefault());
    zone.addEventListener("dragover", e => {
      e.preventDefault(); if (busy) { return; }
      zone.classList.add("dragover"); hint.textContent = T.drop;
    });
    zone.addEventListener("dragleave", () => { zone.classList.remove("dragover"); hint.innerHTML = originalHint; });
    zone.addEventListener("drop", e => {
      e.preventDefault(); zone.classList.remove("dragover"); hint.innerHTML = originalHint;
      drop(Array.from(e.dataTransfer.files));
    });
    file.addEventListener("change", () => { if (file.files.length) { drop(Array.from(file.files)); } file.value = ""; });
    all("[data-recent]").forEach(b => b.addEventListener("click", async () => {
      if (busy) { return; }
      setBusy(true);
      try { await newDraft(b.dataset.folder, b.dataset.recent); } catch (err) { error(err.message); }
      finally { setBusy(false); }
    }));
    // «Пост без фото» (§19.7): a draft without a photo; its topics come from the themes and cases
    const bare = $("[data-nophoto]");
    if (bare) {
      bare.addEventListener("click", async () => {
        if (busy) { return; }
        setBusy(true); report($(".create-status"), T.drafting);
        try { const result = await post("/create/new", {}); navigate(result.url); }
        catch (err) { error(err.message); }
        finally { setBusy(false); }
      });
    }
    return;
  }
  let activeError = C.draft.error && C.draft.error.op;
  const D = C.draft, base = "/create/" + D.id;
  const topic = $("#topic");
  const pending = new Set();
  const savers = new Map();
  function resize(el) { el.style.height = "auto"; el.style.height = el.scrollHeight + 2 + "px"; }
  // `extra` is fixed when the save is queued (a card tap's case), never read from shared state when
  // the queue reaches it: an older refused save cannot take a newer tap's case with it.
  function saver(el, path, payload, status, after) {
    let timer, serial = Promise.resolve();
    async function flush(extra) {
      clearTimeout(timer); timer = null;
      if (el.value === el.dataset.saved && extra === undefined) { return serial; }
      const value = el.value;
      report(status, T.saving);
      serial = serial.catch(() => {}).then(async () => {
        const result = await post(base + path, payload(value, extra));
        el.dataset.saved = value;
        if (el.value === value) { status.classList.remove("k-bad"); report(status, T.saved); if (after) { after(result); } }
        return result;
      }).catch(err => { report(status, err.message); status.classList.add("k-bad"); throw err; });
      const tracked = serial;
      pending.add(tracked);
      tracked.finally(() => pending.delete(tracked)).catch(() => {});
      return serial;
    }
    // another write to the same draft joins this saver's serial line, so it lands after every
    // save already started and before any later one, whatever order the replies come in
    flush.queue = task => {
      serial = serial.catch(() => {}).then(task);
      const tracked = serial;
      pending.add(tracked);
      tracked.finally(() => pending.delete(tracked)).catch(() => {});
      return serial;
    };
    el.dataset.saved = el.value;
    el.addEventListener("input", () => {
      resize(el); clearTimeout(timer); status.classList.remove("k-bad");
      timer = setTimeout(() => flush().catch(() => {}), 800);
    });
    savers.set(el, flush);
    resize(el);
    return flush;
  }
  // A card tap sends its case with the topic ("" included); typing sends the topic alone (§19.4).
  const caseLine = $(".case-line");
  function showCase() {
    const cid = D.case || "";
    caseLine.hidden = !cid;
    caseLine.classList.toggle("k-bad", !!cid && C.caseGone);
    $(".case-words", caseLine).textContent = !cid ? "" : C.caseGone ? T.case_gone :
      T.case_line.replace("{title}", C.cases[cid]);
    syncCaseRows();
  }
  function caseFixed() {
    // D39: once the dangling case is gone from the draft, the three text calls are allowed again
    if (!C.caseGone) { return; }
    C.caseGone = false;
    ["topics", "expand", "regenerate"].forEach(op => {
      if (C.why[op] === T.case_gone) { delete C.why[op]; }
      all('[data-op="' + op + '"]').forEach(b => { if (b.title === T.case_gone) { b.removeAttribute("title"); } });
    });
  }
  C.caseGone = !!C.case_gone; D.case = D.case || "";
  const saveTopic = saver(topic, "/topic", (value, tapped) => tapped === undefined ? {topic: value} : {topic: value, case: tapped},
    $(".topic-save"), result => {
      if (result.case !== D.case) { D.case = result.case; caseFixed(); showCase(); setBusy(busy); }
    });
  topic.addEventListener("input", () => {
    const count = $(".topic-count"); count.hidden = topic.value.length < 1800;
    count.textContent = topic.value.length + "/2000"; markChosen(); setBusy(busy);
  });
  function markChosen() {
    all(".topic-card").forEach(b => {
      const chosen = b.dataset.topic === topic.value;
      b.setAttribute("aria-pressed", String(chosen)); $(".chosen", b).textContent = chosen ? T.chosen : "";
    });
    syncCaseRows();
  }
  // A card's case row says each fact once (§19.7): none when the card's case is the draft's own (the
  // case line says it); «без кейса» on the chosen card once the case was taken off the draft;
  // «кейс удалён» for a case no longer stored. views._case_row draws the same rules on load.
  // a tapped card is not «без кейса» while its own save, which carries its case, is still on the way
  let taps = 0;
  function syncCaseRows() {
    all(".topic-card").forEach(b => {
      const cid = b.dataset.case || "", old = $(".topic-case", b);
      const words = !cid || cid === (D.case || "") ? "" :
        b.getAttribute("aria-pressed") === "true" && !D.case && !taps ? T.case_card_off :
        C.cases[cid] ? T.case_card.replace("{title}", C.cases[cid]) : T.case_card_gone;
      if (!words) { if (old) { old.remove(); } return; }
      const row = old || document.createElement("span");
      row.className = "topic-case small muted"; row.textContent = words; row.title = words;
      if (!old) { b.appendChild(row); }
    });
  }
  // After a tap the box and «Развернуть» are the next thing to read: bring them into view
  // (no scroll when they already are; the sticky bar and the margins keep them clear of the edges).
  function revealExpand() { $(".expand-row").scrollIntoView({block: "nearest"}); }
  // The result of «Развернуть» is the next thing to read: once the texts are drawn, «Тексты» and the
  // first card's editor come onto the screen (the click scrolled before the page had them). No scroll
  // where they already are (two columns from 1 000 px).
  function revealTexts() {
    const head = $(".texts-heading"), first = $(".text-cards .text-editor");
    const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const h = head.getBoundingClientRect(), e = first && first.getBoundingClientRect();
    if (h.top >= top && (!e || e.bottom <= innerHeight)) { return; }
    document.getElementById("texts").scrollIntoView({block: "start"});
  }
  function bindTopic(b) {
    b.addEventListener("click", async () => {
      taps += 1;
      topic.value = b.dataset.topic; resize(topic); markChosen(); setBusy(busy); revealExpand();
      // the saver keeps the text and the reason; the case rides with this tap's save only
      try { await saveTopic(b.dataset.case || ""); } catch (_) { /* shown by the saver */ }
      finally { taps -= 1; syncCaseRows(); }
    });
  }
  $("[data-case-remove]", caseLine).addEventListener("click", async () => {
    if (busy) { return; }
    const status = $(".topic-save");
    // «убрать» waits behind every topic save already started: the accepted removal is the last word
    await saveTopic.queue(async () => {
      try {
        const result = await post(base + "/topic", {case: ""});
        D.case = result.case; caseFixed(); showCase(); setBusy(busy);
      } catch (err) { report(status, err.message); status.classList.add("k-bad"); }
    });
  });
  function renderTopics(topics) {
    D.topics = topics;
    const container = $(".topic-cards"); container.replaceChildren();
    topics.forEach(item => {
      const b = document.createElement("button"); b.type = "button"; b.className = "topic-card";
      b.dataset.topic = item.title + " — " + item.angle;
      b.dataset.case = item.case || "";
      [["strong", item.title], ["span", item.angle], ["span", ""]].forEach(([tag, text], i) => {
        const span = document.createElement(tag); span.textContent = text;
        if (i === 2) { span.className = "chosen"; } b.appendChild(span);
      });
      container.appendChild(b); bindTopic(b);
    });
    syncCaseRows();
    $("[data-op=topics]").textContent = (topics.length ? T.more_topics : T.topics) + " · " + C.bounds.topics;
    markChosen();
  }
  all(".topic-card").forEach(bindTopic);
  function check(card, result) {
    const box = $(".text-check", card); box.replaceChildren();
    function line(parent, message, cls) {
      const p = document.createElement("p"); p.className = cls || ""; p.textContent = message; parent.appendChild(p);
    }
    if (result.line) { line(box, result.line, "mono small"); }
    if (result.problems.length) {
      const errors = document.createElement("div"); errors.className = "k-bad text-errors"; errors.setAttribute("role", "alert");
      result.problems.forEach(e => line(errors, e)); box.appendChild(errors);
    }
  }
  function expandLabel() {
    $("[data-op=expand]").textContent = (Object.values(D.variants).some(v => v.source === "edited") ?
      T.expand_again : T.expand) + " · " + C.bounds.expand;
    goRow();
  }
  // «Проверить и отправить →» once every target network has a text; hidden while Gemini writes (§17.5 item 4).
  // While busy it keeps its place (visibility only), so showing it again never moves the page under a
  // scroll anchor after «Тексты» was revealed.
  function goRow() {
    const row = $(".send-go-row");
    if (row) {
      row.hidden = !(C.send_networks || []).every(n => D.variants[n]);
      // the one green button is the next step: «Проверить и отправить» once texts exist, else «Развернуть»
      $("[data-op=expand]").classList.toggle("green", row.hidden);
      row.classList.toggle("send-go-wait", busy);
    }
  }
  function bindText(card) {
    const n = card.dataset.network, el = $(".text-editor", card);
    saver(el, "/text", value => ({network: n, text: value}), $(".save-status", card), result => {
      D.variants[n] = {text: el.value, lang: n === "x" || n === "linkedin" ? "en" : "uk", source: "edited"};
      check(card, result); expandLabel();
    });
    $("[data-op=regenerate]", card).addEventListener("click", () => ai("regenerate", {network: n, wish: $(".wish", card).value}));
  }
  function renderTexts(variants, only) {
    if (only) { D.variants[only] = variants[only]; } else { D.variants = variants; }
    const container = $(".text-cards");
    all(".text-editor", container).forEach(el => {
      if (!only || el.closest(".create-text").dataset.network === only) { savers.delete(el); }
    });
    if (!only) { container.replaceChildren(); }
    Object.keys(C.networks).forEach(n => {
      if (!variants[n] || (only && n !== only)) { return; }
      const card = document.createElement("article"); card.className = "create-text"; card.dataset.network = n;
      const h = document.createElement("h3"); h.textContent = C.networks[n];
      const el = document.createElement("textarea"); el.className = "text-editor"; el.value = variants[n].text;
      el.setAttribute("aria-label", C.networks[n]);
      const box = document.createElement("div"); box.className = "text-check";
      const saved = document.createElement("p"); saved.className = "save-status small"; saved.setAttribute("role", "status");
      const row = document.createElement("div"); row.className = "regenerate-row";
      const wish = document.createElement("input"); wish.className = "wish"; wish.maxLength = 200;
      wish.placeholder = T.wish; wish.setAttribute("aria-label", T.wish + " " + C.networks[n]);
      const b = document.createElement("button"); b.type = "button"; b.className = "btn"; b.dataset.op = "regenerate";
      b.textContent = T.regenerate + " · " + C.bounds.regenerate;
      b.title = C.why.regenerate || ""; b.disabled = !!C.why.regenerate;
      row.append(wish, b);
      const voiceRow = document.createElement("div"); voiceRow.className = "text-voice";
      const vb = document.createElement("button"); vb.type = "button"; vb.className = "btn"; vb.dataset.op = "voice";
      vb.setAttribute("aria-pressed", "false"); vb.textContent = T.voice + " · " + C.bounds.voice;
      vb.title = C.why.voice || ""; vb.disabled = !!C.why.voice;
      const vs = document.createElement("p"); vs.className = "voice-status small"; vs.setAttribute("role", "status");
      voiceRow.append(vb, vs);
      card.append(h, el, box, saved, voiceRow, row);
      const old = only && container.querySelector('[data-network="' + n + '"]');
      if (old) { old.replaceWith(card); } else { container.appendChild(card); }
      check(card, variants[n]); bindText(card);
    });
    expandLabel();
  }
  all(".create-text").forEach(bindText);
  // The bound the page shows rides with the call; a call that would cost more is refused (D46).
  const shownBound = op => (C.bounds[op] || "").replace(/[^0-9.]/g, "");
  function refreshBounds() {
    const t = $("[data-op=topics]");
    t.textContent = (D.topics.length ? T.more_topics : T.topics) + " · " + C.bounds.topics;
    expandLabel();
    all('[data-op="regenerate"]').forEach(b => { b.textContent = T.regenerate + " · " + C.bounds.regenerate; });
  }
  async function ai(op, data = {}, audio, mime) {
    if (busy) { return; }
    if (C.why[op]) { error(C.why[op]); return; }
    setBusy(true);
    // The loading line stands where the result will: «Тексты» for texts, «Тема» for topics and voice.
    // A dictation into a card says «расшифровка…» on that card's own status line.
    const target = op === "voice" ? data.network || "" : "";
    const card = target ? $('.create-text[data-network="' + target + '"]') : null;
    let done = "";
    const line = card ? $(".save-status", card) : op === "regenerate" || op === "expand" ? $(".text-ai-status") : $(".ai-status");
    const placeholder = op === "expand" ? $(".text-cards .empty") : null;
    if (placeholder) { placeholder.hidden = true; }
    if (op === "expand") { document.getElementById("texts").scrollIntoView({block: "start"}); }
    const message = op === "topics" ? T.topics_loading : op === "voice" ? T.transcribing : T.expand_loading;
    report(line, message);
    const writing = op === "expand" ? all(".text-editor") : op === "regenerate" ?
      all('[data-network="' + data.network + '"] .text-editor') : card ? [$(".text-editor", card)] : [];
    writing.forEach(el => { el.readOnly = true; });
    try {
      if (op === "voice") { await (card ? savers.get($(".text-editor", card))() : saveTopic()); }
      if (op === "expand" || op === "regenerate") {
        await saveTopic();
        await Promise.all(Array.from(savers.entries()).filter(([el]) => el !== topic).map(([, flush]) => flush()));
      }
      const body = audio || (op === "voice" ? data : Object.assign({}, data, {bound: shownBound(op)}));
      const result = await post(base + "/" + op + (target ? "?network=" + encodeURIComponent(target) : ""), body, mime || "application/json");
      if (activeError === op) { $(".create-error").hidden = true; activeError = ""; }
      if (op === "topics") { $("[data-op=topics]").hidden = false; }
      if (op === "topics") { renderTopics(result.topics); }
      if (result.variants) { renderTexts(result.variants, op === "regenerate" ? data.network : ""); }
      if (op === "expand") { revealTexts(); }
      if (card) {
        // appended on the server to the saved text (read-only meanwhile); the server's line is the count
        const el = $(".text-editor", card);
        el.value = result.text; el.dataset.saved = result.text; resize(el);
        D.variants[target] = {text: result.text, lang: result.lang, source: "edited"};
        check(card, result); expandLabel();
        voiceJob = null; done = T.saved; $(".voice-status", card).replaceChildren();
      } else if (op === "voice") {
        if (topic.value !== topic.dataset.saved) {
          topic.value = (topic.value + " " + result.transcript).trim();
          await saveTopic();
        } else { topic.value = result.topic; topic.dataset.saved = result.topic; }
        resize(topic); markChosen();
        voiceJob = null; report($(".voice-status"), T.saved);
      }
      return result;
    } catch (err) {
      if (!card) { activeError = op; }
      if (err.bound) { C.bounds[op] = err.bound; refreshBounds(); }
      // The automatic topics request is spent once on the server; a retry is a real request.
      // A card's failed dictation says why on its own card, once, next to its retry.
      if (!card) error(err.message, op === "voice" ? null : () => ai(op, op === "topics" ? {} : data, audio, mime), op);
      // the banner's «Повторить» is the one button for a failed topics request
      if (op === "topics") { $("[data-op=topics]").hidden = true; }
      // «Развернуть» scrolled to «Тексты» when it started: the reason is read where it is shown
      if (op === "expand") { $(".create-error").scrollIntoView({block: "nearest"}); }
      if (op === "voice") { showVoiceRetry(card ? $(".voice-status", card) : $(".voice-status"), card ? err.message : ""); }
    } finally {
      writing.forEach(el => { el.readOnly = false; }); report(line, done); setBusy(false);
      if (placeholder) { placeholder.hidden = false; }
    }
  }
  $("[data-op=topics]").addEventListener("click", () => ai("topics"));
  $("[data-op=expand]").addEventListener("click", () => ai("expand"));
  all("[data-retry]").forEach(b => b.addEventListener("click", () => ai(b.dataset.retry, {network: b.dataset.network})));
  let recorder, stream, chunks = [], voiceJob, started, ticker, stopping = false;
  function mediaType() {
    if (!window.MediaRecorder) { return ""; }
    return ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"].find(t => MediaRecorder.isTypeSupported(t)) || "";
  }
  // each «Голос» button has its own status line: the topic's in the heading, a card's under its button
  const voiceLine = b => $(".voice-status", b.closest(".text-voice") || b.closest(".topic-heading"));
  const voiceTarget = b => { const card = b.closest(".create-text"); return card ? card.dataset.network : ""; };
  function showVoiceRetry(line, message) {
    line.replaceChildren();
    if (message) {
      const p = document.createElement("p"); p.className = "k-bad"; p.setAttribute("role", "alert");
      p.textContent = message; line.appendChild(p);
    }
    const b = document.createElement("button"); b.type = "button"; b.className = "btn"; b.textContent = T.voice_retry;
    b.addEventListener("click", () => {
      if (recording || !voiceJob) { return; }
      ai("voice", {network: voiceJob.network}, voiceJob.blob, voiceJob.mime);
    });
    line.appendChild(b);
  }
  function stopTracks() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } }
  function stopVoice(send = true) {
    clearInterval(ticker);
    if (recorder && recorder.state !== "inactive") { stopping = !send; recorder.stop(); }
    recording = false;
    stopTracks();
    if (activeVoice) {
      activeVoice.textContent = T.voice + " · " + C.bounds.voice; activeVoice.setAttribute("aria-pressed", "false");
    }
    if (!send) { activeVoice = null; setBusy(busy); }
  }
  function tick() {
    const elapsed = Math.floor((Date.now() - started) / 1000);
    const time = Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0");
    activeVoice.textContent = T.stop + " · " + time;
    if (elapsed >= 120) { stopVoice(); }
  }
  async function toggleVoice(voice) {
    if (recorder && recorder.state === "recording") { if (voice === activeVoice) { stopVoice(); } return; }
    if (busy) { return; }
    const line = voiceLine(voice), network = voiceTarget(voice);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { report(line, T.voice_context); return; }
    const mime = mediaType();
    if (!mime) { report(line, T.voice_unsupported); return; }
    setBusy(true);
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio: true});
      if (disposed) { stopTracks(); return; }
      recorder = new MediaRecorder(stream, {mimeType: mime, audioBitsPerSecond: 32000}); chunks = []; stopping = false;
      recorder.ondataavailable = e => { if (e.data.size) { chunks.push(e.data); } };
      recorder.onstop = async () => {
        activeVoice = null;
        if (stopping) { return; }
        const type = mime.split(";")[0];
        voiceJob = {blob: new Blob(chunks, {type}), mime: type, network}; chunks = [];
        await ai("voice", {network}, voiceJob.blob, voiceJob.mime);
      };
      recorder.onerror = () => { stopVoice(false); report(line, T.voice_unsupported); };
      // one recording on the page: every other «Голос» line is cleared and its button locked
      all(".voice-status").forEach(el => el.replaceChildren());
      activeVoice = voice; recorder.start(); recording = true; started = Date.now(); ticker = setInterval(tick, 200); tick();
      voice.setAttribute("aria-pressed", "true");
    } catch (err) {
      stopTracks(); activeVoice = null; report(line, err.name === "NotAllowedError" ? T.voice_denied :
        err.name === "NotFoundError" ? T.voice_missing : T.voice_unsupported);
    } finally { setBusy(false); }
  }
  root.addEventListener("click", e => {
    const voice = e.target.closest("[data-op=voice]");
    if (voice && root.contains(voice)) { toggleVoice(voice); }
  });
  window.addEventListener("pagehide", () => { disposed = true; stopVoice(false); });
  window.MFCreate.ai = ai;
  window.MFCreate.flush = async () => { await Promise.all(Array.from(savers.values()).map(flush => flush())); await Promise.all(pending); };
  window.MFCreate.stopVoice = stopVoice;
  // «Добавить фото» (§19.7): upload into «Мои фото», attach once, then reload with the photo
  const attach = $(".create-attach");
  if (attach) {
    zoneFiles(attach, $("#attach-file"), async files => {
      if (busy) { return; }
      if (files.length !== 1) { error(T.many); return; }
      const status = $(".attach-status");
      setBusy(true); report(status, T.attaching);
      // the page reloads after the photo: every typed edit is saved first, and none can be typed
      // meanwhile (read-only); a refused save keeps the page and the typed text as they are
      const fields = Array.from(savers.keys());
      fields.forEach(el => { el.readOnly = true; });
      try {
        await window.MFCreate.flush();
        const p = await window.MFAuthor.uploadFile("my-photos", C.csrf, files[0]);
        await post(base + "/photo", {folder: "my-photos", photo: p.id});
        reload();
      } catch (err) { report(status, ""); error(err.message); }
      finally { setBusy(false); fields.forEach(el => { el.readOnly = false; }); }
    });
  }
  // a dangling case refuses before any spend: the automatic request waits for «убрать»
  if (D.topics_auto === "pending" && !C.caseGone) { ai("topics", {auto: true}); }
  setBusy(busy);
})();
