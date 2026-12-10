(function () {
  "use strict";

  const cfg = window.APP_CONFIG || {};
  const app = document.getElementById("app");
  const ADMIN = "rasta1387";
  const MAX_Q = 500; // most questions one quiz can have
  const APP_VERSION = "3"; // shown next to the site name; goes up with every update

  const brand = document.querySelector(".brand");
  if (brand) brand.insertAdjacentHTML("beforeend", ' <small style="font-size:.6em;opacity:.55;font-weight:600">v' + APP_VERSION + "</small>");

  if (!cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes("YOUR-")) {
    app.innerHTML = '<section class="card pad narrow"><h2>One more step</h2><p>Open <code>config.js</code> and paste your Supabase project URL and anon key.</p></section>';
    return;
  }

  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  let user = localStorage.getItem("mq_user");
  // admin password is now remembered on this device (stays signed in after closing the app)
  let adminPw = localStorage.getItem("mq_apw") || sessionStorage.getItem("mq_apw") || "";
  if (adminPw) localStorage.setItem("mq_apw", adminPw);
  if (user === ADMIN && !adminPw) user = null;
  const isAdmin = () => user === ADMIN && !!adminPw;

  const $ = (s, el) => (el || document).querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const loading = (t) => { app.innerHTML = '<div class="loading">' + esc(t || "Loading...") + "</div>"; };

  function toast(msg, bad) {
    const t = document.createElement("div");
    t.className = "toast" + (bad ? " bad" : "");
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }
  const fail = (e, fallback) => toast((e && e.message) || fallback || "Something went wrong.", true);

  async function withBusy(btn, label, fn) {
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = label;
    try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
  }

  /* ---------- local-first store (works offline) ---------- */
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
    "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));

  const Store = {
    d: { subjects: [], folders: [], mistakes: [] },
    q: [],
    busy: false,
    open() {
      const g = (n, def) => { try { return JSON.parse(localStorage.getItem("mq_" + n + "_" + user)) || def; } catch (e) { return def; } };
      this.d = g("data", { subjects: [], folders: [], mistakes: [] });
      this.q = g("q", []);
    },
    save() {
      try {
        localStorage.setItem("mq_data_" + user, JSON.stringify(this.d));
        localStorage.setItem("mq_q_" + user, JSON.stringify(this.q));
      } catch (e) { toast("Phone storage is full.", true); }
    },
    add(table, row) {
      row = Object.assign({ id: uuid(), username: user, created_at: new Date().toISOString() }, row);
      this.d[table].push(row);
      this.q.push({ op: "insert", table, row });
      this.save(); this.flush();
      return row;
    },
    update(table, id, patch) {
      const r = this.d[table].find((x) => x.id === id);
      if (r) Object.assign(r, patch);
      this.q.push({ op: "update", table, id, patch });
      this.save(); this.flush();
    },
    remove(table, id) {
      const d = this.d;
      if (table === "subjects") {
        const fids = d.folders.filter((f) => f.subject_id === id).map((f) => f.id);
        d.mistakes = d.mistakes.filter((m) => !fids.includes(m.folder_id));
        d.folders = d.folders.filter((f) => f.subject_id !== id);
      }
      if (table === "folders") d.mistakes = d.mistakes.filter((m) => m.folder_id !== id);
      d[table] = d[table].filter((x) => x.id !== id);
      this.q.push({ op: "delete", table, id });
      this.save(); this.flush();
    },
    async flush() {
      if (this.busy || !navigator.onLine) return;
      this.busy = true;
      try {
        while (this.q.length) {
          const j = this.q[0];
          let res;
          if (j.op === "insert") res = await sb.from(j.table).insert(j.row);
          else if (j.op === "update") res = await sb.from(j.table).update(j.patch).eq("id", j.id).eq("username", user);
          else res = await sb.from(j.table).delete().eq("id", j.id).eq("username", user);
          // network problem: keep the job and try again later
          if (res.error && (!navigator.onLine || /fetch|network/i.test(res.error.message))) break;
          this.q.shift(); this.save();
        }
      } catch (e) { /* try again next time */ } finally { this.busy = false; }
    },
    async sync() {
      await this.flush();
      if (this.q.length || !navigator.onLine) return false;
      try {
        const [s, f, m] = await Promise.all(["subjects", "folders", "mistakes"].map((t) =>
          sb.from(t).select("*").eq("username", user).order("created_at", { ascending: true })));
        if (s.error || f.error || m.error || this.q.length) return false;
        this.d = { subjects: s.data, folders: f.data, mistakes: m.data };
        this.save();
        return true;
      } catch (e) { return false; }
    }
  };

  /* ---------- header ---------- */
  function renderBar(active) {
    const box = $("#userbox"), nav = $("#nav");
    if (!user) { box.innerHTML = ""; nav.innerHTML = ""; return; }
    box.innerHTML = '<span class="chip">@' + esc(user) + "</span>" +
      (isAdmin() ? '<span class="badge">Admin</span>' : "") +
      '<button class="link" id="logout">Log out</button>';
    $("#logout").onclick = logout;
    nav.innerHTML = '<button id="nv-f" class="' + (active === "subjects" ? "on" : "") + '">My subjects</button>' +
      (isAdmin() ? '<button id="nv-p" class="' + (active === "prompts" ? "on" : "") + '">Prompts</button>' : "");
    $("#nv-f").onclick = showSubjects;
    if (isAdmin()) $("#nv-p").onclick = showPrompts;
  }

  function logout() {
    if (Store.q.length && !confirm("Some changes are not synced yet and need internet. Log out anyway? They stay on this device.")) return;
    localStorage.removeItem("mq_user");
    localStorage.removeItem("mq_apw");
    sessionStorage.removeItem("mq_apw");
    user = null; adminPw = "";
    showLogin();
  }

  /* ---------- login ---------- */
  function showLogin() {
    renderBar();
    app.innerHTML =
      '<section class="card pad narrow">' +
      "<h2>Sign in with a username</h2>" +
      '<p class="muted">A new username is created automatically. Your folders and mistakes are saved under it.</p>' +
      '<div class="warn"><strong>Write your username down.</strong> There is no password and it can\'t be recovered. If you forget it, you lose access to your mistakes.</div>' +
      '<form id="lf">' +
      '<label>Username<input id="u" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="24" placeholder="e.g. sara_2026" required></label>' +
      '<label id="pwrow" hidden>Admin password<input id="pw" type="password" autocomplete="current-password"></label>' +
      '<p class="err" id="er" hidden></p>' +
      '<button class="btn primary" id="go">Continue</button>' +
      "</form></section>";

    const u = $("#u");
    u.oninput = () => { $("#pwrow").hidden = u.value.trim().toLowerCase() !== ADMIN; };
    $("#lf").onsubmit = async (e) => {
      e.preventDefault();
      const er = $("#er"); er.hidden = true;
      await withBusy($("#go"), "Checking...", async () => {
        try { await login(u.value, $("#pw").value); }
        catch (err) { er.textContent = err.message || "Could not sign in."; er.hidden = false; }
      });
    };
    u.focus();
  }

  async function login(raw, pw) {
    const name = raw.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(name)) throw new Error("Use 3 to 24 characters: English letters, numbers or underscore.");
    if (!navigator.onLine) throw new Error("Signing in needs internet the first time.");
    if (name === ADMIN) {
      if (!pw) throw new Error("Enter the admin password.");
      const { data, error } = await sb.rpc("admin_check", { p_username: name, p_password: pw });
      if (error) throw new Error("Could not check the admin password. Is the SQL installed?");
      if (!data) throw new Error("Wrong admin password.");
      adminPw = pw; localStorage.setItem("mq_apw", pw);
    } else {
      const { error } = await sb.from("app_users").upsert({ username: name }, { onConflict: "username", ignoreDuplicates: true });
      if (error) throw new Error("Could not reach the database. Check config.js and the SQL setup.");
    }
    user = name; localStorage.setItem("mq_user", name);
    Store.open();
    await Store.sync();
    showSubjects();
  }

  /* ---------- subjects ---------- */
  const FIELDS = { math: "Math", physics: "Physics", biology: "Biology", chemistry: "Chemistry", more: "More" };
  const fieldOptions = (sel) => Object.keys(FIELDS).map((k) => '<option value="' + k + '"' + (k === sel ? " selected" : "") + ">" + FIELDS[k] + "</option>").join("");

  function showSubjects() {
    renderBar("subjects");
    const data = Store.d.subjects.slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
    const cnt = (id) => Store.d.folders.filter((f) => f.subject_id === id).length;

    app.innerHTML =
      "<h2>My subjects</h2>" +
      '<form id="ns" class="row"><input id="sn" maxlength="60" placeholder="New subject, e.g. Biology 11" required>' +
      '<select id="sf" aria-label="Field">' + fieldOptions("more") + "</select>" +
      '<button class="btn primary" id="sb">Add subject</button></form>' +
      (data.length
        ? '<div class="grid">' + data.map((s) => {
            const n = cnt(s.id);
            return '<div class="card folder subj" data-id="' + s.id + '"><button class="open" data-act="open"><h3>' + esc(s.name) + "</h3>" +
              '<span class="tag">' + FIELDS[s.field] + '</span><span class="muted">' + n + (n === 1 ? " folder" : " folders") + "</span></button>" +
              '<div class="tools"><button class="btn small ghost" data-act="edit">Rename</button><button class="btn small ghost" data-act="del">Delete</button></div></div>';
          }).join("") + "</div>"
        : '<div class="empty">No subjects yet. Add your first one above, then pick its field (Math, Physics, Biology, Chemistry or More).</div>');

    $("#ns").onsubmit = (e) => {
      e.preventDefault();
      const name = $("#sn").value.trim();
      if (!name) return;
      Store.add("subjects", { name, field: $("#sf").value });
      showSubjects();
    };

    app.querySelectorAll(".subj").forEach((card) => {
      const s = data.find((z) => z.id === card.dataset.id);
      card.querySelector('[data-act="open"]').onclick = () => showSubject(s.id);
      card.querySelector('[data-act="del"]').onclick = () => {
        if (!confirm('Delete the subject "' + s.name + '" with all its folders and mistakes?')) return;
        Store.remove("subjects", s.id);
        showSubjects();
      };
      card.querySelector('[data-act="edit"]').onclick = () => {
        card.innerHTML = '<form class="se"><label>Name<input maxlength="60" value="' + esc(s.name) + '" required></label>' +
          '<label>Field<select>' + fieldOptions(s.field) + '</select></label>' +
          '<div class="row"><button class="btn small primary">Save</button><button type="button" class="btn small ghost" data-c>Cancel</button></div></form>';
        card.querySelector("[data-c]").onclick = showSubjects;
        card.querySelector("form").onsubmit = (e) => {
          e.preventDefault();
          const name = card.querySelector("input").value.trim();
          if (!name) return;
          Store.update("subjects", s.id, { name, field: card.querySelector("select").value });
          showSubjects();
        };
      };
    });
  }

  /* ---------- one subject: folders + quiz setup ---------- */
  function showSubject(id) {
    renderBar("subjects");
    const subject = Store.d.subjects.find((x) => x.id === id);
    if (!subject) return showSubjects();
    const mcount = (fid) => Store.d.mistakes.filter((m) => m.folder_id === fid).length;
    const folders = Store.d.folders.filter((x) => x.subject_id === id).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const total = folders.reduce((a, x) => a + mcount(x.id), 0);
    const fids = folders.map((f) => f.id);
    const notYet = Store.d.mistakes.filter((m) => fids.includes(m.folder_id) && !m.times_asked).length;

    app.innerHTML =
      '<button class="btn small ghost" id="back">Back to subjects</button>' +
      '<h2 style="margin-top:1rem">' + esc(subject.name) + ' <span class="tag">' + FIELDS[subject.field] + "</span></h2>" +
      '<form id="addf" class="row"><input id="fn" maxlength="60" placeholder="New folder, e.g. Chapter 3 or Past tense" required>' +
      '<button class="btn primary" id="fb">Add folder</button></form>' +
      (folders.length
        ? '<div class="grid">' + folders.map((x) => {
            const n = mcount(x.id);
            return '<button class="card folder" data-id="' + x.id + '"><h3>' + esc(x.name) + '</h3><span class="muted">' + n + (n === 1 ? " mistake" : " mistakes") + "</span></button>";
          }).join("") + "</div>"
        : '<div class="empty">No folders in this subject yet. Add one above.</div>') +
      '<section class="card pad" style="margin-top:1.5rem"><h3>Quiz</h3>' +
      (total
        ? '<div class="setup"><label>Difficulty<select id="qd"><option value="easy">Easy</option><option value="medium" selected>Medium</option><option value="hard">Hard</option><option value="mixed">Mixed</option></select></label>' +
          '<label>Questions<select id="qc"><option>10</option><option>20</option><option selected>30</option><option>40</option><option>60</option><option>90</option><option value="all">One per mistake</option><option value="custom">Type a number...</option></select></label>' +
          '<label id="qcrow" hidden>Your number (1 to ' + MAX_Q + ')<input id="qn" type="number" min="1" max="' + MAX_Q + '" inputmode="numeric" placeholder="e.g. 45"></label>' +
          '<label>Questions per part<select id="qp"><option>10</option><option>15</option><option>20</option><option selected>30</option><option value="0">No parts</option></select></label>' +
          '<label>Timer (per part)<select id="qt"><option value="0">No timer</option><option value="3">3 minutes</option><option value="5">5 minutes</option><option value="10">10 minutes</option><option value="15">15 minutes</option><option value="20">20 minutes</option><option value="30">30 minutes</option><option value="45">45 minutes</option><option value="60">60 minutes</option></select></label></div>' +
          '<p class="muted" style="margin:.25rem 0 .75rem">Mistakes that never came up, or that you keep getting wrong, are picked first. ' + notYet + " of " + total + " mistakes not quizzed yet.</p>" +
          '<p style="margin-bottom:.5rem"><strong>Folders in the quiz</strong></p>' +
          folders.map((x) => {
            const n = mcount(x.id);
            return '<label class="chk"><input type="checkbox" value="' + x.id + '"' + (n ? " checked" : " disabled") + "> " + esc(x.name) + ' <span class="muted">(' + n + ")</span></label>";
          }).join("") +
          '<div style="margin-top:.8rem"><button class="btn primary" id="qs">Start quiz</button></div>'
        : '<p class="muted">Save some mistakes inside a folder first. Then you can build a quiz from any folders you pick.</p>') +
      "</section>";

    $("#back").onclick = showSubjects;
    $("#addf").onsubmit = (e) => {
      e.preventDefault();
      const name = $("#fn").value.trim();
      if (!name) return;
      Store.add("folders", { subject_id: id, name });
      showSubject(id);
    };
    app.querySelectorAll(".folder").forEach((b) => { b.onclick = () => showFolder(b.dataset.id); });
    if (total) {
      $("#qc").onchange = () => { $("#qcrow").hidden = $("#qc").value !== "custom"; };
      $("#qs").onclick = () => startQuiz(subject, $("#qs"));
    }
  }

  /* ---------- one folder: mistakes ---------- */
  function showFolder(id) {
    renderBar("subjects");
    const folder = Store.d.folders.find((x) => x.id === id);
    if (!folder) return showSubjects();
    const subjName = (Store.d.subjects.find((s) => s.id === folder.subject_id) || {}).name || "this subject";
    const items = Store.d.mistakes.filter((m) => m.folder_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at));
    const toSubject = () => showSubject(folder.subject_id);

    app.innerHTML =
      '<div class="row between"><button class="btn small ghost" id="back">Back to ' + esc(subjName) + "</button>" +
      '<div class="row"><button class="btn small ghost" id="ren">Rename folder</button><button class="btn small ghost" id="delf">Delete folder</button></div></div>' +
      '<h2 style="margin-top:1rem">' + esc(folder.name) + "</h2>" +
      '<section class="card pad"><form id="mf">' +
      '<label>What did you get wrong?<textarea id="mc" maxlength="2000" placeholder="Paste the question or problem from your lesson" required></textarea></label>' +
      '<label>Correct answer or note (optional)<input id="mn" maxlength="500" placeholder="e.g. Correct answer: 12 m/s"></label>' +
      '<button class="btn primary" id="ma">Save mistake</button></form></section>' +
      '<h3 style="margin-top:1.5rem">' + items.length + (items.length === 1 ? " saved mistake" : " saved mistakes") + "</h3>" +
      (items.length ? items.map((x) =>
        '<details class="card mistake" data-id="' + x.id + '"><summary><span class="sum">' + esc(x.content) + "</span></summary>" +
        '<div class="mbody"><div class="txt">' + esc(x.content) + "</div>" +
        (x.note ? '<div class="note">' + esc(x.note) + "</div>" : "") +
        (x.times_asked ? '<p class="muted">Quizzed ' + x.times_asked + "× · wrong " + (x.times_wrong || 0) + "×</p>" : '<p class="muted">Not quizzed yet</p>') +
        '<div class="tools"><button class="btn small" data-act="explain">Explain</button><button class="btn small ghost" data-act="del">Delete</button></div>' +
        '<div class="explain" hidden></div></div></details>').join("")
        : '<div class="empty">Nothing here yet. Save your first mistake above.</div>');

    $("#back").onclick = toSubject;
    $("#ren").onclick = () => {
      const name = (prompt("New folder name", folder.name) || "").trim();
      if (!name || name === folder.name) return;
      Store.update("folders", id, { name });
      showFolder(id);
    };
    $("#delf").onclick = () => {
      if (!confirm('Delete the folder "' + folder.name + '" and all its mistakes?')) return;
      Store.remove("folders", id);
      toSubject();
    };
    $("#mf").onsubmit = (e) => {
      e.preventDefault();
      const content = $("#mc").value.trim();
      if (!content) return;
      Store.add("mistakes", { folder_id: id, content, note: $("#mn").value.trim() || null });
      showFolder(id);
    };
    app.querySelectorAll(".mistake").forEach((card) => {
      const mid = card.dataset.id, item = items.find((z) => z.id === mid);
      card.querySelector('[data-act="del"]').onclick = () => {
        Store.remove("mistakes", mid);
        showFolder(id);
      };
      const exBtn = card.querySelector('[data-act="explain"]'), box = card.querySelector(".explain");
      exBtn.onclick = () => withBusy(exBtn, "Thinking...", async () => {
        try {
          if (!navigator.onLine) return toast("Explain needs internet.", true);
          const tpl = await getPrompt("explain");
          const text = item.content + (item.note ? "\nCorrect answer / note: " + item.note : "");
          let p = tpl.replaceAll("{{subject}}", subjName);
          p = p.includes("{{mistake}}") ? p.replaceAll("{{mistake}}", text) : p + "\n\nThe student got this wrong:\n" + text;
          box.textContent = cleanAI(await askAI(p));
          box.hidden = false;
        } catch (e) { fail(e); }
      });
    });
  }

  /* ---------- AI ---------- */
  async function getPrompt(key) {
    const { data, error } = await sb.from("prompts").select("content").eq("key", key).maybeSingle();
    if (error || !data) throw new Error("Prompt \"" + key + "\" is missing. Run the SQL file again.");
    return data.content;
  }

  async function askAI(prompt) {
    let lastErr;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(cfg.AI_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: cfg.AI_MODEL || "openai", messages: [{ role: "user", content: prompt }] })
        });
        if (!res.ok) throw new Error("status " + res.status);
        const j = await res.json();
        const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        if (!text) throw new Error("empty");
        return text;
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
      }
    }
    throw new Error("The free AI is busy right now. Please try again in a moment.");
  }

  const cleanAI = (t) => t.replace(/\n*---[\s\S]*?(pollinations|sponsor|support)[\s\S]*$/i, "").trim();

  function parseQuiz(text) {
    const s = text.indexOf("["), e = text.lastIndexOf("]");
    if (s < 0 || e <= s) throw new Error("bad json");
    const arr = JSON.parse(text.slice(s, e + 1));
    const qs = arr.filter((q) => q && typeof q.question === "string" && Array.isArray(q.options) && q.options.length >= 2 &&
      Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length);
    if (!qs.length) throw new Error("no questions");
    return qs;
  }

  /* ---------- quiz building: split into parts and small AI requests ---------- */
  const shuffle = (a) => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
  const splitEven = (arr, n) => { const out = Array.from({ length: n }, () => []); arr.forEach((x, i) => out[i % n].push(x)); return out; };
  const spreadCount = (total, n) => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));

  // never-asked first, then the ones you get wrong most, then the ones not seen for a while
  function pickMistakes(rows, count) {
    const now = Date.now();
    const score = (m) => {
      const a = m.times_asked || 0;
      if (!a) return 1000 + Math.random();
      const wrongRate = (m.times_wrong || 0) / a;
      const days = m.last_asked ? (now - Date.parse(m.last_asked)) / 864e5 : 60;
      return wrongRate * 10 + Math.min(days, 60) / 6 + Math.random() * 2;
    };
    const take = Math.min(rows.length, Math.max(1, Math.round(count * 1.5))); // about 1-2 mistakes per question
    return rows.map((m) => [score(m), m]).sort((a, b) => b[0] - a[0]).slice(0, take).map((x) => x[1]);
  }

  // synced through Supabase, so phone and iPad share the same stats
  function recordStats(ids, ok) {
    const now = new Date().toISOString();
    (ids || []).forEach((id) => {
      const m = Store.d.mistakes.find((x) => x.id === id);
      if (!m) return;
      Store.update("mistakes", id, { times_asked: (m.times_asked || 0) + 1, times_wrong: (m.times_wrong || 0) + (ok ? 0 : 1), last_asked: now });
    });
  }

  async function runLimited(jobs, limit) {
    const out = new Array(jobs.length);
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const i = next++;
        try { out[i] = await jobs[i](); } catch (e) { out[i] = null; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
    return out;
  }

  async function askQuiz(ctx, mistakes, n) {
    const list = mistakes.map((x, i) => "[" + (i + 1) + "] " + x.content + (x.note ? " (correct answer / note: " + x.note + ")" : "")).join("\n");
    const rules = "\n\n---\nTask details added by the app. Follow the teacher's instructions above about language and style.\n" +
      "- Subject: " + ctx.subject.name + "\n- Number of questions: exactly " + n + "\n- Difficulty: " + ctx.difficulty + "\n" +
      "- EVERY mistake listed below must be tested by at least one question. If there are more mistakes than questions, combine related mistakes into one question. Do not skip any mistake.\n" +
      "- Every question has exactly 4 options and exactly one correct answer, a short explanation, a short tip (the one key point the student must remember), and \"covers\": the numbers of the mistakes it tests.\n" +
      "- Reply with ONLY valid JSON, no markdown and no extra text, in exactly this shape: " +
      '[{"question":"...","options":["...","...","...","..."],"answer":0,"explanation":"...","tip":"...","covers":[1,2]}] ' +
      'where "answer" is the index (0 to 3) of the correct option.\n\nThe student\'s mistakes:\n' + list;
    const prompt = ctx.tpl.replaceAll("{{subject}}", ctx.subject.name).replaceAll("{{count}}", String(n))
      .replaceAll("{{difficulty}}", ctx.difficulty).replaceAll("{{mistakes}}", "the student's mistakes listed at the end") + rules;
    for (let t = 0; t < 2; t++) {
      try {
        return parseQuiz(await askAI(prompt)).slice(0, n).map((q, k) => {
          let ids = (Array.isArray(q.covers) ? q.covers : []).map((x) => mistakes[parseInt(x, 10) - 1]).filter(Boolean).map((m) => m.id);
          if (!ids.length) ids = [mistakes[k % mistakes.length].id];
          q._ids = Array.from(new Set(ids));
          return q;
        });
      }
      catch (e) { if (t === 1) throw e; }
    }
  }

  async function buildPart(ctx, part) {
    // small requests (about 10 questions / 12 mistakes each) so the AI never gets cut off
    const nReq = Math.min(part.n, Math.max(Math.ceil(part.n / 10), Math.ceil(part.mistakes.length / 15)));
    const groups = splitEven(part.mistakes, nReq).map((g) => (g.length ? g : part.mistakes));
    const counts = spreadCount(part.n, nReq);
    const results = await runLimited(groups.map((g, i) => () => askQuiz(ctx, g, counts[i])), 3);
    const qs = results.filter(Array.isArray).flat();
    if (!qs.length) throw new Error("The AI could not write this part. Please try again.");
    return shuffle(qs);
  }

  async function startQuiz(subject, btn) {
    if (!navigator.onLine) return toast("Quiz needs internet.", true);
    const ids = Array.from(app.querySelectorAll(".chk input:checked")).map((x) => x.value);
    if (!ids.length) return toast("Pick at least one folder for the quiz.", true);
    const all = Store.d.mistakes.filter((x) => ids.includes(x.folder_id));
    if (!all.length) return toast("The chosen folders have no mistakes yet.", true);
    const sel = $("#qc").value;
    const count = sel === "all" ? Math.min(all.length, MAX_Q) : parseInt(sel === "custom" ? $("#qn").value : sel, 10);
    if (!Number.isInteger(count) || count < 1 || count > MAX_Q) return toast("Type a number of questions between 1 and " + MAX_Q + ".", true);
    const rows = shuffle(pickMistakes(all, count));
    const partSize = parseInt($("#qp").value, 10) || count;
    const minutes = parseInt($("#qt").value, 10) || 0;
    const diffMap = { easy: "easy", medium: "medium", hard: "hard", mixed: "mixed (a blend of easy, medium and hard)" };
    const difficulty = diffMap[$("#qd").value] || "medium";

    await withBusy(btn, "Preparing...", async () => {
      try {
        const tpl = await getPrompt("quiz_" + subject.field);
        // part sizes: 30, 30, ..., then the rest
        const sizes = [];
        for (let left = count; left > 0; left -= partSize) sizes.push(Math.min(partSize, left));
        // spread ALL mistakes over the parts, in proportion to each part's questions
        let cum = 0;
        const parts = sizes.map((n) => {
          const a = Math.round(rows.length * cum / count); cum += n;
          const b = Math.round(rows.length * cum / count);
          let ms = rows.slice(a, b);
          if (!ms.length) ms = shuffle(rows).slice(0, 10);
          return { n, mistakes: ms, qs: null, job: null };
        });
        runSession({ subject, tpl, difficulty, minutes, parts });
      } catch (e) { fail(e); }
    });
  }

  /* ---------- quiz session: parts one after another, review at the end ---------- */
  function runSession(ctx) {
    const parts = ctx.parts, pl = parts.length, wrong = [];
    let score = 0, asked = 0, cur = 0;
    const back = () => showSubject(ctx.subject.id);

    const load = (i) => {
      const p = parts[i];
      if (!p) return null;
      if (!p.job) p.job = buildPart(ctx, p).then((qs) => (p.qs = qs), (e) => { p.job = null; throw e; });
      return p.job;
    };
    const prefetch = (i) => { const j = load(i); if (j) j.catch(() => {}); };

    async function openPart(i) {
      cur = i;
      renderBar("subjects");
      app.innerHTML = '<div class="loading" id="qload">Writing ' + (pl > 1 ? "part " + (i + 1) + " of " + pl : "your quiz") + "...</div>";
      try { await load(i); }
      catch (e) {
        if (!$("#qload")) return;
        app.innerHTML = '<section class="card pad narrow" style="text-align:center"><p>' + esc(e.message) + "</p>" +
          '<div class="row" style="justify-content:center"><button class="btn primary" id="rt">Try again</button><button class="btn" id="fin">Finish</button></div></section>';
        $("#rt").onclick = () => openPart(i);
        $("#fin").onclick = () => review();
        return;
      }
      if (!$("#qload")) return; // user left while it was loading
      prefetch(i + 1);
      playPart(parts[i].qs);
    }

    function playPart(qs) {
      let i = 0, done = false, partScore = 0, timerId = null;
      const endAt = ctx.minutes ? Date.now() + ctx.minutes * 60000 : 0;
      const stop = () => { if (timerId) { clearInterval(timerId); timerId = null; } };
      const fmt = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"); };
      const skipRest = () => {
        for (let k = i + (done ? 1 : 0); k < qs.length; k++) { wrong.push({ q: qs[k], chosen: null }); asked++; }
      };
      const tick = () => {
        const el = document.getElementById("timer");
        if (!el) return stop();
        const left = endAt - Date.now();
        el.textContent = fmt(left);
        el.classList.toggle("low", left <= 60000);
        if (left <= 0) { stop(); skipRest(); partDone(true); }
      };
      const draw = () => {
        if (i >= qs.length) return partDone();
        const q = qs[i]; done = false;
        app.innerHTML =
          '<div class="row between"><button class="btn small ghost" id="qx">End quiz</button>' +
          (ctx.minutes ? '<span class="timer" id="timer" role="timer">' + fmt(endAt - Date.now()) + "</span>" : "") +
          '<span class="muted">' + esc(ctx.subject.name) + (pl > 1 ? " · Part " + (cur + 1) + "/" + pl : "") + "</span></div>" +
          '<div class="progress" style="margin-top:1rem"><i style="width:' + (i / qs.length * 100) + '%"></i></div>' +
          '<section class="card pad"><p class="muted">Question ' + (i + 1) + " of " + qs.length + "</p><h3>" + esc(q.question) + "</h3>" +
          q.options.map((o, k) => '<button class="opt" data-k="' + k + '">' + esc(o) + "</button>").join("") +
          '<div id="fbk"></div></section>';
        $("#qx").onclick = () => {
          if (!confirm("End the quiz and see your mistakes?")) return;
          stop(); review();
        };
        app.querySelectorAll(".opt").forEach((b) => {
          b.onclick = () => {
            if (done) return; done = true;
            const k = +b.dataset.k, ok = k === q.answer;
            asked++;
            if (ok) { score++; partScore++; } else wrong.push({ q, chosen: k });
            recordStats(q._ids, ok);
            app.querySelectorAll(".opt").forEach((x) => {
              x.disabled = true;
              if (+x.dataset.k === q.answer) x.classList.add("right");
            });
            if (!ok) b.classList.add("wrong");
            const last = i + 1 === qs.length;
            $("#fbk").innerHTML = '<div class="fb"><strong>' + (ok ? "Correct." : "Not quite.") + "</strong> " + esc(q.explanation || "") +
              '</div><div style="margin-top:1rem"><button class="btn primary" id="nx">' +
              (!last ? "Next question" : cur + 1 < pl ? "Finish part" : "See results") + "</button></div>";
            $("#nx").onclick = () => { i++; draw(); };
            $("#nx").focus();
          };
        });
        if (ctx.minutes && !timerId) timerId = setInterval(tick, 500);
      };
      const partDone = (timeUp) => {
        stop();
        if (cur + 1 >= pl) return review(timeUp);
        app.innerHTML = '<section class="card pad narrow" style="text-align:center"><p class="muted">' + (timeUp ? "Time's up! " : "") +
          "Part " + (cur + 1) + " of " + pl + ' done</p><div class="score">' + partScore + "/" + qs.length + "</div>" +
          '<p class="muted">Total so far: ' + score + "/" + asked + " · " + (pl - cur - 1) + (pl - cur - 1 === 1 ? " part left" : " parts left") + "</p>" +
          '<div class="row" style="justify-content:center"><button class="btn primary" id="np">Next part</button><button class="btn" id="fin">Finish and review mistakes</button></div></section>';
        $("#np").onclick = () => openPart(cur + 1);
        $("#fin").onclick = () => review();
      };
      draw();
    }

    function review(timeUp) {
      renderBar("subjects");
      const pct = asked ? Math.round(score / asked * 100) : 0;
      const msg = pct >= 80 ? "Strong work. These mistakes are getting fixed." : pct >= 50 ? "Getting there. Read the tips below and try again." : "Keep going. Read the tips below; repeating the quiz is the fastest way to fix these.";
      app.innerHTML =
        '<section class="card pad narrow" style="text-align:center"><p class="muted">' + (timeUp ? "Time's up! " : "") + 'Your score</p><div class="score">' + score + "/" + asked + "</div><p>" + msg + "</p></section>" +
        '<h3 style="margin-top:1.5rem">' + (wrong.length ? "Your mistakes in this quiz (" + wrong.length + ")" : "No mistakes this time 🎉") + "</h3>" +
        (wrong.length ? '<p class="muted">Not saved anywhere. Leaving this page clears it.</p>' : "") +
        wrong.map((w, k) => {
          const q = w.q, tip = q.tip || q.explanation;
          return '<section class="card pad" style="margin-top:.75rem"><p class="muted">' + (k + 1) + "</p><h3>" + esc(q.question) + "</h3>" +
            "<p>" + (w.chosen == null ? "⏭ Skipped (time ran out)" : "❌ Your answer: " + esc(q.options[w.chosen])) + "</p>" +
            "<p>✅ Correct: " + esc(q.options[q.answer]) + "</p>" +
            (tip ? '<div class="fb">💡 ' + esc(tip) + "</div>" : "") +
            (q.tip && q.explanation ? '<p class="muted" style="margin-top:.5rem">' + esc(q.explanation) + "</p>" : "") +
            "</section>";
        }).join("") +
        '<div class="row" style="justify-content:center;margin-top:1.25rem"><button class="btn primary" id="again">Back to subject</button><button class="btn" id="fl">All subjects</button></div>';
      $("#again").onclick = back;
      $("#fl").onclick = showSubjects;
      window.scrollTo(0, 0);
    }

    openPart(0);
  }

  /* ---------- admin prompts ---------- */
  async function showPrompts() {
    if (!isAdmin()) return showSubjects();
    if (!navigator.onLine) { toast("Prompts need internet.", true); return showSubjects(); }
    renderBar("prompts");
    loading("Loading prompts...");
    const { data, error } = await sb.from("prompts").select("*").order("key");
    if (error) { app.innerHTML = '<div class="empty">Could not load prompts.</div>'; return fail(error); }
    app.innerHTML = "<h2>Ready-made prompts</h2><p class=\"muted\">Changes apply to every user straight away. Each subject field has its own quiz prompt. Write it in your own words, in any language. The site adds the mistakes, number of questions, difficulty and answer format by itself. Optional: {{subject}} inserts the subject name.</p>" +
      data.map((p) =>
        '<section class="card prompt-box" data-key="' + esc(p.key) + '"><h3>' + esc(p.title) + "</h3><p class=\"muted\">" + esc(p.description) + "</p>" +
        '<textarea>' + esc(p.content) + '</textarea><div class="row" style="margin-top:.75rem"><button class="btn primary" data-act="save">Save changes</button></div></section>').join("");
    app.querySelectorAll(".prompt-box").forEach((box) => {
      const btn = $('[data-act="save"]', box);
      btn.onclick = () => withBusy(btn, "Saving...", async () => {
        const { error: er } = await sb.rpc("admin_update_prompt", { p_username: user, p_password: adminPw, p_key: box.dataset.key, p_content: $("textarea", box).value });
        if (er) return fail(er, "Could not save the prompt.");
        toast("Saved.");
      });
    });
  }

  /* ---------- start ---------- */
  window.addEventListener("offline", () => toast("Offline. Changes are saved on this device."));
  window.addEventListener("online", async () => {
    if (!user) return;
    if (await Store.sync()) { toast("Synced."); if ($("#ns")) showSubjects(); }
  });

  if (user) {
    Store.open();
    showSubjects();
    Store.sync().then((ok) => { if (ok && $("#ns")) showSubjects(); });
  } else showLogin();
})();
