/* سجل تحاليل المعمل — Real-Time PWA (Firebase Firestore WebSocket + Local Fallback) */
(() => {
  "use strict";

  const DEFAULT_TESTS = [
    "Bcr/Abl", "17P53", "prader willi", "Williams", "SRY",
    "XY", "t(8;21)", "inv 16", "Digeorge", "11q23",
    "14q", "13q", "PDGFR A", "PDGFRβ", "t(12;21)",
    "5q", "7q", "1p/1q", "21q12", "PML/RARA",
    "RARAα", "N-myc", "Lsi myc", "HER2", "CEP12",
    "CEP8", "t(4;14)", "t(14;16)", "تيست 29", "t(1;19)",
    "تيست 31", "تيست 32", "تيست 33", "تيست 34", "تيست 35",
    "تيست 36", "تيست 37", "تيست 38", "تيست 39", "تيست 40"
  ].map((name, i) => ({ id: "t_" + (i + 1), name, unit: "" }));

  const KEYS = {
    local: "lab_pwa_state_v1",
    sync: "lab_pwa_sync_config_v1",
    editor: "lab_pwa_editor_name",
    step: "lab_pwa_qty_step",
    client: "lab_pwa_client_id"
  };

  function getClientId() {
    let id = localStorage.getItem(KEYS.client);
    if (!id) {
      id = "c_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(KEYS.client, id);
    }
    return id;
  }

  function currentMonthStr() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  }

  function daysInMonth(mStr) {
    const [y, m] = mStr.split("-").map(Number);
    return new Date(y, m, 0).getDate();
  }

  function roundDec(val) {
    return Math.round((Number(val) || 0) * 10000) / 10000;
  }

  function parseDecimal(raw) {
    if (raw === null || raw === undefined) return 0;
    const norm = String(raw)
      .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
      .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
      .replace(/[٫,،]/g, ".")
      .trim();
    if (!norm || norm === ".") return 0;
    const n = parseFloat(norm);
    return Number.isFinite(n) ? Math.max(0, roundDec(n)) : 0;
  }

  function fmt(v) {
    const n = roundDec(v);
    return Number.isInteger(n) ? String(n) : String(n);
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fieldLabel(f) {
    return f === "n" ? "جديدة" : (f === "r" ? "إعادة" : "الكمية");
  }

  function relTime(ts) {
    if (!ts) return "";
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 10) return "الآن";
    if (diff < 60) return `منذ ${diff} ث`;
    if (diff < 3600) return `منذ ${Math.floor(diff / 60)} د`;
    if (diff < 86400) return `منذ ${Math.floor(diff / 3600)} س`;
    const d = new Date(ts);
    return `${d.getDate()}/${d.getMonth() + 1} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function sanitizeRoom(raw) {
    return String(raw || "lab-main").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-") || "lab-main";
  }

  // Parse strict JSON, raw JS `firebaseConfig = { ... }`, or full Firebase Console snippet with `import { ... }`
  function parseFirebaseConfig(raw) {
    const txt = String(raw || "").trim();
    if (!txt) throw new Error("من فضلك الصق كود firebaseConfig.");

    let body = "";
    const namedMatch = txt.match(/firebaseConfig\s*=\s*(\{[\s\S]*?\})/);
    if (namedMatch) {
      body = namedMatch[1];
    } else {
      // Fallback: pick the brace block that contains apiKey (ignoring `import { ... }`)
      const blocks = txt.match(/\{[^{}]*\}/g) || [];
      const hit = blocks.find(b => b.includes("apiKey"));
      if (hit) {
        body = hit;
      } else {
        const firstBrace = txt.indexOf("{");
        const lastBrace = txt.lastIndexOf("}");
        if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
          throw new Error("لم يتم العثور على كائن الإعدادات { ... }.");
        }
        body = txt.slice(firstBrace, lastBrace + 1);
      }
    }

    let obj = null;
    try {
      obj = JSON.parse(body);
    } catch {
      // Convert JS object keys & single quotes to valid JSON safely
      const jsonLike = body
        .replace(/^\s*\/\/[^\n]*/gm, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/([\{,\s])([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":')
        .replace(/'([^']*)'/g, '"$1"')
        .replace(/,\s*}/g, "}");
      try {
        obj = JSON.parse(jsonLike);
      } catch {
        throw new Error("صيغة firebaseConfig غير صحيحة. انسخ الكود من زر النسخ في Firebase.");
      }
    }
    if (!obj || !obj.apiKey || !obj.projectId) {
      throw new Error("الإعدادات ناقصة — يجب أن تحتوي على apiKey و projectId على الأقل.");
    }
    return {
      apiKey: String(obj.apiKey).trim(),
      authDomain: obj.authDomain ? String(obj.authDomain).trim() : "",
      projectId: String(obj.projectId).trim(),
      storageBucket: obj.storageBucket ? String(obj.storageBucket).trim() : "",
      messagingSenderId: obj.messagingSenderId ? String(obj.messagingSenderId).trim() : "",
      appId: obj.appId ? String(obj.appId).trim() : ""
    };
  }

  function encodeSharePayload(payload) {
    const json = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeSharePayload(str) {
    let b64 = str.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  // App State
  const clientId = getClientId();
  let activeTab = "daily";
  let selectedMonth = currentMonthStr();
  let selectedDay = Math.min(new Date().getDate(), 31);
  let editorName = localStorage.getItem(KEYS.editor) || "";
  let qtyStep = parseDecimal(localStorage.getItem(KEYS.step)) || 0.5;
  let toastTimer = null;
  let unreadActivity = false;

  let localStore = loadLocalStore();
  let syncConfig = loadSyncConfigFromHashOrStorage(); // { config, room } | null
  let tests = localStore.tests || DEFAULT_TESTS.map(t => ({ ...t }));
  let monthData = (localStore.months && localStore.months[selectedMonth]) || {};
  let activityLog = Array.isArray(localStore.activity) ? localStore.activity : [];

  // Firestore handles
  let fbApp = null;
  let db = null;
  let isLive = false;
  let unsubMeta = null;
  let unsubMonth = null;
  let unsubActivity = null;
  let seenActivityIds = new Set();
  let initialActivityLoaded = false;
  let activityTimers = new Map(); // debounce activity entries per cell
  let activityStartVals = new Map();

  function loadLocalStore() {
    try {
      const raw = localStorage.getItem(KEYS.local);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === "object") {
          return {
            tests: Array.isArray(p.tests) && p.tests.length ? p.tests : DEFAULT_TESTS.map(t => ({ ...t })),
            months: p.months || {},
            activity: Array.isArray(p.activity) ? p.activity : []
          };
        }
      }
    } catch {}
    return { tests: DEFAULT_TESTS.map(t => ({ ...t })), months: {}, activity: [] };
  }

  function persistLocal() {
    try {
      localStore.tests = tests;
      localStore.months = localStore.months || {};
      localStore.months[selectedMonth] = monthData;
      localStore.activity = activityLog.slice(0, 60);
      localStorage.setItem(KEYS.local, JSON.stringify(localStore));
    } catch {}
  }

  function loadSyncConfigFromHashOrStorage() {
    try {
      const hash = window.location.hash || "";
      if (hash.startsWith("#sync=")) {
        const decoded = decodeSharePayload(hash.slice(6));
        if (decoded && decoded.config && decoded.config.apiKey && decoded.config.projectId) {
          const clean = { config: decoded.config, room: sanitizeRoom(decoded.room) };
          localStorage.setItem(KEYS.sync, JSON.stringify(clean));
          history.replaceState(null, "", window.location.pathname + window.location.search);
          return clean;
        }
      }
    } catch (e) {
      console.warn("Invalid share hash:", e);
    }
    try {
      const saved = localStorage.getItem(KEYS.sync);
      if (saved) {
        const p = JSON.parse(saved);
        if (p && p.config && p.config.apiKey && p.config.projectId) {
          return { config: p.config, room: sanitizeRoom(p.room) };
        }
      }
    } catch {}
    return null;
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function setSyncUI(mode, text) {
    const pill = document.getElementById("syncStatusPill");
    const txt = document.getElementById("syncStatusText");
    const banner = document.getElementById("offlineBanner");
    const settingsSum = document.getElementById("settingsSyncSummary");
    const copyBtn = document.getElementById("copyShareLinkBtn");
    const discBtn = document.getElementById("disconnectSyncBtn");

    pill.className = "sync-pill " + mode;
    txt.textContent = text;

    if (mode === "live") {
      banner.classList.add("hidden");
      settingsSum.textContent = `متصل لايف بالغرفة «${syncConfig.room}» (مشروع: ${syncConfig.config.projectId}). أي تعديل بيوصل فورًا.`;
      copyBtn.classList.remove("hidden");
      discBtn.classList.remove("hidden");
    } else if (mode === "connecting") {
      banner.classList.add("hidden");
      settingsSum.textContent = `جاري الاتصال بالغرفة «${syncConfig?.room || ""}»...`;
      copyBtn.classList.remove("hidden");
      discBtn.classList.remove("hidden");
    } else {
      banner.classList.remove("hidden");
      settingsSum.textContent = "غير متصل بالمزامنة السحابية. البيانات محفوظة على هذا الجهاز فقط.";
      copyBtn.classList.add("hidden");
      discBtn.classList.add("hidden");
    }
  }

  function updateUnreadDots() {
    document.getElementById("desktopActivityDot").classList.toggle("hidden", !unreadActivity);
    document.getElementById("mobileActivityDot").classList.toggle("hidden", !unreadActivity);
  }

  // Firebase Live Sync Engine
  function roomRef() {
    return db.collection("rooms").doc(syncConfig.room);
  }

  function teardownListeners() {
    if (unsubMeta) { unsubMeta(); unsubMeta = null; }
    if (unsubMonth) { unsubMonth(); unsubMonth = null; }
    if (unsubActivity) { unsubActivity(); unsubActivity = null; }
  }

  function initFirebaseIfConfigured() {
    if (!syncConfig) {
      isLive = false;
      setSyncUI("offline", "غير متصل — وضع محلي");
      return;
    }
    if (typeof firebase === "undefined" || !firebase.firestore) {
      setSyncUI("connecting", "جاري تحميل المزامنة...");
      setTimeout(initFirebaseIfConfigured, 400);
      return;
    }
    try {
      setSyncUI("connecting", "جاري الاتصال لايف...");
      if (!fbApp) {
        fbApp = firebase.apps.length ? firebase.app() : firebase.initializeApp(syncConfig.config);
      } else {
        // Re-initialize with new project if config changed
        if (fbApp.options.projectId !== syncConfig.config.projectId || fbApp.options.apiKey !== syncConfig.config.apiKey) {
          teardownListeners();
          const name = "lab_" + Date.now();
          fbApp = firebase.initializeApp(syncConfig.config, name);
        }
      }
      db = fbApp.firestore();
      db.enablePersistence({ synchronizeTabs: true }).catch(() => {});
      isLive = true;
      subscribeAll();
    } catch (e) {
      console.error("Firebase init failed:", e);
      isLive = false;
      setSyncUI("offline", "خطأ في ربط المزامنة");
      showToast("تعذر الاتصال بـ Firebase — راجع الإعدادات");
    }
  }

  function subscribeAll() {
    if (!db || !syncConfig) return;
    teardownListeners();
    initialActivityLoaded = false;
    seenActivityIds.clear();

    // 1. Live Tests Metadata
    unsubMeta = roomRef().collection("meta").doc("config").onSnapshot(snap => {
      setSyncUI("live", "متصل لايف • " + syncConfig.room);
      if (!snap.exists) {
        // Seed initial 40 tests on first-ever connection
        roomRef().collection("meta").doc("config").set({
          tests,
          updatedAt: Date.now(),
          updatedBy: editorName || "مستخدم"
        }, { merge: true }).catch(() => {});
        return;
      }
      const d = snap.data();
      if (d && Array.isArray(d.tests) && d.tests.length > 0) {
        tests = d.tests;
        persistLocal();
        document.getElementById("testCountLabel").textContent = String(tests.length);
        if (activeTab !== "settings" || !isEditingInput()) renderActive();
      }
    }, err => {
      console.error("Meta sync error:", err);
      setSyncUI("offline", "تعذر الاتصال بـ Firestore");
      showToast("تأكد من تفعيل Firestore Rules (Test mode)");
    });

    // 2. Live Monthly Data
    subscribeMonth(selectedMonth);

    // 3. Live Activity Feed
    unsubActivity = roomRef().collection("activity")
      .orderBy("ts", "desc")
      .limit(60)
      .onSnapshot(snap => {
        const list = [];
        let newestRemote = null;
        snap.forEach(doc => {
          const item = { id: doc.id, ...doc.data() };
          list.push(item);
          if (initialActivityLoaded && !seenActivityIds.has(doc.id) && item.clientId !== clientId) {
            if (!newestRemote) newestRemote = item;
          }
          seenActivityIds.add(doc.id);
        });
        activityLog = list;
        persistLocal();
        if (activeTab === "activity") renderActivity();
        if (newestRemote) {
          if (activeTab !== "activity") {
            unreadActivity = true;
            updateUnreadDots();
          }
          const who = newestRemote.by || "الزميل";
          showToast(`🔔 ${who}: ${newestRemote.testName} (يوم ${newestRemote.day}) • ${fieldLabel(newestRemote.field)} = ${fmt(newestRemote.newVal)}`);
        }
        initialActivityLoaded = true;
      }, () => {});
  }

  function subscribeMonth(monthStr) {
    if (!db || !syncConfig) return;
    if (unsubMonth) { unsubMonth(); unsubMonth = null; }
    unsubMonth = roomRef().collection("months").doc(monthStr).onSnapshot(snap => {
      if (monthStr !== selectedMonth) return;
      monthData = snap.exists ? ((snap.data() && snap.data().data) || {}) : {};
      persistLocal();
      setSyncUI("live", "متصل لايف • " + syncConfig.room);
      updateLiveViewWithoutStealingFocus();
    }, err => {
      console.error("Month sync error:", err);
    });
  }

  function isEditingInput() {
    const el = document.activeElement;
    if (!el) return false;
    return (el.tagName === "INPUT" && el.type !== "search" && el.type !== "checkbox") || el.tagName === "TEXTAREA";
  }

  // Smoothly update values on screen without interrupting an actively focused input
  function updateLiveViewWithoutStealingFocus() {
    const active = document.activeElement;
    if (activeTab === "summary") { renderSummary(); return; }
    if (activeTab === "activity") { renderActivity(); return; }
    if (activeTab === "settings") return;

    if (activeTab === "daily") {
      updateDayKpis();
      const grid = document.getElementById("dailyCardsGrid");
      if (!grid.children.length) { renderDaily(); return; }
      tests.forEach(t => {
        const card = grid.querySelector(`[data-card="${t.id}"]`);
        if (!card) return;
        const c = getCell(t.id, selectedDay);
        card.classList.toggle("has-day", c.n > 0 || c.r > 0 || c.q > 0);
        ["n", "r", "q"].forEach(f => {
          const inp = card.querySelector(`input[data-tid="${t.id}"][data-field="${f}"]`);
          if (inp && inp !== active) inp.value = c[f] > 0 ? fmt(c[f]) : "";
        });
        updateCardAccum(t.id);
      });
      return;
    }

    if (activeTab === "matrix") {
      const body = document.getElementById("matrixBody");
      if (!body.children.length) { renderMatrix(); return; }
      tests.forEach(t => {
        const tot = getTestTotals(t.id);
        ["n", "r", "q"].forEach(f => {
          for (let d = 1; d <= 31; d++) {
            const inp = body.querySelector(`input[data-mt="${t.id}"][data-mf="${f}"][data-md="${d}"]`);
            if (inp && inp !== active) {
              const v = getCell(t.id, d)[f];
              inp.value = v > 0 ? fmt(v) : "";
            }
          }
          const tc = document.getElementById(`mtot_${t.id}_${f}`);
          if (tc) tc.textContent = fmt(tot[f]);
        });
      });
      renderMatrixFoot();
    }
  }

  // Data Helpers
  function getCell(tid, day) {
    const t = monthData[tid];
    if (!t || !t[day]) return { n: 0, r: 0, q: 0 };
    return {
      n: Number(t[day].n) || 0,
      r: Number(t[day].r) || 0,
      q: roundDec(t[day].q)
    };
  }

  function getTestTotals(tid) {
    let n = 0, r = 0, q = 0;
    const t = monthData[tid] || {};
    for (let d = 1; d <= 31; d++) {
      if (t[d]) {
        n += Number(t[d].n) || 0;
        r += Number(t[d].r) || 0;
        q += Number(t[d].q) || 0;
      }
    }
    const runs = n + r;
    q = roundDec(q);
    return { n, r, q, runs, rate: runs > 0 ? (r / runs) * 100 : 0 };
  }

  function pushActivityDebounced(testId, day, field, oldVal, newVal) {
    const key = `${selectedMonth}|${testId}|${day}|${field}`;
    if (!activityStartVals.has(key)) activityStartVals.set(key, oldVal);
    clearTimeout(activityTimers.get(key));
    activityTimers.set(key, setTimeout(() => {
      const startVal = activityStartVals.get(key);
      activityStartVals.delete(key);
      activityTimers.delete(key);
      if (startVal === newVal) return;
      const testObj = tests.find(t => t.id === testId);
      const entry = {
        clientId,
        by: editorName || "مستخدم",
        testId,
        testName: testObj ? testObj.name : testId,
        month: selectedMonth,
        day,
        field,
        oldVal: startVal,
        newVal,
        ts: Date.now()
      };
      activityLog.unshift({ id: "loc_" + Date.now() + Math.random().toString(36).slice(2, 6), ...entry });
      activityLog = activityLog.slice(0, 60);
      persistLocal();
      if (activeTab === "activity") renderActivity();
      if (isLive && db) {
        roomRef().collection("activity").add(entry).catch(() => {});
      }
    }, 650));
  }

  function writeCell(testId, day, field, rawValue) {
    const prev = getCell(testId, day)[field];
    const num = field === "q" ? parseDecimal(rawValue) : Math.max(0, Math.round(parseDecimal(rawValue)));
    if (!monthData[testId]) monthData[testId] = {};
    if (!monthData[testId][day]) monthData[testId][day] = { n: 0, r: 0, q: 0 };
    monthData[testId][day][field] = num;
    const c = monthData[testId][day];
    if (!c.n && !c.r && !c.q) {
      delete monthData[testId][day];
      if (Object.keys(monthData[testId]).length === 0) delete monthData[testId];
    }
    persistLocal();

    if (prev !== num) {
      pushActivityDebounced(testId, day, field, prev, num);
    }

    if (isLive && db) {
      // Atomic nested cell merge so concurrent edits on different cells never overwrite each other
      const cellPath = {};
      cellPath[testId] = {};
      cellPath[testId][String(day)] = {};
      cellPath[testId][String(day)][field] = num;
      roomRef().collection("months").doc(selectedMonth).set({
        data: cellPath,
        updatedAt: Date.now(),
        updatedBy: editorName || "مستخدم"
      }, { merge: true }).catch(err => {
        console.error("Write error:", err);
        showToast("تعذر إرسال التعديل — تحقق من الإنترنت");
      });
    }
  }

  function saveTestsRemote() {
    persistLocal();
    if (isLive && db) {
      roomRef().collection("meta").doc("config").set({
        tests,
        updatedAt: Date.now(),
        updatedBy: editorName || "مستخدم"
      }, { merge: true }).catch(() => showToast("تعذر مزامنة قائمة التحاليل"));
    }
  }

  // UI Navigation
  function setTab(tab) {
    activeTab = tab;
    if (tab === "activity") {
      unreadActivity = false;
      updateUnreadDots();
    }
    document.querySelectorAll(".nav-item, .bnav-item").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    ["daily", "summary", "matrix", "activity", "settings"].forEach(id => {
      document.getElementById("tab-" + id).classList.toggle("hidden", id !== tab);
    });
    renderActive();
  }

  function renderActive() {
    if (activeTab === "daily") renderDaily();
    if (activeTab === "summary") renderSummary();
    if (activeTab === "matrix") renderMatrix();
    if (activeTab === "activity") renderActivity();
    if (activeTab === "settings") renderSettings();
  }

  function populateDays() {
    const sel = document.getElementById("daySelect");
    const maxD = daysInMonth(selectedMonth);
    if (selectedDay > maxD) selectedDay = maxD;
    sel.innerHTML = "";
    for (let d = 1; d <= 31; d++) {
      const opt = document.createElement("option");
      opt.value = d;
      opt.textContent = "يوم " + d + (d > maxD ? " (خارج الشهر)" : "");
      if (d === selectedDay) opt.selected = true;
      sel.appendChild(opt);
    }
  }

  function updateDayKpis() {
    let dn = 0, dr = 0, dq = 0, mn = 0, mr = 0, mq = 0;
    tests.forEach(t => {
      const c = getCell(t.id, selectedDay);
      dn += c.n; dr += c.r; dq += c.q;
      const tot = getTestTotals(t.id);
      mn += tot.n; mr += tot.r; mq += tot.q;
    });
    document.getElementById("dayTotalNew").textContent = fmt(dn);
    document.getElementById("dayTotalRep").textContent = fmt(dr);
    document.getElementById("dayTotalRuns").textContent = fmt(dn + dr);
    document.getElementById("dayTotalQty").textContent = fmt(dq);
    document.getElementById("dayMonthNew").textContent = "تراكمي الشهر: " + fmt(mn);
    document.getElementById("dayMonthRep").textContent = "تراكمي الشهر: " + fmt(mr);
    document.getElementById("dayMonthRuns").textContent = "تراكمي الشهر: " + fmt(mn + mr);
    document.getElementById("dayMonthQty").textContent = "تراكمي الشهر: " + fmt(mq);
  }

  function updateCardAccum(tid) {
    const el = document.querySelector(`[data-accum="${tid}"]`);
    if (!el) return;
    const tot = getTestTotals(tid);
    el.innerHTML = `تراكمي الشهر: <strong class="c-new">${fmt(tot.n)}</strong> جديدة • <strong class="c-rep">${fmt(tot.r)}</strong> إعادة • <strong class="c-qty">${fmt(tot.q)}</strong> كمية`;
  }

  // Render: Daily Entry
  function renderDaily() {
    updateDayKpis();
    const q = document.getElementById("dailySearch").value.trim().toLowerCase();
    const filter = document.getElementById("dailyFilter").value;
    const grid = document.getElementById("dailyCardsGrid");

    const items = tests.map((t, i) => ({ t, i, c: getCell(t.id, selectedDay), tot: getTestTotals(t.id) }))
      .filter(({ t, c, tot }) => {
        if (q && !t.name.toLowerCase().includes(q)) return false;
        const hasDay = c.n > 0 || c.r > 0 || c.q > 0;
        const hasMonth = tot.runs > 0 || tot.q > 0;
        if (filter === "filled" && !hasDay) return false;
        if (filter === "monthActive" && !hasMonth) return false;
        if (filter === "empty" && hasDay) return false;
        return true;
      });

    if (!items.length) {
      grid.innerHTML = `<div class="surface activity-empty" style="grid-column:1/-1;">لا توجد تحاليل مطابقة للبحث أو الفلتر.</div>`;
      return;
    }

    grid.innerHTML = items.map(({ t, i, c, tot }) => {
      const hasDay = c.n > 0 || c.r > 0 || c.q > 0;
      return `<article class="test-card ${hasDay ? "has-day" : ""}" data-card="${t.id}">
        <div class="tc-top">
          <div class="tc-title">
            <div class="tc-name">
              <span class="tc-idx tabular">${i + 1}.</span>
              <span class="ltr">${esc(t.name)}</span>
              ${t.unit ? `<span class="tc-unit">(${esc(t.unit)})</span>` : ""}
            </div>
            <div class="tc-accum tabular" data-accum="${t.id}">
              تراكمي الشهر: <strong class="c-new">${fmt(tot.n)}</strong> جديدة • <strong class="c-rep">${fmt(tot.r)}</strong> إعادة • <strong class="c-qty">${fmt(tot.q)}</strong> كمية
            </div>
          </div>
        </div>
        <div class="steppers-row">
          ${stepperHtml(t.id, "n", "جديدة", c.n, "c-new")}
          ${stepperHtml(t.id, "r", "إعادة", c.r, "c-rep")}
          ${stepperHtml(t.id, "q", "الكمية", c.q, "c-qty")}
        </div>
      </article>`;
    }).join("");

    grid.querySelectorAll("[data-step]").forEach(btn => {
      btn.addEventListener("click", () => {
        const { tid, field, delta } = btn.dataset;
        const inp = grid.querySelector(`input[data-tid="${tid}"][data-field="${field}"]`);
        const next = Math.max(0, roundDec(parseDecimal(inp.value) + Number(delta)));
        inp.value = next === 0 ? "" : String(next);
        writeCell(tid, selectedDay, field, next);
        const card = grid.querySelector(`[data-card="${tid}"]`);
        const c = getCell(tid, selectedDay);
        if (card) card.classList.toggle("has-day", c.n > 0 || c.r > 0 || c.q > 0);
        updateDayKpis();
        updateCardAccum(tid);
      });
    });

    grid.querySelectorAll("input[data-tid]").forEach(inp => {
      inp.addEventListener("input", () => {
        const { tid, field } = inp.dataset;
        writeCell(tid, selectedDay, field, inp.value);
        const card = grid.querySelector(`[data-card="${tid}"]`);
        const c = getCell(tid, selectedDay);
        if (card) card.classList.toggle("has-day", c.n > 0 || c.r > 0 || c.q > 0);
        updateDayKpis();
        updateCardAccum(tid);
      });
    });
  }

  function stepperHtml(tid, field, label, val, cls) {
    const isQty = field === "q";
    const step = isQty ? qtyStep : 1;
    return `<div class="stepper">
      <div class="stepper-lbl ${cls}">${label}</div>
      <div class="stepper-ctrl">
        <button type="button" class="st-btn" data-step="1" data-tid="${tid}" data-field="${field}" data-delta="-${step}">−</button>
        <input type="${isQty ? "text" : "number"}" ${isQty ? "" : 'min="0" step="1"'} inputmode="${isQty ? "decimal" : "numeric"}" class="st-inp tabular" data-tid="${tid}" data-field="${field}" value="${val > 0 ? fmt(val) : ""}" placeholder="0" />
        <button type="button" class="st-btn" data-step="1" data-tid="${tid}" data-field="${field}" data-delta="${step}">+</button>
      </div>
    </div>`;
  }

  // Render: Monthly Summary / Inventory
  function renderSummary() {
    document.getElementById("printMonthTitle").textContent = selectedMonth;
    const q = document.getElementById("summarySearch").value.trim().toLowerCase();
    const onlyActive = document.getElementById("summaryOnlyActive").checked;
    const sortBy = document.getElementById("summarySort").value;

    const all = tests.map((t, i) => ({ t, idx: i + 1, ...getTestTotals(t.id) }));
    let gN = 0, gR = 0, gQ = 0;
    all.forEach(r => { gN += r.n; gR += r.r; gQ += r.q; });
    gQ = roundDec(gQ);
    const gRuns = gN + gR;
    const gRate = gRuns > 0 ? (gR / gRuns) * 100 : 0;

    document.getElementById("sumKpiNew").textContent = fmt(gN);
    document.getElementById("sumKpiRep").textContent = fmt(gR);
    document.getElementById("sumKpiRuns").textContent = fmt(gRuns);
    document.getElementById("sumKpiRate").textContent = gRate.toFixed(1) + "% إعادة";
    document.getElementById("sumKpiQty").textContent = fmt(gQ);

    let rows = all.filter(r => {
      if (q && !r.t.name.toLowerCase().includes(q)) return false;
      if (onlyActive && r.runs === 0 && r.q === 0) return false;
      return true;
    });
    if (sortBy !== "order") rows.sort((a, b) => b[sortBy] - a[sortBy]);
    const maxQ = Math.max(1, ...rows.map(r => r.q));

    document.getElementById("summaryBody").innerHTML = rows.length ? rows.map(r => `<tr>
      <td class="tabular muted-note">${r.idx}</td>
      <td class="col-name ltr" style="font-weight:700;">${esc(r.t.name)}${r.t.unit ? ` <span class="tc-unit">(${esc(r.t.unit)})</span>` : ""}</td>
      <td class="tabular c-new" style="font-weight:800;">${fmt(r.n)}</td>
      <td class="tabular c-rep" style="font-weight:700;">${fmt(r.r)}</td>
      <td class="tabular">${fmt(r.runs)}</td>
      <td class="tabular" style="font-weight:600;color:${r.rate >= 20 ? "var(--danger)" : (r.rate > 0 ? "var(--rep)" : "var(--muted)")};">${r.rate.toFixed(1)}%</td>
      <td class="tabular c-qty" style="font-weight:800;">
        ${fmt(r.q)}
        ${r.q > 0 ? `<div class="bar-track no-print"><div class="bar-fill" style="width:${Math.round((r.q / maxQ) * 100)}%"></div></div>` : ""}
      </td>
    </tr>`).join("") : `<tr><td colspan="7" class="activity-empty">لا توجد بيانات مطابقة.</td></tr>`;

    document.getElementById("summaryFoot").innerHTML = `<tr>
      <td>—</td>
      <td class="col-name">الإجمالي الكلي</td>
      <td class="tabular c-new">${fmt(gN)}</td>
      <td class="tabular c-rep">${fmt(gR)}</td>
      <td class="tabular">${fmt(gRuns)}</td>
      <td class="tabular">${gRate.toFixed(1)}%</td>
      <td class="tabular c-qty">${fmt(gQ)}</td>
    </tr>`;
  }

  // Render: Matrix 1..31
  function renderMatrix() {
    const q = document.getElementById("matrixSearch").value.trim().toLowerCase();
    const onlyActive = document.getElementById("matrixOnlyActive").checked;
    const head = document.getElementById("matrixHead");
    let hh = `<tr><th class="s-name">اسم التحليل</th><th class="s-metric">البند</th>`;
    for (let d = 1; d <= 31; d++) {
      hh += `<th class="tabular ${d === selectedDay ? "active-day" : ""}" data-hd="${d}" style="min-width:52px;cursor:pointer;">${d}</th>`;
    }
    hh += `<th class="s-total">الإجمالي</th></tr>`;
    head.innerHTML = hh;
    head.querySelectorAll("[data-hd]").forEach(th => {
      th.addEventListener("click", () => {
        selectedDay = Number(th.dataset.hd);
        document.getElementById("daySelect").value = selectedDay;
        renderMatrix();
      });
    });

    const list = tests.filter(t => {
      if (q && !t.name.toLowerCase().includes(q)) return false;
      if (onlyActive) { const tot = getTestTotals(t.id); return tot.runs > 0 || tot.q > 0; }
      return true;
    });
    const meta = [
      { k: "n", label: "الحالات الجديدة", rowCls: "r-new", cCls: "c-new" },
      { k: "r", label: "حالات الإعادة", rowCls: "r-rep", cCls: "c-rep" },
      { k: "q", label: "الكمية", rowCls: "r-qty", cCls: "c-qty" }
    ];
    const body = document.getElementById("matrixBody");
    body.innerHTML = list.length ? list.map(t => {
      const tot = getTestTotals(t.id);
      return meta.map((m, idx) => {
        const isQty = m.k === "q";
        let tds = "";
        for (let d = 1; d <= 31; d++) {
          const v = getCell(t.id, d)[m.k];
          tds += `<td class="${d === selectedDay ? "col-hl" : ""}"><input type="${isQty ? "text" : "number"}" ${isQty ? "" : 'min="0" step="1"'} inputmode="${isQty ? "decimal" : "numeric"}" class="m-inp tabular" data-mt="${t.id}" data-mf="${m.k}" data-md="${d}" value="${v > 0 ? fmt(v) : ""}" /></td>`;
        }
        return `<tr class="${m.rowCls} ${idx === 0 ? "group-top" : ""}">
          ${idx === 0 ? `<td rowspan="3" class="s-name ltr" style="font-weight:700;text-align:right;">${esc(t.name)}${t.unit ? `<div class="tc-unit">${esc(t.unit)}</div>` : ""}</td>` : ""}
          <td class="s-metric ${m.cCls}">${m.label}</td>
          ${tds}
          <td class="s-total tabular ${m.cCls}" id="mtot_${t.id}_${m.k}">${fmt(tot[m.k])}</td>
        </tr>`;
      }).join("");
    }).join("") : `<tr><td colspan="34" class="activity-empty">لا توجد بيانات مطابقة.</td></tr>`;

    renderMatrixFoot();

    body.querySelectorAll(".m-inp").forEach(inp => {
      inp.addEventListener("input", () => {
        const { mt, mf, md } = inp.dataset;
        writeCell(mt, Number(md), mf, inp.value);
        const tc = document.getElementById(`mtot_${mt}_${mf}`);
        if (tc) tc.textContent = fmt(getTestTotals(mt)[mf]);
        renderMatrixFoot();
      });
    });
  }

  function renderMatrixFoot() {
    const meta = [
      { k: "n", label: "الحالات الجديدة", cCls: "c-new" },
      { k: "r", label: "حالات الإعادة", cCls: "c-rep" },
      { k: "q", label: "الكمية", cCls: "c-qty" }
    ];
    document.getElementById("matrixFoot").innerHTML = meta.map((m, idx) => {
      let grand = 0, tds = "";
      for (let d = 1; d <= 31; d++) {
        let sum = 0; tests.forEach(t => { sum += getCell(t.id, d)[m.k]; });
        sum = m.k === "q" ? roundDec(sum) : sum;
        grand += sum;
        tds += `<td class="tabular ${m.cCls}">${fmt(sum)}</td>`;
      }
      grand = m.k === "q" ? roundDec(grand) : grand;
      return `<tr class="${idx === 0 ? "group-top" : ""}">
        ${idx === 0 ? `<td rowspan="3" class="s-name" style="text-align:right;">الإجمالي الكلي</td>` : ""}
        <td class="s-metric ${m.cCls}">${m.label}</td>
        ${tds}
        <td class="s-total tabular ${m.cCls}">${fmt(grand)}</td>
      </tr>`;
    }).join("");
  }

  // Render: Activity Log
  function renderActivity() {
    const feed = document.getElementById("activityFeed");
    if (!activityLog.length) {
      feed.innerHTML = `<div class="activity-empty">مفيش نشاط مسجّل لسه — أول ما تكتب أي رقم هيظهر هنا فورًا عندك وعند الشخص التاني.</div>`;
      return;
    }
    feed.innerHTML = activityLog.map(item => {
      const bCls = item.field === "n" ? "badge-n" : (item.field === "r" ? "badge-r" : "badge-q");
      const delta = roundDec((Number(item.newVal) || 0) - (Number(item.oldVal) || 0));
      const deltaStr = delta > 0 ? `+${fmt(delta)}` : fmt(delta);
      return `<div class="activity-item">
        <div>
          <div class="activity-main">
            <strong>${esc(item.by || "مستخدم")}</strong> عدّل <strong class="ltr">${esc(item.testName)}</strong>
            (${fieldLabel(item.field)}: <span class="tabular">${fmt(item.oldVal)} ← <strong>${fmt(item.newVal)}</strong></span>)
          </div>
          <div class="activity-meta tabular">شهر ${esc(item.month || selectedMonth)} • يوم ${item.day} • ${relTime(item.ts)}</div>
        </div>
        <span class="activity-badge tabular ${bCls}">${deltaStr}</span>
      </div>`;
    }).join("");
  }

  // Render: Settings
  function renderSettings() {
    document.getElementById("editorNameInput").value = editorName;
    document.getElementById("testCountLabel").textContent = String(tests.length);
    const list = document.getElementById("testsManageList");
    list.innerHTML = tests.map((t, i) => `<div class="manage-item">
      <span class="tabular muted-note" style="width:22px;text-align:center;">${i + 1}</span>
      <input class="ltr" style="flex:1;min-width:0;font-weight:600;" type="text" data-rn="${t.id}" value="${esc(t.name)}" />
      <input style="width:66px;text-align:center;" type="text" data-un="${t.id}" value="${esc(t.unit || "")}" placeholder="الوحدة" />
      <button type="button" class="icon-btn" style="width:28px;height:28px;font-size:15px;border:none;background:transparent;" data-dl="${t.id}" title="حذف">×</button>
    </div>`).join("");

    list.querySelectorAll("[data-rn]").forEach(inp => inp.addEventListener("change", () => {
      const t = tests.find(x => x.id === inp.dataset.rn);
      if (t && inp.value.trim()) { t.name = inp.value.trim(); saveTestsRemote(); showToast("تم تحديث الاسم"); }
    }));
    list.querySelectorAll("[data-un]").forEach(inp => inp.addEventListener("change", () => {
      const t = tests.find(x => x.id === inp.dataset.un);
      if (t) { t.unit = inp.value.trim(); saveTestsRemote(); }
    }));
    list.querySelectorAll("[data-dl]").forEach(btn => btn.addEventListener("click", () => {
      const t = tests.find(x => x.id === btn.dataset.dl);
      if (!t || !confirm(`هل أنت متأكد من حذف «${t.name}»؟`)) return;
      tests = tests.filter(x => x.id !== btn.dataset.dl);
      saveTestsRemote();
      renderSettings();
      showToast("تم حذف التحليل");
    }));
  }

  // Export 2-Sheet RTL Excel (.xls SpreadsheetML with live formulas)
  function exportExcel() {
    const xmlEsc = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    const lastRow = 2 + tests.length * 3;
    const sumLast = 4 + tests.length;
    let s1 = `<Row><Cell ss:MergeAcross="33" ss:StyleID="title"><Data ss:Type="String">سجل التحاليل الشهري — ${xmlEsc(selectedMonth)}</Data></Cell></Row>
      <Row><Cell ss:StyleID="hdr"><Data ss:Type="String">اسم التحليل</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">البند</Data></Cell>`;
    for (let d = 1; d <= 31; d++) s1 += `<Cell ss:StyleID="hdr"><Data ss:Type="Number">${d}</Data></Cell>`;
    s1 += `<Cell ss:StyleID="hdr"><Data ss:Type="String">الإجمالي</Data></Cell></Row>`;
    tests.forEach(t => {
      [{k:"n",l:"الحالات الجديدة",s:"new"},{k:"r",l:"حالات الإعادة",s:"rep"},{k:"q",l:"الكمية",s:"qty"}].forEach((m,i) => {
        s1 += `<Row>`;
        if (i === 0) s1 += `<Cell ss:MergeDown="2" ss:StyleID="name"><Data ss:Type="String">${xmlEsc(t.name)}</Data></Cell>`;
        s1 += `<Cell ss:Index="2" ss:StyleID="${m.s}"><Data ss:Type="String">${m.l}</Data></Cell>`;
        for (let d = 1; d <= 31; d++) {
          const v = getCell(t.id, d)[m.k];
          s1 += `<Cell>${v > 0 ? `<Data ss:Type="Number">${v}</Data>` : ""}</Cell>`;
        }
        s1 += `<Cell ss:StyleID="tot" ss:Formula="=SUM(RC[-31]:RC[-1])"><Data ss:Type="Number">${getTestTotals(t.id)[m.k]}</Data></Cell></Row>`;
      });
    });
    [{k:"n",l:"الحالات الجديدة"},{k:"r",l:"حالات الإعادة"},{k:"q",l:"الكمية"}].forEach((m,i) => {
      s1 += `<Row>`;
      if (i === 0) s1 += `<Cell ss:MergeDown="2" ss:StyleID="grand"><Data ss:Type="String">الإجمالي الكلي</Data></Cell>`;
      s1 += `<Cell ss:Index="2" ss:StyleID="grand"><Data ss:Type="String">${m.l}</Data></Cell>`;
      let grand = 0;
      for (let d = 1; d <= 31; d++) {
        let sum = 0; tests.forEach(t => { sum += getCell(t.id, d)[m.k]; });
        sum = m.k === "q" ? roundDec(sum) : sum;
        grand += sum;
        s1 += `<Cell ss:StyleID="grand" ss:Formula="=SUMIF(R3C2:R${lastRow}C2,RC2,R3C${d+2}:R${lastRow}C${d+2})"><Data ss:Type="Number">${sum}</Data></Cell>`;
      }
      s1 += `<Cell ss:StyleID="grand" ss:Formula="=SUM(RC[-31]:RC[-1])"><Data ss:Type="Number">${m.k === "q" ? roundDec(grand) : grand}</Data></Cell></Row>`;
    });

    let gN = 0, gR = 0, gQ = 0;
    let s2 = `<Row><Cell ss:MergeAcross="6" ss:StyleID="title"><Data ss:Type="String">الملخص والجرد الشهري — ${xmlEsc(selectedMonth)}</Data></Cell></Row><Row></Row>
      <Row><Cell ss:StyleID="hdr"><Data ss:Type="String">م</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">اسم التحليل</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">الحالات الجديدة (بدون إعادة)</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">حالات الإعادة</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">إجمالي التشغيل</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">نسبة الإعادة</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">إجمالي الكمية</Data></Cell></Row>`;
    tests.forEach((t, i) => {
      const tot = getTestTotals(t.id); gN += tot.n; gR += tot.r; gQ += tot.q;
      const rb = 3 + i * 3;
      s2 += `<Row><Cell><Data ss:Type="Number">${i+1}</Data></Cell>
        <Cell ss:StyleID="name" ss:Formula="='السجل الشهري'!R${rb}C1"><Data ss:Type="String">${xmlEsc(t.name)}</Data></Cell>
        <Cell ss:StyleID="new" ss:Formula="='السجل الشهري'!R${rb}C34"><Data ss:Type="Number">${tot.n}</Data></Cell>
        <Cell ss:StyleID="rep" ss:Formula="='السجل الشهري'!R${rb+1}C34"><Data ss:Type="Number">${tot.r}</Data></Cell>
        <Cell ss:Formula="=RC[-2]+RC[-1]"><Data ss:Type="Number">${tot.runs}</Data></Cell>
        <Cell ss:StyleID="pct" ss:Formula="=IFERROR(RC[-2]/RC[-1],0)"><Data ss:Type="Number">${tot.runs > 0 ? tot.r / tot.runs : 0}</Data></Cell>
        <Cell ss:StyleID="qty" ss:Formula="='السجل الشهري'!R${rb+2}C34"><Data ss:Type="Number">${tot.q}</Data></Cell></Row>`;
    });
    gQ = roundDec(gQ);
    const gRuns = gN + gR;
    s2 += `<Row><Cell ss:StyleID="grand"><Data ss:Type="String">-</Data></Cell><Cell ss:StyleID="grand"><Data ss:Type="String">الإجمالي الكلي</Data></Cell>
      <Cell ss:StyleID="grand" ss:Formula="=SUM(R4C3:R${sumLast-1}C3)"><Data ss:Type="Number">${gN}</Data></Cell>
      <Cell ss:StyleID="grand" ss:Formula="=SUM(R4C4:R${sumLast-1}C4)"><Data ss:Type="Number">${gR}</Data></Cell>
      <Cell ss:StyleID="grand" ss:Formula="=SUM(R4C5:R${sumLast-1}C5)"><Data ss:Type="Number">${gRuns}</Data></Cell>
      <Cell ss:StyleID="gpct" ss:Formula="=IFERROR(RC[-2]/RC[-1],0)"><Data ss:Type="Number">${gRuns > 0 ? gR / gRuns : 0}</Data></Cell>
      <Cell ss:StyleID="grand" ss:Formula="=SUM(R4C7:R${sumLast-1}C7)"><Data ss:Type="Number">${gQ}</Data></Cell></Row>`;

    const xml = `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles>
 <Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Size="10"/></Style>
 <Style ss:ID="title"><Font ss:Size="13" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0F4C81" ss:Pattern="Solid"/></Style>
 <Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#334155" ss:Pattern="Solid"/></Style>
 <Style ss:ID="name"><Font ss:Bold="1"/><Interior ss:Color="#F1F5F9" ss:Pattern="Solid"/></Style>
 <Style ss:ID="new"><Font ss:Bold="1" ss:Color="#067647"/><Interior ss:Color="#ECFDF3" ss:Pattern="Solid"/></Style>
 <Style ss:ID="rep"><Font ss:Bold="1" ss:Color="#B54708"/><Interior ss:Color="#FFFAEB" ss:Pattern="Solid"/></Style>
 <Style ss:ID="qty"><Font ss:Bold="1" ss:Color="#175CD3"/><Interior ss:Color="#EFF8FF" ss:Pattern="Solid"/></Style>
 <Style ss:ID="tot"><Font ss:Bold="1"/><Interior ss:Color="#F1F5F9" ss:Pattern="Solid"/></Style>
 <Style ss:ID="pct"><NumberFormat ss:Format="0.0%"/></Style>
 <Style ss:ID="grand"><Font ss:Bold="1"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/></Style>
 <Style ss:ID="gpct"><Font ss:Bold="1"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/><NumberFormat ss:Format="0.0%"/></Style>
</Styles>
<Worksheet ss:Name="السجل الشهري" ss:RightToLeft="1"><Table>${s1}</Table></Worksheet>
<Worksheet ss:Name="الملخص الشهري" ss:RightToLeft="1"><Table>${s2}</Table></Worksheet>
</Workbook>`;
    const blob = new Blob(["\uFEFF" + xml], { type: "application/vnd.ms-excel;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lab_inventory_${selectedMonth}.xls`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("تم تصدير ملف الجرد بصيغة Excel");
  }

  // Modal helpers
  function openSyncModal() {
    const modal = document.getElementById("syncModal");
    document.getElementById("syncSetupError").classList.add("hidden");
    if (syncConfig) {
      document.getElementById("firebaseConfigInput").value = JSON.stringify(syncConfig.config, null, 2);
      document.getElementById("roomCodeInput").value = syncConfig.room;
    }
    modal.classList.remove("hidden");
  }
  function closeSyncModal() {
    document.getElementById("syncModal").classList.add("hidden");
  }

  // Wire UI Events
  document.querySelectorAll(".nav-item, .bnav-item").forEach(btn => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  });

  const monthInput = document.getElementById("monthInput");
  monthInput.value = selectedMonth;
  monthInput.addEventListener("change", () => {
    if (!monthInput.value) return;
    selectedMonth = monthInput.value;
    populateDays();
    if (isLive && db) {
      subscribeMonth(selectedMonth);
    } else {
      monthData = (localStore.months && localStore.months[selectedMonth]) || {};
      renderActive();
    }
  });

  document.getElementById("daySelect").addEventListener("change", e => { selectedDay = Number(e.target.value); renderDaily(); });
  document.getElementById("prevDayBtn").addEventListener("click", () => { selectedDay = Math.max(1, selectedDay - 1); document.getElementById("daySelect").value = selectedDay; renderDaily(); });
  document.getElementById("nextDayBtn").addEventListener("click", () => { selectedDay = Math.min(31, selectedDay + 1); document.getElementById("daySelect").value = selectedDay; renderDaily(); });
  document.getElementById("todayBtn").addEventListener("click", () => {
    selectedMonth = currentMonthStr();
    monthInput.value = selectedMonth;
    selectedDay = new Date().getDate();
    populateDays();
    if (isLive && db) subscribeMonth(selectedMonth);
    else monthData = (localStore.months && localStore.months[selectedMonth]) || {};
    renderDaily();
  });

  const qtyStepSel = document.getElementById("qtyStepSelect");
  qtyStepSel.value = String(qtyStep);
  qtyStepSel.addEventListener("change", () => {
    qtyStep = parseDecimal(qtyStepSel.value) || 0.5;
    localStorage.setItem(KEYS.step, String(qtyStep));
    renderDaily();
  });

  document.getElementById("dailySearch").addEventListener("input", renderDaily);
  document.getElementById("dailyFilter").addEventListener("change", renderDaily);
  document.getElementById("summarySearch").addEventListener("input", renderSummary);
  document.getElementById("summaryOnlyActive").addEventListener("change", renderSummary);
  document.getElementById("summarySort").addEventListener("change", renderSummary);
  document.getElementById("matrixSearch").addEventListener("input", renderMatrix);
  document.getElementById("matrixOnlyActive").addEventListener("change", renderMatrix);

  document.getElementById("exportExcelBtn").addEventListener("click", exportExcel);
  document.getElementById("printBtn").addEventListener("click", () => { setTab("summary"); setTimeout(() => window.print(), 120); });

  document.getElementById("editorNameInput").addEventListener("change", e => {
    editorName = e.target.value.trim();
    localStorage.setItem(KEYS.editor, editorName);
  });

  document.getElementById("addTestBtn").addEventListener("click", () => {
    const ni = document.getElementById("newTestNameInput");
    const ui = document.getElementById("newTestUnitInput");
    if (!ni.value.trim()) return;
    tests.push({ id: "t_" + Date.now(), name: ni.value.trim(), unit: ui.value.trim() });
    ni.value = ""; ui.value = "";
    saveTestsRemote();
    renderSettings();
    showToast("تمت إضافة التحليل");
  });

  document.getElementById("clearLocalActivityBtn").addEventListener("click", () => {
    activityLog = [];
    persistLocal();
    renderActivity();
    showToast("تم مسح العرض المحلي للسجل");
  });

  document.getElementById("exportJsonBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ tests, months: { ...localStore.months, [selectedMonth]: monthData } }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lab_pwa_backup_${selectedMonth}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("تم تنزيل النسخة الاحتياطية");
  });

  document.getElementById("importJsonInput").addEventListener("change", e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (parsed && Array.isArray(parsed.tests) && parsed.months) {
          tests = parsed.tests;
          localStore.months = parsed.months;
          monthData = parsed.months[selectedMonth] || {};
          saveTestsRemote();
          if (isLive && db) {
            roomRef().collection("months").doc(selectedMonth).set({
              data: monthData, updatedAt: Date.now(), updatedBy: editorName || "استعادة"
            });
          }
          renderActive();
          showToast("تمت استعادة البيانات ومزامنتها");
        } else {
          showToast("ملف JSON غير صالح");
        }
      } catch {
        showToast("تعذر قراءة الملف");
      }
    };
    reader.readAsText(file);
  });

  document.getElementById("clearMonthBtn").addEventListener("click", () => {
    if (!confirm(`مسح كل أرقام شهر ${selectedMonth} فقط؟`)) return;
    monthData = {};
    persistLocal();
    if (isLive && db) {
      roomRef().collection("months").doc(selectedMonth).set({
        data: {}, updatedAt: Date.now(), updatedBy: editorName || "مستخدم"
      }).catch(() => {});
    }
    renderActive();
    showToast("تم مسح بيانات شهر " + selectedMonth);
  });

  // Sync Modal Events
  document.getElementById("syncStatusPill").addEventListener("click", openSyncModal);
  document.getElementById("openSyncSetupBtn").addEventListener("click", openSyncModal);
  document.getElementById("settingsOpenSyncBtn").addEventListener("click", openSyncModal);
  document.getElementById("closeSyncModalBtn").addEventListener("click", closeSyncModal);
  document.getElementById("cancelSyncModalBtn").addEventListener("click", closeSyncModal);
  document.getElementById("syncModalBackdrop").addEventListener("click", closeSyncModal);

  document.getElementById("saveSyncConfigBtn").addEventListener("click", () => {
    const errEl = document.getElementById("syncSetupError");
    errEl.classList.add("hidden");
    try {
      const config = parseFirebaseConfig(document.getElementById("firebaseConfigInput").value);
      const room = sanitizeRoom(document.getElementById("roomCodeInput").value);
      syncConfig = { config, room };
      localStorage.setItem(KEYS.sync, JSON.stringify(syncConfig));
      closeSyncModal();
      initFirebaseIfConfigured();
      showToast("تم حفظ الإعدادات وجاري الربط المباشر...");
    } catch (e) {
      errEl.textContent = e.message;
      errEl.classList.remove("hidden");
    }
  });

  document.getElementById("copyShareLinkBtn").addEventListener("click", async () => {
    if (!syncConfig) return;
    const base = window.location.origin + window.location.pathname;
    const shareUrl = `${base}#sync=${encodeSharePayload(syncConfig)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast("تم نسخ رابط المشاركة المباشر — ابعته للشخص التاني!");
    } catch {
      prompt("انسخ رابط المشاركة المباشر:", shareUrl);
    }
  });

  document.getElementById("disconnectSyncBtn").addEventListener("click", () => {
    if (!confirm("فصل المزامنة السحابية على هذا الجهاز فقط؟ (البيانات على Firebase لن تُحذف)")) return;
    teardownListeners();
    syncConfig = null;
    isLive = false;
    localStorage.removeItem(KEYS.sync);
    setSyncUI("offline", "غير متصل — وضع محلي");
    showToast("تم فصل المزامنة");
  });

  // Register Service Worker when served over HTTP(S)
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  // Boot
  populateDays();
  setTab("daily");
  initFirebaseIfConfigured();
})();
