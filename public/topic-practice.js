/* Topic practice uses its own history and device-local unfinished session. */
globalThis.CSE_PRACTICE = (() => {
  const key = "cse-topic-practice-v1";
  const state = { area: "numerical", selected: [], count: 10, session: null, result: null, history: [], error: "", loading: false, saving: false };
  const english = {
    Vocabulary: "Synonyms", Antonym: "Antonyms", Grammar: "Grammar / Correct usage",
    "Word usage": "Grammar / Correct usage", "Sentence completion": "Grammar / Correct usage",
    "Error identification": "Identifying errors", Idiom: "Idiomatic expressions"
  };
  const filipino = {
    Kasingkahulugan: "Kasingkahulugan", Kasalungat: "Kasalungat", Gramatika: "Gramatika / Wastong gamit",
    "Pagbuo ng pangungusap": "Gramatika / Wastong gamit", "Pagtukoy ng mali": "Pagtukoy ng mali",
    Sawikain: "Sawikain", "Pag-unawa sa binasa": "Pag-unawa sa binasa", "Pagsusunod-sunod": "Pagsusunod-sunod ng mga pangungusap"
  };
  const numerical = { Percent: "Percentages", Discount: "Discounts", Ratio: "Ratios", Proportion: "Proportions",
    "Work problem": "Work problems", "Age problem": "Age problems", Average: "Averages", Mixture: "Mixtures",
    "Algebra word problem": "Algebra word problems", "Number properties": "Number properties", "Powers of 10": "Powers of ten" };
  const general = { Constitution: "Basic constitutional principles", "RA 6713": "Code of conduct and ethical standards",
    "Human rights": "Peace and human rights issues and concepts", Environment: "Environmental management and protection",
    "Current events": "Current events and other general information" };
  function topic(q) {
    const sub = q.subarea || CSE_BOOK_SUBAREAS[q.id];
    if (q.area === "verbal_en") return sub === "Correct usage" ? "Grammar / Correct usage" : sub || english[q.topic] || q.topic;
    if (q.area === "verbal_fil") return filipino[q.topic] || q.topic;
    if (q.area === "numerical") return numerical[q.topic] || q.topic;
    if (q.area === "geninfo") return general[q.topic] || sub || q.topic;
    if (q.topic === "Word analogy") {
      // A double-word analogy selects a pair of words, rather than the missing word.
      if (/Double-word Analogy/i.test(q.cite || "") || q.choices.every(c => /:/.test(c))) return "Double-word analogy";
      return "Single-word analogy";
    }
    if (q.topic === "Assumption" || q.topic === "Conclusion") return "Assumption and conclusion";
    return q.topic;
  }
  function groups(bank = app.bank, area = state.area) {
    const result = {};
    for (const q of bank) if (q.area === area) {
      const label = topic(q);
      (result[label] ||= []).push(q);
    }
    return result;
  }
  function select(bank, area, selected, count) {
    const grouped = groups(bank, area);
    const pools = selected.map(label => shuffle(grouped[label] || []));
    const total = pools.reduce((n, pool) => n + pool.length, 0);
    if (!selected.length || !Number.isInteger(count) || count < 1 || count > total) throw new Error("Choose topics and a question count within the available bank.");
    const items = [];
    // Alternate topics, redistributing when a small topic runs out.
    while (items.length < count) {
      for (const pool of shuffle(pools)) {
        if (pool.length && items.length < count) {
          const q = pool.pop();
          items.push({ ...toExamItem(q), practiceTopic: topic(q), pick: null });
        }
      }
    }
    return items;
  }
  function snapshot(session) {
    const correct = session.items.filter(q => q.pick === q.answer).length;
    return { id: session.id, area: session.area, topics: session.topics, items: session.items,
      correct, total: session.items.length, percent: correct / session.items.length * 100, finishedAt: Date.now() };
  }
  function remember() {
    try { localStorage.setItem(key, JSON.stringify({session:state.session, result:state.result})); }
    catch { state.error = "This browser could not save your practice progress. Keep this page open until you finish."; }
  }
  async function history() {
    try { state.history = (await api("GET", "/api/practice")).attempts; }
    catch { state.error = "Practice history could not load. You can retry without affecting mock exams."; }
  }
  async function open() {
    app.view = "practice";
    state.error = "";
    if (!state.session && !state.result) {
      try {
        const saved = JSON.parse(localStorage.getItem(key) || "null");
        if (saved?.session?.items?.length) state.session = saved.session;
        if (saved?.result?.items?.length) state.result = saved.result;
      } catch { state.error = "Saved practice progress could not be read."; }
    }
    state.loading = true; render();
    await history();
    state.loading = false;
    if (app.view === "practice") render();
  }
  async function save() {
    if (!state.result || state.saving) return;
    state.saving = true; state.error = ""; render();
    try {
      await api("POST", "/api/practice", state.result);
      state.result.saved = true;
      remember();
      await history();
    } catch { state.error = "Practice result is saved on this device but could not sync. Use Retry save."; }
    state.saving = false;
    if (app.view === "practice") render();
  }
  function button(action, label, arg = "", disabled = false) {
    return '<button type="button" class="btn" data-action="practice-' + action + '" data-arg="' + esc(arg) + '"' + (disabled ? ' disabled' : '') + '>' + esc(label) + '</button>';
  }
  function question(q, index, interactive) {
    let html = '<section class="card"><p class="eyebrow">Question ' + (index + 1) + ' · ' + esc(q.practiceTopic) + '</p>';
    if (q.passage) html += passageHtml(q.passage);
    html += '<p class="question">' + mathText(q.q) + '</p><div class="choices">';
    q.choices.forEach((choice, i) => {
      const marked = q.pick !== null;
      const cls = (isFigure(choice) ? " has-figure" : "") + (marked && i === q.answer ? " is-correct" : marked && i === q.pick ? " is-wrong" : "");
      html += '<button type="button" class="choice' + cls + '" data-action="practice-pick" data-arg="' + i + '"' + (!interactive || marked ? ' disabled' : '') + '><span class="oval">' + LETTERS[i] + '</span><span class="choice-text">' + choiceHtml(choice) + '</span></button>';
    });
    html += '</div>';
    if (q.pick !== null || !interactive) {
      html += '<div role="status" class="feedback ' + (q.pick === q.answer ? 'good' : 'bad') + '"><p class="feedback-head">' +
        (q.pick === null ? 'Unanswered' : q.pick === q.answer ? 'Correct' : 'Incorrect') +
        ' · Answer ' + LETTERS[q.answer] + '</p><div class="why">' + mathText(q.why || "No explanation is available for this question.") + '</div></div>';
    }
    if (q.cite) html += '<p class="cite">' + esc(q.cite) + '</p>';
    return html + sourceBadge(q) + '</section>';
  }
  function renderPage() {
    let html = '<div class="card-head"><div><h1>Practice by topic</h1><p class="muted">Untimed learning · accuracy scores · separate practice history</p></div>' +
      '<button type="button" class="btn" data-action="home">Dashboard</button></div>';
    if (state.error) html += '<p role="alert" class="banner bad">' + esc(state.error) + '</p>';
    if (state.session) {
      const s = state.session, q = s.items[s.current];
      html += '<p>' + s.items.filter(q => q.pick !== null).length + '/' + s.items.length + ' answered · ' + esc(s.topics.join(" + ")) + '</p>';
      html += question(q, s.current, true);
      return html + '<div class="btn-row">' + button("prev", "Previous", "", s.current === 0) + button("next", "Next", "", s.current === s.items.length - 1) +
        button("finish", "Finish practice") + button("pause", "Save and return") + '</div>';
    }
    if (state.result) {
      const r = state.result;
      html += '<section class="card"><h2>' + r.correct + '/' + r.total + ' correct · ' + fmtPct(r.percent) + ' accuracy</h2><p>' + esc(r.topics.join(" + ")) + '</p><p>This practice does not affect your mock average or pass/fail calendar.</p>';
      const byTopic = {};
      for (const q of r.items) { const a = byTopic[q.practiceTopic] ||= {c:0,t:0}; a.t++; if(q.pick === q.answer)a.c++; }
      for (const [label,a] of Object.entries(byTopic)) html += '<p>' + esc(label) + ' · ' + a.c + '/' + a.t + ' · ' + fmtPct(a.c/a.t*100) + '</p>';
      html += '<p>' + (r.saved ? 'Saved to practice history.' : state.saving ? 'Saving…' : 'Saved on this device; awaiting sync.') + '</p>';
      if (!r.saved) html += button("retry", "Retry save", "", state.saving);
      html += button("setup", "Choose topics", "", !r.saved || state.saving) + '</section>';
      return html + r.items.map((q,i) => question(q,i,false)).join("");
    }
    const grouped = groups(), max = state.selected.reduce((n,t) => n + (grouped[t]?.length || 0),0);
    html += '<section class="card"><label for="practice-area">Subject</label><select id="practice-area" class="btn">';
    for (const area of AREAS) html += '<option value="' + area.key + '"' + (area.key === state.area ? ' selected' : '') + '>' + esc(area.label) + '</option>';
    html += '</select><fieldset style="margin:20px 0"><legend>Select one or more topics</legend>';
    if (app.bankStatus !== "ready") html += '<p>' + (app.bankStatus === "error" ? 'Questions could not load. Reload the page to try again.' : 'Loading questions…') + '</p>';
    for (const label of Object.keys(grouped).sort()) html += '<label style="display:block;padding:8px 0"><input type="checkbox" data-practice-topic="' + esc(label) + '"' +
      (state.selected.includes(label) ? ' checked' : '') + '> ' + esc(label) + ' <span class="muted">(' + grouped[label].length + ')</span></label>';
    html += '</fieldset><p>' + max + ' questions available across selected topics.</p><label for="practice-count">Number of questions</label> ' +
      '<input id="practice-count" type="number" min="1" max="' + max + '" value="' + state.count + '" style="width:90px;padding:8px">';
    html += '<p class="muted">Questions are spread across the selected topics. Answers lock after your first choice, followed by the explanation.</p>' +
      button("start", "Start practice", "", !max || app.bankStatus !== "ready") + '</section>';
    html += '<section class="card"><h2>Practice history</h2>' + button("reload", "Refresh history");
    if (state.loading) html += '<p>Loading…</p>';
    else if (!state.history.length) html += '<p>No practice sessions saved yet.</p>';
    for (const r of state.history) html += '<div style="padding:12px 0;border-bottom:1px solid var(--rule)"><p>' + esc(fmtDate(r.finishedAt)) +
      ' · ' + esc(areaLabel(r.area)) + '</p><p>' + esc(r.topics.join(" + ")) + ' · ' + r.correct + '/' + r.total +
      ' · ' + fmtPct(r.percent) + '</p>' + button("review","Review answers",r.id) + '</div>';
    return html + '</section>';
  }
  function change(target) {
    if (target.id === "practice-area") {state.area=target.value;state.selected=[];state.error="";render();}
    if (target.hasAttribute("data-practice-topic")) {
      const label=target.getAttribute("data-practice-topic");
      state.selected=target.checked ? [...state.selected,label] : state.selected.filter(t=>t!==label);
      render();
    }
    if (target.id === "practice-count") state.count=Number(target.value);
  }
  async function action(action, arg) {
    state.error="";
    if (action==="practice-start") {
      state.count=Number(el("practice-count").value);
      try {
        const items=select(app.bank,state.area,state.selected,state.count);
        state.session={id:"p"+Date.now(),area:state.area,topics:[...state.selected],items,current:0};
        remember();
      } catch(e) {state.error=e.message;}
    } else if(action==="practice-pick" && state.session) {
      const q=state.session.items[state.session.current], pick=Number(arg);
      if(q.pick===null && Number.isInteger(pick) && pick>=0 && pick<q.choices.length){q.pick=pick;remember();}
    } else if(action==="practice-prev" && state.session) {state.session.current=Math.max(0,state.session.current-1);remember();}
    else if(action==="practice-next" && state.session) {state.session.current=Math.min(state.session.items.length-1,state.session.current+1);remember();}
    else if(action==="practice-finish" && state.session) {
      if(state.session.items.some(q=>q.pick===null) && !window.confirm("Finish with unanswered questions? They will count as incorrect."))return;
      state.result=snapshot(state.session);state.session=null;remember();await save();return;
    } else if(action==="practice-pause") {remember();app.view="dashboard";}
    else if(action==="practice-setup") {if(state.result?.saved){state.result=null;remember();}}
    else if(action==="practice-retry") {await save();return;}
    else if(action==="practice-reload") {await open();return;}
    else if(action==="practice-review") {
      try {state.result=await api("GET","/api/practice/"+encodeURIComponent(arg));state.result.saved=true;}
      catch {state.error="Could not load this practice session. Try again.";}
    }
    render();
  }
  return {open,render:renderPage,action,change,topic,groups,select,snapshot};
})();
