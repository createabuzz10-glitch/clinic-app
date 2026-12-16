const API_URL = "https://script.google.com/macros/s/AKfycbyyNHMRH8FS757CXfb1Zdvro1n-dXTyj0tV46q6gVGuOyYesHFq5OpUCtTfXjZcIso/exec";

async function callApi(action, payload) {
  const response = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action: action, payload: payload }),
    redirect: "follow"
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error("Apps Script API (doPost) deploy nahi hua ya access 'Anyone' nahi hai.");
  }
  if (!json.ok) throw new Error(json.error || "Server error");
  return json.data;
}

var mData = [], rCount = 0, retCount = 0, stockInRowCount = 0;
var currentBillPayload = null, lastGeneratedReceipt = null;
var currentStockFilter = "all";
var roundOffEnabled = false;
var selectedMrItems = {};
var unpaidBillsCache = [];

// ==========================================
// 1. 20 THEMES + OFFLINE + DRAFT + COUNTERS
// ==========================================

async function hardUpdateApp() {
  var btn = document.getElementById("btnUpdateApp");
  if (btn) btn.textContent = "⏳ Updating...";
  try {
    if ("caches" in window) {
      var keys = await caches.keys();
      await Promise.all(keys.map(function(k) { return caches.delete(k); }));
    }
  } catch (e) {}
  window.location.replace(window.location.origin + window.location.pathname + "?v=" + Date.now());
}

function applyTheme(themeName) {
  var name = themeName || "default-light";
  if (name === "default-light") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", name);
  }
  var sel = document.getElementById("themeSel");
  if (sel && sel.value !== name) sel.value = name;
  try { localStorage.setItem("mahajan_theme", name); } catch (e) {}
}

function updateOnlineStatus() {
  var banner = document.getElementById("offlineBanner");
  if (!banner) return;
  banner.style.display = navigator.onLine ? "none" : "block";
}

function pullRefreshCurrentTab() {
  if (document.getElementById("vS").style.display !== "none") {
    loadStock();
  } else if (document.getElementById("vI").style.display !== "none") {
    if (document.getElementById("panelDues").style.display !== "none" || document.getElementById("panelUpd").style.display !== "none") {
      loadUnpaidDues();
    } else {
      loadStock();
      loadUnpaidDues();
    }
  } else {
    loadStock();
    renderBillsLog();
    renderTodayCounters();
  }
}

function initPullToRefresh() {
  var banner = document.getElementById("ptrBanner");
  if (!banner) return;
  var startY = 0;
  var pulling = false;
  var readyToRefresh = false;
  var threshold = 95;

  function getScrollTop() {
    return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
  }

  document.addEventListener("touchstart", function(e) {
    if (!e.touches || e.touches.length !== 1) return;
    if (getScrollTop() <= 2) {
      startY = e.touches[0].clientY;
      pulling = true;
      readyToRefresh = false;
    } else {
      pulling = false;
    }
  }, { passive: true });

  document.addEventListener("touchmove", function(e) {
    if (!pulling || !e.touches || e.touches.length !== 1) return;
    var deltaY = e.touches[0].clientY - startY;
    if (deltaY > 12 && getScrollTop() <= 2) {
      var topPos = Math.min(-54 + deltaY * 0.55, 18);
      banner.classList.add("visible");
      banner.style.top = topPos + "px";
      if (deltaY >= threshold) {
        readyToRefresh = true;
        banner.textContent = "⬆️ Release to refresh";
      } else {
        readyToRefresh = false;
        banner.textContent = "⬇️ Pull down to refresh";
      }
    }
  }, { passive: true });

  function hideBanner(delay) {
    setTimeout(function() {
      banner.style.top = "-54px";
      banner.classList.remove("visible");
      banner.textContent = "⬇️ Pull down to refresh";
    }, delay || 250);
  }

  document.addEventListener("touchend", function() {
    if (!pulling) return;
    pulling = false;
    if (readyToRefresh) {
      banner.textContent = "🔄 Refreshing...";
      banner.style.top = "16px";
      banner.classList.add("visible");
      try { pullRefreshCurrentTab(); } catch (err) {}
      hideBanner(650);
    } else {
      hideBanner(60);
    }
  }, { passive: true });
}

function getLocalTodayString() {
  var now = new Date();
  var year = now.getFullYear();
  var month = String(now.getMonth() + 1).padStart(2, '0');
  var day = String(now.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function renderTodayCounters() {
  var today = getLocalTodayString();
  var list = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var count = 0, cashSum = 0, onlineSum = 0;
  for (var i = 0; i < list.length; i++) {
    var b = list[i];
    if (b.cancelled) continue;
    var bDate = (b.date || today).slice(0, 10);
    if (bDate === today) {
      count++;
      var gt = parseFloat(b.grandTotal || 0) || 0;
      if (b.splitDetail) {
        cashSum += parseFloat(b.splitDetail.cash || 0) || 0;
        onlineSum += parseFloat(b.splitDetail.online || 0) || 0;
      } else if ((b.payMode || "").toLowerCase() === "online") {
        onlineSum += gt;
      } else {
        cashSum += gt;
      }
    }
  }
  if (document.getElementById("cntTodayBills")) document.getElementById("cntTodayBills").textContent = String(count);
  if (document.getElementById("cntTodayCash")) document.getElementById("cntTodayCash").textContent = "₹" + Math.round(cashSum);
  if (document.getElementById("cntTodayOnline")) document.getElementById("cntTodayOnline").textContent = "₹" + Math.round(onlineSum);
}

function saveDraftBill() {
  try {
    var items = [];
    document.querySelectorAll("#mList .ibox").forEach(function(r) {
      items.push({
        name: r.querySelector(".sm-input") ? r.querySelector(".sm-input").value : "",
        batch: r.querySelector(".sbatch") ? r.querySelector(".sbatch").value : "",
        strips: r.querySelector(".sstrip") ? r.querySelector(".sstrip").value : "0",
        tabs: r.querySelector(".stab") ? r.querySelector(".stab").value : "0"
      });
    });
    var draft = {
      date: document.getElementById("pD").value,
      mobile: document.getElementById("pMb").value,
      patientName: document.getElementById("pNm").value,
      payMode: document.getElementById("payModeSel").value,
      paidTo: document.getElementById("paidToSel").value,
      splitCash: document.getElementById("splitCashAmt") ? document.getElementById("splitCashAmt").value : "",
      splitOnline: document.getElementById("splitOnlineAmt") ? document.getElementById("splitOnlineAmt").value : "",
      doctor: document.getElementById("docSel").value,
      discPreset: document.getElementById("discountPresetSel").value,
      customDisc: document.getElementById("customDiscountPct").value,
      consultSel: document.getElementById("consultSel").value,
      consultCustom: document.getElementById("consultCustomAmt").value,
      extraType: document.getElementById("extraType").value,
      extraName: document.getElementById("extraCustomName").value,
      extraAmt: document.getElementById("extraCustomAmt").value,
      roundOff: roundOffEnabled,
      items: items
    };
    localStorage.setItem("mahajan_bill_draft", JSON.stringify(draft));
  } catch (e) {}
}

function checkDraftBanner() {
  try {
    var raw = localStorage.getItem("mahajan_bill_draft");
    var banner = document.getElementById("draftBanner");
    if (!raw || !banner) return;
    var d = JSON.parse(raw);
    var hasContent = (d.patientName && d.patientName.trim()) || (d.mobile && d.mobile.trim()) ||
      (d.items && d.items.some(function(it) { return it.name && it.name.trim(); }));
    banner.style.display = hasContent ? "flex" : "none";
  } catch (e) {}
}

function restoreDraftBill() {
  try {
    var raw = localStorage.getItem("mahajan_bill_draft");
    if (!raw) return;
    var d = JSON.parse(raw);
    if (d.date) document.getElementById("pD").value = d.date;
    document.getElementById("pMb").value = d.mobile || "";
    document.getElementById("pNm").value = d.patientName || "";
    document.getElementById("payModeSel").value = d.payMode || "Cash";
    onPaymentModeChange();
    document.getElementById("paidToSel").value = d.paidTo || "";
    if (document.getElementById("splitCashAmt")) document.getElementById("splitCashAmt").value = d.splitCash || "";
    if (document.getElementById("splitOnlineAmt")) document.getElementById("splitOnlineAmt").value = d.splitOnline || "";
    if (d.doctor) document.getElementById("docSel").value = d.doctor;
    document.getElementById("discountPresetSel").value = d.discPreset || "10";
    onDiscountPresetChange();
    document.getElementById("customDiscountPct").value = d.customDisc || "";
    document.getElementById("consultSel").value = d.consultSel || "0";
    document.getElementById("consultCustomAmt").value = d.consultCustom || "";
    document.getElementById("extraType").value = d.extraType || "none";
    document.getElementById("extraCustomName").value = d.extraName || "";
    document.getElementById("extraCustomAmt").value = d.extraAmt || "";
    roundOffEnabled = !!d.roundOff;

    document.getElementById("mList").innerHTML = "";
    rCount = 0;
    if (d.items && d.items.length) {
      d.items.forEach(function(it) {
        aRow();
        var row = document.getElementById("r_" + rCount);
        if (row) {
          row.querySelector(".sm-input").value = it.name || "";
          onM(rCount, it.batch || "");
          row.querySelector(".sstrip").value = it.strips || "0";
          row.querySelector(".stab").value = it.tabs || "0";
          cRow(rCount);
        }
      });
    } else {
      aRow();
    }
    cTot();
    document.getElementById("draftBanner").style.display = "none";
  } catch (e) {}
}

function clearDraftBill() {
  try { localStorage.removeItem("mahajan_bill_draft"); } catch (e) {}
  var b = document.getElementById("draftBanner");
  if (b) b.style.display = "none";
}

// ==========================================
// 2. STOCK LOADING, FILTER CHIPS, EXPIRY & MR ORDER
// ==========================================
function loadStock() {
  document.getElementById("cStock").innerHTML = "<p style='text-align:center;color:var(--text-muted);font-weight:600;'>Loading stock data...</p>";
  callApi("fetchMasterStock", null)
    .then(function(r) {
      mData = r || [];
      try { localStorage.setItem("mahajan_cached_stock", JSON.stringify(mData)); } catch (e) {}
      pDrop(mData);
      renderFilteredStock();
    })
    .catch(function(err) {
      var cached = [];
      try { cached = JSON.parse(localStorage.getItem("mahajan_cached_stock") || "[]"); } catch (e) {}
      if (cached && cached.length) {
        mData = cached;
        pDrop(mData);
        renderFilteredStock();
        document.getElementById("cStock").insertAdjacentHTML("afterbegin", "<div class='alert-box alert-warn'>⚠️ Showing offline cached stock (" + err.message + ")</div>");
      } else {
        document.getElementById("cStock").innerHTML = "<p style='color:red;text-align:center;font-weight:bold;'>Error: " + err.message + "</p>";
      }
    });
}

function parseExpiryDate(expStr) {
  if (!expStr) return null;
  var s = String(expStr).trim();
  if (!s || s === "-") return null;
  var d = new Date(s);
  if (!isNaN(d.getTime())) return d;
  // Handle MM/YY or MM/YYYY or Mon-YY
  var mmyy = s.match(/^(\d{1,2})[\/\-](\d{2,4})$/);
  if (mmyy) {
    var mo = parseInt(mmyy[1], 10);
    var yr = parseInt(mmyy[2], 10);
    if (yr < 100) yr += 2000;
    return new Date(yr, mo, 0);
  }
  return null;
}

function getExpiryBadgeHtml(expiryStr) {
  var dt = parseExpiryDate(expiryStr);
  if (!dt) return "";
  var now = new Date();
  var diffDays = Math.ceil((dt - now) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) {
    return "<span class='badge' style='background:#fee2e2;color:#b91c1c;'>⛔ Expired (" + expiryStr + ")</span>";
  }
  if (diffDays <= 60) {
    return "<span class='badge' style='background:#ffedd5;color:#c2410c;'>⚠️ Expiring Soon (" + diffDays + "d | " + expiryStr + ")</span>";
  }
  return "";
}

function isExpiringSoonOrExpired(m) {
  var dt = parseExpiryDate(m.expiry);
  if (!dt) return false;
  var diffDays = Math.ceil((dt - new Date()) / (1000 * 60 * 60 * 24));
  return diffDays <= 60;
}

function setStockFilter(filterKey) {
  currentStockFilter = filterKey;
  document.querySelectorAll("#stockFilterChips .chip").forEach(function(ch) {
    ch.className = "chip" + (ch.getAttribute("data-filter") === filterKey ? " active" : "");
  });
  renderFilteredStock();
}

function renderFilteredStock() {
  var q = (document.getElementById("tSrch").value || "").toLowerCase().trim();
  var dVal = document.getElementById("dMed").value || "";
  var list = [];

  for (var i = 0; i < mData.length; i++) {
    var m = mData[i];
    if (dVal && m.name !== dVal) continue;
    if (q && (m.name || "").toLowerCase().indexOf(q) === -1 && (m.rack || m.shelf || "").toLowerCase().indexOf(q) === -1) continue;

    var isDisc = (m.discontinue && m.discontinue.toString().toLowerCase() === 'yes');
    var numStk = (m.numStock !== undefined) ? parseFloat(m.stock || m.numStock || 0) : parseFloat(m.stock || 0);
    var stockDisp = m.stockStr || m.stock || "0";
    var isSoldOut = (stockDisp === "0" || stockDisp === "" || stockDisp.toLowerCase().indexOf("sold out") > -1 || numStk <= 0);
    var isLow = (m.status && m.status.toUpperCase().indexOf("LOW") > -1) || (!isSoldOut && numStk > 0 && numStk <= 5);
    var isExp = isExpiringSoonOrExpired(m);

    if (currentStockFilter === "low") {
      if (isDisc || !isLow) continue;
    } else if (currentStockFilter === "expiring") {
      if (isDisc || !isExp) continue;
    } else if (currentStockFilter === "out") {
      if (!isSoldOut) continue;
    } else {
      // "all": hide out-of-stock discontinued medicines; show discontinued with stock until depleted
      if (isDisc && isSoldOut) continue;
    }
    list.push(m);
  }
  rCards(list);
}

function pDrop(l) {
  var d = document.getElementById("dMed");
  var datalist = document.getElementById("medDatalist");
  d.innerHTML = "<option value=''>-- Select medicine from list --</option>";
  if (datalist) datalist.innerHTML = "";

  for (var i = 0; i < l.length; i++) {
    var item = l[i];
    var isDisc = (item.discontinue && item.discontinue.toString().toLowerCase() === 'yes');
    var numStk = (item.numStock !== undefined) ? item.numStock : parseFloat(item.stock || 0);
    var stockDisp = item.stockStr || item.stock || "0";
    var isSoldOut = (stockDisp === "0" || stockDisp === "" || stockDisp.toLowerCase().indexOf("sold out") > -1);
    var hasStock = !isSoldOut && numStk > 0;

    if (!isDisc || (isDisc && hasStock)) {
      var label = item.name + " (" + item.mrp + ")" + (isDisc ? " [Discontinued]" : "");
      var o = document.createElement("option");
      o.value = item.name;
      o.textContent = label;
      d.appendChild(o);

      if (datalist && hasStock) {
        var o3 = document.createElement("option");
        o3.value = item.name;
        o3.label = item.mrp + (isDisc ? " [Discontinued]" : "");
        datalist.appendChild(o3);
      }
    }
  }
  refreshStockInMedicineSelects();
}

function rCards(l) {
  var c = document.getElementById("cStock");
  if (!l || !l.length) {
    c.innerHTML = "<p style='text-align:center;color:var(--text-muted);font-weight:600;'>No medicines found for this filter</p>";
    return;
  }
  var h = "";
  for (var i = 0; i < l.length; i++) {
    var m = l[i];
    var isDisc = (m.discontinue && m.discontinue.toString().toLowerCase() === 'yes');
    var numStk = (m.numStock !== undefined) ? parseFloat(m.numStock || m.stock || 0) : parseFloat(m.stock || 0);
    var stockDisp = m.stockStr || m.stock || "0";
    var isSoldOut = (stockDisp === "0" || stockDisp === "" || stockDisp.toLowerCase().indexOf("sold out") > -1 || numStk <= 0);
    var isLow = (m.status && m.status.toUpperCase().indexOf("LOW") > -1) || (!isSoldOut && numStk > 0 && numStk <= 5);
    var isExp = isExpiringSoonOrExpired(m);

    if (currentStockFilter === "all" && isSoldOut && !isLow && !isExp) continue;

    var cardClass = "scard";
    if (isDisc) cardClass += " disc";
    else if (isExp) cardClass += " exp";
    else if (isLow) cardClass += " low";

    var rackTag = m.rack || m.shelf || m.location || "";
    var safeMedName = (m.name || "").replace(/'/g, "\\'").replace(/"/g, "&quot;");
    var checkedAttr = selectedMrItems[m.name] ? "checked" : "";

    h += "<div class='" + cardClass + "'>";
    h += "<div style='display:flex;justify-content:space-between;align-items:flex-start;gap:6px;'>";
    h += "<div style='font-weight:bold;font-size: 1rem;'>" + (isDisc ? "⚠️ [Discontinued] " : "") + m.name + "</div>";
    h += "<label style='display:flex;align-items:center;gap:4px;margin:0;font-size: 0.79rem;cursor:pointer;white-space:nowrap;'><input type='checkbox' style='width:auto;margin:0;' " + checkedAttr + " onchange='toggleMrOrderItem(\"" + safeMedName + "\", this.checked)'> MR Order</label>";
    h += "</div>";
    h += "<div style='font-size: 0.86rem;font-weight:bold;color:var(--primary);margin-top:2px;'>📦 Stock: " + stockDisp + (rackTag ? " &nbsp;|&nbsp; 📍 Rack: " + rackTag : "") + "</div>";
    h += "<div style='font-size: 0.79rem;color:var(--text-muted);margin-top:2px;'>🏷️ Batch: " + (m.batch || "-") + " | 📅 Exp: " + (m.expiry || "-") + " | 💰 MRP: " + (m.mrp || "-") + "</div>";

    if (isDisc) {
      h += "<span class='badge' style='background:#ffedd5;color:#c2410c;'>⚠️ Discontinued (Stock Remaining)</span>";
    } else if (isSoldOut) {
      h += "<span class='badge' style='background:#fee2e2;color:#b91c1c;'>Out of Stock</span>";
    } else {
      h += "<span class='badge' style='background:" + (isLow ? "#fef3c7;color:#b45309" : "#dcfce7;color:#15803d") + "'>" + (m.status || (isLow ? "LOW STOCK" : "IN STOCK")) + "</span>";
    }
    h += getExpiryBadgeHtml(m.expiry);

    h += "<div class='card-actions'>";
    h += "<button type='button' class='mini-btn' style='background:#16a34a;' onclick='quickAddToBill(\"" + safeMedName + "\")'>➕ Bill Mein Jodein</button>";
    h += "<button type='button' class='mini-btn' style='background:#2563eb;' onclick='quickRestockMed(\"" + safeMedName + "\")'>📥 Stock-In</button>";
    h += "</div>";
    h += "</div>";
  }
  c.innerHTML = (h === "") ? "<p style='text-align:center;color:var(--text-muted);font-weight:600;'>No active stock available</p>" : h;
  updateMrOrderBar();
}

function toggleMrOrderItem(medName, checked) {
  if (checked) selectedMrItems[medName] = true;
  else delete selectedMrItems[medName];
  updateMrOrderBar();
}

function updateMrOrderBar() {
  var keys = Object.keys(selectedMrItems);
  var bar = document.getElementById("mrOrderBar");
  var cnt = document.getElementById("mrSelectedCount");
  if (!bar || !cnt) return;
  cnt.textContent = String(keys.length);
  bar.style.display = keys.length > 0 ? "block" : "none";
}

function sendMrOrderWhatsApp() {
  var keys = Object.keys(selectedMrItems);
  if (!keys.length) { alert("Pehle kam se kam 1 medicine par MR Order tick karein!"); return; }
  var lines = ["Hello MR, please share order/stock availability for Mahajan E.N.T. Clinic:", ""];
  for (var i = 0; i < keys.length; i++) {
    var med = mData.find(function(x) { return x.name === keys[i]; });
    var stk = med ? (med.stockStr || med.stock || "") : "";
    lines.push((i + 1) + ". " + keys[i] + (stk ? " (Current Stock: " + stk + ")" : ""));
  }
  var url = "https://wa.me/?text=" + encodeURIComponent(lines.join("\n"));
  window.open(url, "_blank");
}

function quickAddToBill(medName) {
  swTab("b");
  var rows = document.querySelectorAll("#mList .ibox");
  var targetRow = null;
  for (var i = 0; i < rows.length; i++) {
    var inp = rows[i].querySelector(".sm-input");
    if (inp && !inp.value.trim()) { targetRow = rows[i]; break; }
  }
  if (!targetRow) {
    aRow();
    targetRow = document.getElementById("r_" + rCount);
  }
  if (targetRow) {
    targetRow.querySelector(".sm-input").value = medName;
    var idNum = parseInt(targetRow.id.replace("r_", ""), 10);
    onM(idNum);
    saveDraftBill();
  }
}

function quickRestockMed(medName) {
  swTab("i");
  swSub("new");
  var sel = document.querySelector("#multiStockRows .si-med");
  if (sel) {
    sel.value = medName;
    checkPreviousRateAlert(medName);
  }
}

function fStock() {
  document.getElementById("dMed").value = "";
  renderFilteredStock();
}

function pMed() {
  document.getElementById("tSrch").value = "";
  renderFilteredStock();
}

// Voice Search
function startVoiceSearch(inputId) {
  var SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    alert("Is browser mein Voice Search support nahi hai. Chrome/Opera ka latest version use karein.");
    return;
  }
  var rec = new SpeechRecognition();
  rec.lang = "en-IN";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.onresult = function(event) {
    var spoken = event.results[0][0].transcript || "";
    var inp = document.getElementById(inputId);
    if (inp) {
      inp.value = spoken;
      if (inputId === "tSrch") fStock();
    }
  };
  rec.onerror = function(e) {
    alert("Voice search error: " + (e.error || "try again"));
  };
  rec.start();
}

// ==========================================
// 3. BILLING ROWS: FEFO BATCH + STRIP + EXTRA TABLETS + WARNINGS
// ==========================================
function findMatchingMedicines(name) {
  var q = (name || "").toLowerCase().trim();
  if (!q) return [];
  return mData.filter(function(m) { return (m.name || "").toLowerCase() === q; });
}

function selectFefoBatch(matches, preferredBatch) {
  if (!matches || !matches.length) return null;
  if (preferredBatch) {
    var exact = matches.find(function(x) { return String(x.batch || "") === String(preferredBatch); });
    if (exact) return exact;
  }
  // FEFO: earliest expiry first
  var sorted = matches.slice().sort(function(a, b) {
    var da = parseExpiryDate(a.expiry);
    var db = parseExpiryDate(b.expiry);
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return da - db;
  });
  return sorted[0];
}

function aRow() {
  rCount++;
  var c = document.getElementById("mList");
  var d = document.createElement("div");
  d.className = "ibox";
  d.id = "r_" + rCount;
  var opts = "";
  for (var j = 0; j <= 30; j++) opts += "<option value='" + j + "'>" + j + "</option>";

  d.innerHTML = (rCount > 1 ? "<button class='bdel' onclick='delR(" + rCount + "); saveDraftBill();'>×</button>" : "") +
    "<label>Type or Select Medicine Name:</label>" +
    "<input type='text' list='medDatalist' class='sm-input' placeholder='Type medicine name...' onchange='onM(" + rCount + "); saveDraftBill();' oninput='onM(" + rCount + "); saveDraftBill();'>" +
    "<label style='margin-top:6px;'>🏷️ Batch (FEFO Auto-Selected):</label>" +
    "<select class='sbatch' onchange='onBatchChange(" + rCount + "); saveDraftBill();'><option value=''>-- Auto FEFO --</option></select>" +
    "<div class='g3'>" +
      "<div><label>Strips:</label><select class='sstrip' onchange='cRow(" + rCount + "); saveDraftBill();'>" + opts.replace("<option value='0'>0</option>", "<option value='0'>0</option>") + "</select></div>" +
      "<div><label>Loose Tabs:</label><select class='stab' onchange='cRow(" + rCount + "); saveDraftBill();'>" + opts + "</select></div>" +
      "<div><label>Amount:</label><input type='text' class='ta' readonly style='background:var(--surface-soft);font-weight:bold;'></div>" +
    "</div>" +
    "<div id='bt_" + rCount + "' style='font-size: 0.79rem;color:var(--primary);font-weight:bold;margin-top:4px;'></div>" +
    "<div id='rw_" + rCount + "' style='font-size: 0.79rem;font-weight:800;margin-top:3px;'></div>";
  c.appendChild(d);
  // Default both Strips and Loose Tabs to 0 so user can choose manually
  d.querySelector(".sstrip").value = "0";
  d.querySelector(".stab").value = "0";
}

function delR(id) {
  var e = document.getElementById("r_" + id);
  if (e) e.remove();
  checkDuplicateAndStockWarnings();
  cTot();
}

function onM(id, preferredBatch) {
  var r = document.getElementById("r_" + id);
  if (!r) return;
  var s = r.querySelector(".sm-input").value.trim();
  var matches = findMatchingMedicines(s);
  var batchSel = r.querySelector(".sbatch");
  var infoDiv = document.getElementById("bt_" + id);

  batchSel.innerHTML = "";
  if (matches.length > 0) {
    var fefo = selectFefoBatch(matches, preferredBatch);
    matches.forEach(function(m) {
      var opt = document.createElement("option");
      opt.value = m.batch || "";
      opt.textContent = (m.batch || "No Batch") + " | Exp: " + (m.expiry || "-") + " | MRP: " + (m.mrp || "-");
      if (fefo && m === fefo) opt.selected = true;
      batchSel.appendChild(opt);
    });
    var chosen = fefo || matches[0];
    var isDisc = (chosen.discontinue && chosen.discontinue.toString().toLowerCase() === 'yes');
    infoDiv.textContent = "🏷️ Batch: " + (chosen.batch || "-") + " | 📅 Exp: " + (chosen.expiry || "-") + " | 💰 MRP: " + (chosen.mrp || "-") + (chosen.tabs > 1 ? " | " + chosen.tabs + " Tab/Strip" : "") + (isDisc ? " [Discontinued]" : "");
    var tabsPerUnit = parseFloat(chosen.tabs || 1) || 1;
    var stripSel = r.querySelector(".sstrip");
    var tabSel = r.querySelector(".stab");
    if (tabsPerUnit <= 1) {
      if (stripSel && stripSel.value === "0" && (!tabSel || tabSel.value === "0")) {
        stripSel.value = "1";
      }
    }
  } else {
    batchSel.innerHTML = "<option value=''>-- No batch --</option>";
    infoDiv.textContent = "";
  }
  cRow(id);
  checkDuplicateAndStockWarnings();
}

function onBatchChange(id) {
  var r = document.getElementById("r_" + id);
  if (!r) return;
  var s = r.querySelector(".sm-input").value.trim();
  var bVal = r.querySelector(".sbatch").value;
  var matches = findMatchingMedicines(s);
  var m = matches.find(function(x) { return String(x.batch || "") === String(bVal); }) || matches[0];
  var infoDiv = document.getElementById("bt_" + id);
  if (m) {
    var isDisc = (m.discontinue && m.discontinue.toString().toLowerCase() === 'yes');
    infoDiv.textContent = "🏷️ Batch: " + (m.batch || "-") + " | 📅 Exp: " + (m.expiry || "-") + " | 💰 MRP: " + (m.mrp || "-") + (m.tabs > 1 ? " | " + m.tabs + " Tab/Strip" : "") + (isDisc ? " [Discontinued]" : "");
  }
  cRow(id);
  checkDuplicateAndStockWarnings();
}

function getSelectedMedObject(row) {
  var s = row.querySelector(".sm-input").value.trim();
  var bVal = row.querySelector(".sbatch") ? row.querySelector(".sbatch").value : "";
  var matches = findMatchingMedicines(s);
  if (!matches.length) return null;
  if (bVal) {
    var ex = matches.find(function(x) { return String(x.batch || "") === String(bVal); });
    if (ex) return ex;
  }
  return selectFefoBatch(matches);
}

function cRow(id) {
  var r = document.getElementById("r_" + id);
  if (!r) return;
  var m = getSelectedMedObject(r);
  var strips = parseInt(r.querySelector(".sstrip").value || 0, 10);
  var extraTabs = parseInt(r.querySelector(".stab").value || 0, 10);

  var stripRate = m ? (parseFloat(m.price || 0) || 0) : 0;
  var tabsPerStrip = (m && parseFloat(m.tabs) > 1) ? parseFloat(m.tabs) : 1;
  var tabRate = (m && tabsPerStrip > 1) ? (stripRate / tabsPerStrip) : stripRate;

  var amt = (strips * stripRate) + (extraTabs * tabRate);
  r.querySelector(".ta").value = "₹" + amt.toFixed(2);
  cTot();
}

function checkDuplicateAndStockWarnings() {
  var rows = document.querySelectorAll("#mList .ibox");
  var nameCountMap = {};
  rows.forEach(function(r) {
    var nm = (r.querySelector(".sm-input").value || "").trim().toLowerCase();
    if (nm) nameCountMap[nm] = (nameCountMap[nm] || 0) + 1;
  });

  var warnings = [];
  rows.forEach(function(r, idx) {
    var rw = r.querySelector("[id^='rw_']");
    if (rw) rw.innerHTML = "";
    var nmRaw = r.querySelector(".sm-input").value.trim();
    if (!nmRaw) return;
    var nmLow = nmRaw.toLowerCase();
    var m = getSelectedMedObject(r);
    var strips = parseInt(r.querySelector(".sstrip").value || 0, 10);
    var extraTabs = parseInt(r.querySelector(".stab").value || 0, 10);
    var tabsPerStrip = (m && parseFloat(m.tabs) > 1) ? parseFloat(m.tabs) : 1;
    var reqUnits = strips + (tabsPerStrip > 1 ? (extraTabs / tabsPerStrip) : extraTabs);

    var rowNotes = [];
    if (nameCountMap[nmLow] > 1) {
      rowNotes.push("⚠️ Duplicate medicine in bill");
    }
    if (m) {
      var avail = (m.numStock !== undefined) ? parseFloat(m.numStock) : parseFloat(m.stock || 0);
      if (!isNaN(avail) && reqUnits > avail) {
        rowNotes.push("⛔ Exceeds available stock (" + (m.stockStr || avail) + ")");
      }
    }
    if (rowNotes.length) {
      if (rw) rw.innerHTML = "<span style='color:#dc2626;'>" + rowNotes.join(" • ") + "</span>";
      warnings.push("Row #" + (idx + 1) + " (" + nmRaw + "): " + rowNotes.join(", "));
    }
  });

  var area = document.getElementById("billingAlertArea");
  if (!area) return;
  if (warnings.length) {
    area.innerHTML = "<div class='alert-box alert-err'>" + warnings.join("<br>") + "</div>";
  } else {
    area.innerHTML = "";
  }
}

// ==========================================
// 4. QUICK KITS, MEDICINE RETURN, DISCOUNT, SPLIT PAY & ROUND-OFF
// ==========================================
function applyMedicineKit(kitType) {
  var presets = {
    ear: ["Ofloxacin", "Ciprofloxacin"],
    throat: ["Azithromycin", "Paracetamol"],
    sinus: ["Levocetirizine", "Montelukast"]
  };
  var wanted = presets[kitType] || [];
  var added = 0;
  wanted.forEach(function(kw) {
    var found = mData.find(function(x) { return (x.name || "").toLowerCase().indexOf(kw.toLowerCase()) > -1; });
    if (found) {
      aRow();
      var row = document.getElementById("r_" + rCount);
      row.querySelector(".sm-input").value = found.name;
      onM(rCount);
      added++;
    }
  });
  if (!added) {
    alert("Master stock mein is kit ke naam se matching medicine nahi mili.");
  }
  cTot();
  saveDraftBill();
}

function toggleReturnSection() {
  var box = document.getElementById("returnSectionBox");
  if (!box) return;
  var show = (box.style.display === "none");
  box.style.display = show ? "block" : "none";
  if (show && document.querySelectorAll("#retList .ret-row").length === 0) {
    addReturnRow();
  }
}

function addReturnRow() {
  retCount++;
  var list = document.getElementById("retList");
  var div = document.createElement("div");
  div.className = "ret-row";
  div.id = "ret_" + retCount;
  div.style.cssText = "background:#ffffff;border:1px solid #fdba74;border-radius:8px;padding:8px;margin-top:6px;position:relative;";
  div.innerHTML = "<button type='button' class='bdel' onclick='delReturnRow(" + retCount + ")'>×</button>" +
    "<label style='color:#0f172a;margin-top:0;'>Returned Medicine:</label>" +
    "<input type='text' list='medDatalist' class='ret-med' placeholder='Medicine name...' oninput='cTot(); saveDraftBill();' onchange='cTot(); saveDraftBill();'>" +
    "<div class='g2' style='margin-top:4px;'>" +
      "<div><label style='color:#0f172a;'>Return Qty:</label><input type='number' class='ret-qty' min='1' value='1' oninput='cTot(); saveDraftBill();'></div>" +
      "<div><label style='color:#0f172a;'>Unit:</label><select class='ret-unit' onchange='cTot(); saveDraftBill();'><option value='Strip'>Strip</option><option value='Tablet'>Tablet</option></select></div>" +
    "</div>";
  list.appendChild(div);
}

function delReturnRow(id) {
  var el = document.getElementById("ret_" + id);
  if (el) el.remove();
  cTot();
  saveDraftBill();
}

function getReturnsTotal() {
  var totalRet = 0;
  var rows = document.querySelectorAll("#retList .ret-row");
  rows.forEach(function(r) {
    var nm = (r.querySelector(".ret-med").value || "").trim().toLowerCase();
    var q = parseFloat(r.querySelector(".ret-qty").value || 0) || 0;
    var u = r.querySelector(".ret-unit").value;
    if (!nm || q <= 0) return;
    var matches = findMatchingMedicines(nm);
    var m = selectFefoBatch(matches);
    if (m) {
      var price = parseFloat(m.price || 0) || 0;
      var tabs = parseFloat(m.tabs || 1) > 1 ? parseFloat(m.tabs) : 1;
      var rate = (u === "Tablet" && tabs > 1) ? (price / tabs) : price;
      totalRet += rate * q;
    }
  });
  return totalRet;
}

function onDiscountPresetChange() {
  var sel = document.getElementById("discountPresetSel");
  var cust = document.getElementById("customDiscountPct");
  if (!sel || !cust) return;
  cust.style.display = (sel.value === "custom") ? "block" : "none";
}

function getActiveDiscountPct() {
  var sel = document.getElementById("discountPresetSel");
  if (!sel) return 10;
  if (sel.value === "custom") {
    var v = parseFloat(document.getElementById("customDiscountPct").value);
    return isNaN(v) ? 0 : Math.max(0, Math.min(100, v));
  }
  return parseFloat(sel.value) || 0;
}

function onPaymentModeChange() {
  var mode = document.getElementById("payModeSel").value;
  var box = document.getElementById("splitPayBox");
  if (box) box.style.display = (mode === "Split") ? "block" : "none";
  cTot();
}

function toggleRoundOff() {
  roundOffEnabled = !roundOffEnabled;
  cTot();
  saveDraftBill();
}

function cTot() {
  var g = 0;
  var rows = document.querySelectorAll("#mList .ibox");
  for (var i = 0; i < rows.length; i++) {
    g += parseFloat((rows[i].querySelector(".ta").value || "0").replace("₹", "")) || 0;
  }

  var retAmt = getReturnsTotal();
  var retLine = document.getElementById("returnLine");
  if (retLine) {
    retLine.style.display = retAmt > 0 ? "flex" : "none";
    if (document.getElementById("lRet")) document.getElementById("lRet").textContent = "-₹" + retAmt.toFixed(2);
  }

  var baseMed = Math.max(0, g - retAmt);
  var discPct = getActiveDiscountPct();
  var d = baseMed * (discPct / 100);
  var mdFinal = baseMed - d;

  var consultSelVal = document.getElementById("consultSel").value;
  var consultBox = document.getElementById("consultInputBox");
  var consultVal = 0;
  if (consultSelVal === "custom") {
    if (consultBox) consultBox.style.display = "block";
    consultVal = parseFloat(document.getElementById("consultCustomAmt").value) || 0;
  } else {
    if (consultBox) consultBox.style.display = "none";
    consultVal = parseFloat(consultSelVal) || 0;
  }

  var consultLine = document.getElementById("consultLine");
  if (consultVal > 0) {
    consultLine.style.display = "flex";
    document.getElementById("lConsult").textContent = "₹" + consultVal.toFixed(2);
  } else {
    consultLine.style.display = "none";
  }

  var extraType = document.getElementById("extraType").value;
  var extraBox = document.getElementById("extraInputBox");
  var extraNameInput = document.getElementById("extraCustomName");
  var extraLine = document.getElementById("extraLine");
  var extraLabel = document.getElementById("lExtraLabel");
  var extraAmt = 0;

  if (extraType === "none") {
    extraBox.style.display = "none";
    extraNameInput.style.display = "none";
    extraLine.style.display = "none";
  } else {
    extraBox.style.display = "block";
    extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0;
    var displayLabel = "Extra Charges:";
    if (extraType === "fb_removal") { extraNameInput.style.display = "none"; displayLabel = "Foreign Body Removal:"; }
    else if (extraType === "ear_cleaning") { extraNameInput.style.display = "none"; displayLabel = "Ear Cleaning Charges:"; }
    else if (extraType === "laryngoscopy") { extraNameInput.style.display = "none"; displayLabel = "Laryngoscopy Charges:"; }
    else if (extraType === "custom") { extraNameInput.style.display = "block"; displayLabel = (extraNameInput.value.trim() || "Additional Charges") + ":"; }

    if (extraLabel) extraLabel.textContent = displayLabel;
    if (extraAmt > 0) {
      extraLine.style.display = "flex";
      document.getElementById("lExtra").textContent = "₹" + extraAmt.toFixed(2);
    } else {
      extraLine.style.display = "none";
    }
  }

  var rawGrand = mdFinal + consultVal + extraAmt;
  var roundedGrand = roundOffEnabled ? Math.round(rawGrand) : rawGrand;
  var diffRound = roundedGrand - rawGrand;

  var roundLine = document.getElementById("roundOffLine");
  if (roundLine) {
    roundLine.style.display = roundOffEnabled ? "flex" : "none";
    if (document.getElementById("lRoundOff")) {
      document.getElementById("lRoundOff").textContent = (diffRound >= 0 ? "+₹" : "-₹") + Math.abs(diffRound).toFixed(2);
    }
  }

  if (document.getElementById("lDscLabel")) {
    document.getElementById("lDscLabel").textContent = "Discount (" + discPct + "%):";
  }
  document.getElementById("lTot").textContent = "₹" + g.toFixed(2);
  document.getElementById("lDsc").textContent = "-₹" + d.toFixed(2);
  if (document.getElementById("lNetMed")) document.getElementById("lNetMed").textContent = "₹" + mdFinal.toFixed(2);
  document.getElementById("lGrd").textContent = "₹" + roundedGrand.toFixed(2);

  // Split payment helper
  if (document.getElementById("payModeSel").value === "Split") {
    var cAmt = parseFloat(document.getElementById("splitCashAmt").value) || 0;
    var oAmt = parseFloat(document.getElementById("splitOnlineAmt").value) || 0;
    var rem = roundedGrand - (cAmt + oAmt);
    var sh = document.getElementById("splitHint");
    if (sh) {
      sh.innerHTML = "Split Sum: ₹" + (cAmt + oAmt).toFixed(2) + " / Grand Total: ₹" + roundedGrand.toFixed(2) +
        (Math.abs(rem) > 0.01 ? " <span style='color:#dc2626;'>(Diff: ₹" + rem.toFixed(2) + ")</span>" : " <span style='color:#16a34a;'>(Matched ✓)</span>");
    }
  }
}

// ==========================================
// 5. REPEAT PATIENT AUTO-FILL, SHIFT DOCTOR & BILLS LOG
// ==========================================
function onPatientMobileInput() {
  var rawPhone = (document.getElementById("pMb").value || "").replace(/[^0-9]/g, "");
  var pastBox = document.getElementById("pastBillsBox");
  if (rawPhone.length < 6) {
    if (pastBox) pastBox.style.display = "none";
    return;
  }
  var logs = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var matches = logs.filter(function(b) {
    var pDigits = (b.mobile || "").replace(/[^0-9]/g, "");
    return pDigits && (pDigits.indexOf(rawPhone) > -1 || rawPhone.indexOf(pDigits) > -1);
  });

  if (matches.length) {
    var nmInp = document.getElementById("pNm");
    if (nmInp && !nmInp.value.trim() && matches[0].patientName) {
      nmInp.value = matches[0].patientName;
    }
    if (pastBox) {
      var h = "<div style='background:var(--surface-box);border:1px solid var(--border-color);border-radius:8px;padding:7px;font-size: 0.79rem;'>";
      h += "<b>📋 Past Bills (" + matches.length + "):</b> ";
      matches.slice(0, 4).forEach(function(m) {
        h += "<span style='display:inline-block;margin:2px 4px 2px 0;padding:2px 6px;background:var(--surface-soft);border-radius:5px;font-weight:700;'>" +
          (m.recNo || "-") + " • ₹" + parseFloat(m.grandTotal || 0).toFixed(0) +
          (m.pdfUrl ? " <a href='" + m.pdfUrl + "' target='_blank'>PDF</a>" : "") + "</span>";
      });
      h += "</div>";
      pastBox.innerHTML = h;
      pastBox.style.display = "block";
    }
  } else if (pastBox) {
    pastBox.style.display = "none";
  }
}

function autoSelectShiftDoctor() {
  var sel = document.getElementById("docSel");
  if (!sel) return;
  var hr = new Date().getHours();
  var target = (hr < 15) ? "jasjyot" : "gaurav";
  for (var i = 0; i < sel.options.length; i++) {
    var txt = (sel.options[i].value + " " + sel.options[i].text).toLowerCase();
    if (txt.indexOf(target) > -1) {
      sel.selectedIndex = i;
      break;
    }
  }
}

// ==========================================
// 6. BILL PREVIEW, SUBMIT & LOG (EDIT / CANCEL / RE-SEND)
// ==========================================
function openBillPreview() {
  checkDuplicateAndStockWarnings();
  var p = document.getElementById("pNm").value.trim();
  if (!p) { alert("Please enter patient name!"); return; }

  var its = [];
  var rows = document.querySelectorAll("#mList .ibox");
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var nm = r.querySelector(".sm-input").value.trim();
    var strips = parseInt(r.querySelector(".sstrip").value || 0, 10);
    var extraTabs = parseInt(r.querySelector(".stab").value || 0, 10);
    var a = parseFloat((r.querySelector(".ta").value || "0").replace("₹", "")) || 0;
    var m = getSelectedMedObject(r);

    if (nm && (strips > 0 || extraTabs > 0) && a > 0) {
      var isLooseOnly = (extraTabs > 0 && strips === 0);
      var qtyParts = [];
      if (strips > 0) qtyParts.push(strips + (strips === 1 ? " Strip" : " Strips"));
      if (extraTabs > 0) qtyParts.push(extraTabs + (extraTabs === 1 ? " Loose Tab" : " Loose Tabs"));
      var tabsPerStrip = (m && parseFloat(m.tabs) > 1) ? parseFloat(m.tabs) : 1;
      var stripRate = m ? (parseFloat(m.price || 0) || 0) : 0;
      var totalRawQty = isLooseOnly ? extraTabs : (strips + (tabsPerStrip > 1 ? (extraTabs / tabsPerStrip) : extraTabs));

      its.push({
        name: nm,
        batch: m ? (m.batch || "-") : "-",
        expiry: m ? (m.expiry || "-") : "-",
        qtyStr: qtyParts.join(" + "),
        rawQty: totalRawQty,
        qty: totalRawQty,
        strips: strips,
        extraTabs: extraTabs,
        looseTabs: extraTabs,
        unit: isLooseOnly ? "Tablet" : "Strip",
        rate: stripRate,
        amount: a
      });
    }
  }
  if (!its.length) { alert("Please select at least one medicine with quantity!"); return; }

  var payMode = document.getElementById("payModeSel").value;
  var grandText = (document.getElementById("lGrd").textContent || "0").replace("₹", "");
  var grandVal = parseFloat(grandText) || 0;
  var splitDetail = null;

  if (payMode === "Split") {
    var cAmt = parseFloat(document.getElementById("splitCashAmt").value) || 0;
    var oAmt = parseFloat(document.getElementById("splitOnlineAmt").value) || 0;
    if (Math.abs((cAmt + oAmt) - grandVal) > 0.01) {
      alert("Split payment (Cash + Online = ₹" + (cAmt + oAmt).toFixed(2) + ") Grand Total (₹" + grandVal.toFixed(2) + ") ke barabar hona chahiye!");
      return;
    }
    splitDetail = { cash: cAmt, online: oAmt };
  }

  var consultSelVal = document.getElementById("consultSel").value;
  var consultVal = (consultSelVal === "custom") ? (parseFloat(document.getElementById("consultCustomAmt").value) || 0) : (parseFloat(consultSelVal) || 0);
  var extraType = document.getElementById("extraType").value;
  var extraAmt = 0, extraName = "";
  if (extraType === "fb_removal") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = "Foreign Body Removal"; }
  else if (extraType === "ear_cleaning") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = "Ear Cleaning Charges"; }
  else if (extraType === "laryngoscopy") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = "Laryngoscopy Charges"; }
  else if (extraType === "custom") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = document.getElementById("extraCustomName").value.trim() || "Additional Charges"; }

  var retAmt = getReturnsTotal();
  var discPct = getActiveDiscountPct();

  var calcMedTotal = its.reduce(function(sum, x) { return sum + (parseFloat(x.amount || 0) || 0); }, 0);
  var calcBaseMed = Math.max(0, calcMedTotal - retAmt);
  var calcDisc = calcBaseMed * (discPct / 100);
  var calcNetMed = calcBaseMed - calcDisc;
  var calcRawGrand = calcNetMed + consultVal + extraAmt;
  var calcFinalGrand = roundOffEnabled ? Math.round(calcRawGrand) : calcRawGrand;
  var calcRoundOffDiff = roundOffEnabled ? Number((calcFinalGrand - calcRawGrand).toFixed(2)) : 0;

  currentBillPayload = {
    recNo: document.getElementById("rNo").value,
    date: document.getElementById("pD").value,
    patientName: p,
    mobile: document.getElementById("pMb").value.trim(),
    payMode: payMode,
    splitDetail: splitDetail,
    paidTo: document.getElementById("paidToSel").value,
    doctor: document.getElementById("docSel").value,
    discountPct: discPct,
    returnAmount: retAmt,
    roundOff: roundOffEnabled,
    rawGrand: Number(calcRawGrand.toFixed(2)),
    roundOffDiff: calcRoundOffDiff,
    grandTotal: Number(calcFinalGrand.toFixed(2)),
    consultAmount: consultVal,
    extraName: extraName,
    extraAmount: extraAmt,
    items: its
  };

  var html = "<p><b>Receipt:</b> " + currentBillPayload.recNo + " | <b>Date:</b> " + currentBillPayload.date + "</p>";
  html += "<p><b>Patient:</b> " + currentBillPayload.patientName + " (" + (currentBillPayload.mobile || "No Mobile") + ")</p>";
  html += "<p><b>Payment:</b> " + currentBillPayload.payMode +
    (splitDetail ? " (Cash ₹" + splitDetail.cash.toFixed(2) + " + Online ₹" + splitDetail.online.toFixed(2) + ")" : "") +
    " | <b>Dr:</b> " + (currentBillPayload.doctor || "None") + "</p>";
  html += "<table class='preview-table'><thead><tr><th>Item</th><th>Qty</th><th>Amt</th></tr></thead><tbody>";
  var medTotal = 0;
  for (var k = 0; k < its.length; k++) {
    html += "<tr><td>" + its[k].name + " <span style='font-size: 0.72rem;color:var(--text-muted);'>(" + its[k].batch + ")</span></td><td>" + its[k].qtyStr + "</td><td>₹" + its[k].amount.toFixed(2) + "</td></tr>";
    medTotal += its[k].amount;
  }
  html += "</tbody></table>";

  var baseMed = Math.max(0, medTotal - retAmt);
  var discount = baseMed * (discPct / 100);
  var netMedTotal = baseMed - discount;
  var rawGrand = netMedTotal + consultVal + extraAmt;
  var grand = roundOffEnabled ? Math.round(rawGrand) : rawGrand;

  html += "<div style='margin-top:8px;background:var(--surface-box);padding:8px;border-radius:8px;'>";
  html += "<div>Medicine Subtotal: ₹" + medTotal.toFixed(2) + "</div>";
  if (retAmt > 0) html += "<div style='color:#ea580c;'>Medicine Return: -₹" + retAmt.toFixed(2) + "</div>";
  html += "<div style='color:#dc2626;'>Discount (" + discPct + "%): -₹" + discount.toFixed(2) + "</div>";
  html += "<div style='color:#16a34a;font-weight:bold;'>Net Medicine Total: ₹" + netMedTotal.toFixed(2) + "</div>";
  if (consultVal > 0) html += "<div style='color:#2563eb;'>Consultation: ₹" + consultVal.toFixed(2) + "</div>";
  if (extraAmt > 0 && extraName) html += "<div style='color:#d97706;'>" + extraName + ": ₹" + extraAmt.toFixed(2) + "</div>";
  if (roundOffEnabled) html += "<div style='color:var(--text-muted);'>Round-Off Applied</div>";
  html += "<div style='font-size: 1rem;font-weight:bold;color:#16a34a;margin-top:4px;'>Grand Total: ₹" + grand.toFixed(2) + "</div></div>";

  document.getElementById("previewBody").innerHTML = html;
  document.getElementById("previewModal").style.display = "flex";
}

function closeBillPreview() {
  document.getElementById("previewModal").style.display = "none";
}

function confirmBillSubmit() {
  if (!currentBillPayload) return;
  var submittedPayload = JSON.parse(JSON.stringify(currentBillPayload));
  closeBillPreview();
  var btn = document.getElementById("bPreview");
  btn.disabled = true;
  btn.textContent = "⏳ Generating Bill & Updating Sales Sheet...";
  document.getElementById("stArea").innerHTML = "";

  callApi("generatePatientReceiptPdf", submittedPayload)
    .then(function(res) {
      btn.disabled = false;
      btn.textContent = "📄 Preview Bill";
      lastGeneratedReceipt = res;
      recordBillInLog(res, submittedPayload);
      clearDraftBill();

      var gtFinal = res.grandTotal || submittedPayload.grandTotal || 0;
      var areaHtml = "<p style='color:#15803d;font-weight:bold;margin-bottom:8px;'>" + (res.msg || "Bill Saved!") + "</p>" +
        "<div style='display:flex;gap:6px;justify-content:center;align-items:center;margin-top:6px;flex-wrap:wrap;'>" +
        (res.pdfUrl ? "<a href='" + res.pdfUrl + "' target='_blank' style='padding:10px 14px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold;font-size: 0.86rem;display:inline-block;'>📥 View / Print PDF</a>" : "") +
        "<button type='button' class='bsub btn-wa' onclick='sendWhatsAppNow(\"" + (res.mobile || submittedPayload.mobile || "") + "\", \"" + (res.pdfUrl || "") + "\", \"" + (res.fileId || "") + "\", \"" + (res.recNo || submittedPayload.recNo || "") + "\", \"" + (res.patientName || submittedPayload.patientName || "").replace(/'/g, "\\'") + "\", " + gtFinal + ")' style='margin:0;width:auto;padding:10px 14px;font-size: 0.86rem;'>📱 Send on WhatsApp</button>" +
        "</div>";

      document.getElementById("stArea").innerHTML = areaHtml;

      resetBillForm();
      loadStock();
    })
    .catch(function(err) {
      btn.disabled = false;
      btn.textContent = "📄 Preview Bill";
      document.getElementById("stArea").innerHTML = "<p style='color:red;'>Error: " + err.message + "</p>";
    });
}

function resetBillForm() {
  var t = getLocalTodayString();
  document.getElementById("pD").value = t;
  document.getElementById("inDate").value = t;
  document.getElementById("rNo").value = "INV-" + Math.floor(1000 + Math.random() * 9000);
  document.getElementById("pNm").value = "";
  document.getElementById("pMb").value = "";
  if (document.getElementById("pastBillsBox")) document.getElementById("pastBillsBox").style.display = "none";
  document.getElementById("payModeSel").value = "Cash";
  onPaymentModeChange();
  if (document.getElementById("splitCashAmt")) document.getElementById("splitCashAmt").value = "";
  if (document.getElementById("splitOnlineAmt")) document.getElementById("splitOnlineAmt").value = "";
  autoSelectShiftDoctor();
  document.getElementById("discountPresetSel").value = "10";
  onDiscountPresetChange();
  document.getElementById("customDiscountPct").value = "";
  document.getElementById("consultSel").value = "0";
  if (document.getElementById("consultInputBox")) document.getElementById("consultInputBox").style.display = "none";
  if (document.getElementById("consultCustomAmt")) document.getElementById("consultCustomAmt").value = "";
  document.getElementById("extraType").value = "none";
  document.getElementById("extraInputBox").style.display = "none";
  document.getElementById("extraCustomName").value = "";
  document.getElementById("extraCustomName").style.display = "none";
  document.getElementById("extraCustomAmt").value = "";
  document.getElementById("retList").innerHTML = "";
  document.getElementById("returnSectionBox").style.display = "none";
  roundOffEnabled = false;
  document.getElementById("mList").innerHTML = "";
  rCount = 0;
  aRow();
  cTot();
}

function recordBillInLog(res, payload) {
  try {
    var list = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
    var grandText = (document.getElementById("lGrd").textContent || "0").replace("₹", "");
    var gt = res.grandTotal || parseFloat(grandText) || 0;
    list.unshift({
      recNo: res.recNo || (payload ? payload.recNo : "-"),
      date: (payload && payload.date) || getLocalTodayString(),
      patientName: res.patientName || (payload ? payload.patientName : "Patient"),
      mobile: res.mobile || (payload ? payload.mobile : ""),
      payMode: payload ? payload.payMode : "Cash",
      splitDetail: payload ? payload.splitDetail : null,
      grandTotal: gt,
      pdfUrl: res.pdfUrl || "",
      fileId: res.fileId || "",
      cancelled: false,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      payload: payload || null
    });
    if (list.length > 50) list = list.slice(0, 50);
    localStorage.setItem("mahajan_bills_log", JSON.stringify(list));
    renderBillsLog();
    renderTodayCounters();
  } catch (e) {}
}

function renderBillsLog() {
  var box = document.getElementById("billsLogBox");
  if (!box) return;
  var list = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  if (!list.length) {
    box.innerHTML = "";
    return;
  }
  var h = "<div style='font-weight:bold;font-size: 0.93rem;color:var(--text-main);margin-bottom:6px;'>🕒 Recent Bills & Log (" + Math.min(list.length, 15) + ")</div>";
  var limit = Math.min(list.length, 15);
  for (var i = 0; i < limit; i++) {
    var b = list[i];
    var safeName = (b.patientName || "").replace(/'/g, "\\'");
    var isCanc = !!b.cancelled;
    h += "<div style='background:var(--surface-box);border:1px solid var(--border-color);border-radius:8px;padding:8px;margin-bottom:6px;opacity:" + (isCanc ? "0.65" : "1") + ";'>";
    h += "<div style='display:flex;justify-content:space-between;font-weight:bold;font-size: 0.93rem;'>";
    h += "<span>" + (isCanc ? "❌ [CANCELLED] " : "") + b.patientName + " (" + b.recNo + ")</span>";
    h += "<span style='color:" + (isCanc ? "#dc2626" : "#16a34a") + ";'>₹" + parseFloat(b.grandTotal || 0).toFixed(2) + "</span></div>";
    h += "<div style='display:flex;justify-content:space-between;align-items:center;margin-top:6px;flex-wrap:wrap;gap:6px;'>";
    h += "<span style='font-size: 0.79rem;color:var(--text-muted);'>⏰ " + (b.time || "") + " • " + (b.payMode || "Cash") + "</span>";
    h += "<div style='display:flex;gap:5px;flex-wrap:wrap;'>";
    if (b.payload) {
      h += "<button type='button' class='mini-btn' style='background:#f59e0b;' onclick='loadBillFromLog(" + i + ")'>✏️ Edit</button>";
    }
    if (!isCanc) {
      h += "<button type='button' class='mini-btn' style='background:#dc2626;' onclick='cancelBillFromLog(" + i + ")'>🚫 Cancel</button>";
    }
    if (b.pdfUrl) {
      h += "<a href='" + b.pdfUrl + "' target='_blank' style='padding:4px 8px;background:#2563eb;color:#fff;text-decoration:none;border-radius:6px;font-size: 0.79rem;font-weight:bold;'>📥 PDF</a>";
    }
    h += "<button type='button' class='mini-btn' style='background:#16a34a;' onclick='sendWhatsAppNow(\"" + (b.mobile || "") + "\", \"" + (b.pdfUrl || "") + "\", \"" + (b.fileId || "") + "\", \"" + (b.recNo || "") + "\", \"" + safeName + "\", " + (b.grandTotal || 0) + ")'>📱 WA</button>";
    h += "</div></div></div>";
  }
  box.innerHTML = h;
}

function loadBillFromLog(index) {
  var list = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var bill = list[index];
  if (!bill || !bill.payload) { alert("Edit data available nahi hai."); return; }
  var p = bill.payload;
  document.getElementById("rNo").value = p.recNo || ("INV-" + Math.floor(1000 + Math.random() * 9000));
  document.getElementById("pD").value = p.date || getLocalTodayString();
  document.getElementById("pNm").value = p.patientName || "";
  document.getElementById("pMb").value = p.mobile || "";
  document.getElementById("payModeSel").value = p.payMode || "Cash";
  onPaymentModeChange();
  if (p.splitDetail) {
    document.getElementById("splitCashAmt").value = p.splitDetail.cash || 0;
    document.getElementById("splitOnlineAmt").value = p.splitDetail.online || 0;
  }
  if (p.paidTo) document.getElementById("paidToSel").value = p.paidTo;
  if (p.doctor) document.getElementById("docSel").value = p.doctor;
  roundOffEnabled = !!p.roundOff;

  document.getElementById("mList").innerHTML = "";
  rCount = 0;
  (p.items || []).forEach(function(it) {
    aRow();
    var row = document.getElementById("r_" + rCount);
    if (row) {
      row.querySelector(".sm-input").value = it.name || "";
      onM(rCount, it.batch || "");
      row.querySelector(".sstrip").value = String(it.strips !== undefined ? it.strips : (it.unit === "Strip" ? (it.rawQty || 1) : 0));
      row.querySelector(".stab").value = String(it.extraTabs !== undefined ? it.extraTabs : (it.unit === "Tablet" ? (it.rawQty || 1) : 0));
      cRow(rCount);
    }
  });
  cTot();
  swTab("b");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function cancelBillFromLog(index) {
  var list = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var bill = list[index];
  if (!bill) return;
  if (!confirm("Kya aap receipt #" + bill.recNo + " cancel karna chahte hain? Stock auto-adjust kiya jayega.")) return;

  list[index].cancelled = true;
  localStorage.setItem("mahajan_bills_log", JSON.stringify(list));
  renderBillsLog();
  renderTodayCounters();

  // Attempt stock restoration via backend or local adjustment
  var restoreItems = (bill.payload && bill.payload.items) ? bill.payload.items.map(function(it) {
    return { name: it.name, batch: it.batch, qty: it.rawQty || 1 };
  }) : [];

  if (restoreItems.length && navigator.onLine) {
    callApi("saveStockInEntry", {
      date: getLocalTodayString(),
      medName: restoreItems[0].name,
      qty: restoreItems[0].qty,
      scheme: "Cancel-" + bill.recNo,
      batch: restoreItems[0].batch || "-",
      billNo: "CANCEL-" + bill.recNo,
      amount: 0,
      companyAndMr: "Bill Cancellation"
    }).then(function() {
      loadStock();
    }).catch(function() {});
  }
}

function sendWhatsAppNow(mobileNum, pdfUrl, fileId, recNo, patientName, grandTotal) {
  var phone = mobileNum || (document.getElementById("pMb") ? document.getElementById("pMb").value.trim() : "");
  if (!phone) phone = prompt("Please enter patient 10-digit WhatsApp mobile number:");
  if (!phone) return;

  var cleanPhone = phone.toString().replace(/[^0-9]/g, '');
  if (cleanPhone.length === 10) cleanPhone = '91' + cleanPhone;

  var messageText = "Hello " + (patientName || "Patient") + ",\n\n" +
    "Here is your receipt #" + (recNo || '') + " from Mahajan E.N.T. Clinic." +
    (grandTotal ? "\nTotal Amount: ₹" + parseFloat(grandTotal).toFixed(2) : "") + "\n\n" +
    (pdfUrl ? "📥 Download PDF Receipt:\n" + pdfUrl + "\n\n" : "") + "Thank you!";

  var waUrl = "https://wa.me/" + cleanPhone + "?text=" + encodeURIComponent(messageText);
  window.open(waUrl, '_blank');
}

// ==========================================
// 7. STOCK-IN (EXPIRY, MRP, MULTI-ITEM, PREV RATE ALERT) & DUES
// ==========================================
function swTab(t) {
  document.getElementById("vS").style.display = (t === "s" ? "block" : "none");
  document.getElementById("vB").style.display = (t === "b" ? "block" : "none");
  document.getElementById("vH").style.display = (t === "h" ? "block" : "none");
  document.getElementById("vR").style.display = (t === "r" ? "block" : "none");
  document.getElementById("vI").style.display = (t === "i" ? "block" : "none");
  document.getElementById("bS").className = "tab " + (t === "s" ? "active" : "");
  document.getElementById("bB").className = "tab " + (t === "b" ? "active" : "");
  document.getElementById("bH").className = "tab " + (t === "h" ? "active" : "");
  document.getElementById("bR").className = "tab " + (t === "r" ? "active" : "");
  document.getElementById("bI").className = "tab " + (t === "i" ? "active" : "");

  // Keep New Bill screen clean & distraction-free by hiding top header & counters
  var hdr = document.getElementById("appHeaderBox");
  var cnt = document.getElementById("todayCounterBar");
  var hideTop = (t === "b");
  if (hdr) hdr.style.display = hideTop ? "none" : "block";
  if (cnt) cnt.style.display = hideTop ? "none" : "grid";

  if (t === "h") renderBillsLog();
  if (t === "r") populateReturnInvoiceDropdown();
  if (t === "i" && document.getElementById("panelDues").style.display !== "none") loadUnpaidDues();
}

var compactModeEnabled = false;
var fontScaleLevels = [
  { label: "Normal", scale: "1" },
  { label: "Large", scale: "1.18" },
  { label: "XL", scale: "1.34" }
];
var fontScaleIdx = 0;

function toggleCompactMode() {
  compactModeEnabled = !compactModeEnabled;
  document.body.classList.toggle("compact-mode", compactModeEnabled);
  var btn = document.getElementById("btnCompactToggle");
  if (btn) btn.textContent = "📐 Compact: " + (compactModeEnabled ? "ON" : "OFF");
  try { localStorage.setItem("mahajan_compact_mode", compactModeEnabled ? "1" : "0"); } catch (e) {}
}

function cycleFontScale() {
  fontScaleIdx = (fontScaleIdx + 1) % fontScaleLevels.length;
  applyFontScale(fontScaleIdx);
}

function applyFontScale(idx) {
  fontScaleIdx = idx % fontScaleLevels.length;
  var lvl = fontScaleLevels[fontScaleIdx];
  document.documentElement.style.fontSize = (14 * parseFloat(lvl.scale)) + "px";
  var btn = document.getElementById("btnFontScaleToggle");
  if (btn) btn.textContent = "🔤 Font: " + lvl.label;
  try { localStorage.setItem("mahajan_font_scale_idx", String(fontScaleIdx)); } catch (e) {}
}

function swSub(m) {
  document.getElementById("panelNew").style.display = (m === "new" ? "block" : "none");
  document.getElementById("panelUpd").style.display = (m === "upd" ? "block" : "none");
  document.getElementById("panelDues").style.display = (m === "dues" ? "block" : "none");
  document.getElementById("panelMedSrch").style.display = (m === "medSrch" ? "block" : "none");
  document.getElementById("subNew").className = "sbtn " + (m === "new" ? "active" : "");
  document.getElementById("subUpd").className = "sbtn " + (m === "upd" ? "active" : "");
  document.getElementById("subDues").className = "sbtn " + (m === "dues" ? "active" : "");
  document.getElementById("subMedSrch").className = "sbtn " + (m === "medSrch" ? "active" : "");
  document.getElementById("stInMsg").innerHTML = "";
  if (m === "upd") { populateUpdateBillDropdowns(); if (!unpaidBillsCache || !unpaidBillsCache.length) loadUnpaidDues(); }
  if (m === "dues") loadUnpaidDues();
}

function onNewStockBillStatusChange() {
  var st = document.getElementById("inBillStatus").value;
  var box = document.getElementById("newStockPaidFields");
  if (box) box.style.display = (st === "Paid") ? "block" : "none";
  if (st === "Paid") updateNewStockTxnPreview();
}

function getLatestPaidTxnPatternForMr(mrName) {
  var cleanMr = (mrName || "").trim();
  if (!cleanMr) return "";
  try {
    var map = JSON.parse(localStorage.getItem("mahajan_mr_paid_txn") || "{}");
    if (map[cleanMr]) return map[cleanMr];
    var keys = Object.keys(map);
    var lowMr = cleanMr.toLowerCase();
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] === "LATEST_ANY" || keys[i] === "DEFAULT") continue;
      var lowK = keys[i].toLowerCase();
      if (lowK === lowMr || lowK.indexOf(lowMr) > -1 || lowMr.indexOf(lowK) > -1) {
        return map[keys[i]];
      }
    }
  } catch (e) {}
  return "";
}

function getLatestPaidTxnPatternForMed(medName, mrName) {
  var cleanMed = (medName || "").trim();
  if (cleanMed) {
    try {
      var medMap = JSON.parse(localStorage.getItem("mahajan_med_paid_txn") || "{}");
      if (medMap[cleanMed]) return medMap[cleanMed];
      var lowMed = cleanMed.toLowerCase();
      var mKeys = Object.keys(medMap);
      for (var i = 0; i < mKeys.length; i++) {
        if (mKeys[i].toLowerCase() === lowMed) return medMap[mKeys[i]];
      }
    } catch (e) {}
  }
  return getLatestPaidTxnPatternForMr(mrName);
}

function saveLatestPaidTxnPattern(mrName, fullTxnStr, medNames) {
  if (!fullTxnStr) return;
  var cleanTxn = fullTxnStr.trim();
  try {
    var mrKey = (mrName || "").trim();
    if (mrKey) {
      var map = JSON.parse(localStorage.getItem("mahajan_mr_paid_txn") || "{}");
      delete map["LATEST_ANY"];
      map[mrKey] = cleanTxn;
      localStorage.setItem("mahajan_mr_paid_txn", JSON.stringify(map));
    }
  } catch (e) {}
  try {
    var meds = Array.isArray(medNames) ? medNames : (medNames ? [medNames] : []);
    if (meds.length) {
      var medMap = JSON.parse(localStorage.getItem("mahajan_med_paid_txn") || "{}");
      meds.forEach(function(mn) {
        var k = String(mn || "").trim();
        if (k) medMap[k] = cleanTxn;
      });
      localStorage.setItem("mahajan_med_paid_txn", JSON.stringify(medMap));
    }
  } catch (e) {}
}

function buildMergedTransactionNo(newUtr, mrName, basePattern, medName) {
  var utr = (newUtr || "").trim();
  var mr = (mrName || "").trim();
  var pat = (basePattern || "").trim();
  if (!pat) {
    pat = getLatestPaidTxnPatternForMed(medName, mr);
  }
  if (!utr) return "";

  if (pat) {
    // Keep exact prefix & suffix from the selected medicine's previous paid entry, replace only the UTR
    var parts = pat.split(",");
    if (parts.length >= 3) {
      var prefix = parts[0].trim();
      var suffix = parts.slice(2).join(",").trim();
      return prefix + ", " + utr + ", " + suffix;
    } else if (parts.length === 2) {
      return parts[0].trim() + ", " + utr + (mr ? ", " + mr : "");
    }
  }
  return "PhonePe HUF, " + utr + (mr ? ", " + mr : "");
}

function updateNewStockTxnPreview() {
  var utr = (document.getElementById("inTxnNo") ? document.getElementById("inTxnNo").value : "").trim();
  var firstMed = (document.querySelector("#multiStockRows .si-med") ? document.querySelector("#multiStockRows .si-med").value : "").trim();
  var firstMr = (document.querySelector("#multiStockRows .si-mr") ? document.querySelector("#multiStockRows .si-mr").value : "").trim();
  var prevEl = document.getElementById("inTxnPreview");
  if (!prevEl) return;
  if (!utr) {
    var base = getLatestPaidTxnPatternForMed(firstMed, firstMr);
    if (base) {
      prevEl.textContent = "Prev Paid Pattern: " + buildMergedTransactionNo("[NEW UTR]", firstMr, base, firstMed);
    } else {
      prevEl.textContent = "";
    }
    return;
  }
  prevEl.textContent = "Preview (Col K): " + buildMergedTransactionNo(utr, firstMr, "", firstMed);
}

function checkDuplicateBillNo() {
  var bNo = (document.getElementById("inBillNo").value || "").trim().toLowerCase();
  var box = document.getElementById("dupBillAlertBox");
  if (!box) return;
  if (!bNo) { box.innerHTML = ""; return; }
  try {
    var seenBills = JSON.parse(localStorage.getItem("mahajan_seen_supplier_bills") || "[]");
    if (seenBills.some(function(x) { return String(x).toLowerCase() === bNo; })) {
      box.innerHTML = "<div class='alert-box alert-warn'>⚠️ Duplicate Bill Warning: Bill No. '" + document.getElementById("inBillNo").value.trim() + "' pehle bhi entry kiya ja chuka hai!</div>";
      return;
    }
  } catch (e) {}
  box.innerHTML = "";
}

function addMultiStockRow() {
  stockInRowCount++;
  var cont = document.getElementById("multiStockRows");
  var div = document.createElement("div");
  div.className = "ibox";
  div.id = "siRow_" + stockInRowCount;
  div.innerHTML = (stockInRowCount > 1 ? "<button type='button' class='bdel' onclick='delMultiStockRow(" + stockInRowCount + ")'>×</button>" : "") +
    "<label style='margin-top:0;'>💊 Medicine Name (Col B):</label>" +
    "<select class='si-med' onchange='onStockInMedSelected(this)'><option value=''>-- Select medicine --</option></select>" +
    "<label style='margin-top:6px;'>🏢 Company and MR (Col L — Auto-Fill + Editable, blank uses Sheet XLOOKUP):</label>" +
    "<input type='text' class='si-mr' placeholder='Auto-filled if known or edit/type MR (Company)' oninput='updateNewStockTxnPreview()'>" +
    "<div class='g2' style='margin-top:4px;'>" +
      "<div><label>📦 Quantity Added (Col C):</label><input type='number' class='si-qty' placeholder='e.g. 12' oninput='recalcStockInRowMetrics(this)'></div>" +
      "<div><label>🏷️ Batch No. (Col D):</label><input type='text' class='si-batch' placeholder='Batch no'></div>" +
    "</div>" +
    "<div class='g2' style='margin-top:4px;'>" +
      "<div><label>📅 Expiry (Col E — MM/YYYY):</label><input type='text' class='si-expiry' placeholder='MM/YYYY (e.g. 08/2028)'></div>" +
      "<div><label>🏷️ MRP ₹/strip (Col M):</label><input type='number' step='0.01' class='si-mrp' placeholder='e.g. 180.00' oninput='recalcStockInRowMetrics(this)'></div>" +
    "</div>" +
    "<div style='margin-top:4px;'><label>💵 Total Bill Amount ₹ incl. GST (Col I):</label><input type='number' step='0.01' class='si-amt' placeholder='e.g. 1440.00' oninput='recalcStockInRowMetrics(this)'></div>" +
    "<div class='si-suggest-info' style='font-size: 0.79rem;font-weight:700;color:var(--primary);margin-top:4px;'></div>" +
    "<div class='si-rate-alert' style='font-size: 0.79rem;font-weight:800;margin-top:4px;'></div>";
  cont.appendChild(div);
  populateSingleStockInSelect(div.querySelector(".si-med"));
}

function delMultiStockRow(id) {
  var el = document.getElementById("siRow_" + id);
  if (el) el.remove();
}

function populateSingleStockInSelect(sel) {
  if (!sel) return;
  var cur = sel.value;
  sel.innerHTML = "<option value=''>-- Select medicine --</option>";
  for (var i = 0; i < mData.length; i++) {
    var opt = document.createElement("option");
    opt.value = mData[i].name;
    opt.textContent = mData[i].name;
    sel.appendChild(opt);
  }
  if (cur) sel.value = cur;
}

function refreshStockInMedicineSelects() {
  document.querySelectorAll("#multiStockRows .si-med").forEach(function(sel) {
    populateSingleStockInSelect(sel);
  });
}

function onStockInMedSelected(sel) {
  var row = sel.closest(".ibox");
  var medName = sel.value;
  var medObj = mData.find(function(x) { return x.name === medName; });
  if (!row) return;

  var mrInp = row.querySelector(".si-mr");
  var batchInp = row.querySelector(".si-batch");
  var expInp = row.querySelector(".si-expiry");
  var mrpInp = row.querySelector(".si-mrp");
  var sugEl = row.querySelector(".si-suggest-info");

  var histMeta = {};
  try { histMeta = JSON.parse(localStorage.getItem("mahajan_stock_med_meta") || "{}"); } catch (e) {}
  var prevMeta = histMeta[medName] || {};

  // Auto-fill MR & Company from history, master stock, or unpaid bills cache (case-insensitive)
  var normMed = String(medName || "").trim().toLowerCase();
  if (!medObj && normMed) {
    medObj = mData.find(function(x) { return String(x.name || "").trim().toLowerCase() === normMed; });
  }
  var histKeyMatch = Object.keys(histMeta).find(function(k) { return String(k).trim().toLowerCase() === normMed; });
  var resolvedMeta = (histKeyMatch && histMeta[histKeyMatch]) ? histMeta[histKeyMatch] : prevMeta;

  var cacheMrMatch = "";
  if (normMed && Array.isArray(unpaidBillsCache)) {
    var uMatch = unpaidBillsCache.find(function(u) {
      return String(u.medName || "").trim().toLowerCase() === normMed && (u.mrCompany || u.companyAndMr || u.company || u.mr);
    });
    if (uMatch) cacheMrMatch = uMatch.mrCompany || uMatch.companyAndMr || uMatch.company || uMatch.mr || "";
  }

  var autoMr = resolvedMeta.mrCompany ||
    (medObj ? (medObj.mrCompany || medObj.companyAndMr || medObj.company || medObj.mr || medObj.supplier || "") : "") ||
    cacheMrMatch;

  if (mrInp) {
    mrInp.value = autoMr || "";
  }

  // Batch + Expiry auto-suggest (editable)
  var sugBatch = prevMeta.batch || (medObj ? (medObj.batch || "") : "");
  var sugExp = prevMeta.expiry || (medObj ? (medObj.expiry || "") : "");
  if (batchInp && sugBatch && !batchInp.value.trim()) batchInp.value = sugBatch;
  if (expInp && sugExp && !expInp.value.trim()) expInp.value = sugExp;

  if (mrpInp && !mrpInp.value.trim()) {
    var cleanMrp = String(prevMeta.mrp || (medObj ? (medObj.mrp || medObj.price || "") : "")).replace(/[^0-9.]/g, "");
    if (cleanMrp) mrpInp.value = cleanMrp;
  }

  if (sugEl) {
    if (sugBatch || sugExp) {
      sugEl.textContent = "💡 Prev Batch/Exp Suggestion: Batch " + (sugBatch || "-") + " | Exp " + (sugExp || "-");
    } else {
      sugEl.textContent = "";
    }
  }

  recalcStockInRowMetrics(sel);
  updateNewStockTxnPreview();
}

function recalcStockInRowMetrics(el) {
  var row = el.closest(".ibox");
  if (!row) return;
  var medName = row.querySelector(".si-med").value;
  var qty = parseFloat(row.querySelector(".si-qty").value || 0);
  var mrp = parseFloat(row.querySelector(".si-mrp").value || 0);
  var amt = parseFloat(row.querySelector(".si-amt").value || 0);
  var alertEl = row.querySelector(".si-rate-alert");
  if (!alertEl) return;

  var lines = [];
  var effectiveRate = 0;

  if (qty > 0 && amt > 0) {
    effectiveRate = amt / qty;
    var rateLine = "💵 Effective Rate: ₹" + effectiveRate.toFixed(2) + "/unit";
    if (mrp > 0) {
      var totalMrp = qty * mrp;
      var discRs = totalMrp - amt;
      var discPct = (discRs / totalMrp) * 100;
      rateLine += " | 🏷️ Supplier Discount: " + discPct.toFixed(1) + "% (₹" + discRs.toFixed(2) + ")";
    }
    lines.push(rateLine);
  }

  var prevRate = 0;
  try {
    var hist = JSON.parse(localStorage.getItem("mahajan_stock_rates") || "{}");
    if (medName && hist[medName]) prevRate = parseFloat(hist[medName]) || 0;
  } catch (e) {}

  if (medName && effectiveRate > 0 && prevRate > 0) {
    var diff = effectiveRate - prevRate;
    if (diff > 0.01) {
      lines.push("<span style='color:#dc2626;'>🔴 Pichle bill se MEHANGA hai! Prev: ₹" + prevRate.toFixed(2) + " → Now: ₹" + effectiveRate.toFixed(2) + " (+₹" + diff.toFixed(2) + "/unit)</span>");
    } else if (diff < -0.01) {
      lines.push("<span style='color:#16a34a;'>🟢 Pichle bill se SASTA hai! Prev: ₹" + prevRate.toFixed(2) + " → Now: ₹" + effectiveRate.toFixed(2) + " (-₹" + Math.abs(diff).toFixed(2) + "/unit)</span>");
    } else {
      lines.push("<span style='color:var(--text-muted);'>⚪ Pichle bill ke barabar rate (₹" + effectiveRate.toFixed(2) + "/unit)</span>");
    }
  } else if (medName && effectiveRate > 0 && !prevRate) {
    lines.push("<span style='color:#2563eb;'>🆕 Pehli baar / Nayi entry — Rate ₹" + effectiveRate.toFixed(2) + "/unit</span>");
  }

  alertEl.innerHTML = lines.join("<br>");
}

function isValidMmYyyy(expStr) {
  if (!expStr) return true; // optional blank allowed
  return /^(0[1-9]|1[0-2])\/\d{4}$/.test(expStr.trim());
}

function doStockIn() {
  var billNo = document.getElementById("inBillNo").value.trim();
  var dVal = document.getElementById("inDate").value;
  var billStatus = document.getElementById("inBillStatus").value || "Unpaid";
  var payDate = (billStatus === "Paid") ? (document.getElementById("inPayDate").value || "") : "";
  var rawUtr = (billStatus === "Paid") ? (document.getElementById("inTxnNo").value || "") : "";

  var rows = document.querySelectorAll("#multiStockRows .ibox");
  var entries = [];

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var med = r.querySelector(".si-med").value;
    var qtyInput = r.querySelector(".si-qty").value.trim();
    if (!med || !qtyInput) continue;

    if (parseFloat(qtyInput) % 1 !== 0 || parseInt(qtyInput, 10) <= 0) {
      alert("⚠️ Please enter a valid positive whole integer for Quantity Added!");
      return;
    }
    var qty = parseInt(qtyInput, 10);
    var mrCompany = r.querySelector(".si-mr").value.trim(); // "" if left blank so Sheet XLOOKUP can run
    var batch = r.querySelector(".si-batch").value.trim();
    var expiry = r.querySelector(".si-expiry").value.trim();
    if (expiry && !isValidMmYyyy(expiry)) {
      alert("⚠️ Expiry Date MM/YYYY format mein daalein (jaise 08/2028)!");
      return;
    }
    var mrp = r.querySelector(".si-mrp").value.trim();
    var amt = parseFloat(r.querySelector(".si-amt").value || 0) || 0;
    var txnFinal = (billStatus === "Paid") ? buildMergedTransactionNo(rawUtr, mrCompany, "", med) : "";

    entries.push({
      date: dVal,
      medName: med,
      qty: qty,
      batch: batch,
      expiry: expiry,
      billNo: billNo,
      billStatus: billStatus,
      stockStatus: "",
      amount: amt,
      payDate: payDate,
      txnNo: txnFinal,
      companyAndMr: mrCompany,
      mrp: mrp,
      stockOutDate: ""
    });
  }

  if (!entries.length) { alert("Please select at least one medicine and quantity!"); return; }

  var btn = document.getElementById("bSaveStock");
  btn.disabled = true; btn.textContent = "⏳ Saving...";
  document.getElementById("stInMsg").innerHTML = "";

  try {
    var histRates = JSON.parse(localStorage.getItem("mahajan_stock_rates") || "{}");
    var histMeta = JSON.parse(localStorage.getItem("mahajan_stock_med_meta") || "{}");
    var seenBills = JSON.parse(localStorage.getItem("mahajan_seen_supplier_bills") || "[]");
    if (billNo && !seenBills.some(function(x) { return String(x).toLowerCase() === billNo.toLowerCase(); })) {
      seenBills.unshift(billNo);
      localStorage.setItem("mahajan_seen_supplier_bills", JSON.stringify(seenBills.slice(0, 200)));
    }
    entries.forEach(function(en) {
      if (en.qty > 0 && en.amount > 0) histRates[en.medName] = en.amount / en.qty;
      histMeta[en.medName] = {
        mrCompany: en.companyAndMr || (histMeta[en.medName] && histMeta[en.medName].mrCompany) || "",
        batch: en.batch || (histMeta[en.medName] && histMeta[en.medName].batch) || "",
        expiry: en.expiry || (histMeta[en.medName] && histMeta[en.medName].expiry) || "",
        mrp: en.mrp || (histMeta[en.medName] && histMeta[en.medName].mrp) || ""
      };
      if (billStatus === "Paid" && en.txnNo) {
        saveLatestPaidTxnPattern(en.companyAndMr, en.txnNo, en.medName);
      }
    });
    localStorage.setItem("mahajan_stock_rates", JSON.stringify(histRates));
    localStorage.setItem("mahajan_stock_med_meta", JSON.stringify(histMeta));
  } catch (e) {}

  Promise.all(entries.map(function(payload) { return callApi("saveStockInEntry", payload); }))
    .then(function() {
      btn.disabled = false; btn.textContent = "💾 Save Stock In";
      document.getElementById("stInMsg").innerHTML = "<span style='color:#15803d;'>✓ " + entries.length + " separate Stock-In row(s) saved!</span>";
      document.getElementById("inBillNo").value = "";
      document.getElementById("dupBillAlertBox").innerHTML = "";
      document.getElementById("inBillStatus").value = "Unpaid";
      onNewStockBillStatusChange();
      if (document.getElementById("inPayDate")) document.getElementById("inPayDate").value = "";
      if (document.getElementById("inTxnNo")) document.getElementById("inTxnNo").value = "";
      if (document.getElementById("inTxnPreview")) document.getElementById("inTxnPreview").textContent = "";
      document.getElementById("prevRateAlertBox").innerHTML = "";
      document.getElementById("multiStockRows").innerHTML = "";
      stockInRowCount = 0;
      addMultiStockRow();
      loadStock();
    })
    .catch(function(err) {
      btn.disabled = false; btn.textContent = "💾 Save Stock In";
      document.getElementById("stInMsg").innerHTML = "<span style='color:red;'>Error: " + err.message + "</span>";
    });
}

function getUnpaidItemMr(it) {
  if (!it) return "";
  return String(it.mrCompany || it.companyAndMr || it.company || it.mr || it.supplier || "").trim();
}

function populateUpdateBillDropdowns() {
  var mrSel = document.getElementById("updMrDropdown");
  var billSel = document.getElementById("updUnpaidBillDropdown");
  if (!mrSel || !billSel) return;

  var list = unpaidBillsCache || [];
  var mrSet = {};
  list.forEach(function(it) {
    var mr = getUnpaidItemMr(it);
    if (mr) mrSet[mr] = true;
  });

  var curMr = mrSel.value;
  mrSel.innerHTML = "<option value=''>-- All Unpaid MRs / Companies (" + Object.keys(mrSet).length + ") --</option>";
  Object.keys(mrSet).sort().forEach(function(mrName) {
    var opt = document.createElement("option");
    opt.value = mrName;
    opt.textContent = mrName;
    mrSel.appendChild(opt);
  });
  if (curMr && mrSet[curMr]) mrSel.value = curMr;

  filterUnpaidBillsBySelectedMr();
}

function onUpdMrDropdownChange() {
  filterUnpaidBillsBySelectedMr();
}

function filterUnpaidBillsBySelectedMr() {
  var mrSel = document.getElementById("updMrDropdown");
  var billSel = document.getElementById("updUnpaidBillDropdown");
  var sumEl = document.getElementById("updMrSummaryBadge");
  if (!billSel) return;

  var selectedMr = mrSel ? mrSel.value : "";
  var filtered = (unpaidBillsCache || []).filter(function(it) {
    if (!selectedMr) return true;
    return getUnpaidItemMr(it) === selectedMr;
  });

  if (sumEl) {
    if (selectedMr) {
      var totalDue = filtered.reduce(function(acc, x) { return acc + (parseFloat(x.amount || 0) || 0); }, 0);
      sumEl.textContent = "MR Total Due: ₹" + totalDue.toFixed(2) + " (" + filtered.length + " unpaid bill(s))";
    } else {
      sumEl.textContent = "";
    }
  }

  billSel.innerHTML = "<option value=''>-- Select unpaid bill (" + filtered.length + ") --</option>";
  filtered.forEach(function(it) {
    var opt = document.createElement("option");
    opt.value = it.billNo || "";
    opt.textContent = (it.billNo || "-") + " | " + (it.medName || "") + " | ₹" + parseFloat(it.amount || 0).toFixed(2);
    billSel.appendChild(opt);
  });
}

function onUpdBillDropdownChange() {
  var billSel = document.getElementById("updUnpaidBillDropdown");
  if (!billSel || !billSel.value) return;
  document.getElementById("srchBillNo").value = billSel.value;
  searchBill(billSel.value);
}

function onUpdStockStatusChange() {
  var st = document.getElementById("updStockStatus").value;
  var prev = document.getElementById("updStockOutDatePreview");
  if (!prev) return;
  if (st === "Sold Out") {
    var now = new Date();
    var dd = String(now.getDate()).padStart(2, "0");
    var mm = String(now.getMonth() + 1).padStart(2, "0");
    var yyyy = now.getFullYear();
    prev.textContent = "📅 Stock Out Date (Col W) will be set to: " + dd + "/" + mm + "/" + yyyy;
  } else {
    prev.textContent = "";
  }
}

function getPrimarySelectedBillMedName() {
  var checks = document.querySelectorAll(".upd-row-chk");
  if (checks && checks.length && Array.isArray(activeBillMatchedRows) && activeBillMatchedRows.length) {
    for (var i = 0; i < checks.length; i++) {
      if (checks[i].checked) {
        var rn = parseInt(checks[i].getAttribute("data-row"), 10);
        var match = activeBillMatchedRows.find(function(r) { return parseInt(r.rowNumber, 10) === rn; });
        if (match && match.medName) return String(match.medName).trim();
      }
    }
  }
  if (Array.isArray(activeBillMatchedRows) && activeBillMatchedRows.length && activeBillMatchedRows[0].medName) {
    return String(activeBillMatchedRows[0].medName).trim();
  }
  return "";
}

function updateMergedTxnPreview() {
  var billSt = document.getElementById("updBillStatus").value;
  var utr = (document.getElementById("updTxnNo").value || "").trim();
  var basePat = document.getElementById("updBaseTxnPattern").value || "";
  var mrText = document.getElementById("updSub").textContent || "";
  var mrPart = mrText.split("|")[0].replace("🏢", "").trim();
  var primaryMed = getPrimarySelectedBillMedName();
  var prevEl = document.getElementById("updTxnMergedPreview");
  if (!prevEl) return;

  if (billSt !== "Paid") {
    prevEl.textContent = "Bill Status is Unpaid → Col J & Col K will remain blank.";
    return;
  }
  if (utr) {
    var merged = buildMergedTransactionNo(utr, mrPart, basePat, primaryMed);
    prevEl.textContent = "Final Transaction No. (Col K): " + merged;
  } else {
    var effectivePat = basePat || getLatestPaidTxnPatternForMed(primaryMed, mrPart);
    if (effectivePat) {
      prevEl.textContent = "Prev Paid Pattern: " + buildMergedTransactionNo("[NEW UTR]", mrPart, effectivePat, primaryMed) + " (sirf naya UTR daalein)";
    } else {
      prevEl.textContent = "Pattern: PhonePe HUF, [NEW UTR]" + (mrPart ? ", " + mrPart : "") + " (naya UTR daalein)";
    }
  }
}

var activeBillMatchedRows = [];

function getMatchedRowNumbersFromSelection() {
  var checks = document.querySelectorAll(".upd-row-chk");
  if (checks && checks.length) {
    var picked = [];
    checks.forEach(function(ch) {
      if (ch.checked) {
        var rn = parseInt(ch.getAttribute("data-row"), 10);
        if (!isNaN(rn)) picked.push(rn);
      }
    });
    return picked;
  }
  if (Array.isArray(activeBillMatchedRows) && activeBillMatchedRows.length) {
    return activeBillMatchedRows.map(function(r) { return parseInt(r.rowNumber, 10); }).filter(function(n) { return !isNaN(n); });
  }
  var single = parseInt(document.getElementById("updRowNumber").value, 10);
  return !isNaN(single) ? [single] : [];
}

function renderMatchedBillRowsList(res) {
  var box = document.getElementById("updMatchedRowsBox");
  if (!box) return;
  var rows = (res && Array.isArray(res.rows) && res.rows.length) ? res.rows : [{
    rowNumber: res.rowNumber,
    billNo: res.billNo,
    medName: res.medName,
    qty: res.qty,
    amount: res.amount,
    mrCompany: res.mrCompany,
    billStatus: res.billStatus,
    stockStatus: res.stockStatus
  }];
  activeBillMatchedRows = rows;

  var totalAmt = rows.reduce(function(sum, r) { return sum + (parseFloat(r.amount || 0) || 0); }, 0);
  document.getElementById("updHead").textContent = "📄 Bill " + (res.billNo || "") + " (" + rows.length + " Medicine Row" + (rows.length > 1 ? "s" : "") + ")";
  document.getElementById("updSub").textContent = "🏢 " + (res.mrCompany || "") + " | 💵 Total: ₹" + totalAmt.toFixed(2);

  var h = "<div style='background:var(--card-bg);border:1.5px solid var(--border-color);border-radius:10px;padding:8px;'>";
  h += "<div style='display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;font-size:0.79rem;font-weight:800;color:var(--primary);'>";
  h += "<span>💊 Medicines in This Bill (" + rows.length + "):</span>";
  h += "<label style='display:flex;align-items:center;gap:4px;margin:0;cursor:pointer;font-size:0.79rem;'><input type='checkbox' id='updSelectAllRows' checked style='width:auto;margin:0;' onchange='toggleAllMatchedBillRows(this.checked)'> Select All</label>";
  h += "</div>";

  rows.forEach(function(r, idx) {
    var rn = r.rowNumber || "";
    var stBadge = (r.billStatus || "Unpaid");
    var isP = stBadge.toLowerCase() === "paid";
    h += "<div style='display:flex;justify-content:space-between;align-items:center;gap:6px;padding:5px 0;border-top:" + (idx > 0 ? "1px dashed var(--border-color)" : "none") + ";font-size:0.82rem;'>";
    h += "<label style='display:flex;align-items:center;gap:6px;margin:0;cursor:pointer;font-weight:700;flex:1;'>";
    h += "<input type='checkbox' class='upd-row-chk' data-row='" + rn + "' checked style='width:auto;margin:0;' onchange='syncSelectAllMatchedRows()'>";
    h += "<span>" + (r.medName || "Medicine") + " <span style='color:var(--text-muted);font-weight:600;'>(Qty: " + (r.qty || "-") + ", Row #" + rn + ")</span></span>";
    h += "</label>";
    h += "<span style='font-weight:800;white-space:nowrap;color:" + (isP ? "#16a34a" : "#dc2626") + ";'>₹" + parseFloat(r.amount || 0).toFixed(2) + " • " + stBadge + "</span>";
    h += "</div>";
  });

  h += "</div>";
  box.innerHTML = h;
}

function toggleAllMatchedBillRows(checked) {
  document.querySelectorAll(".upd-row-chk").forEach(function(ch) { ch.checked = !!checked; });
}

function syncSelectAllMatchedRows() {
  var all = Array.from(document.querySelectorAll(".upd-row-chk"));
  var allCh = document.getElementById("updSelectAllRows");
  if (allCh && all.length) {
    allCh.checked = all.every(function(c) { return c.checked; });
  }
}

function searchBill(billNoArg) {
  var bNo = billNoArg || document.getElementById("srchBillNo").value.trim();
  if (!bNo) { alert("Please enter a bill number!"); return; }
  document.getElementById("srchBillNo").value = bNo;
  document.getElementById("updCard").style.display = "none";
  document.getElementById("stInMsg").innerHTML = "⏳ Searching bill...";

  callApi("findStockInBill", bNo)
    .then(function(res) {
      if (!res || !res.found) {
        document.getElementById("stInMsg").innerHTML = "<span style='color:red;'>❌ Bill number not found!</span>";
        return;
      }
      document.getElementById("stInMsg").innerHTML = "";
      document.getElementById("updRowNumber").value = res.rowNumber || "";
      renderMatchedBillRowsList(res);
      document.getElementById("updBillStatus").value = res.billStatus || "Unpaid";
      document.getElementById("updStockStatus").value = res.stockStatus || "";
      document.getElementById("updPayDate").value = res.payDate || "";

      var primaryMed = getPrimarySelectedBillMedName() || (res.medName || "");
      var sheetPrevTxn = String(res.prevPaidTxn || res.lastPaidTxn || res.previousPaidTxn || "").trim();
      var pat = sheetPrevTxn || getLatestPaidTxnPatternForMed(primaryMed, res.mrCompany || "");
      if (sheetPrevTxn) {
        saveLatestPaidTxnPattern(res.mrCompany || "", sheetPrevTxn, primaryMed);
      }
      document.getElementById("updBaseTxnPattern").value = pat;
      document.getElementById("updTxnNo").value = "";
      onUpdStockStatusChange();
      updateMergedTxnPreview();
      document.getElementById("updCard").style.display = "block";

      // If backend findStockInBill didn't return prevPaidTxn yet, check sheet history for this medicine
      if (!sheetPrevTxn && primaryMed) {
        callApi("searchBillsByMedicine", primaryMed).then(function(histList) {
          if (!Array.isArray(histList) || !histList.length) return;
          for (var i = histList.length - 1; i >= 0; i--) {
            var it = histList[i];
            var st = String(it.billStatus || "").trim().toLowerCase();
            var tStr = String(it.txnNo || it.transactionNo || it.paymentTxn || "").trim();
            if (st === "paid" && tStr) {
              document.getElementById("updBaseTxnPattern").value = tStr;
              saveLatestPaidTxnPattern(res.mrCompany || "", tStr, primaryMed);
              updateMergedTxnPreview();
              break;
            }
          }
        }).catch(function() {});
      }
    })
    .catch(function(err) {
      document.getElementById("stInMsg").innerHTML = "<span style='color:red;'>Error: " + err.message + "</span>";
    });
}

function doUpdateBill() {
  var selectedRows = getMatchedRowNumbersFromSelection();
  if (!selectedRows.length) { alert("No bill or medicine row selected!"); return; }
  var btn = document.getElementById("bUpdateBill");
  btn.disabled = true; btn.textContent = "⏳ Updating...";

  var billStatus = document.getElementById("updBillStatus").value;
  var stockStatus = document.getElementById("updStockStatus").value;
  var payDate = (billStatus === "Paid") ? document.getElementById("updPayDate").value.trim() : "";
  var rawUtr = document.getElementById("updTxnNo").value.trim();
  var basePat = document.getElementById("updBaseTxnPattern").value || "";
  var mrText = document.getElementById("updSub").textContent || "";
  var mrPart = mrText.split("|")[0].replace("🏢", "").trim();

  var selectedMedNames = [];
  if (Array.isArray(activeBillMatchedRows) && activeBillMatchedRows.length) {
    activeBillMatchedRows.forEach(function(r) {
      if (selectedRows.indexOf(parseInt(r.rowNumber, 10)) > -1 && r.medName) {
        selectedMedNames.push(String(r.medName).trim());
      }
    });
  }
  var primaryMed = selectedMedNames[0] || getPrimarySelectedBillMedName();

  var finalTxn = "";
  if (billStatus === "Paid") {
    finalTxn = rawUtr ? buildMergedTransactionNo(rawUtr, mrPart, basePat, primaryMed) : "";
    if (finalTxn) saveLatestPaidTxnPattern(mrPart, finalTxn, selectedMedNames);
  }

  var stockOutDate = "";
  if (stockStatus === "Sold Out") {
    var now = new Date();
    stockOutDate = String(now.getDate()).padStart(2, "0") + "/" + String(now.getMonth() + 1).padStart(2, "0") + "/" + now.getFullYear();
  }

  var billNoVal = (document.getElementById("srchBillNo").value || "").trim();
  var updatePayload = {
    rowNumber: selectedRows[0],
    rowNumbers: selectedRows,
    billNo: billNoVal,
    billStatus: billStatus,
    stockStatus: stockStatus,
    payDate: payDate,
    txnNo: finalTxn,
    stockOutDate: stockOutDate
  };

  callApi("updateStockInBill", updatePayload)
  .then(function(msg) {
    btn.disabled = false; btn.textContent = "💾 Update Bill";
    document.getElementById("stInMsg").innerHTML = "<span style='color:#15803d;'>" + (msg || ("✓ " + selectedRows.length + " row(s) updated!")) + "</span>";
    document.getElementById("updCard").style.display = "none";
    document.getElementById("updMatchedRowsBox").innerHTML = "";
    activeBillMatchedRows = [];
    document.getElementById("srchBillNo").value = "";
    loadUnpaidDues();
  })
  .catch(function(err) {
    btn.disabled = false; btn.textContent = "💾 Update Bill";
    document.getElementById("stInMsg").innerHTML = "<span style='color:red;'>Error: " + err.message + "</span>";
  });
}

function loadUnpaidDues() {
  var area = document.getElementById("duesListArea");
  var mrBox = document.getElementById("mrDueSummaryBox");
  if (!area) return;
  area.innerHTML = "<p style='text-align:center;color:var(--text-muted);'>⏳ Loading live unpaid dues...</p>";
  if (mrBox) mrBox.innerHTML = "";

  callApi("fetchUnpaidBills", null)
    .then(function(list) {
      unpaidBillsCache = list || [];
      populateUpdateBillDropdowns();
      if (!list || !list.length) {
        area.innerHTML = "<p style='text-align:center;color:#16a34a;font-weight:bold;'>🎉 All supplier bills are paid!</p>";
        return;
      }

      // MR-wise total due summary
      var mrTotals = {};
      list.forEach(function(item) {
        var mr = item.mrCompany || "Unknown MR";
        mrTotals[mr] = (mrTotals[mr] || 0) + (parseFloat(item.amount || 0) || 0);
      });
      if (mrBox) {
        var mh = "<div style='background:var(--surface-box);border:1.5px solid var(--border-color);border-radius:10px;padding:8px;font-size: 0.79rem;'>";
        mh += "<div style='font-weight:800;margin-bottom:4px;color:var(--primary);'>🏢 MR-Wise Pending Summary</div>";
        Object.keys(mrTotals).forEach(function(mrKey) {
          mh += "<div style='display:flex;justify-content:space-between;padding:2px 0;font-weight:700;'><span>" + mrKey + "</span><span style='color:#dc2626;'>₹" + mrTotals[mrKey].toFixed(2) + "</span></div>";
        });
        mh += "</div>";
        mrBox.innerHTML = mh;
      }

      var h = "<div style='font-size: 0.86rem;margin-bottom:6px;font-weight:bold;color:var(--text-muted);'>Total Unpaid Bills: " + list.length + "</div>";
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        var daysColor = item.daysUnpaid > 30 ? "#dc2626" : (item.daysUnpaid > 15 ? "#d97706" : "#2563eb");
        h += "<div style='background:var(--surface-box);border:1px solid var(--border-color);border-left:5px solid " + daysColor + ";border-radius:10px;padding:8px 10px;margin-bottom:6px;'>";
        h += "<div style='display:flex;justify-content:space-between;font-weight:bold;font-size: 0.93rem;'>";
        h += "<span>📄 " + item.billNo + " - " + item.medName + "</span>";
        h += "<span style='color:#dc2626;'>₹" + parseFloat(item.amount || 0).toFixed(2) + "</span></div>";
        h += "<div style='font-size: 0.79rem;color:var(--text-muted);margin-top:2px;'>🏢 " + item.mrCompany + " | 📅 " + item.date + "</div>";
        h += "<div style='display:flex;justify-content:space-between;align-items:center;margin-top:5px;gap:6px;flex-wrap:wrap;'>";
        h += "<span style='font-size: 0.72rem;font-weight:bold;padding:2px 6px;border-radius:4px;background:#fef2f2;color:" + daysColor + ";'>⏳ " + item.daysUnpaid + " Days Overdue</span>";
        h += "<div style='display:flex;gap:5px;'>";
        h += "<button type='button' class='mini-btn' style='background:#16a34a;' onclick='openMarkPaidModal(" + i + ")'>✓ Mark Paid</button>";
        h += "<button type='button' class='mini-btn' style='background:#2563eb;' onclick='swSub(\"upd\");searchBill(\"" + item.billNo + "\")'>⚙️ Edit</button>";
        h += "</div></div></div>";
      }
      area.innerHTML = h;
    })
    .catch(function(err) {
      area.innerHTML = "<p style='color:red;text-align:center;'>Error: " + err.message + "</p>";
    });
}

function openMarkPaidModal(index) {
  var item = unpaidBillsCache[index];
  if (!item) return;
  document.getElementById("mpRowNumber").value = item.rowNumber || "";
  document.getElementById("mpStockStatus").value = item.stockStatus || "In Stock";
  document.getElementById("markPaidInfo").textContent = "📄 Bill #" + item.billNo + " | " + item.medName + " | ₹" + parseFloat(item.amount || 0).toFixed(2);
  document.getElementById("mpPayDate").value = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });
  document.getElementById("mpTxnNo").value = "";
  document.getElementById("markPaidModal").style.display = "flex";
}

function closeMarkPaidModal() {
  document.getElementById("markPaidModal").style.display = "none";
}

function confirmMarkPaid() {
  var rowNo = document.getElementById("mpRowNumber").value;
  var payDate = document.getElementById("mpPayDate").value.trim();
  var txnNo = document.getElementById("mpTxnNo").value.trim();
  if (!rowNo) { alert("Row number missing!"); return; }
  var btn = document.getElementById("bConfirmMarkPaid");
  btn.disabled = true; btn.textContent = "⏳ Saving...";

  callApi("updateStockInBill", {
    rowNumber: rowNo,
    billStatus: "Paid",
    stockStatus: document.getElementById("mpStockStatus").value || "In Stock",
    payDate: payDate,
    txnNo: txnNo
  }).then(function() {
    btn.disabled = false; btn.textContent = "💾 Mark as Paid";
    closeMarkPaidModal();
    loadUnpaidDues();
  }).catch(function(err) {
    btn.disabled = false; btn.textContent = "💾 Mark as Paid";
    alert("Error: " + err.message);
  });
}

function doSearchBillsByMed() {
  var q = document.getElementById("srchMedBillQuery").value.trim();
  if (!q) { alert("Please enter medicine name!"); return; }
  var area = document.getElementById("medBillResults");
  area.innerHTML = "<p style='text-align:center;color:var(--text-muted);'>Searching...</p>";

  callApi("searchBillsByMedicine", q)
    .then(function(res) {
      if (!res || !res.length) {
        area.innerHTML = "<p style='text-align:center;color:#dc2626;font-weight:bold;'>No invoice records found!</p>";
        return;
      }
      var h = "<p style='font-size: 0.79rem;font-weight:bold;color:var(--text-muted);'>Matching Invoices: " + res.length + "</p>";
      for (var i = 0; i < res.length; i++) {
        var item = res[i];
        var isPaid = (item.billStatus.toLowerCase() === 'paid');
        h += "<div style='background:var(--surface-box);border:1px solid var(--border-color);border-radius:8px;padding:8px;margin-bottom:6px;'>";
        h += "<div style='display:flex;justify-content:space-between;font-weight:bold;font-size: 0.93rem;'>";
        h += "<a href='javascript:void(0)' onclick='swSub(\"upd\");searchBill(\"" + item.billNo + "\")' style='color:var(--primary);text-decoration:underline;'>📄 " + item.billNo + "</a>";
        h += "<span style='color:" + (isPaid ? "#16a34a" : "#dc2626") + "'>" + item.billStatus + " (₹" + item.amount + ")</span></div>";
        h += "<div style='font-size: 0.79rem;color:var(--text-muted);margin-top:2px;'>💊 " + item.medName + " | 🏢 " + item.mrCompany + " | 📅 " + item.date + "</div>";
        h += "</div>";
      }
      area.innerHTML = h;
    })
    .catch(function(err) {
      area.innerHTML = "<p style='color:red;text-align:center;'>Error: " + err.message + "</p>";
    });
}

// ==========================================
// 8. INITIALIZATION
// ==========================================
window.onload = function() {
  try {
    var savedTheme = localStorage.getItem("mahajan_theme") || "default-light";
    applyTheme(savedTheme);
    if (localStorage.getItem("mahajan_compact_mode") === "1") toggleCompactMode();
    var savedScale = parseInt(localStorage.getItem("mahajan_font_scale_idx") || "0", 10) || 0;
    if (savedScale > 0) applyFontScale(savedScale);
  } catch (e) {}

  updateOnlineStatus();
  window.addEventListener("online", updateOnlineStatus);
  window.addEventListener("offline", updateOnlineStatus);

  try {
    var t = getLocalTodayString();
    document.getElementById("pD").value = t;
    document.getElementById("inDate").value = t;
    document.getElementById("rNo").value = "INV-" + Math.floor(1000 + Math.random() * 9000);
    aRow();
    addMultiStockRow();
    autoSelectShiftDoctor();
  } catch (e) {}

  loadStock();
  loadUnpaidDues();
  renderBillsLog();
  renderTodayCounters();
  checkDraftBanner();
  cTot();
  initPullToRefresh();
};


// ==========================================
// 9. INVOICE-BASED PATIENT MEDICINE RETURN (SAME-DAY SALES ADJUST + MASTER STOCK ADD)
// ==========================================
var activeReturnInvoice = null;

function populateReturnInvoiceDropdown() {
  var sel = document.getElementById("retInvDropdown");
  if (!sel) return;
  var logs = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  sel.innerHTML = "<option value=''>-- Select recent invoice (" + logs.length + ") --</option>";
  logs.forEach(function(b) {
    if (b.cancelled) return;
    var opt = document.createElement("option");
    opt.value = b.recNo || "";
    opt.textContent = (b.recNo || "-") + " | " + (b.patientName || "Patient") + " | " + (b.date || "") + " (₹" + parseFloat(b.grandTotal || 0).toFixed(0) + ")";
    sel.appendChild(opt);
  });
}

function lookupInvoiceForReturn() {
  var invNo = (document.getElementById("retInvInput").value || "").trim();
  var statusEl = document.getElementById("retInvStatus");
  var cardEl = document.getElementById("retInvoiceCard");
  if (!invNo) { alert("Please enter Invoice / Receipt number!"); return; }

  cardEl.style.display = "none";
  statusEl.innerHTML = "<span style='color:var(--primary);'>⏳ Searching invoice " + invNo + "...</span>";

  // 1. Check local bills log first
  var logs = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var localMatch = logs.find(function(b) {
    return !b.cancelled && String(b.recNo || "").toLowerCase() === invNo.toLowerCase();
  });

  if (localMatch && localMatch.payload && localMatch.payload.items && localMatch.payload.items.length) {
    statusEl.innerHTML = "";
    renderInvoiceReturnItems({
      recNo: localMatch.recNo,
      date: (localMatch.date || getLocalTodayString()).slice(0, 10),
      patientName: localMatch.patientName || "Patient",
      mobile: localMatch.mobile || "",
      payMode: localMatch.payMode || "Cash",
      discountPct: (localMatch.payload && localMatch.payload.discountPct !== undefined) ? parseFloat(localMatch.payload.discountPct) : 10,
      items: localMatch.payload.items,
      source: "local"
    });
    return;
  }

  // 2. Fallback to Apps Script backend lookup
  callApi("findPatientInvoice", invNo)
    .then(function(res) {
      if (!res || !res.found || !res.items || !res.items.length) {
        statusEl.innerHTML = "<span style='color:#dc2626;'>❌ Invoice '" + invNo + "' nahi mila!</span>";
        return;
      }
      statusEl.innerHTML = "";
      res.source = "sheet";
      renderInvoiceReturnItems(res);
    })
    .catch(function(err) {
      statusEl.innerHTML = "<span style='color:#dc2626;'>❌ Invoice lookup error: " + err.message + "</span>";
    });
}

function renderInvoiceReturnItems(inv) {
  activeReturnInvoice = inv;
  var today = getLocalTodayString();
  var isSameDay = (String(inv.date || "").slice(0, 10) === today);
  var discPct = (inv.discountPct !== undefined && !isNaN(parseFloat(inv.discountPct))) ? parseFloat(inv.discountPct) : 10;

  var hdr = "<div><b>Receipt:</b> " + inv.recNo + " | <b>Date:</b> " + inv.date +
    (isSameDay ? " <span class='badge' style='background:#dcfce7;color:#15803d;margin:0;'>Same-Day (Daily Sales Qty Auto-Update)</span>"
               : " <span class='badge' style='background:#fef3c7;color:#b45309;margin:0;'>Previous-Day Return</span>") +
    "</div>" +
    "<div><b>Patient:</b> " + inv.patientName + (inv.mobile ? " (" + inv.mobile + ")" : "") + " | <b>Discount:</b> " + discPct + "%</div>";
  document.getElementById("retInvHeader").innerHTML = hdr;

  var listEl = document.getElementById("retInvItemsList");
  var h = "";
  inv.items.forEach(function(it, idx) {
    var soldStrips = parseInt(it.strips !== undefined ? it.strips : (it.unit === "Strip" ? (it.rawQty || 1) : 0), 10) || 0;
    var soldTabs = parseInt(it.extraTabs !== undefined ? it.extraTabs : (it.unit === "Tablet" ? (it.rawQty || 1) : 0), 10) || 0;

    var stripOpts = "";
    for (var s = 0; s <= soldStrips; s++) stripOpts += "<option value='" + s + "'>" + s + "</option>";
    var tabOpts = "";
    for (var t = 0; t <= soldTabs; t++) tabOpts += "<option value='" + t + "'>" + t + "</option>";

    h += "<div class='ret-inv-item' data-idx='" + idx + "' style='background:var(--card-bg);border:1.5px solid var(--border-color);border-radius:10px;padding:8px;margin-top:6px;'>";
    h += "<div style='display:flex;justify-content:space-between;align-items:center;gap:6px;'>";
    h += "<label style='display:flex;align-items:center;gap:6px;margin:0;font-size: 0.93rem;cursor:pointer;'>";
    h += "<input type='checkbox' class='ri-chk' style='width:auto;margin:0;' onchange='recalcInvoiceReturn()'> <span>" + it.name + "</span>";
    h += "</label>";
    var soldDisplay = it.qtyStr || (soldStrips + (soldStrips === 1 ? " Strip (Pura Patta)" : " Strips (Pure Patte)"));
    h += "<span style='font-size: 0.79rem;color:var(--text-muted);font-weight:700;'>Sold: " + soldDisplay + "</span>";
    h += "</div>";
    h += "<div style='font-size: 0.79rem;color:var(--primary);margin-top:2px;'>🏷️ Batch: " + (it.batch || "-") + " | Paid Amt: ₹" + parseFloat(it.amount || 0).toFixed(2) + "</div>";

    h += "<div class='g3' style='margin-top:5px;'>";
    h += "<div><label style='margin-top:2px;'>Return Strips:</label><select class='ri-strip' onchange='autoCheckReturnRow(this); recalcInvoiceReturn();'>" + stripOpts + "</select></div>";
    h += "<div><label style='margin-top:2px;'>Return Tabs:</label><select class='ri-tab' onchange='autoCheckReturnRow(this); recalcInvoiceReturn();'>" + tabOpts + "</select></div>";
    h += "<div><label style='margin-top:2px;'>Return Val:</label><input type='text' class='ri-val' readonly value='₹0.00' style='background:var(--surface-soft);font-weight:bold;'></div>";
    h += "</div></div>";
  });

  listEl.innerHTML = h;
  document.getElementById("retInvoiceCard").style.display = "block";
  recalcInvoiceReturn();
}

function autoCheckReturnRow(selEl) {
  var box = selEl.closest(".ret-inv-item");
  if (!box) return;
  var s = parseInt(box.querySelector(".ri-strip").value || 0, 10);
  var t = parseInt(box.querySelector(".ri-tab").value || 0, 10);
  var chk = box.querySelector(".ri-chk");
  if (chk) chk.checked = (s > 0 || t > 0);
}

function recalcInvoiceReturn() {
  if (!activeReturnInvoice) return;
  var discPct = (activeReturnInvoice.discountPct !== undefined && !isNaN(parseFloat(activeReturnInvoice.discountPct))) ? parseFloat(activeReturnInvoice.discountPct) : 10;
  var grossRet = 0;

  document.querySelectorAll("#retInvItemsList .ret-inv-item").forEach(function(box) {
    var idx = parseInt(box.getAttribute("data-idx"), 10);
    var it = activeReturnInvoice.items[idx];
    var chk = box.querySelector(".ri-chk").checked;
    var retStrips = parseInt(box.querySelector(".ri-strip").value || 0, 10);
    var retTabs = parseInt(box.querySelector(".ri-tab").value || 0, 10);

    var val = 0;
    if (chk && it && (retStrips > 0 || retTabs > 0)) {
      var mObj = findMatchingMedicines(it.name)[0];
      var tabsPerStrip = (mObj && parseFloat(mObj.tabs) > 1) ? parseFloat(mObj.tabs) : 1;
      var stripRate = parseFloat(it.rate || 0) || (mObj ? parseFloat(mObj.price || 0) : 0);
      var tabRate = (tabsPerStrip > 1) ? (stripRate / tabsPerStrip) : stripRate;
      val = (retStrips * stripRate) + (retTabs * tabRate);
    }
    box.querySelector(".ri-val").value = "₹" + val.toFixed(2);
    grossRet += val;
  });

  var discDeduction = grossRet * (discPct / 100);
  var netRefund = Math.max(0, grossRet - discDeduction);

  document.getElementById("retGrossAmt").textContent = "₹" + grossRet.toFixed(2);
  document.getElementById("retDiscLabel").textContent = "Less Discount (" + discPct + "%):";
  document.getElementById("retDiscAmt").textContent = "-₹" + discDeduction.toFixed(2);
  document.getElementById("retNetRefund").textContent = "₹" + netRefund.toFixed(2);
}

function submitInvoiceReturn() {
  if (!activeReturnInvoice) return;
  var returnItems = [];
  var discPct = (activeReturnInvoice.discountPct !== undefined && !isNaN(parseFloat(activeReturnInvoice.discountPct))) ? parseFloat(activeReturnInvoice.discountPct) : 10;

  document.querySelectorAll("#retInvItemsList .ret-inv-item").forEach(function(box) {
    var idx = parseInt(box.getAttribute("data-idx"), 10);
    var it = activeReturnInvoice.items[idx];
    var chk = box.querySelector(".ri-chk").checked;
    var retStrips = parseInt(box.querySelector(".ri-strip").value || 0, 10);
    var retTabs = parseInt(box.querySelector(".ri-tab").value || 0, 10);
    if (!chk || !it || (retStrips <= 0 && retTabs <= 0)) return;

    var soldStrips = parseInt(it.strips !== undefined ? it.strips : (it.unit === "Strip" ? (it.rawQty || 1) : 0), 10) || 0;
    var soldTabs = parseInt(it.extraTabs !== undefined ? it.extraTabs : (it.unit === "Tablet" ? (it.rawQty || 1) : 0), 10) || 0;
    var remStrips = Math.max(0, soldStrips - retStrips);
    var remTabs = Math.max(0, soldTabs - retTabs);

    var mObj = findMatchingMedicines(it.name)[0];
    var tabsPerStrip = (mObj && parseFloat(mObj.tabs) > 1) ? parseFloat(mObj.tabs) : 1;
    var stripRate = parseFloat(it.rate || 0) || (mObj ? parseFloat(mObj.price || 0) : 0);
    var tabRate = (tabsPerStrip > 1) ? (stripRate / tabsPerStrip) : stripRate;
    var grossVal = (retStrips * stripRate) + (retTabs * tabRate);
    var netVal = Math.max(0, grossVal * (1 - discPct / 100));

    var remQtyParts = [];
    if (remStrips > 0) remQtyParts.push(remStrips + (remStrips === 1 ? " Strip (Pura Patta)" : " Strips (Pure Patte)"));
    if (remTabs > 0) remQtyParts.push(remTabs + (remTabs === 1 ? " Tab" : " Tabs"));
    if (!remQtyParts.length) remQtyParts.push("0 (Pura Patta Wapas)");

    returnItems.push({
      name: it.name,
      batch: it.batch || "-",
      retStrips: retStrips,
      retTabs: retTabs,
      retRawQty: retStrips + (tabsPerStrip > 1 ? (retTabs / tabsPerStrip) : retTabs),
      remStrips: remStrips,
      remTabs: remTabs,
      remRawQty: remStrips + (tabsPerStrip > 1 ? (remTabs / tabsPerStrip) : remTabs),
      remQtyStr: remQtyParts.join(" + ") || "0",
      remAmount: Math.max(0, (remStrips * stripRate) + (remTabs * tabRate)),
      grossReturnAmt: grossVal,
      netRefundAmt: netVal
    });
  });

  if (!returnItems.length) {
    alert("Kripya return karne wali kam se kam 1 medicine aur uski quantity select karein!");
    return;
  }

  var today = getLocalTodayString();
  var isSameDay = (String(activeReturnInvoice.date || "").slice(0, 10) === today);
  var totalNetRefund = returnItems.reduce(function(sum, x) { return sum + x.netRefundAmt; }, 0);

  var payload = {
    recNo: activeReturnInvoice.recNo,
    invoiceDate: activeReturnInvoice.date,
    returnDate: today,
    isSameDay: isSameDay,
    patientName: activeReturnInvoice.patientName,
    mobile: activeReturnInvoice.mobile || "",
    payMode: activeReturnInvoice.payMode || "Cash",
    discountPct: discPct,
    totalNetRefund: totalNetRefund,
    items: returnItems
  };

  var btn = document.getElementById("bProcessReturn");
  btn.disabled = true;
  btn.textContent = "⏳ Updating Master Stock & Sales Sheet...";

  callApi("processPatientMedicineReturn", payload)
    .then(function(res) {
      btn.disabled = false;
      btn.textContent = "↩️ Process Return & Update Stock";
      updateLocalBillAfterReturn(payload);
      document.getElementById("retInvStatus").innerHTML =
        "<div class='alert-box alert-info'>✅ " + ((res && res.msg) ? res.msg : ("Return processed! ₹" + totalNetRefund.toFixed(2) + " adjusted & Master Stock updated.")) + "</div>";
      document.getElementById("retInvoiceCard").style.display = "none";
      document.getElementById("retInvInput").value = "";
      populateReturnInvoiceDropdown();
      loadStock();
    })
    .catch(function(err) {
      btn.disabled = false;
      btn.textContent = "↩️ Process Return & Update Stock";
      document.getElementById("retInvStatus").innerHTML = "<div class='alert-box alert-err'>Error: " + err.message + "</div>";
    });
}

function updateLocalBillAfterReturn(retPayload) {
  try {
    var logs = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
    var idx = logs.findIndex(function(b) {
      return String(b.recNo || "").toLowerCase() === String(retPayload.recNo || "").toLowerCase();
    });
    if (idx === -1) return;

    var bill = logs[idx];
    bill.grandTotal = Math.max(0, (parseFloat(bill.grandTotal || 0) || 0) - (retPayload.totalNetRefund || 0));
    if (bill.splitDetail) {
      if ((bill.splitDetail.cash || 0) >= retPayload.totalNetRefund) {
        bill.splitDetail.cash -= retPayload.totalNetRefund;
      } else {
        var rem = retPayload.totalNetRefund - (bill.splitDetail.cash || 0);
        bill.splitDetail.cash = 0;
        bill.splitDetail.online = Math.max(0, (bill.splitDetail.online || 0) - rem);
      }
    }

    if (bill.payload && bill.payload.items) {
      var updatedItems = [];
      bill.payload.items.forEach(function(it) {
        var matchedRet = retPayload.items.find(function(r) {
          return String(r.name || "").toLowerCase() === String(it.name || "").toLowerCase() &&
                 String(r.batch || "-") === String(it.batch || "-");
        });
        if (!matchedRet) {
          updatedItems.push(it);
        } else if (matchedRet.remStrips > 0 || matchedRet.remTabs > 0) {
          it.strips = matchedRet.remStrips;
          it.extraTabs = matchedRet.remTabs;
          it.rawQty = matchedRet.remRawQty;
          it.qtyStr = matchedRet.remQtyStr;
          it.amount = matchedRet.remAmount;
          updatedItems.push(it);
        }
      });
      bill.payload.items = updatedItems;
      if (!updatedItems.length && bill.grandTotal <= 0.01) {
        bill.cancelled = true;
      }
    }

    logs[idx] = bill;
    localStorage.setItem("mahajan_bills_log", JSON.stringify(logs));
    renderBillsLog();
    renderTodayCounters();
  } catch (e) {}
}


// ==========================================
// 10. DYNAMIC UPI PAYMENT QR CODE
// ==========================================
var UPI_ACCOUNTS = {
  "HUF": {
    name: "Dr. Gaurav Mahajan",
    upi: "9350694938-3@axl"
  },
  "Jasjyot Kaur": {
    name: "Dr. Jasjyot Kaur",
    upi: "9654707843@pthdfc"
  },
  "Ajay": {
    name: "Ajay Gupta",
    upi: "7827160728@kotakbank"
  }
};

function openPaymentQrModal() {
  var payMode = document.getElementById("payModeSel").value;
  var paidTo = document.getElementById("paidToSel").value;
  var grandText = (document.getElementById("lGrd").textContent || "0").replace("₹", "").trim();
  var grandVal = parseFloat(grandText) || 0;

  var qrAmt = grandVal;
  if (payMode === "Split") {
    var onlinePart = parseFloat(document.getElementById("splitOnlineAmt").value) || 0;
    if (onlinePart > 0) qrAmt = onlinePart;
  }

  var qrAccSel = document.getElementById("qrAccountSel");
  if (paidTo && UPI_ACCOUNTS[paidTo]) {
    qrAccSel.value = paidTo;
  } else {
    qrAccSel.value = "HUF";
  }

  var pName = (document.getElementById("pNm").value || "").trim();
  var rNo = (document.getElementById("rNo").value || "").trim();
  document.getElementById("qrPatientInfo").textContent =
    (pName ? pName + " | " : "") + (rNo ? rNo : "Mahajan E.N.T. Clinic") +
    (payMode === "Split" ? " (Online Split Part)" : "");

  document.getElementById("qrAmountInput").value = qrAmt > 0 ? qrAmt.toFixed(2) : "";
  document.getElementById("qrModal").style.display = "flex";
  renderDynamicUpiQr();
}

function closePaymentQrModal() {
  document.getElementById("qrModal").style.display = "none";
}

function syncPaymentFromQr(accKey) {
  var pmSel = document.getElementById("payModeSel");
  var ptSel = document.getElementById("paidToSel");
  if (pmSel && pmSel.value !== "Split") {
    pmSel.value = "Online";
    onPaymentModeChange();
  }
  if (ptSel && accKey) {
    ptSel.value = accKey;
  }
  saveDraftBill();
}

function renderDynamicUpiQr() {
  var accKey = document.getElementById("qrAccountSel").value;
  syncPaymentFromQr(accKey);
  var account = UPI_ACCOUNTS[accKey] || UPI_ACCOUNTS["HUF"];
  var amount = parseFloat(document.getElementById("qrAmountInput").value) || 0;
  var qrBox = document.getElementById("upiQrBox");
  var details = document.getElementById("qrAccountDetails");

  qrBox.innerHTML = "";

  if (typeof QRCode === "undefined") {
    details.innerHTML = "<span style='color:#dc2626;'>QR library load nahi hui (internet check karein).</span>";
    return;
  }

  if (amount <= 0) {
    details.innerHTML = "<span style='color:#d97706;'>QR banane ke liye amount daalein.</span>";
    return;
  }

  var rNo = (document.getElementById("rNo").value || "").trim();
  var note = "Mahajan ENT Clinic" + (rNo ? " " + rNo : "");
  var upiString = "upi://pay?pa=" + encodeURIComponent(account.upi) +
    "&pn=" + encodeURIComponent(account.name) +
    "&am=" + amount.toFixed(2) +
    "&cu=INR&tn=" + encodeURIComponent(note);

  new QRCode(qrBox, {
    text: upiString,
    width: 210,
    height: 210,
    correctLevel: QRCode.CorrectLevel.M
  });

  details.innerHTML = account.name + "<br><span style='color:#16a34a;font-size:1.15rem;'>₹" + amount.toFixed(2) + "</span><br><span style='font-size:0.78rem;color:var(--text-muted);'>" + account.upi + "</span>";
}
