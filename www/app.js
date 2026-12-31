var editingOriginalRecNo = null;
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
var currentStockCategory = "all";
var currentRenderedStockList = [];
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

function applyTheme(themeName, skipCloudPush) {
  var name = themeName || "default-light";
  if (name === "default-light") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", name);
  }
  var sel = document.getElementById("themeSel");
  if (sel && sel.value !== name) sel.value = name;
  var sel2 = document.getElementById("themeSelSettings");
  if (sel2 && sel2.value !== name) sel2.value = name;
  try { localStorage.setItem("mahajan_theme", name); } catch (e) {}
  var cBg = "";
  try { cBg = localStorage.getItem("mahajan_custom_bg_color") || ""; } catch (e) {}
  if (cBg) applyCustomBgColor(cBg, true);
  if (!skipCloudPush) pushSettingsToCloud();
}

function updateSyncStatus(syncLabel) {
  var el = document.getElementById("syncStatusLine");
  if (!el) return;
  var nowStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (syncLabel) {
    try { localStorage.setItem("mahajan_last_sync_time", nowStr); } catch (e) {}
  }
  var lastT = "";
  try { lastT = localStorage.getItem("mahajan_last_sync_time") || "--"; } catch (e) {}
  el.textContent = (navigator.onLine ? "🟢 Online" : "🔴 Offline") + " • Last Sync: " + lastT;
}

function updateOnlineStatus() {
  var banner = document.getElementById("offlineBanner");
  if (banner) banner.style.display = navigator.onLine ? "none" : "block";
  updateSyncStatus(false);
  renderOfflineQueueBanner();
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
    syncRecentBillsFromSheet();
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
      updateSyncStatus(true);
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


function renderStockCategoryChips() {
  var box = document.getElementById("stockCatChips");
  if (!box) return;
  var cats = {};
  (mData || []).forEach(function(m) {
    var c = String(m.category || m.cat || m.group || "").trim();
    if (c) cats[c] = (cats[c] || 0) + 1;
  });
  var keys = Object.keys(cats).sort();
  if (!keys.length) { box.innerHTML = ""; return; }
  var h = "<button type='button' class='chip" + (currentStockCategory === "all" ? " active" : "") + "' onclick='setStockCategory(\"all\")'>All Categories</button>";
  keys.forEach(function(k) {
    var safeK = k.replace(/'/g, "\\'").replace(/"/g, "&quot;");
    h += "<button type='button' class='chip" + (currentStockCategory === k ? " active" : "") + "' onclick='setStockCategory(\"" + safeK + "\")'>" + k + " (" + cats[k] + ")</button>";
  });
  box.innerHTML = h;
}

function setStockCategory(cat) {
  currentStockCategory = cat || "all";
  renderStockCategoryChips();
  renderFilteredStock();
}

function selectAllVisibleForMrOrder() {
  if (!currentRenderedStockList || !currentRenderedStockList.length) {
    alert("Koi medicine visible nahi hai select karne ke liye.");
    return;
  }
  currentRenderedStockList.forEach(function(m) {
    if (m && m.name) selectedMrItems[m.name] = true;
  });
  renderFilteredStock();
}

function openMedSalesHistory(medName) {
  var titleEl = document.getElementById("medSalesHistTitle");
  var bodyEl = document.getElementById("medSalesHistBody");
  if (titleEl) titleEl.textContent = "📊 Sales History: " + medName;
  var logs = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var low = String(medName || "").trim().toLowerCase();
  var hits = [];
  logs.forEach(function(b) {
    if (b.cancelled || !b.payload || !Array.isArray(b.payload.items)) return;
    b.payload.items.forEach(function(it) {
      if (String(it.name || "").trim().toLowerCase() === low) {
        hits.push({
          date: b.date || "-",
          time: b.time || "",
          recNo: b.recNo || "-",
          patient: b.patientName || "Patient",
          qty: it.qtyStr || it.rawQty || "-",
          amt: parseFloat(it.amount || 0) || 0
        });
      }
    });
  });
  if (!hits.length) {
    bodyEl.innerHTML = "<p style='text-align:center;color:var(--text-muted);font-weight:700;'>Local bill history mein is medicine ki abhi koi sale entry nahi mili.</p>";
  } else {
    var totAmt = hits.reduce(function(s, x) { return s + x.amt; }, 0);
    var h = "<div style='background:var(--surface-box);padding:7px 9px;border-radius:8px;margin-bottom:8px;font-weight:800;color:var(--primary);'>Total Sales Found: " + hits.length + " | Gross Value: ₹" + totAmt.toFixed(2) + "</div>";
    hits.slice(0, 30).forEach(function(x) {
      h += "<div style='padding:6px 0;border-bottom:1px dashed var(--border-color);display:flex;justify-content:space-between;gap:6px;'>";
      h += "<div><b>" + x.patient + "</b> (" + x.recNo + ")<br><span style='color:var(--text-muted);font-size:0.78rem;'>📅 " + x.date + (x.time ? " " + x.time : "") + " • Qty: " + x.qty + "</span></div>";
      h += "<div style='font-weight:800;color:#16a34a;white-space:nowrap;'>₹" + x.amt.toFixed(2) + "</div></div>";
    });
    bodyEl.innerHTML = h;
  }
  document.getElementById("medSalesHistModal").style.display = "flex";
}

function closeMedSalesHistModal() {
  document.getElementById("medSalesHistModal").style.display = "none";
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
    if (currentStockCategory !== "all" && String(m.category || m.cat || m.group || "").trim() !== currentStockCategory) continue;
    if (q && (m.name || "").toLowerCase().indexOf(q) === -1 && (m.rack || m.shelf || "").toLowerCase().indexOf(q) === -1) continue;

    var isDisc = (m.discontinue && m.discontinue.toString().toLowerCase() === 'yes');
    var numStk = (m.numStock !== undefined) ? parseFloat(m.stock || m.numStock || 0) : parseFloat(m.stock || 0);
    var stockDisp = m.stockStr || m.stock || "0";
    var isSoldOut = (stockDisp === "0" || stockDisp === "" || stockDisp.toLowerCase().indexOf("sold out") > -1 || numStk <= 0);
    var minLvl = getCustomMinStock(m.name);
    var isLow = (!isSoldOut && numStk > 0 && numStk <= minLvl) || (minLvl === 5 && m.status && m.status.toUpperCase().indexOf("LOW") > -1);
    var isExp = isExpiringSoonOrExpired(m);
    var isLooseOpen = (String(stockDisp).toLowerCase().indexOf("tablet") > -1);

    if (currentStockFilter === "low") {
      if (isDisc || !isLow) continue;
    } else if (currentStockFilter === "expiring") {
      if (isDisc || !isExp) continue;
    } else if (currentStockFilter === "loose") {
      if (isSoldOut || !isLooseOpen) continue;
    } else if (currentStockFilter === "out") {
      if (!isSoldOut) continue;
    } else {
      // "all": hide out-of-stock discontinued medicines; show discontinued with stock until depleted
      if (isDisc && isSoldOut) continue;
    }
    list.push(m);
  }
  currentRenderedStockList = list;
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
  renderStockCategoryChips();
}

function rCards(l) {
  var c = document.getElementById("cStock");
  if (!l || !l.length) {
    c.innerHTML = "<p style='text-align:center;color:var(--text-muted);font-weight:600;'>No medicines found for this filter</p>";
    return;
  }
  // Detect multi-batch medicines to show "Sell First" on earliest expiry
  var batchCounts = {};
  var earliestBatchMap = {};
  (mData || []).forEach(function(item) {
    var k = String(item.name || "").toLowerCase();
    batchCounts[k] = (batchCounts[k] || 0) + 1;
    var dt = parseExpiryDate(item.expiry);
    if (dt && (!earliestBatchMap[k] || dt < earliestBatchMap[k].dt)) {
      earliestBatchMap[k] = { dt: dt, batch: String(item.batch || "") };
    }
  });

  var h = "";
  for (var i = 0; i < l.length; i++) {
    var m = l[i];
    var medKeyLow = String(m.name || "").toLowerCase();
    var isSellFirst = (batchCounts[medKeyLow] > 1 && earliestBatchMap[medKeyLow] && earliestBatchMap[medKeyLow].batch === String(m.batch || ""));
    var minLvl = getCustomMinStock(m.name);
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
    if (isSellFirst) {
      h += "<span class='badge' style='background:#fef08a;color:#854d0e;'>⚡ Sell First (Earliest Exp)</span>";
    }

    if (isMarginBadgeEnabled()) {
      var mrpNum = parseFloat(String(m.mrp || m.price || 0).replace(/[^0-9.]/g, "")) || 0;
      var costNum = parseFloat(String(m.purchasePrice || m.cost || 0).replace(/[^0-9.]/g, "")) || 0;
      if (!costNum) {
        try {
          var rHist = JSON.parse(localStorage.getItem("mahajan_stock_rates") || "{}");
          if (rHist[m.name]) costNum = parseFloat(rHist[m.name]) || 0;
        } catch (e) {}
      }
      if (mrpNum > 0 && costNum > 0) {
        var sale10 = mrpNum * 0.9;
        var prof = sale10 - costNum;
        var pct = (prof / sale10) * 100;
        var pCol = prof >= 0 ? "#15803d" : "#b91c1c";
        var pBg = prof >= 0 ? "#dcfce7" : "#fee2e2";
        h += "<span class='badge' style='background:" + pBg + ";color:" + pCol + ";'>💹 Profit (10% off): ₹" + prof.toFixed(1) + " (" + pct.toFixed(0) + "%)</span>";
      }
    }

    h += "<div class='card-actions'>";
    h += "<button type='button' class='mini-btn' style='background:#16a34a;' onclick='quickAddToBill(\"" + safeMedName + "\")'>➕ Bill Mein Jodein</button>";
    h += "<button type='button' class='mini-btn' style='background:#0f766e;' onclick='openMedSalesHistory(\"" + safeMedName + "\")'>📊 Sales</button>";
    h += "<button type='button' class='mini-btn' style='background:#2563eb;' onclick='quickRestockMed(\"" + safeMedName + "\")'>📥 Stock-In</button>";
    h += "<button type='button' class='mini-btn' style='background:#64748b;' onclick='setCustomMinStock(\"" + safeMedName + "\")'>⚙️ Min: " + minLvl + "</button>";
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
  var area = document.getElementById("mrOrderButtonsArea");
  if (!bar || !cnt) return;
  cnt.textContent = String(keys.length);
  bar.style.display = keys.length > 0 ? "block" : "none";
  if (area && keys.length > 0) {
    var groups = {};
    keys.forEach(function(mn) {
      var med = mData.find(function(x) { return x.name === mn; });
      var mr = (med && (med.mrCompany || med.companyAndMr || med.company || med.mr)) || "Other MR";
      if (!groups[mr]) groups[mr] = [];
      groups[mr].push(mn);
    });
    var bh = "";
    Object.keys(groups).forEach(function(mrName) {
      var safeMr = mrName.replace(/'/g, "\\'").replace(/"/g, "&quot;");
      bh += "<button type='button' class='mini-btn' style='background:#059669;' onclick='sendMrOrderWhatsAppForMr(\"" + safeMr + "\")'>📲 " + mrName + " (" + groups[mrName].length + ")</button>";
    });
    area.innerHTML = bh;
  } else if (area) {
    area.innerHTML = "";
  }
}

function clearMrOrderSelection() {
  selectedMrItems = {};
  renderFilteredStock();
}

function sendMrOrderWhatsAppForMr(targetMr) {
  var keys = Object.keys(selectedMrItems).filter(function(mn) {
    var med = mData.find(function(x) { return x.name === mn; });
    var mr = (med && (med.mrCompany || med.companyAndMr || med.company || med.mr)) || "Other MR";
    return mr === targetMr;
  });
  if (!keys.length) return;
  var lines = ["Hello " + targetMr + ", please share stock/order for Mahajan E.N.T. Clinic:", ""];
  keys.forEach(function(mn, i) {
    var med = mData.find(function(x) { return x.name === mn; });
    var stk = med ? (med.stockStr || med.stock || "") : "";
    lines.push((i + 1) + ". " + mn + (stk ? " (Current Stock: " + stk + ")" : ""));
  });
  var phone = getMrPhone(targetMr);
  var url = "https://wa.me/" + (phone ? phone : "") + "?text=" + encodeURIComponent(lines.join("\n"));
  window.open(url, "_blank");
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

// Voice Search (ON by default, supports English/Medicine & Hindi, live pulse + toast)
var _activeVoiceRec = null;
var _voiceToastTimer = null;

function isVoiceSearchEnabled() {
  try {
    var v = localStorage.getItem("mahajan_voice_search_enabled");
    return v === null ? true : (v === "1");
  } catch (e) { return true; }
}

function getVoiceSearchLang() {
  try { return localStorage.getItem("mahajan_voice_lang") || "en-IN"; } catch (e) { return "en-IN"; }
}

function applyVoiceSearchUIState() {
  var on = isVoiceSearchEnabled();
  document.body.classList.toggle("voice-off", !on);
  var chk = document.getElementById("chkVoiceSearchEnabled");
  if (chk) chk.checked = on;
  var sel = document.getElementById("voiceLangSel");
  if (sel) sel.value = getVoiceSearchLang();
}

function toggleVoiceSearchEnabled(checked) {
  try { localStorage.setItem("mahajan_voice_search_enabled", checked ? "1" : "0"); } catch (e) {}
  applyVoiceSearchUIState();
  pushSettingsToCloud();
}

function setVoiceSearchLang(lang) {
  var clean = (lang === "hi-IN") ? "hi-IN" : "en-IN";
  try { localStorage.setItem("mahajan_voice_lang", clean); } catch (e) {}
  pushSettingsToCloud();
}

function showVoiceToast(msg, borderColor, autoHideMs) {
  var t = document.getElementById("voiceToast");
  if (!t) return;
  clearTimeout(_voiceToastTimer);
  t.textContent = msg;
  t.style.borderColor = borderColor || "#22c55e";
  t.style.display = "block";
  if (autoHideMs) {
    _voiceToastTimer = setTimeout(function() { t.style.display = "none"; }, autoHideMs);
  }
}

function hideVoiceToast() {
  clearTimeout(_voiceToastTimer);
  var t = document.getElementById("voiceToast");
  if (t) t.style.display = "none";
}

function applySpokenResultToInput(inputId, spoken) {
  var inp = document.getElementById(inputId);
  if (!inp || !spoken) return;
  inp.value = spoken;
  if (inputId === "tSrch") fStock();
  else if (inputId === "histSearchInput") renderBillsLog();
  else if (inputId === "duesSearchInput") renderFilteredDuesList();
  else if (inputId === "auditSearchInput") renderAuditList();
  else if (inputId === "pNm") { autoCapitalizePatientName(); saveDraftBill(); }
  else if (inputId === "srchMedBillQuery") { doSearchBillsByMed(); }
  else if (inputId.indexOf("medInp_") === 0) {
    var rId = parseInt(inputId.replace("medInp_", ""), 10);
    if (!isNaN(rId)) { onM(rId); saveDraftBill(); }
  }
  showVoiceToast("✅ सुना गया: " + spoken, "#22c55e", 2200);
}

var _aiVoiceRecorder = null;
var _aiVoiceStream = null;
var _aiVoiceChunks = [];
var _aiVoiceTimer = null;
var _aiVoiceInputId = null;
var _aiVoiceBtn = null;

function stopAiVoiceRecording() {
  clearTimeout(_aiVoiceTimer);
  _aiVoiceTimer = null;
  if (_aiVoiceRecorder && _aiVoiceRecorder.state === "recording") {
    try { _aiVoiceRecorder.stop(); } catch (e) {}
  }
}

function cleanupAiVoiceStream() {
  clearTimeout(_aiVoiceTimer);
  _aiVoiceTimer = null;
  if (_aiVoiceStream) {
    try { _aiVoiceStream.getTracks().forEach(function(t) { t.stop(); }); } catch (e) {}
    _aiVoiceStream = null;
  }
  _aiVoiceRecorder = null;
  document.querySelectorAll(".voice-mic-btn.voice-active").forEach(function(b) { b.classList.remove("voice-active"); });
}

async function transcribeAudioWithGemini(audioBlob, inputId) {
  var apiKey = getSavedAiApiKey();
  if (!apiKey) {
    showVoiceToast("🔑 Pehle Gemini API Key save karein (Settings → Gemini AI Key)", "#f59e0b", 3500);
    openAiKeyModal();
    return;
  }

  showVoiceToast("🤖 AI sun kar likh raha hai...", "#3b82f6", 0);

  var base64Audio = await new Promise(function(resolve, reject) {
    var reader = new FileReader();
    reader.onloadend = function() {
      var res = String(reader.result || "");
      var idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = function() { reject(new Error("Audio read failed")); };
    reader.readAsDataURL(audioBlob);
  });

  var mimeType = (audioBlob && audioBlob.type) ? audioBlob.type.split(";")[0] : "audio/webm";
  var lang = getVoiceSearchLang();
  var isMedField = (inputId === "tSrch" || inputId === "srchMedBillQuery" || inputId === "auditSearchInput" || inputId.indexOf("medInp_") === 0);
  var medHint = "";
  if (isMedField && Array.isArray(mData) && mData.length) {
    var sampleMeds = mData.slice(0, 80).map(function(x) { return x.name; }).filter(Boolean).join(", ");
    medHint = " If the speaker says a medicine name, match it closely to this clinic list if possible: [" + sampleMeds + "].";
  }

  var promptText = "Transcribe the exact spoken words from this short voice recording for an Indian ENT clinic app. " +
    (lang === "hi-IN" ? "Language preference: Hindi/Hinglish." : "Language preference: Indian English.") +
    medHint +
    " Return ONLY the clean transcribed text (no quotes, no markdown, no extra commentary). If nothing clear was spoken, return an empty string.";

  var url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(apiKey);
  var resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{
        parts: [
          { text: promptText },
          { inline_data: { mime_type: mimeType, data: base64Audio } }
        ]
      }],
      generationConfig: { temperature: 0.1 }
    })
  });
  var data = await resp.json();
  if (!resp.ok || data.error) {
    var errMsg = (data && data.error && data.error.message) ? data.error.message : ("HTTP " + resp.status);
    throw new Error(errMsg);
  }
  var rawText = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text) || "";
  var spoken = String(rawText).replace(/^[`"'\s]+|[`"'\s.,!?।]+$/g, "").trim();
  if (spoken) {
    applySpokenResultToInput(inputId, spoken);
  } else {
    showVoiceToast("🎤 Koi clear aawaz nahi sunai di — phir se try karein.", "#f59e0b", 2800);
  }
}

async function startAiMicVoiceSearch(inputId, triggerBtn) {
  if (_aiVoiceRecorder && _aiVoiceRecorder.state === "recording") {
    stopAiVoiceRecording();
    return;
  }

  var apiKey = getSavedAiApiKey();
  if (!apiKey) {
    showVoiceToast("🔑 In-App AI Mic ke liye apni Gemini API Key save karein", "#f59e0b", 3500);
    openAiKeyModal();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
    showVoiceToast("⚠️ Is device mein audio recorder support nahi hai.", "#ef4444", 3500);
    return;
  }

  try {
    _aiVoiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    showVoiceToast("🎤 Mic access error: " + (err && err.message ? err.message : "Permission check karein"), "#ef4444", 3500);
    return;
  }

  _aiVoiceChunks = [];
  _aiVoiceInputId = inputId;
  _aiVoiceBtn = triggerBtn;

  var options = {};
  if (MediaRecorder.isTypeSupported) {
    if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) options.mimeType = "audio/webm;codecs=opus";
    else if (MediaRecorder.isTypeSupported("audio/webm")) options.mimeType = "audio/webm";
    else if (MediaRecorder.isTypeSupported("audio/mp4")) options.mimeType = "audio/mp4";
  }

  try {
    _aiVoiceRecorder = new MediaRecorder(_aiVoiceStream, options);
  } catch (e) {
    _aiVoiceRecorder = new MediaRecorder(_aiVoiceStream);
  }

  _aiVoiceRecorder.ondataavailable = function(ev) {
    if (ev.data && ev.data.size > 0) _aiVoiceChunks.push(ev.data);
  };

  _aiVoiceRecorder.onstop = function() {
    var targetId = _aiVoiceInputId;
    var blobType = (_aiVoiceRecorder && _aiVoiceRecorder.mimeType) || "audio/webm";
    var blob = new Blob(_aiVoiceChunks, { type: blobType });
    _aiVoiceChunks = [];
    cleanupAiVoiceStream();
    if (!blob || blob.size < 400) {
      showVoiceToast("🎤 Recording bahut chhoti thi — 1-2 sec bolkar rukhein.", "#f59e0b", 2600);
      return;
    }
    transcribeAudioWithGemini(blob, targetId).catch(function(err) {
      showVoiceToast("❌ AI Voice Error: " + (err && err.message ? err.message : "Try again"), "#ef4444", 3800);
    });
  };

  if (triggerBtn) triggerBtn.classList.add("voice-active");
  showVoiceToast("🎤 Bolna shuru karein... (Done hone par Mic dubara dabayein)", "#22c55e", 0);

  _aiVoiceRecorder.start();
  // Auto-stop after 8 seconds so it never hangs
  _aiVoiceTimer = setTimeout(function() {
    stopAiVoiceRecording();
  }, 8000);
}

function startVoiceSearch(inputId, triggerBtn) {
  if (!isVoiceSearchEnabled()) {
    alert("Voice Search abhi Settings mein OFF hai. Menu → Settings se ON karein.");
    return;
  }

  // If AI Mic is already recording, tapping mic stops it and transcribes immediately
  if (_aiVoiceRecorder && _aiVoiceRecorder.state === "recording") {
    stopAiVoiceRecording();
    return;
  }

  // 1. Prefer native Capacitor SpeechRecognition plugin if installed in APK
  var capSpeech = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SpeechRecognition;
  if (capSpeech && typeof capSpeech.start === "function") {
    var lang = getVoiceSearchLang();
    if (triggerBtn) triggerBtn.classList.add("voice-active");
    showVoiceToast(lang === "hi-IN" ? "🎤 बोलिए... सुन रहे हैं (हिंदी)" : "🎤 बोलिए... Listening (Medicine / Name)", "#22c55e", 0);
    Promise.resolve()
      .then(function() {
        return typeof capSpeech.requestPermissions === "function" ? capSpeech.requestPermissions() : null;
      })
      .then(function() {
        return capSpeech.start({ language: lang, maxResults: 1, partialResults: false, popup: true });
      })
      .then(function(res) {
        if (triggerBtn) triggerBtn.classList.remove("voice-active");
        var matches = (res && (res.matches || res.value)) || [];
        var raw = Array.isArray(matches) ? (matches[0] || "") : String(matches || "");
        var spoken = String(raw).replace(/[.,!?।]+$/g, "").trim();
        if (spoken) applySpokenResultToInput(inputId, spoken);
        else hideVoiceToast();
      })
      .catch(function() {
        if (triggerBtn) triggerBtn.classList.remove("voice-active");
        startAiMicVoiceSearch(inputId, triggerBtn);
      });
    return;
  }

  // 2. Use In-App AI Mic directly (works 100% inside Android WebView APK with Mic permission!)
  startAiMicVoiceSearch(inputId, triggerBtn);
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
    "<div class='voice-input-row'>" +
      "<input type='text' id='medInp_" + rCount + "' list='medDatalist' class='sm-input' placeholder='Type or speak medicine...' onchange='onM(" + rCount + "); saveDraftBill();' oninput='onM(" + rCount + "); saveDraftBill();'>" +
      "<button type='button' class='voice-mic-btn' onclick='startVoiceSearch(\"medInp_" + rCount + "\", this)' title='Speak Medicine Name'>🎤</button>" +
    "</div>" +
    "<label style='margin-top:6px;'>🏷️ Batch (FEFO Auto-Selected):</label>" +
    "<select class='sbatch' onchange='onBatchChange(" + rCount + "); saveDraftBill();'><option value=''>-- Auto FEFO --</option></select>" +
    "<div class='g3'>" +
      "<div><label>Strips:</label><select class='sstrip' onchange='cRow(" + rCount + "); saveDraftBill();'>" + opts + "</select>" +
        "<div class='qty-quick-row'><button type='button' class='qbtn' onclick='setRowQuickQty(" + rCount + ",\"strip\",1)'>1</button><button type='button' class='qbtn' onclick='setRowQuickQty(" + rCount + ",\"strip\",2)'>2</button></div>" +
      "</div>" +
      "<div><label>Loose Tabs:</label><select class='stab' onchange='cRow(" + rCount + "); saveDraftBill();'>" + opts + "</select>" +
        "<div class='qty-quick-row'><button type='button' class='qbtn' onclick='setRowQuickQty(" + rCount + ",\"tab\",2)'>2</button><button type='button' class='qbtn' onclick='setRowQuickQty(" + rCount + ",\"tab\",4)'>4</button><button type='button' class='qbtn' onclick='setRowQuickQty(" + rCount + ",\"tab\",5)'>5</button><button type='button' class='qbtn' onclick='setRowQuickQty(" + rCount + ",\"tab\",7)'>7</button><button type='button' class='qbtn' onclick='setRowQuickQty(" + rCount + ",\"tab\",10)'>10</button></div>" +
      "</div>" +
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

  // Auto-add next empty row if this is the last row and medicine + qty is filled (skip during AI auto-fill)
  if (!window.suppressAutoAddRow) {
    var allRows = document.querySelectorAll("#mList .ibox");
    if (allRows.length && allRows[allRows.length - 1] === r) {
      var medVal = (r.querySelector(".sm-input").value || "").trim();
      if (medVal && (strips > 0 || extraTabs > 0)) {
        aRow();
      }
    }
  }
}

function setRowQuickQty(id, type, val) {
  var r = document.getElementById("r_" + id);
  if (!r) return;
  if (type === "strip") {
    r.querySelector(".sstrip").value = String(val);
  } else {
    r.querySelector(".stab").value = String(val);
  }
  cRow(id);
  saveDraftBill();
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
  var chkBox = document.getElementById("payReceivedChkBox");
  if (chkBox) chkBox.style.display = (mode === "Online" || mode === "Split") ? "block" : "none";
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
  calcCashChange();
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
        var rKey = String(m.recNo || "").replace(/'/g, "\\'");
        h += "<span style='display:inline-block;margin:2px 4px 2px 0;padding:3px 7px;background:var(--surface-soft);border-radius:6px;font-weight:700;'>" +
          (m.recNo || "-") + " • ₹" + parseFloat(m.grandTotal || 0).toFixed(0) +
          (m.payload && m.payload.items && m.payload.items.length ? " <button type='button' class='mini-btn' style='background:#7c3aed;padding:2px 6px;font-size:0.7rem;margin-left:3px;' onclick='repeatPatientPastMeds(\"" + rKey + "\")'>🔁 Repeat Meds</button>" : "") +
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


function repeatPatientPastMeds(recNo) {
  var logs = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var match = logs.find(function(b) { return String(b.recNo || "") === String(recNo || ""); });
  if (!match || !match.payload || !Array.isArray(match.payload.items) || !match.payload.items.length) {
    alert("Is bill ki medicines available nahi hain.");
    return;
  }
  document.getElementById("mList").innerHTML = "";
  rCount = 0;
  window.suppressAutoAddRow = true;
  try {
    match.payload.items.forEach(function(it) {
      aRow();
      var row = document.getElementById("r_" + rCount);
      if (row) {
        row.querySelector(".sm-input").value = it.name || "";
        onM(rCount, it.batch || "");
        row.querySelector(".sstrip").value = String(it.strips !== undefined ? it.strips : 0);
        row.querySelector(".stab").value = String(it.extraTabs !== undefined ? it.extraTabs : 0);
        cRow(rCount);
      }
    });
  } finally {
    window.suppressAutoAddRow = false;
  }
  if (!rCount) aRow();
  cTot();
  saveDraftBill();
  alert("✅ " + match.recNo + " ki medicines load ho gayi hain!");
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

// ==========================================
// DUPLICATE INVOICE GUARD & DOUBLE-SUBMIT LOCK
// ==========================================
var isBillSubmitting = false;

function getSubmittedInvoicesMap() {
  try { return JSON.parse(localStorage.getItem("mahajan_submitted_invoices") || "{}"); } catch (e) { return {}; }
}

function setSubmittedInvoiceState(recNo, stateObj) {
  if (!recNo) return;
  try {
    var map = getSubmittedInvoicesMap();
    map[String(recNo).trim().toUpperCase()] = stateObj;
    // Prune old entries beyond 100
    var keys = Object.keys(map);
    if (keys.length > 100) {
      keys.sort(function(a, b) { return (map[b].ts || 0) - (map[a].ts || 0); });
      var next = {};
      keys.slice(0, 100).forEach(function(k) { next[k] = map[k]; });
      map = next;
    }
    localStorage.setItem("mahajan_submitted_invoices", JSON.stringify(map));
  } catch (e) {}
}

function isInvoiceAlreadyLocallySaved(recNo) {
  var key = String(recNo || "").trim().toUpperCase();
  if (!key) return false;
  var map = getSubmittedInvoicesMap();
  if (map[key] && map[key].status === "saved") return true;
  try {
    var logs = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
    return logs.some(function(b) {
      return !b.cancelled && String(b.recNo || "").trim().toUpperCase() === key;
    });
  } catch (e) { return false; }
}

function generateFreshInvoiceNumber() {
  var newNo = "INV-" + Math.floor(1000 + Math.random() * 9000);
  var guard = 0;
  while (isInvoiceAlreadyLocallySaved(newNo) && guard < 20) {
    newNo = "INV-" + Math.floor(1000 + Math.random() * 9000);
    guard++;
  }
  return newNo;
}

function reconcilePendingInvoiceOnResume() {
  if (!navigator.onLine || isBillSubmitting) return;
  var curRec = (document.getElementById("rNo") ? document.getElementById("rNo").value : "").trim().toUpperCase();
  if (!curRec) return;
  var map = getSubmittedInvoicesMap();
  var recState = map[curRec];
  if (!recState || recState.status !== "pending") return;

  callApi("findPatientInvoice", curRec).then(function(res) {
    if (res && res.found) {
      setSubmittedInvoiceState(curRec, { status: "saved", ts: Date.now(), patientName: res.patientName || recState.patientName || "" });
      clearDraftBill();
      resetBillForm();
      var st = document.getElementById("stArea");
      if (st) {
        st.innerHTML = "<div class='alert-box alert-info'>✅ पिछला बिल <b>" + curRec + "</b> पहले ही सेव हो चुका था (कॉल/बैक के कारण स्क्रीन रुकी थी)। डबल एंट्री रोकने के लिए फ़ॉर्म क्लियर कर दिया गया है!</div>";
      }
      loadStock();
    }
  }).catch(function() {});
}

function openBillPreview() {
  checkDuplicateAndStockWarnings();
  var curRecPre = (document.getElementById("rNo").value || "").trim().toUpperCase();
  if (!editingOriginalRecNo && isInvoiceAlreadyLocallySaved(curRecPre)) {
    alert("🛡️ सुरक्षा अलर्ट: Invoice #" + curRecPre + " पहले ही सेव हो चुका है! डबल दवाई न चढ़े इसके लिए इसे रोक दिया गया है। नया बिल बनाने के लिए फ़ॉर्म रीसेट किया जा रहा है।");
    clearDraftBill();
    resetBillForm();
    return;
  }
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
  autoCapitalizePatientName();
  p = document.getElementById("pNm").value.trim();

  var consultSelValPre = document.getElementById("consultSel").value;
  var consultValPre = (consultSelValPre === "custom") ? (parseFloat(document.getElementById("consultCustomAmt").value) || 0) : (parseFloat(consultSelValPre) || 0);
  var extraAmtPre = (document.getElementById("extraType").value !== "none") ? (parseFloat(document.getElementById("extraCustomAmt").value) || 0) : 0;

  if (!its.length && consultValPre <= 0 && extraAmtPre <= 0) {
    alert("Please select at least one medicine OR Consultation/Procedure charge!");
    return;
  }

  // Feature 10: Block if any item exceeds available stock unless user explicitly overrides
  var stockExceededList = [];
  for (var si = 0; si < rows.length; si++) {
    var sr = rows[si];
    var snm = sr.querySelector(".sm-input").value.trim();
    if (!snm) continue;
    var sm = getSelectedMedObject(sr);
    if (sm) {
      var sSt = parseInt(sr.querySelector(".sstrip").value || 0, 10);
      var sTb = parseInt(sr.querySelector(".stab").value || 0, 10);
      var sTps = (parseFloat(sm.tabs) > 1) ? parseFloat(sm.tabs) : 1;
      var sReq = sSt + (sTps > 1 ? (sTb / sTps) : sTb);
      var sAvail = (sm.numStock !== undefined) ? parseFloat(sm.numStock) : parseFloat(sm.stock || 0);
      if (!isNaN(sAvail) && sReq > sAvail) {
        stockExceededList.push(snm + " (Avail: " + (sm.stockStr || sAvail) + ")");
      }
    }
  }
  if (stockExceededList.length) {
    var overrideOk = confirm("⚠️ Stock Block Alert!\nYe medicines available stock se zyada hain:\n- " + stockExceededList.join("\n- ") + "\n\nKya aap phir bhi bill banana chahte hain?");
    if (!overrideOk) return;
  }

  var payMode = document.getElementById("payModeSel").value;
  if (payMode === "Online" || payMode === "Split") {
    var prChk = document.getElementById("payReceivedChk");
    if (prChk && !prChk.checked) {
      alert("⚠️ Pehle 'Online / UPI Payment Received Confirmed' checkbox par tick karein!");
      return;
    }
  }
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
    isEdit: !!editingOriginalRecNo,
    originalRecNo: editingOriginalRecNo || "",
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

  function escPrev(s) {
    return String(s === undefined || s === null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  var payCls = "pay-cash";
  if (currentBillPayload.payMode === "Online") payCls = "pay-online";
  else if (currentBillPayload.payMode === "Split") payCls = "pay-split";

  var payLabel = escPrev(currentBillPayload.payMode || "Cash");
  if (currentBillPayload.paidTo) payLabel += " • " + escPrev(currentBillPayload.paidTo);

  var html = "";
  if (currentBillPayload.isEdit) {
    html += "<div class='preview-edit-banner'>✏️ Edit Mode: Purana Bill <b>" + escPrev(currentBillPayload.originalRecNo || currentBillPayload.recNo) + "</b> update hoga (naya duplicate nahi banega)</div>";
  }

  html += "<div class='preview-info-card'>";
  html += "<div class='preview-info-grid'>";
  html += "<span class='preview-pill'>🧾 " + escPrev(currentBillPayload.recNo) + "</span>";
  html += "<span class='preview-pill'>📅 " + escPrev(currentBillPayload.date) + "</span>";
  html += "</div>";
  html += "<div class='preview-patient-name'>👤 " + escPrev(currentBillPayload.patientName) + "</div>";
  html += "<div class='preview-meta-line'>📱 " + escPrev(currentBillPayload.mobile || "No Mobile Number") + " &nbsp;|&nbsp; 👨‍⚕️ Dr: " + escPrev(currentBillPayload.doctor || "No Stamp") + "</div>";
  html += "<div style='margin-top:7px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;'>";
  html += "<span class='preview-pill " + payCls + "'>💳 " + payLabel + "</span>";
  if (splitDetail) {
    html += "<span class='preview-pill pay-split'>Cash ₹" + splitDetail.cash.toFixed(2) + " + Online ₹" + splitDetail.online.toFixed(2) + "</span>";
  }
  html += "</div></div>";

  var medTotal = 0;
  if (its.length > 0) {
    html += "<div class='preview-table-wrap'><table class='preview-table-lg'><thead><tr><th style='width:50%;'>💊 Medicine &amp; Batch</th><th style='width:25%;text-align:center;'>Qty</th><th style='width:25%;text-align:right;'>Amount</th></tr></thead><tbody>";
    for (var k = 0; k < its.length; k++) {
      var batchMeta = "Batch: " + escPrev(its[k].batch || "-") + ((its[k].expiry && its[k].expiry !== "-") ? (" • Exp: " + escPrev(its[k].expiry)) : "");
      html += "<tr>";
      html += "<td><b style='font-size:0.96rem;'>" + (k + 1) + ". " + escPrev(its[k].name) + "</b><span class='preview-item-sub'>" + batchMeta + "</span></td>";
      html += "<td style='text-align:center;font-weight:700;'>" + escPrev(its[k].qtyStr) + "</td>";
      html += "<td style='text-align:right;font-weight:900;font-size:0.97rem;white-space:nowrap;'>₹" + its[k].amount.toFixed(2) + "</td>";
      html += "</tr>";
      medTotal += its[k].amount;
    }
    html += "</tbody></table></div>";
  } else {
    html += "<div class='alert-box alert-info' style='margin:0 0 12px 0;text-align:center;'>ℹ️ No medicines added (Consultation / Procedure Only Bill)</div>";
  }

  var baseMed = Math.max(0, medTotal - retAmt);
  var discount = baseMed * (discPct / 100);
  var netMedTotal = baseMed - discount;
  var rawGrand = netMedTotal + consultVal + extraAmt;
  var grand = roundOffEnabled ? Math.round(rawGrand) : rawGrand;
  var rDiff = grand - rawGrand;

  html += "<div class='preview-totals-card'>";
  html += "<div class='preview-tot-row row-sub'><span>💊 Medicine Subtotal (" + its.length + " item" + (its.length === 1 ? "" : "s") + ")</span><span>₹" + medTotal.toFixed(2) + "</span></div>";
  if (retAmt > 0) html += "<div class='preview-tot-row row-ret'><span>↩️ Medicine Return / Credit</span><span>-₹" + retAmt.toFixed(2) + "</span></div>";
  html += "<div class='preview-tot-row row-disc'><span>🏷️ Discount (" + discPct + "%)</span><span>-₹" + discount.toFixed(2) + "</span></div>";
  html += "<div class='preview-tot-row row-net'><span>✅ Net Medicine Total</span><span>₹" + netMedTotal.toFixed(2) + "</span></div>";
  if (consultVal > 0) html += "<div class='preview-tot-row row-consult'><span>🩺 Consultation Charges</span><span>₹" + consultVal.toFixed(2) + "</span></div>";
  if (extraAmt > 0 && extraName) html += "<div class='preview-tot-row row-extra'><span>⚡ " + escPrev(extraName) + "</span><span>₹" + extraAmt.toFixed(2) + "</span></div>";
  if (roundOffEnabled) html += "<div class='preview-tot-row row-round'><span>🎯 Round-Off Adjustment</span><span>" + (rDiff >= 0 ? "+₹" : "-₹") + Math.abs(rDiff).toFixed(2) + "</span></div>";
  html += "<div class='preview-grand-banner'><span class='pg-label'>💰 GRAND TOTAL</span><span class='pg-val'>₹" + grand.toFixed(2) + "</span></div>";
  html += "</div>";

  document.getElementById("previewBody").innerHTML = html;
  document.getElementById("previewModal").style.display = "flex";
}

function closeBillPreview() {
  document.getElementById("previewModal").style.display = "none";
}

function confirmBillSubmit() {
  if (!currentBillPayload) return;
  if (isBillSubmitting) {
    alert("⏳ बिल पहले से सेव हो रहा है, कृपया 2 सेकंड प्रतीक्षा करें...");
    return;
  }
  var submittedPayload = JSON.parse(JSON.stringify(currentBillPayload));
  var recKey = String(submittedPayload.recNo || "").trim().toUpperCase();

  // 1. Local duplicate check (unless editing an existing bill)
  if (!submittedPayload.isEdit && isInvoiceAlreadyLocallySaved(recKey)) {
    closeBillPreview();
    alert("🛡️ डुप्लिकेट बिल रोका गया! Invoice #" + recKey + " पहले ही सेव हो चुका है — दवाइयाँ दोबारा नहीं चढ़ाई गईं।");
    clearDraftBill();
    resetBillForm();
    return;
  }

  isBillSubmitting = true;
  var confirmBtn = document.getElementById("bConfirmBill");
  if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = "⏳ Checking & Saving..."; }

  closeBillPreview();
  var btn = document.getElementById("bPreview");
  btn.disabled = true;
  btn.textContent = "⏳ Checking Duplicate & Saving Bill...";
  document.getElementById("stArea").innerHTML = "";

  function releaseSubmitLock(delayMs) {
    setTimeout(function() {
      isBillSubmitting = false;
      btn.disabled = false;
      btn.textContent = "📄 Preview Bill";
      if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = "✅ Confirm & Save PDF"; }
    }, delayMs || 2000);
  }

  if (!navigator.onLine) {
    setSubmittedInvoiceState(recKey, { status: "saved", ts: Date.now(), patientName: submittedPayload.patientName });
    addBillToOfflineQueue(submittedPayload);
    clearDraftBill();
    resetBillForm();
    document.getElementById("stArea").innerHTML = "<div class='alert-box alert-warn'>📡 Offline: Bill saved to Offline Queue! Internet aate hi upar 'Sync Now' dabakar upload kar dein.</div>";
    releaseSubmitLock(1500);
    return;
  }

  // 2. Live Server Duplicate Check BEFORE generatePatientReceiptPdf
  var preCheckPromise = (!submittedPayload.isEdit)
    ? callApi("findPatientInvoice", recKey).catch(function() { return null; })
    : Promise.resolve(null);

  preCheckPromise.then(function(existing) {
    if (existing && existing.found) {
      setSubmittedInvoiceState(recKey, { status: "saved", ts: Date.now(), patientName: existing.patientName || submittedPayload.patientName });
      clearDraftBill();
      resetBillForm();
      document.getElementById("stArea").innerHTML =
        "<div class='alert-box alert-warn'>🛡️ <b>डुप्लिकेट बिल रोका गया!</b> Invoice <b>#" + recKey + "</b> पहले से Google Sheet में सेव है — दवाइयाँ दोबारा नहीं चढ़ाई गईं और फ़ॉर्म क्लियर कर दिया गया है।</div>";
      alert("🛡️ Invoice #" + recKey + " पहले से सेव है! डबल दवाई चढ़ने से रोक दिया गया।");
      loadStock();
      releaseSubmitLock(1500);
      return null;
    }

    // 3. Mark invoice as PENDING before firing actual bill creation
    setSubmittedInvoiceState(recKey, { status: "pending", ts: Date.now(), patientName: submittedPayload.patientName, grandTotal: submittedPayload.grandTotal });
    btn.textContent = submittedPayload.isEdit ? "⏳ Updating Existing Bill..." : "⏳ Generating Bill & Updating Sales Sheet...";
    return callApi("generatePatientReceiptPdf", submittedPayload);
  })
  .then(function(res) {
    if (!res) return;
    setSubmittedInvoiceState(recKey, { status: "saved", ts: Date.now(), patientName: res.patientName || submittedPayload.patientName });
    editingOriginalRecNo = null;
    lastGeneratedReceipt = res;
    recordBillInLog(res, submittedPayload);
    clearDraftBill();

    var gtFinal = res.grandTotal || submittedPayload.grandTotal || 0;
    var safePt = (res.patientName || submittedPayload.patientName || "").replace(/'/g, "\\'");
    var areaHtml = "";
    if (res.duplicate) {
      areaHtml += "<div class='alert-box alert-warn' style='margin-bottom:8px;'>🛡️ <b>डुप्लिकेट बिल रोका गया!</b> " + (res.msg || ("Invoice #" + recKey + " पहले से सेव है — स्टॉक दोबारा नहीं कटा।")) + "</div>";
    } else {
      areaHtml += "<p style='color:#15803d;font-weight:bold;margin-bottom:8px;'>" + (res.msg || "Bill Saved!") + "</p>";
    }
    if (res.mailSent === false) {
      areaHtml += "<div class='alert-box alert-err' style='margin-bottom:8px;'>⚠️ PDF save ho gaya, lekin Email fail hua: " + (res.mailError || "Unknown Gmail error") + "</div>";
    }
    areaHtml += "<div style='display:flex;gap:6px;justify-content:center;align-items:center;margin-top:6px;flex-wrap:wrap;'>" +
      (res.pdfUrl ? "<a href='" + res.pdfUrl + "' target='_blank' style='padding:10px 14px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold;font-size: 0.86rem;display:inline-block;'>📥 View / Print PDF</a>" : "") +
      "<button type='button' class='bsub btn-wa' onclick='sendWhatsAppNow(\"" + (res.mobile || submittedPayload.mobile || "") + "\", \"" + (res.pdfUrl || "") + "\", \"" + (res.fileId || "") + "\", \"" + (res.recNo || submittedPayload.recNo || "") + "\", \"" + safePt + "\", " + gtFinal + ")' style='margin:0;width:auto;padding:10px 14px;font-size: 0.86rem;'>📱 Send on WhatsApp</button>" +
      "</div>";

    document.getElementById("stArea").innerHTML = areaHtml;

    resetBillForm();
    loadStock();
    releaseSubmitLock(2500);
  })
  .catch(function(err) {
    document.getElementById("stArea").innerHTML = "<p style='color:red;'>Error: " + err.message + "</p>";
    releaseSubmitLock(1500);
  });
}

function resetBillForm() {
  var t = getLocalTodayString();
  document.getElementById("pD").value = t;
  document.getElementById("inDate").value = t;
  editingOriginalRecNo = null;
  document.getElementById("rNo").value = generateFreshInvoiceNumber();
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
  if (document.getElementById("payReceivedChk")) document.getElementById("payReceivedChk").checked = false;
  if (document.getElementById("cashGivenInput")) document.getElementById("cashGivenInput").value = "";
  if (document.getElementById("cashChangeResult")) document.getElementById("cashChangeResult").textContent = "";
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
    var recNoFinal = res.recNo || (payload ? payload.recNo : "-");
    var matchKey = String((payload && payload.originalRecNo) || recNoFinal || "").trim().toUpperCase();
    var entry = {
      recNo: recNoFinal,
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
    };
    var existingIdx = -1;
    if (matchKey && matchKey !== "-") {
      existingIdx = list.findIndex(function(b) {
        return String(b.recNo || "").trim().toUpperCase() === matchKey;
      });
    }
    if (existingIdx > -1) {
      if (res.duplicate && list[existingIdx].pdfUrl && !entry.pdfUrl) {
        entry.pdfUrl = list[existingIdx].pdfUrl;
      }
      list[existingIdx] = entry;
    } else {
      list.unshift(entry);
    }
    if (list.length > 50) list = list.slice(0, 50);
    localStorage.setItem("mahajan_bills_log", JSON.stringify(list));
    renderBillsLog();
    renderTodayCounters();
    pushSettingsToCloud();
  } catch (e) {}
}

var currentHistoryFilter = "all";
function setHistoryFilter(f) {
  currentHistoryFilter = f;
  document.querySelectorAll("#historyFilterChips .chip").forEach(function(ch) {
    ch.className = "chip" + (ch.getAttribute("data-hfilter") === f ? " active" : "");
  });
  renderBillsLog();
}

function renderBillsLog() {
  var box = document.getElementById("billsLogBox");
  if (!box) return;
  var rawList = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var todayStr = getLocalTodayString();
  var nowDt = new Date();
  var yestDt = new Date(nowDt.getTime() - 86400000);
  var yestStr = yestDt.getFullYear() + "-" + String(yestDt.getMonth() + 1).padStart(2, "0") + "-" + String(yestDt.getDate()).padStart(2, "0");
  var weekAgoDt = new Date(nowDt.getTime() - 6 * 86400000);
  var weekAgoStr = weekAgoDt.getFullYear() + "-" + String(weekAgoDt.getMonth() + 1).padStart(2, "0") + "-" + String(weekAgoDt.getDate()).padStart(2, "0");

  var hq = (document.getElementById("histSearchInput") ? document.getElementById("histSearchInput").value : "").toLowerCase().trim();
  var list = [];
  for (var ri = 0; ri < rawList.length; ri++) {
    var bItem = rawList[ri];
    var bd = String(bItem.date || todayStr).slice(0, 10);
    var dateOk = true;
    if (currentHistoryFilter === "today") dateOk = (bd === todayStr);
    else if (currentHistoryFilter === "yesterday") dateOk = (bd === yestStr);
    else if (currentHistoryFilter === "week") dateOk = (bd >= weekAgoStr);
    if (!dateOk) continue;
    if (hq) {
      var blob = [bItem.patientName, bItem.mobile, bItem.recNo, bItem.payMode, bItem.date].join(" ").toLowerCase();
      if (blob.indexOf(hq) === -1) continue;
    }
    list.push({ bill: bItem, origIdx: ri });
  }

  if (!list.length) {
    box.innerHTML = "<p style='text-align:center;color:var(--text-muted);font-weight:600;'>Is filter mein koi bill nahi mila.</p>";
    return;
  }
  var h = "<div style='font-weight:bold;font-size: 0.93rem;color:var(--text-main);margin-bottom:6px;'>🕒 Bills History (" + list.length + ")</div>";
  var limit = Math.min(list.length, 50);
  for (var i = 0; i < limit; i++) {
    var b = list[i].bill;
    var origIdx = list[i].origIdx;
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
      h += "<button type='button' class='mini-btn' style='background:#f59e0b;' onclick='loadBillFromLog(" + origIdx + ")'>✏️ Edit</button>";
    }
    if (!isCanc) {
      h += "<button type='button' class='mini-btn' style='background:#dc2626;' onclick='cancelBillFromLog(" + origIdx + ")'>🚫 Cancel</button>";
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
  editingOriginalRecNo = p.recNo || null;
  document.getElementById("rNo").value = p.recNo || generateFreshInvoiceNumber();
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

  // Restore Discount %
  var discVal = (p.discountPct !== undefined && p.discountPct !== null && p.discountPct !== "") ? parseFloat(p.discountPct) : 10;
  var discSel = document.getElementById("discountPresetSel");
  var discCust = document.getElementById("customDiscountPct");
  if (discSel) {
    var presetStr = String(discVal);
    if (["0", "5", "10", "15"].indexOf(presetStr) > -1) {
      discSel.value = presetStr;
      if (discCust) discCust.value = "";
    } else {
      discSel.value = "custom";
      if (discCust) discCust.value = String(discVal);
    }
    onDiscountPresetChange();
  }

  // Restore Consultation
  var cAmt = parseFloat(p.consultAmount || 0) || 0;
  var cSel = document.getElementById("consultSel");
  var cCust = document.getElementById("consultCustomAmt");
  if (cSel) {
    if (cAmt === 0) { cSel.value = "0"; if (cCust) cCust.value = ""; }
    else if (cAmt === 600) { cSel.value = "600"; if (cCust) cCust.value = ""; }
    else { cSel.value = "custom"; if (cCust) cCust.value = String(cAmt); }
  }

  // Restore Procedure / Extra Charges
  var eAmt = parseFloat(p.extraAmount || 0) || 0;
  var eName = String(p.extraName || "").trim();
  var eSel = document.getElementById("extraType");
  var eNameInp = document.getElementById("extraCustomName");
  var eAmtInp = document.getElementById("extraCustomAmt");
  if (eSel) {
    if (eAmt <= 0 || !eName) {
      eSel.value = "none";
      if (eNameInp) eNameInp.value = "";
      if (eAmtInp) eAmtInp.value = "";
    } else if (eName === "Foreign Body Removal") {
      eSel.value = "fb_removal";
      if (eAmtInp) eAmtInp.value = String(eAmt);
    } else if (eName === "Ear Cleaning Charges") {
      eSel.value = "ear_cleaning";
      if (eAmtInp) eAmtInp.value = String(eAmt);
    } else if (eName === "Laryngoscopy Charges") {
      eSel.value = "laryngoscopy";
      if (eAmtInp) eAmtInp.value = String(eAmt);
    } else {
      eSel.value = "custom";
      if (eNameInp) eNameInp.value = eName;
      if (eAmtInp) eAmtInp.value = String(eAmt);
    }
  }

  roundOffEnabled = !!p.roundOff;

  document.getElementById("mList").innerHTML = "";
  rCount = 0;
  window.suppressAutoAddRow = true;
  try {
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
  } finally {
    window.suppressAutoAddRow = false;
  }
  if (!rCount) aRow();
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
  pushSettingsToCloud();

  // Attempt stock restoration via backend or local adjustment
  var restoreItems = (bill.payload && bill.payload.items) ? bill.payload.items.map(function(it) {
    return { name: it.name, batch: it.batch, qty: it.rawQty || 1 };
  }) : [];

  if (navigator.onLine) {
    callApi("cancelPatientBill", {
      recNo: bill.recNo,
      date: bill.date || getLocalTodayString(),
      items: restoreItems
    }).then(function() {
      loadStock();
    }).catch(function(err) {
      alert("Cancel sync error: " + err.message);
    });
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
function openPortalDrawer() {
  var d = document.getElementById("portalDrawer");
  var b = document.getElementById("portalDrawerBackdrop");
  if (d) d.style.left = "0px";
  if (b) b.style.display = "block";
}
function closePortalDrawer() {
  var d = document.getElementById("portalDrawer");
  var b = document.getElementById("portalDrawerBackdrop");
  if (d) d.style.left = "-290px";
  if (b) b.style.display = "none";
}
function swTab(t) {
  ["vS","vB","vH","vR","vI","vSettings"].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
  var map = { s:"vS", b:"vB", h:"vH", r:"vR", i:"vI", settings:"vSettings" };
  var target = document.getElementById(map[t] || "vB");
  if (target) target.style.display = "block";
  document.querySelectorAll(".drawer-nav-btn").forEach(function(btn) {
    btn.className = "drawer-nav-btn" + (btn.getAttribute("data-ptab") === t ? " active" : "");
  });
  var hdr = document.getElementById("appHeaderBox");
  var cnt = document.getElementById("todayCounterBar");
  var hideTop = (t === "b");
  if (hdr) hdr.style.display = hideTop ? "none" : "block";
  if (cnt) cnt.style.display = hideTop ? "none" : "grid";
  if (t === "h") { renderBillsLog(); syncRecentBillsFromSheet(); }
  if (t === "r") populateReturnInvoiceDropdown();
  if (t === "i") {
    var pDues = document.getElementById("panelDues");
    if (pDues && pDues.style.display !== "none") loadUnpaidDues();
  }
  if (t === "settings") {
    var ts = document.getElementById("themeSelSettings");
    if (ts) ts.value = localStorage.getItem("mahajan_theme") || "default-light";
  }
}

var PORTAL_FONTS = [
  { id: "system", name: "01. System Default", css: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
  { id: "noto-sans-hi", name: "02. Noto Sans Devanagari", css: "'Noto Sans Devanagari', sans-serif" },
  { id: "mukta", name: "03. Mukta (Hindi + EN)", css: "'Mukta', sans-serif" },
  { id: "hind", name: "04. Hind (Clean Clinic)", css: "'Hind', sans-serif" },
  { id: "noto-serif-hi", name: "05. Noto Serif Devanagari", css: "'Noto Serif Devanagari', serif" },
  { id: "poppins", name: "06. Poppins Modern", css: "'Poppins', 'Noto Sans Devanagari', sans-serif" },
  { id: "inter", name: "07. Inter Crisp", css: "'Inter', 'Noto Sans Devanagari', sans-serif" },
  { id: "roboto", name: "08. Roboto Android", css: "'Roboto', 'Noto Sans Devanagari', sans-serif" },
  { id: "open-sans", name: "09. Open Sans", css: "'Open Sans', 'Noto Sans Devanagari', sans-serif" },
  { id: "montserrat", name: "10. Montserrat Bold", css: "'Montserrat', 'Noto Sans Devanagari', sans-serif" },
  { id: "nunito", name: "11. Nunito Rounded", css: "'Nunito', 'Noto Sans Devanagari', sans-serif" },
  { id: "dm-sans", name: "12. DM Sans", css: "'DM Sans', 'Noto Sans Devanagari', sans-serif" },
  { id: "jakarta", name: "13. Plus Jakarta Sans", css: "'Plus Jakarta Sans', 'Noto Sans Devanagari', sans-serif" },
  { id: "rubik", name: "14. Rubik Soft", css: "'Rubik', 'Noto Sans Devanagari', sans-serif" },
  { id: "work-sans", name: "15. Work Sans", css: "'Work Sans', 'Noto Sans Devanagari', sans-serif" },
  { id: "outfit", name: "16. Outfit Tech", css: "'Outfit', 'Noto Sans Devanagari', sans-serif" },
  { id: "manrope", name: "17. Manrope UI", css: "'Manrope', 'Noto Sans Devanagari', sans-serif" },
  { id: "space-grotesk", name: "18. Space Grotesk", css: "'Space Grotesk', 'Noto Sans Devanagari', sans-serif" },
  { id: "quicksand", name: "19. Quicksand", css: "'Quicksand', 'Noto Sans Devanagari', sans-serif" },
  { id: "merriweather", name: "20. Merriweather Editorial", css: "'Merriweather', 'Noto Serif Devanagari', serif" },
  { id: "lora", name: "21. Lora Classic", css: "'Lora', 'Noto Serif Devanagari', serif" },
  { id: "playfair", name: "22. Playfair Display", css: "'Playfair Display', 'Noto Serif Devanagari', serif" },
  { id: "jetbrains", name: "23. JetBrains Mono (Digits)", css: "'JetBrains Mono', monospace" },
  { id: "fira-code", name: "24. Fira Code (Digits)", css: "'Fira Code', monospace" },
  { id: "arial", name: "25. Arial Classic", css: "Arial, Helvetica, sans-serif" },
  { id: "verdana", name: "26. Verdana Wide", css: "Verdana, Geneva, sans-serif" },
  { id: "tahoma", name: "27. Tahoma Crisp", css: "Tahoma, Geneva, sans-serif" },
  { id: "georgia", name: "28. Georgia Serif", css: "Georgia, serif" }
];

var compactSizeMode = "none";
var fontScaleLevels = [
  { label: "XS", scale: "0.86" },
  { label: "Small", scale: "0.93" },
  { label: "Normal", scale: "1.00" },
  { label: "Large", scale: "1.14" },
  { label: "XL", scale: "1.28" },
  { label: "XXL", scale: "1.44" }
];
var fontScaleIdx = 2;

function populatePortalFontDropdown() {
  var sel = document.getElementById("fontFamilySel");
  if (!sel) return;
  var cur = "system";
  try { cur = localStorage.getItem("mahajan_font_family") || "system"; } catch (e) {}
  sel.innerHTML = PORTAL_FONTS.map(function(f) {
    return "<option value='" + f.id + "'>" + f.name + "</option>";
  }).join("");
  sel.value = PORTAL_FONTS.some(function(x) { return x.id === cur; }) ? cur : "system";
}

function applyPortalFontFamily(id, skipCloud) {
  var f = PORTAL_FONTS.find(function(x) { return x.id === id; }) || PORTAL_FONTS[0];
  document.documentElement.style.setProperty("--app-font", f.css);
  document.body.style.fontFamily = f.css;
  try { localStorage.setItem("mahajan_font_family", f.id); } catch (e) {}
  var sel = document.getElementById("fontFamilySel");
  if (sel && sel.value !== f.id) sel.value = f.id;
  if (!skipCloud) pushSettingsToCloud();
}

function applyCustomBgColor(hex, skipCloud) {
  if (!hex) return;
  document.documentElement.style.setProperty("--page-bg", hex);
  document.body.style.background = hex;
  var mc = document.getElementById("mainContainer");
  if (mc) mc.style.background = hex;
  var inp = document.getElementById("customBgColorInput");
  if (inp && /^#[0-9a-fA-F]{6}$/.test(hex)) inp.value = hex;
  try { localStorage.setItem("mahajan_custom_bg_color", hex); } catch (e) {}
  if (!skipCloud) pushSettingsToCloud();
}

function clearCustomBgColor() {
  try { localStorage.removeItem("mahajan_custom_bg_color"); } catch (e) {}
  document.documentElement.style.removeProperty("--page-bg");
  document.body.style.background = "";
  var mc = document.getElementById("mainContainer");
  if (mc) mc.style.background = "";
  pushSettingsToCloud();
}

function applyCompactSize(mode, skipCloud) {
  compactSizeMode = mode || "none";
  document.body.classList.remove("compact-mode", "compact-xs", "compact-s", "compact-m", "compact-l", "compact-xl");
  if (compactSizeMode !== "none") document.body.classList.add(compactSizeMode);
  try { localStorage.setItem("mahajan_compact_size", compactSizeMode); } catch (e) {}
  var sel = document.getElementById("compactSizeSel");
  if (sel && sel.value !== compactSizeMode) sel.value = compactSizeMode;
  if (!skipCloud) pushSettingsToCloud();
}

function toggleCompactMode() {
  var order = ["none", "compact-xs", "compact-s", "compact-m", "compact-l", "compact-xl"];
  var next = order[(order.indexOf(compactSizeMode) + 1) % order.length];
  applyCompactSize(next);
}

function cycleFontScale() {
  fontScaleIdx = (fontScaleIdx + 1) % fontScaleLevels.length;
  applyFontScale(fontScaleIdx);
}

function applyFontScale(idx, skipCloud) {
  fontScaleIdx = (isNaN(idx) ? 2 : idx) % fontScaleLevels.length;
  if (fontScaleIdx < 0) fontScaleIdx = 2;
  var lvl = fontScaleLevels[fontScaleIdx];
  document.documentElement.style.fontSize = (14 * parseFloat(lvl.scale)) + "px";
  var sel = document.getElementById("fontScaleSel");
  if (sel && sel.value !== String(fontScaleIdx)) sel.value = String(fontScaleIdx);
  try { localStorage.setItem("mahajan_font_scale_idx", String(fontScaleIdx)); } catch (e) {}
  if (!skipCloud) pushSettingsToCloud();
}

function isMarginBadgeEnabled() {
  try {
    var v = localStorage.getItem("mahajan_show_margin_badge");
    return v === null ? true : (v === "1");
  } catch (e) { return true; }
}

function toggleShowMarginBadge(checked) {
  try { localStorage.setItem("mahajan_show_margin_badge", checked ? "1" : "0"); } catch (e) {}
  renderFilteredStock();
  pushSettingsToCloud();
}

function swSub(m) {
  var panels = { new: "panelNew", upd: "panelUpd", dues: "panelDues", medSrch: "panelMedSrch", stockOut: "panelStockOut" };
  var btns = { new: "subNew", upd: "subUpd", dues: "subDues", medSrch: "subMedSrch", stockOut: "subStockOut" };
  Object.keys(panels).forEach(function(k) {
    var p = document.getElementById(panels[k]);
    if (p) p.style.display = (k === m ? "block" : "none");
    var b = document.getElementById(btns[k]);
    if (b) b.className = "sbtn" + (k === m ? " active" : "");
  });
  var msg = document.getElementById("stInMsg");
  if (msg) msg.innerHTML = "";
  if (m === "stockOut" && typeof populateStockOutDropdown === "function") populateStockOutDropdown();
  if (m === "upd") {
    if (typeof populateUpdateBillDropdowns === "function") populateUpdateBillDropdowns();
    if ((!unpaidBillsCache || !unpaidBillsCache.length) && typeof loadUnpaidDues === "function") loadUnpaidDues();
  }
  if (m === "dues" && typeof loadUnpaidDues === "function") loadUnpaidDues();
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
  pushSettingsToCloud();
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
  var isManual = !!(document.getElementById("inTxnManualChk") && document.getElementById("inTxnManualChk").checked);
  var firstMed = (document.querySelector("#multiStockRows .si-med") ? document.querySelector("#multiStockRows .si-med").value : "").trim();
  var firstMr = (document.querySelector("#multiStockRows .si-mr") ? document.querySelector("#multiStockRows .si-mr").value : "").trim();
  var prevEl = document.getElementById("inTxnPreview");
  if (!prevEl) return;
  if (isManual) {
    prevEl.textContent = utr ? ("Manual (As-Is, Col K): " + utr) : "Manual Mode ON: पूरा Transaction No. / Distributor खुद लिखें (Auto-Merge बंद है)";
    return;
  }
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
    "<div style='display:flex;justify-content:space-between;align-items:center;gap:6px;'>" +
      "<label style='margin-top:0;'>💊 Medicine Name (Col B):</label>" +
          "</div>" +
    "<select class='si-med' onchange='onStockInMedSelected(this)'><option value=''>-- Select medicine --</option></select>" +
    "<label style='margin-top:6px;'>🏢 Company and MR (Col L — Auto-Fill + Editable, blank uses Sheet XLOOKUP):</label>" +
    "<input type='text' class='si-mr' placeholder='Auto-filled if known or edit/type MR (Company)' oninput='updateNewStockTxnPreview()'>" +
    "<div class='g3' style='margin-top:4px;'>" +
      "<div><label>📦 Paid Qty:</label><input type='number' class='si-qty' placeholder='e.g. 10' oninput='recalcStockInRowMetrics(this)'></div>" +
      "<div><label>🎁 Free Qty:</label><input type='number' class='si-free' placeholder='0' value='0' oninput='recalcStockInRowMetrics(this)'></div>" +
      "<div><label>🏷️ Batch No:</label><input type='text' class='si-batch' placeholder='Batch no'></div>" +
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
  updateStockInAutoSum();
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


function updateStockInAutoSum() {
  var rows = document.querySelectorAll("#multiStockRows .ibox");
  var sum = 0, cnt = 0;
  rows.forEach(function(r) {
    var med = (r.querySelector(".si-med") && r.querySelector(".si-med").value || "").trim();
    var amt = parseFloat((r.querySelector(".si-amt") && r.querySelector(".si-amt").value) || 0) || 0;
    if (med || amt > 0) cnt++;
    sum += amt;
  });
  var aEl = document.getElementById("siAutoSumAmt");
  var cEl = document.getElementById("siRowCountLbl");
  if (aEl) aEl.textContent = "₹" + sum.toFixed(2);
  if (cEl) cEl.textContent = String(cnt);
}

function getSupplierRateHistoryHtml(medName) {
  if (!medName) return "";
  try {
    var map = JSON.parse(localStorage.getItem("mahajan_stock_rate_history") || "{}");
    var arr = map[medName];
    if (!Array.isArray(arr) || !arr.length) return "";
    var chips = arr.slice(0, 5).map(function(x) {
      return (x.date || "-") + ": ₹" + parseFloat(x.rate || 0).toFixed(2);
    }).join(" • ");
    return "<span style='color:var(--text-muted);font-size:0.74rem;'>📈 Rate History: " + chips + "</span>";
  } catch (e) { return ""; }
}

function recalcStockInRowMetrics(el) {
  var row = el.closest(".ibox");
  if (!row) return;
  var medName = row.querySelector(".si-med").value;
  var paidQty = parseFloat(row.querySelector(".si-qty").value || 0);
  var freeQty = parseFloat((row.querySelector(".si-free") && row.querySelector(".si-free").value) || 0) || 0;
  var qty = paidQty + freeQty;
  var mrp = parseFloat(row.querySelector(".si-mrp").value || 0);
  var amt = parseFloat(row.querySelector(".si-amt").value || 0);
  var alertEl = row.querySelector(".si-rate-alert");
  if (!alertEl) return;

  var lines = [];
  var effectiveRate = 0;

  if (qty > 0 && amt > 0) {
    effectiveRate = amt / qty;
    var rateLine = "💵 Effective Rate: ₹" + effectiveRate.toFixed(2) + "/unit" + (freeQty > 0 ? " (Total " + qty + " incl. " + freeQty + " Free)" : "");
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

  var rh = getSupplierRateHistoryHtml(medName);
  if (rh) lines.push(rh);
  alertEl.innerHTML = lines.join("<br>");
  updateStockInAutoSum();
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
    var freeQty = parseInt((r.querySelector(".si-free") && r.querySelector(".si-free").value) || "0", 10) || 0;
    var qty = parseInt(qtyInput, 10) + Math.max(0, freeQty);
    var mrCompany = r.querySelector(".si-mr").value.trim(); // "" if left blank so Sheet XLOOKUP can run
    var batch = r.querySelector(".si-batch").value.trim();
    var expiry = r.querySelector(".si-expiry").value.trim();
    if (expiry && !isValidMmYyyy(expiry)) {
      alert("⚠️ Expiry Date MM/YYYY format mein daalein (jaise 08/2028)!");
      return;
    }
    var mrp = r.querySelector(".si-mrp").value.trim();
    var amt = parseFloat(r.querySelector(".si-amt").value || 0) || 0;
    var isManualInTxn = !!(document.getElementById("inTxnManualChk") && document.getElementById("inTxnManualChk").checked);
    var txnFinal = (billStatus === "Paid") ? (isManualInTxn ? rawUtr.trim() : buildMergedTransactionNo(rawUtr, mrCompany, "", med)) : "";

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
      if (en.qty > 0 && en.amount > 0) {
        var effR = en.amount / en.qty;
        histRates[en.medName] = effR;
        try {
          var rhMap = JSON.parse(localStorage.getItem("mahajan_stock_rate_history") || "{}");
          if (!Array.isArray(rhMap[en.medName])) rhMap[en.medName] = [];
          rhMap[en.medName].unshift({ date: en.date || getLocalTodayString(), rate: Number(effR.toFixed(2)), qty: en.qty, billNo: en.billNo || "" });
          rhMap[en.medName] = rhMap[en.medName].slice(0, 6);
          localStorage.setItem("mahajan_stock_rate_history", JSON.stringify(rhMap));
        } catch (e) {}
      }
      histMeta[en.medName] = {
        mrCompany: en.companyAndMr || (histMeta[en.medName] && histMeta[en.medName].mrCompany) || "",
        batch: en.batch || (histMeta[en.medName] && histMeta[en.medName].batch) || "",
        expiry: en.expiry || (histMeta[en.medName] && histMeta[en.medName].expiry) || "",
        mrp: en.mrp || (histMeta[en.medName] && histMeta[en.medName].mrp) || ""
      };
      if (billStatus === "Paid" && en.txnNo && !(document.getElementById("inTxnManualChk") && document.getElementById("inTxnManualChk").checked)) {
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
      if (document.getElementById("inTxnManualChk")) document.getElementById("inTxnManualChk").checked = false;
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
  var isManual = !!(document.getElementById("updTxnManualChk") && document.getElementById("updTxnManualChk").checked);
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
  if (isManual) {
    prevEl.textContent = utr ? ("Manual (As-Is, Col K): " + utr) : "Manual Mode ON: पूरा Transaction No. / नया Distributor खुद लिखें (Auto-Merge बंद है)";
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
      if (document.getElementById("updTxnManualChk")) document.getElementById("updTxnManualChk").checked = false;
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

  var isManualUpdTxn = !!(document.getElementById("updTxnManualChk") && document.getElementById("updTxnManualChk").checked);
  var finalTxn = "";
  if (billStatus === "Paid") {
    finalTxn = rawUtr ? (isManualUpdTxn ? rawUtr.trim() : buildMergedTransactionNo(rawUtr, mrPart, basePat, primaryMed)) : "";
    if (finalTxn && !isManualUpdTxn) saveLatestPaidTxnPattern(mrPart, finalTxn, selectedMedNames);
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
    var waBtnHtml = "";
    if (billStatus === "Paid" && mrPart) {
      var safeMrWa = mrPart.replace(/'/g, "\\'").replace(/"/g, "&quot;");
      var safeUtrWa = (finalTxn || rawUtr || "").replace(/'/g, "\\'").replace(/"/g, "&quot;");
      waBtnHtml = "<div style='margin-top:6px;'><button type='button' class='mini-btn' style='background:#16a34a;padding:7px 12px;' onclick='sendMrPaymentWhatsApp(\"" + safeMrWa + "\", \"" + billNoVal + "\", \"" + safeUtrWa + "\")'>📲 Send Payment Info to MR (WA)</button></div>";
    }
    document.getElementById("stInMsg").innerHTML = "<span style='color:#15803d;'>" + (msg || ("✓ " + selectedRows.length + " row(s) updated!")) + "</span>" + waBtnHtml;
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


var currentDuesAgeFilter = "all";
function setDuesAgeFilter(ageKey) {
  currentDuesAgeFilter = ageKey || "all";
  document.querySelectorAll("#duesAgeChips .chip").forEach(function(ch) {
    ch.className = "chip" + (ch.getAttribute("data-dage") === currentDuesAgeFilter ? " active" : "");
  });
  renderFilteredDuesList();
}

function renderFilteredDuesList() {
  var area = document.getElementById("duesListArea");
  if (!area) return;
  var q = (document.getElementById("duesSearchInput") ? document.getElementById("duesSearchInput").value : "").toLowerCase().trim();
  var list = unpaidBillsCache || [];
  var filtered = [];
  list.forEach(function(item, origIdx) {
    var days = parseInt(item.daysUnpaid || 0, 10) || 0;
    if (currentDuesAgeFilter === "30plus" && days <= 30) return;
    if (currentDuesAgeFilter === "15to30" && (days < 15 || days > 30)) return;
    if (currentDuesAgeFilter === "under15" && days >= 15) return;
    if (q) {
      var blob = [item.billNo, item.medName, item.mrCompany, item.date].join(" ").toLowerCase();
      if (blob.indexOf(q) === -1) return;
    }
    filtered.push({ item: item, origIdx: origIdx });
  });

  if (!filtered.length) {
    area.innerHTML = "<p style='text-align:center;color:var(--text-muted);font-weight:700;'>Is filter mein koi unpaid bill nahi mila.</p>";
    return;
  }
  var h = "<div style='font-size: 0.86rem;margin-bottom:6px;font-weight:bold;color:var(--text-muted);'>Showing " + filtered.length + " of " + list.length + " Unpaid Bills</div>";
  filtered.forEach(function(entry) {
    var item = entry.item;
    var i = entry.origIdx;
    var daysColor = item.daysUnpaid > 30 ? "#dc2626" : (item.daysUnpaid > 15 ? "#d97706" : "#2563eb");
    var safeItemMr = (item.mrCompany || "Unknown MR").replace(/'/g, "\\'").replace(/"/g, "&quot;");
    h += "<div style='background:var(--surface-box);border:1px solid var(--border-color);border-left:5px solid " + daysColor + ";border-radius:10px;padding:8px 10px;margin-bottom:6px;'>";
    h += "<div style='display:flex;justify-content:space-between;align-items:center;font-weight:bold;font-size: 0.93rem;gap:6px;'>";
    h += "<label style='display:flex;align-items:center;gap:6px;margin:0;cursor:pointer;flex:1;'><input type='checkbox' class='due-bill-chk' data-idx='" + i + "' data-mr='" + safeItemMr + "' style='width:16px;height:16px;margin:0;' onchange='updateSelectedDuesTotal()'><span>📄 " + item.billNo + " - " + item.medName + "</span></label>";
    h += "<span style='color:#dc2626;white-space:nowrap;'>₹" + parseFloat(item.amount || 0).toFixed(2) + "</span></div>";
    h += "<div style='font-size: 0.79rem;color:var(--text-muted);margin-top:2px;'>🏢 " + item.mrCompany + " | 📅 " + item.date + "</div>";
    h += "<div style='display:flex;justify-content:space-between;align-items:center;margin-top:5px;gap:6px;flex-wrap:wrap;'>";
    h += "<span style='font-size: 0.72rem;font-weight:bold;padding:2px 6px;border-radius:4px;background:#fef2f2;color:" + daysColor + ";'>⏳ " + item.daysUnpaid + " Days Overdue</span>";
    h += "<div style='display:flex;gap:5px;'>";
    h += "<button type='button' class='mini-btn' style='background:#16a34a;' onclick='openMarkPaidModal(" + i + ")'>✓ Mark Paid</button>";
    h += "<button type='button' class='mini-btn' style='background:#2563eb;' onclick='swSub(\"upd\");searchBill(\"" + item.billNo + "\")'>⚙️ Edit</button>";
    h += "</div></div></div>";
  });
  area.innerHTML = h;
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
        mh += "<div style='font-weight:800;margin-bottom:4px;color:var(--primary);'>🏢 MR-Wise Pending Summary (Tick MRs to Calculate Total Payment)</div>";
        Object.keys(mrTotals).forEach(function(mrKey) {
          var safeMrK = mrKey.replace(/'/g, "\\'").replace(/"/g, "&quot;");
          mh += "<label style='display:flex;justify-content:space-between;align-items:center;padding:4px 0;margin:0;font-weight:700;cursor:pointer;border-bottom:1px dashed var(--border-color);'>";
          mh += "<span style='display:flex;align-items:center;gap:6px;'><input type='checkbox' class='mr-due-chk' data-mr='" + safeMrK + "' style='width:16px;height:16px;margin:0;' onchange='toggleMrDuesGroup(this.getAttribute(\"data-mr\"), this.checked)'> " + mrKey + "</span>";
          mh += "<span style='color:#dc2626;'>₹" + mrTotals[mrKey].toFixed(2) + "</span></label>";
        });
        mh += "</div>";
        mrBox.innerHTML = mh;
      }

      renderFilteredDuesList();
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
        var qtyNum = parseFloat(item.qty || 0);
        var amtNum = parseFloat(item.amount || 0);
        var rateBadge = (qtyNum > 0 && amtNum > 0) ? (" | 💵 ₹" + (amtNum / qtyNum).toFixed(2) + "/unit (Qty: " + qtyNum + ")") : "";
        h += "<div style='font-size: 0.79rem;color:var(--text-muted);margin-top:2px;'>💊 " + item.medName + " | 🏢 " + item.mrCompany + " | 📅 " + item.date + rateBadge + "</div>";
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
    populatePortalFontDropdown();
    var savedTheme = localStorage.getItem("mahajan_theme") || "default-light";
    applyTheme(savedTheme, true);
    var savedCompact = localStorage.getItem("mahajan_compact_size") || (localStorage.getItem("mahajan_compact_mode") === "1" ? "compact-s" : "none");
    applyCompactSize(savedCompact, true);
    var savedScaleRaw = localStorage.getItem("mahajan_font_scale_idx");
    var savedScale = (savedScaleRaw !== null && savedScaleRaw !== "") ? parseInt(savedScaleRaw, 10) : 2;
    applyFontScale(savedScale, true);
    var savedFont = localStorage.getItem("mahajan_font_family") || "system";
    applyPortalFontFamily(savedFont, true);
    var savedBg = localStorage.getItem("mahajan_custom_bg_color") || "";
    if (savedBg) applyCustomBgColor(savedBg, true);
    var mChk = document.getElementById("chkShowMarginBadge");
    if (mChk) mChk.checked = isMarginBadgeEnabled();
    applyVoiceSearchUIState();
  } catch (e) {}

  updateOnlineStatus();
  window.addEventListener("online", updateOnlineStatus);
  window.addEventListener("offline", updateOnlineStatus);
  document.addEventListener("visibilitychange", function() {
    if (!document.hidden) reconcilePendingInvoiceOnResume();
  });
  window.addEventListener("pageshow", function() { reconcilePendingInvoiceOnResume(); });

  try {
    var t = getLocalTodayString();
    document.getElementById("pD").value = t;
    document.getElementById("inDate").value = t;
    document.getElementById("rNo").value = generateFreshInvoiceNumber();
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
  renderHeldBillsBar();
  renderOfflineQueueBanner();
  checkAuditReminder();
  syncSettingsFromCloud();
  syncRecentBillsFromSheet();
  loadStockOutTickerAlerts();
  reconcilePendingInvoiceOnResume();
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
      var warnHtml = "";
      if (res && Array.isArray(res.warnings) && res.warnings.length) {
        warnHtml = "<div class='alert-box alert-warn' style='margin-top:6px;'>⚠️ Manual Check Needed:<br>" + res.warnings.join("<br>") + "</div>";
      }
      document.getElementById("retInvStatus").innerHTML =
        "<div class='alert-box alert-info'>✅ " + ((res && res.msg) ? res.msg : ("Return processed! ₹" + totalNetRefund.toFixed(2) + " adjusted & Master Stock updated.")) + "</div>" + warnHtml;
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
    pushSettingsToCloud();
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

  var qrCard = document.getElementById("qrModalCard");
  if (qrCard) {
    qrCard.classList.remove("qr-huf", "qr-jasjyot", "qr-ajay");
    if (accKey === "HUF") qrCard.classList.add("qr-huf");
    else if (accKey === "Jasjyot Kaur") qrCard.classList.add("qr-jasjyot");
    else if (accKey === "Ajay") qrCard.classList.add("qr-ajay");
  }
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


// ==========================================
// 11. NEW PRACTICAL FEATURES (AUTO-CAP, DUPLICATE, HOLD, CHANGE, MIN-STOCK, AUDIT, BULK DUES, CONTACTS, OFFLINE QUEUE, SCANNER, BACKUP, GUIDE)
// ==========================================

function autoCapitalizePatientName() {
  var el = document.getElementById("pNm");
  if (!el || !el.value) return;
  el.value = el.value.trim().replace(/\b\w/g, function(ch) { return ch.toUpperCase(); });
}

function setCashGiven(amt) {
  var el = document.getElementById("cashGivenInput");
  if (el) { el.value = String(amt); calcCashChange(); }
}

function calcCashChange() {
  var inp = document.getElementById("cashGivenInput");
  var res = document.getElementById("cashChangeResult");
  if (!inp || !res) return;
  var given = parseFloat(inp.value || 0) || 0;
  if (given <= 0) { res.textContent = ""; return; }
  var grandText = (document.getElementById("lGrd").textContent || "0").replace("₹", "").trim();
  var grandVal = parseFloat(grandText) || 0;
  var diff = given - grandVal;
  if (diff >= 0) {
    res.style.color = "#16a34a";
    res.textContent = "↩️ Change to Return: ₹" + diff.toFixed(2);
  } else {
    res.style.color = "#dc2626";
    res.textContent = "⚠️ Short by: ₹" + Math.abs(diff).toFixed(2);
  }
}

function duplicateLastBill() {
  var list = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]");
  var last = list.find(function(b) { return !b.cancelled && b.payload; });
  if (!last) { alert("Koi purana bill nahi mila duplicate karne ke liye."); return; }
  var p = last.payload;
  editingOriginalRecNo = null;
  document.getElementById("rNo").value = generateFreshInvoiceNumber();
  document.getElementById("pD").value = getLocalTodayString();
  document.getElementById("pNm").value = "";
  document.getElementById("pMb").value = "";
  document.getElementById("mList").innerHTML = "";
  rCount = 0;
  (p.items || []).forEach(function(it) {
    aRow();
    var row = document.getElementById("r_" + rCount);
    if (row) {
      row.querySelector(".sm-input").value = it.name || "";
      onM(rCount, it.batch || "");
      row.querySelector(".sstrip").value = String(it.strips !== undefined ? it.strips : 0);
      row.querySelector(".stab").value = String(it.extraTabs !== undefined ? it.extraTabs : 0);
      cRow(rCount);
    }
  });
  if (!rCount) aRow();
  cTot();
  saveDraftBill();
  alert("✓ Last bill ki medicines copy ho gayi! Ab naya Patient Name daalein.");
}

function holdCurrentBill() {
  saveDraftBill();
  var raw = localStorage.getItem("mahajan_bill_draft");
  if (!raw) { alert("Hold karne ke liye kuch bhara nahi hai."); return; }
  var d = JSON.parse(raw);
  var held = JSON.parse(localStorage.getItem("mahajan_held_bills") || "[]");
  d.heldAt = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  held.unshift(d);
  localStorage.setItem("mahajan_held_bills", JSON.stringify(held.slice(0, 10)));
  clearDraftBill();
  resetBillForm();
  renderHeldBillsBar();
}

function renderHeldBillsBar() {
  var bar = document.getElementById("heldBillsBar");
  if (!bar) return;
  var held = JSON.parse(localStorage.getItem("mahajan_held_bills") || "[]");
  if (!held.length) { bar.style.display = "none"; return; }
  var h = "<div style='font-size:0.75rem;font-weight:800;color:#b45309;margin-bottom:4px;'>⏸️ Held Bills (Tap to Resume):</div>";
  held.forEach(function(hb, idx) {
    var lbl = (hb.patientName || "Unnamed") + " (" + (hb.heldAt || "") + ")";
    h += "<span class='held-pill' onclick='resumeHeldBill(" + idx + ")'>▶ " + lbl + " <span style='color:#dc2626;margin-left:4px;' onclick='event.stopPropagation();deleteHeldBill(" + idx + ")'>✖</span></span>";
  });
  bar.innerHTML = h;
  bar.style.display = "block";
}

function resumeHeldBill(idx) {
  var held = JSON.parse(localStorage.getItem("mahajan_held_bills") || "[]");
  if (!held[idx]) return;
  localStorage.setItem("mahajan_bill_draft", JSON.stringify(held[idx]));
  held.splice(idx, 1);
  localStorage.setItem("mahajan_held_bills", JSON.stringify(held));
  restoreDraftBill();
  renderHeldBillsBar();
}

function deleteHeldBill(idx) {
  var held = JSON.parse(localStorage.getItem("mahajan_held_bills") || "[]");
  held.splice(idx, 1);
  localStorage.setItem("mahajan_held_bills", JSON.stringify(held));
  renderHeldBillsBar();
}

// Custom Min Stock (Feature 26)
function getCustomMinStock(medName) {
  try {
    var map = JSON.parse(localStorage.getItem("mahajan_custom_min_stock") || "{}");
    if (medName && map[medName] !== undefined) return parseFloat(map[medName]) || 5;
  } catch (e) {}
  return 5;
}

function setCustomMinStock(medName) {
  var cur = getCustomMinStock(medName);
  var val = prompt("'" + medName + "' ke liye Minimum Low-Stock alert level daalein (Strips):", String(cur));
  if (val === null) return;
  var num = parseFloat(val);
  if (isNaN(num) || num < 0) { alert("Valid number daalein."); return; }
  try {
    var map = JSON.parse(localStorage.getItem("mahajan_custom_min_stock") || "{}");
    map[medName] = num;
    localStorage.setItem("mahajan_custom_min_stock", JSON.stringify(map));
    renderFilteredStock();
    pushSettingsToCloud();
  } catch (e) {}
}

// Supplier Bill Photo (Feature 35)
function onStockBillPhotoSelected(inp) {
  var prev = document.getElementById("inBillPhotoPreview");
  if (!prev) return;
  if (!inp.files || !inp.files[0]) { prev.innerHTML = ""; return; }
  var reader = new FileReader();
  reader.onload = function(e) {
    prev.innerHTML = "<img src='" + e.target.result + "' style='max-height:90px;border-radius:8px;border:1px solid var(--border-color);'><div style='font-size:0.75rem;color:#16a34a;font-weight:700;'>✓ Bill photo attached</div>";
  };
  reader.readAsDataURL(inp.files[0]);
}

// MR Contacts (Feature 40) & WhatsApp Payment Info (Feature 39)
function getMrPhone(mrName) {
  try {
    var map = JSON.parse(localStorage.getItem("mahajan_mr_contacts") || "{}");
    var clean = String(mrName || "").trim();
    if (map[clean]) return map[clean];
    var low = clean.toLowerCase();
    var k = Object.keys(map).find(function(x) { return x.toLowerCase().indexOf(low) > -1 || low.indexOf(x.toLowerCase()) > -1; });
    if (k) return map[k];
  } catch (e) {}
  return "";
}

function populateMrContactsDropdown() {
  var sel = document.getElementById("mcNameSelect");
  var inp = document.getElementById("mcNameInput");
  if (!sel) return;

  var savedMap = {};
  try { savedMap = JSON.parse(localStorage.getItem("mahajan_mr_contacts") || "{}"); } catch (e) {}
  var savedLower = {};
  Object.keys(savedMap).forEach(function(k) {
    savedLower[String(k || "").trim().toLowerCase()] = true;
  });

  var mrSet = {};
  var addCandidate = function(raw) {
    var clean = String(raw || "").trim();
    if (!clean || clean === "-" || clean.toLowerCase() === "unknown mr" || clean.toLowerCase() === "other mr") return;
    if (savedLower[clean.toLowerCase()]) return;
    mrSet[clean] = true;
  };

  (unpaidBillsCache || []).forEach(function(it) {
    addCandidate(it.mrCompany || it.companyAndMr || it.company || it.mr || it.supplier);
  });
  (mData || []).forEach(function(m) {
    addCandidate(m.mrCompany || m.companyAndMr || m.company || m.mr || m.supplier);
  });
  try {
    var histMeta = JSON.parse(localStorage.getItem("mahajan_stock_med_meta") || "{}");
    Object.keys(histMeta).forEach(function(k) {
      if (histMeta[k] && histMeta[k].mrCompany) addCandidate(histMeta[k].mrCompany);
    });
  } catch (e) {}

  var names = Object.keys(mrSet).sort(function(a, b) { return a.localeCompare(b); });
  var h = "<option value=''>-- Select MR (" + names.length + " pending) --</option>";
  names.forEach(function(n) {
    var safe = n.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    h += "<option value=\"" + safe + "\">" + safe + "</option>";
  });
  h += "<option value='__manual__'>✍️ Other / Type Manually</option>";
  sel.innerHTML = h;
  sel.value = "";
  if (inp) { inp.value = ""; inp.style.display = "none"; }
}

function onMrContactSelectChange() {
  var sel = document.getElementById("mcNameSelect");
  var inp = document.getElementById("mcNameInput");
  if (!sel || !inp) return;
  if (sel.value === "__manual__") {
    inp.style.display = "block";
    inp.value = "";
    inp.focus();
  } else {
    inp.style.display = "none";
    inp.value = sel.value || "";
    if (sel.value) {
      var ph = document.getElementById("mcPhoneInput");
      if (ph) ph.focus();
    }
  }
}

function openMrContactsModal() {
  document.getElementById("mrContactsModal").style.display = "flex";
  populateMrContactsDropdown();
  renderMrContactsList();
  pushSettingsToCloud();
}

function closeMrContactsModal() {
  document.getElementById("mrContactsModal").style.display = "none";
}

function saveMrContact() {
  var sel = document.getElementById("mcNameSelect");
  var inp = document.getElementById("mcNameInput");
  var nm = "";
  if (sel && sel.value && sel.value !== "__manual__") {
    nm = sel.value.trim();
  } else if (inp) {
    nm = (inp.value || "").trim();
  }
  var ph = (document.getElementById("mcPhoneInput").value || "").replace(/[^0-9]/g, "");
  if (!nm || ph.length < 10) { alert("MR Name select/enter karein aur 10-digit mobile number daalein."); return; }
  if (ph.length === 10) ph = "91" + ph;
  var map = JSON.parse(localStorage.getItem("mahajan_mr_contacts") || "{}");
  map[nm] = ph;
  localStorage.setItem("mahajan_mr_contacts", JSON.stringify(map));
  if (inp) { inp.value = ""; inp.style.display = "none"; }
  if (sel) sel.value = "";
  document.getElementById("mcPhoneInput").value = "";
  populateMrContactsDropdown();
  renderMrContactsList();
  pushSettingsToCloud();
}

function deleteMrContact(nm) {
  var map = JSON.parse(localStorage.getItem("mahajan_mr_contacts") || "{}");
  delete map[nm];
  localStorage.setItem("mahajan_mr_contacts", JSON.stringify(map));
  populateMrContactsDropdown();
  renderMrContactsList();
  pushSettingsToCloud();
}

function renderMrContactsList() {
  var area = document.getElementById("mrContactsList");
  if (!area) return;
  var map = JSON.parse(localStorage.getItem("mahajan_mr_contacts") || "{}");
  var keys = Object.keys(map);
  if (!keys.length) { area.innerHTML = "<p style='font-size:0.8rem;color:var(--text-muted);text-align:center;'>No MR contacts saved yet.</p>"; return; }
  var h = "";
  keys.forEach(function(k) {
    var safeK = k.replace(/'/g, "\\'").replace(/"/g, "&quot;");
    h += "<div style='display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px dashed var(--border-color);font-size:0.82rem;'>";
    h += "<span><b>" + k + "</b> — " + map[k] + "</span>";
    h += "<button type='button' class='mini-btn' style='background:#dc2626;' onclick='deleteMrContact(\"" + safeK + "\")'>✖</button></div>";
  });
  area.innerHTML = h;
}

function sendMrPaymentWhatsApp(mrName, billNo, txnInfo) {
  var phone = getMrPhone(mrName);
  var msg = "Hello " + mrName + ",\nPayment done for Bill #" + (billNo || "-") + " (Mahajan E.N.T. Clinic).\nDetails: " + (txnInfo || "Paid") + "\nThank you!";
  window.open("https://wa.me/" + (phone ? phone : "") + "?text=" + encodeURIComponent(msg), "_blank");
}

// Multi-MR & Multi-Bill Dues Selection + Bulk Mark Paid (Extra Custom Request + Feature 44)
function toggleMrDuesGroup(mrName, checked) {
  document.querySelectorAll(".due-bill-chk").forEach(function(ch) {
    if (ch.getAttribute("data-mr") === mrName) {
      ch.checked = !!checked;
    }
  });
  updateSelectedDuesTotal();
}

function clearDuesSelection() {
  document.querySelectorAll(".mr-due-chk, .due-bill-chk").forEach(function(ch) { ch.checked = false; });
  updateSelectedDuesTotal();
}

function getSelectedDueBills() {
  var picked = [];
  document.querySelectorAll(".due-bill-chk:checked").forEach(function(ch) {
    var idx = parseInt(ch.getAttribute("data-idx"), 10);
    if (!isNaN(idx) && unpaidBillsCache[idx]) picked.push(unpaidBillsCache[idx]);
  });
  return picked;
}

function updateSelectedDuesTotal() {
  var bar = document.getElementById("mrSelectedPayBar");
  var cntEl = document.getElementById("mrSelectedPayCount");
  var totEl = document.getElementById("mrSelectedPayTotal");
  if (!bar) return;
  var picked = getSelectedDueBills();
  if (!picked.length) { bar.style.display = "none"; return; }
  var mrSet = {};
  var sum = 0;
  picked.forEach(function(it) {
    mrSet[it.mrCompany || "Unknown MR"] = true;
    sum += parseFloat(it.amount || 0) || 0;
  });
  cntEl.textContent = "Selected: " + Object.keys(mrSet).length + " MR(s) / " + picked.length + " Bill(s)";
  totEl.textContent = "Total to Pay: ₹" + sum.toFixed(2);
  bar.style.display = "block";
}

function openBulkPaidModal() {
  var picked = getSelectedDueBills();
  if (!picked.length) { alert("Pehle kam se kam 1 bill ya MR tick karein."); return; }
  var sum = picked.reduce(function(a, b) { return a + (parseFloat(b.amount || 0) || 0); }, 0);
  document.getElementById("bulkPaidSummary").textContent = picked.length + " Bill(s) selected • Total: ₹" + sum.toFixed(2);
  document.getElementById("bpPayDate").value = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });
  document.getElementById("bpTxnNo").value = "";
  if (document.getElementById("bpTxnManualChk")) document.getElementById("bpTxnManualChk").checked = false;
  document.getElementById("bulkPaidModal").style.display = "flex";
}

function closeBulkPaidModal() {
  document.getElementById("bulkPaidModal").style.display = "none";
}

function confirmBulkMarkPaid() {
  var picked = getSelectedDueBills();
  if (!picked.length) return;
  var payDate = document.getElementById("bpPayDate").value.trim();
  var rawUtr = document.getElementById("bpTxnNo").value.trim();
  var btn = document.getElementById("bConfirmBulkPaid");
  btn.disabled = true; btn.textContent = "⏳ Updating " + picked.length + " bills...";

  Promise.all(picked.map(function(item) {
    var isManualBp = !!(document.getElementById("bpTxnManualChk") && document.getElementById("bpTxnManualChk").checked);
    var merged = rawUtr ? (isManualBp ? rawUtr.trim() : buildMergedTransactionNo(rawUtr, item.mrCompany || "", "", item.medName || "")) : "";
    return callApi("updateStockInBill", {
      rowNumber: item.rowNumber,
      billStatus: "Paid",
      stockStatus: item.stockStatus || "In Stock",
      payDate: payDate,
      txnNo: merged
    });
  })).then(function() {
    btn.disabled = false; btn.textContent = "💾 Mark All Paid";
    closeBulkPaidModal();
    clearDuesSelection();
    loadUnpaidDues();
    alert("✓ " + picked.length + " bills Marked Paid successfully!");
  }).catch(function(err) {
    btn.disabled = false; btn.textContent = "💾 Mark All Paid";
    alert("Error: " + err.message);
  });
}

// Offline Bill Queue (Feature 49)
function addBillToOfflineQueue(payload) {
  var q = JSON.parse(localStorage.getItem("mahajan_offline_bill_queue") || "[]");
  q.push(payload);
  localStorage.setItem("mahajan_offline_bill_queue", JSON.stringify(q));
  renderOfflineQueueBanner();
}

function renderOfflineQueueBanner() {
  var b = document.getElementById("offlineQueueBanner");
  var t = document.getElementById("offlineQueueText");
  if (!b || !t) return;
  var q = JSON.parse(localStorage.getItem("mahajan_offline_bill_queue") || "[]");
  if (!q.length) { b.style.display = "none"; return; }
  t.textContent = "📤 Offline Bills Pending Sync: " + q.length;
  b.style.display = "flex";
}

function syncOfflineBillQueue() {
  if (!navigator.onLine) { alert("Abhi internet band hai. Online hone par Sync dabayein."); return; }
  var q = JSON.parse(localStorage.getItem("mahajan_offline_bill_queue") || "[]");
  if (!q.length) return;
  Promise.all(q.map(function(p) { return callApi("generatePatientReceiptPdf", p); }))
    .then(function() {
      localStorage.setItem("mahajan_offline_bill_queue", "[]");
      renderOfflineQueueBanner();
      loadStock();
      alert("✓ " + q.length + " offline bill(s) synced successfully!");
    })
    .catch(function(err) { alert("Sync Error: " + err.message); });
}

// Physical Stock Audit & Reminder (Feature 29)
function openAuditModal() {
  var sel = document.getElementById("auditReminderDaySel");
  if (sel && !sel.options.length) {
    sel.innerHTML = "<option value=''>-- No Reminder --</option>";
    for (var d = 1; d <= 28; d++) {
      sel.innerHTML += "<option value='" + d + "'>Har mahine ki " + d + " tareekh</option>";
    }
    sel.value = localStorage.getItem("mahajan_audit_reminder_day") || "";
  }
  document.getElementById("auditModal").style.display = "flex";
  renderAuditList();
}

function closeAuditModal() {
  document.getElementById("auditModal").style.display = "none";
}

function saveAuditReminderDay() {
  var val = document.getElementById("auditReminderDaySel").value;
  localStorage.setItem("mahajan_audit_reminder_day", val);
  pushSettingsToCloud();
  document.getElementById("auditReminderSavedMsg").textContent = val ? ("✓ Reminder set: Har mahine ki " + val + " tareekh") : "✓ Reminder turned off";
  checkAuditReminder();
}

function checkAuditReminder() {
  var banner = document.getElementById("auditReminderBanner");
  var txt = document.getElementById("auditReminderText");
  if (!banner || !txt) return;
  var day = parseInt(localStorage.getItem("mahajan_audit_reminder_day") || "0", 10);
  if (!day) { banner.style.display = "none"; return; }
  var today = new Date();
  var todayKey = today.getFullYear() + "-" + (today.getMonth() + 1) + "-" + today.getDate();
  if (today.getDate() === day && localStorage.getItem("mahajan_audit_dismissed") !== todayKey) {
    txt.textContent = "📋 Aaj " + day + " tareekh hai — Physical Stock Tally karne ka din!";
    banner.style.display = "flex";
  } else {
    banner.style.display = "none";
  }
}

function dismissAuditReminder() {
  var today = new Date();
  var todayKey = today.getFullYear() + "-" + (today.getMonth() + 1) + "-" + today.getDate();
  localStorage.setItem("mahajan_audit_dismissed", todayKey);
  document.getElementById("auditReminderBanner").style.display = "none";
}

function getSavedAuditData() {
  try { return JSON.parse(localStorage.getItem("mahajan_stock_audit_data") || "{}"); } catch (e) { return {}; }
}

function renderAuditList() {
  var area = document.getElementById("auditListArea");
  if (!area) return;
  var q = (document.getElementById("auditSearchInput").value || "").toLowerCase().trim();
  var saved = getSavedAuditData();
  var list = (mData || []).filter(function(m) {
    var isDisc = (m.discontinue && m.discontinue.toString().toLowerCase() === "yes");
    if (isDisc) return false;
    return !q || (m.name || "").toLowerCase().indexOf(q) > -1;
  });
  var h = "<div style='display:flex;font-size:0.74rem;font-weight:800;color:var(--text-muted);padding:4px 0;border-bottom:1.5px solid var(--border-color);'>" +
          "<span style='flex:1;'>Medicine</span><span style='width:68px;text-align:center;'>Strips/Unit</span><span style='width:68px;text-align:center;margin-left:4px;'>Loose Tab</span></div>";
  list.slice(0, 80).forEach(function(m) {
    var nm = m.name || "";
    var safeNm = nm.replace(/"/g, "&quot;");
    var rec = saved[nm] || { strips: "", tabs: "" };
    h += "<div style='display:flex;justify-content:space-between;align-items:center;gap:4px;padding:5px 0;border-bottom:1px dashed var(--border-color);font-size:0.8rem;'>";
    h += "<div style='flex:1;'><b>" + nm + "</b><br><span style='color:var(--text-muted);'>Sheet: " + (m.stockStr || m.stock || "0") + "</span></div>";
    h += "<input type='number' min='0' class='audit-strip-inp' data-name='" + safeNm + "' data-sheet='" + (m.numStock || m.stock || 0) + "' value='" + (rec.strips !== undefined ? rec.strips : "") + "' placeholder='Strip' style='width:68px;padding:5px;font-size:0.82rem;margin:0;text-align:center;'>";
    h += "<input type='number' min='0' class='audit-tab-inp' data-name='" + safeNm + "' value='" + (rec.tabs !== undefined ? rec.tabs : "") + "' placeholder='Tab' style='width:68px;padding:5px;font-size:0.82rem;margin:0;text-align:center;'>";
    h += "</div>";
  });
  area.innerHTML = h || "<p style='text-align:center;color:var(--text-muted);'>No medicines found.</p>";
}

function saveStockAudit() {
  var saved = getSavedAuditData();
  var stripInputs = document.querySelectorAll(".audit-strip-inp");
  var tabInputs = document.querySelectorAll(".audit-tab-inp");
  stripInputs.forEach(function(inp, i) {
    var nm = inp.getAttribute("data-name");
    var sVal = inp.value.trim();
    var tVal = tabInputs[i] ? tabInputs[i].value.trim() : "";
    if (sVal !== "" || tVal !== "") {
      saved[nm] = { strips: sVal, tabs: tVal, updatedAt: new Date().toISOString() };
    }
  });
  localStorage.setItem("mahajan_stock_audit_data", JSON.stringify(saved));
  pushSettingsToCloud();
  alert("✓ Stock Audit data saved (Strips & Loose Tabs)!");
}

function copyAuditReport() {
  var lines = ["📋 Physical Stock Audit Report (" + getLocalTodayString() + "):"];
  var stripInputs = document.querySelectorAll(".audit-strip-inp");
  var tabInputs = document.querySelectorAll(".audit-tab-inp");
  stripInputs.forEach(function(inp, i) {
    var sVal = inp.value.trim();
    var tVal = tabInputs[i] ? tabInputs[i].value.trim() : "";
    if (sVal !== "" || tVal !== "") {
      var nm = inp.getAttribute("data-name");
      var sh = inp.getAttribute("data-sheet") || "0";
      lines.push("- " + nm + ": Sheet " + sh + " | Actual: " + (sVal || 0) + " Strip/Unit, " + (tVal || 0) + " Loose Tab");
    }
  });
  if (lines.length === 1) { alert("Koi Actual qty nahi bhari hai."); return; }
  var txt = lines.join("\n");
  if (navigator.clipboard) navigator.clipboard.writeText(txt);
  alert("✓ Audit Report copied!\n\n" + txt);
}

// Guide Modal (Feature 50) & Backup/Restore (Feature 52)
function openGuideModal() { document.getElementById("guideModal").style.display = "flex"; }
function closeGuideModal() { document.getElementById("guideModal").style.display = "none"; }
function openBackupModal() { document.getElementById("backupModal").style.display = "flex"; }
function closeBackupModal() { document.getElementById("backupModal").style.display = "none"; }

function exportLocalBackupJson() {
  var data = {};
  for (var i = 0; i < localStorage.length; i++) {
    var k = localStorage.key(i);
    if (k && k.indexOf("mahajan_") === 0) data[k] = localStorage.getItem(k);
  }
  var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url;
  a.download = "Mahajan_ENT_Backup_" + getLocalTodayString() + ".json";
  a.click();
  URL.revokeObjectURL(url);
}

function importLocalBackupJson(inp) {
  if (!inp.files || !inp.files[0]) return;
  var reader = new FileReader();
  reader.onload = function(e) {
    try {
      var obj = JSON.parse(e.target.result);
      Object.keys(obj).forEach(function(k) {
        if (k.indexOf("mahajan_") === 0) localStorage.setItem(k, obj[k]);
      });
      alert("✓ Backup restored! App reloading...");
      window.location.reload();
    } catch (err) { alert("Invalid backup file!"); }
  };
  reader.readAsText(inp.files[0]);
}

var _availableBackCams = [];
var _currentBackCamIdx = 0;

async function getBackCamerasList() {
  try {
    var devs = await navigator.mediaDevices.enumerateDevices();
    var vids = devs.filter(function(d) { return d.kind === "videoinput"; });
    var backs = vids.filter(function(d) {
      var lbl = (d.label || "").toLowerCase();
      return lbl.indexOf("front") === -1 && lbl.indexOf("selfie") === -1;
    });
    _availableBackCams = backs.length ? backs : vids;
  } catch (e) { _availableBackCams = []; }
  return _availableBackCams;
}


// ==========================================
// 12. GEMINI AI PHOTO SCAN (SUPPLIER BILL & PRESCRIPTION AUTO-FILL)
// ==========================================
var activeAiScanMode = "supplier"; // "supplier" or "rx"

function getSavedAiApiKey() {
  try { return (localStorage.getItem("mahajan_gemini_api_key") || "").trim(); } catch (e) { return ""; }
}

function openAiKeyModal() {
  var inp = document.getElementById("aiApiKeyInput");
  if (inp) inp.value = getSavedAiApiKey();
  document.getElementById("aiKeyModal").style.display = "flex";
}

function closeAiKeyModal() {
  document.getElementById("aiKeyModal").style.display = "none";
}

function saveAiApiKey() {
  var val = (document.getElementById("aiApiKeyInput").value || "").trim();
  if (!val) { alert("Kripya valid Gemini API key paste karein."); return; }
  try { localStorage.setItem("mahajan_gemini_api_key", val); } catch (e) {}
  closeAiKeyModal();
  alert("✅ Gemini API Key phone mein safely save ho gayi! Ab aap 🤖 AI Scan use kar sakte hain.");
}

function clearAiApiKey() {
  try { localStorage.removeItem("mahajan_gemini_api_key"); } catch (e) {}
  var inp = document.getElementById("aiApiKeyInput");
  if (inp) inp.value = "";
  alert("🗑️ API Key clear ho gayi.");
}

var aiCamStream = null;

function triggerAiPhotoScan(mode) {
  activeAiScanMode = mode || "supplier";
  var key = getSavedAiApiKey();
  if (!key) {
    openAiKeyModal();
    return;
  }
  openAiCameraModal();
}

async function openAiCameraModal() {
  var modal = document.getElementById("aiCamModal");
  var st = document.getElementById("aiCamStatus");
  var title = document.getElementById("aiCamTitle");
  if (title) title.textContent = (activeAiScanMode === "rx") ? "📷 AI Live Rx Camera" : "📷 AI Live Supplier Bill Camera";
  if (modal) modal.style.display = "flex";
  if (st) st.textContent = "📷 Camera start ho raha hai...";
  try {
    aiCamStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1600 }, height: { ideal: 1200 } }
    });
    var vid = document.getElementById("aiCamVideo");
    if (vid) vid.srcObject = aiCamStream;
    if (st) st.textContent = "✅ Bill / Parcha saamne rakhein aur 'Click & Scan' dabayein (Gallery mein save nahi hoga)";
  } catch (err) {
    if (st) st.textContent = "⚠️ Camera nahi khula (" + err.message + "). Neeche 🖼️ Gallery button use karein.";
  }
}

function closeAiCameraModal() {
  if (aiCamStream) {
    aiCamStream.getTracks().forEach(function(t) { t.stop(); });
    aiCamStream = null;
  }
  var vid = document.getElementById("aiCamVideo");
  if (vid) vid.srcObject = null;
  var modal = document.getElementById("aiCamModal");
  if (modal) modal.style.display = "none";
}

function pickAiPhotoFromGallery() {
  closeAiCameraModal();
  var inp = document.getElementById("aiPhotoInput");
  if (inp) {
    inp.value = "";
    inp.click();
  }
}

function captureAiCameraPhoto() {
  var vid = document.getElementById("aiCamVideo");
  if (!vid || !vid.videoWidth || !vid.videoHeight) {
    alert("Camera abhi ready nahi hai, 1 second ruk kar dubara dabayein.");
    return;
  }
  var maxDim = 1280;
  var w = vid.videoWidth, h = vid.videoHeight;
  if (w > maxDim || h > maxDim) {
    if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
    else { w = Math.round(w * maxDim / h); h = maxDim; }
  }
  var canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  var ctx = canvas.getContext("2d");
  ctx.drawImage(vid, 0, 0, w, h);
  var b64 = canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
  closeAiCameraModal();
  runAiScanWithBase64(b64);
}

function compressImageToBase64(file, maxDim, quality) {
  return new Promise(function(resolve, reject) {
    var reader = new FileReader();
    reader.onload = function(e) {
      var img = new Image();
      img.onload = function() {
        var w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
          else { w = Math.round(w * maxDim / h); h = maxDim; }
        }
        var canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        var dataUrl = canvas.toDataURL("image/jpeg", quality || 0.78);
        resolve(dataUrl.split(",")[1]);
      };
      img.onerror = function() { reject(new Error("Image load failed")); };
      img.src = e.target.result;
    };
    reader.onerror = function() { reject(new Error("File read failed")); };
    reader.readAsDataURL(file);
  });
}

function findBestMasterMedMatch(rawName) {
  var q = String(rawName || "").trim().toLowerCase();
  if (!q) return "";
  var exact = mData.find(function(x) { return String(x.name || "").trim().toLowerCase() === q; });
  if (exact) return exact.name;
  var sub = mData.find(function(x) {
    var nm = String(x.name || "").trim().toLowerCase();
    return nm.length >= 3 && (nm.indexOf(q) > -1 || q.indexOf(nm) > -1);
  });
  if (sub) return sub.name;
  var firstWord = q.split(/\s+/)[0];
  if (firstWord && firstWord.length >= 4) {
    var fw = mData.find(function(x) { return String(x.name || "").trim().toLowerCase().indexOf(firstWord) > -1; });
    if (fw) return fw.name;
  }
  return "";
}

async function callGeminiVisionApi(base64Jpeg, promptText) {
  var apiKey = getSavedAiApiKey();
  if (!apiKey) throw new Error("Gemini API key set nahi hai.");
  var url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(apiKey);
  var body = {
    contents: [{
      parts: [
        { text: promptText },
        { inline_data: { mime_type: "image/jpeg", data: base64Jpeg } }
      ]
    }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json"
    }
  };
  var resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  var data = await resp.json();
  if (!resp.ok || data.error) {
    var msg = (data && data.error && data.error.message) ? data.error.message : ("HTTP " + resp.status);
    throw new Error(msg);
  }
  var rawText = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text) || "";
  var cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  return JSON.parse(cleaned);
}

async function handleAiPhotoSelected(inp) {
  if (!inp.files || !inp.files[0]) return;
  try {
    var b64 = await compressImageToBase64(inp.files[0], 1280, 0.78);
    runAiScanWithBase64(b64);
  } catch (err) {
    alert("Image read error: " + err.message);
  }
}

async function runAiScanWithBase64(b64) {
  var statusBox = document.getElementById("aiScanStatusBox");
  var stArea = document.getElementById("stArea");

  if (activeAiScanMode === "supplier" && statusBox) {
    statusBox.style.display = "block";
    statusBox.innerHTML = "<div class='alert-box alert-info'>🤖 AI bill padh raha hai... kripya 3-5 second rukhein...</div>";
  } else if (stArea) {
    stArea.innerHTML = "<div class='alert-box alert-info'>🤖 AI prescription padh raha hai... kripya 3-5 second rukhein...</div>";
  }

  try {
    var medNamesSample = (mData || []).slice(0, 60).map(function(x) { return x.name; }).join(", ");

    if (activeAiScanMode === "supplier") {
      var supPrompt = 'You are a pharmacy billing OCR assistant. Extract details from this Indian medicine supplier invoice image. Return ONLY valid JSON with this exact schema: ' +
        '{"billNo":"string","date":"YYYY-MM-DD or empty","items":[{"medName":"string","qty":number,"freeQty":number,"batch":"string","expiry":"MM/YYYY","mrp":number,"amount":number}]}. ' +
        "Match medName to the closest name from this clinic inventory list if possible: [" + medNamesSample + "]. " +
        "For expiry always format as MM/YYYY (e.g. 08/2028). For amount use the final line total incl. GST if shown.";

      var res = await callGeminiVisionApi(b64, supPrompt);
      applyAiSupplierBill(res);
      if (statusBox) {
        statusBox.innerHTML = "<div class='alert-box alert-info'>✅ AI Scan Complete! Details auto-fill ho gayi hain — save karne se pehle 1 baar check kar lein.</div>";
      }
    } else {
      var rxPrompt = 'You are a medical prescription OCR assistant for an ENT clinic in India. Extract patient name, mobile, and prescribed medicines with exact dosage and duration from this prescription photo. Return ONLY valid JSON with this exact schema: ' +
        '{"patientName":"string","mobile":"string","items":[{"medName":"string","isPackOnly":boolean,"totalTabs":number,"packs":number}]}. ' +
        "Match medName to the closest name from this clinic inventory list if possible: [" + medNamesSample + "]. " +
        "Dosage & Duration rules: OD / HS / 0-0-1 / 1-0-0 = 1/day; BD / 1-0-1 = 2/day; TDS / 1-1-1 = 3/day; QID = 4/day; 1 week = 7 days, 2 weeks = 14 days, 1 month = 30 days. " +
        "For tablets/capsules: set isPackOnly: false, calculate totalTabs = (doses per day * number of days) e.g. HS x 7 days = 7, BD x 5 days = 10, OD x 10 days = 10. If duration/dosage is unclear, set totalTabs: 10. " +
        "For drops, sprays, syrups, ointments, gargles, nasal/ear drops: set isPackOnly: true, packs: 1 (or prescribed bottle/pack count), totalTabs: 0.";

      var rxRes = await callGeminiVisionApi(b64, rxPrompt);
      applyAiPrescription(rxRes);
      if (stArea) {
        stArea.innerHTML = "<div class='alert-box alert-info'>✅ AI Prescription Scan Complete! Naam aur medicines check karke Preview Bill dabayein.</div>";
      }
    }
  } catch (err) {
    var errHtml = "<div class='alert-box alert-err'>❌ AI Scan Error: " + err.message + "<br><span style='font-size:0.75rem;'>Tip: Agar API key invalid dikhaye to 🔑 Key mein Google AI Studio (AIzaSy...) wali key daalein.</span></div>";
    if (activeAiScanMode === "supplier" && statusBox) statusBox.innerHTML = errHtml;
    else if (stArea) stArea.innerHTML = errHtml;
    else alert("AI Scan Error: " + err.message);
  }
}

function applyAiSupplierBill(data) {
  if (!data) return;
  if (data.billNo && document.getElementById("inBillNo")) {
    document.getElementById("inBillNo").value = String(data.billNo).trim();
    checkDuplicateBillNo();
  }
  if (data.date && /^\d{4}-\d{2}-\d{2}$/.test(data.date) && document.getElementById("inDate")) {
    document.getElementById("inDate").value = data.date;
  }
  var items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) return;

  document.getElementById("multiStockRows").innerHTML = "";
  stockInRowCount = 0;

  items.forEach(function(it) {
    addMultiStockRow();
    var row = document.getElementById("siRow_" + stockInRowCount);
    if (!row) return;
    var matched = findBestMasterMedMatch(it.medName);
    var medSel = row.querySelector(".si-med");
    if (medSel && matched) {
      medSel.value = matched;
      onStockInMedSelected(medSel);
    }
    if (it.qty && row.querySelector(".si-qty")) row.querySelector(".si-qty").value = Math.round(parseFloat(it.qty) || 0);
    if (it.freeQty && row.querySelector(".si-free")) row.querySelector(".si-free").value = Math.round(parseFloat(it.freeQty) || 0);
    if (it.batch && row.querySelector(".si-batch")) row.querySelector(".si-batch").value = String(it.batch).trim();
    if (it.expiry && row.querySelector(".si-expiry")) row.querySelector(".si-expiry").value = String(it.expiry).trim();
    if (it.mrp && row.querySelector(".si-mrp")) row.querySelector(".si-mrp").value = parseFloat(it.mrp) || "";
    if (it.amount && row.querySelector(".si-amt")) row.querySelector(".si-amt").value = parseFloat(it.amount) || "";
    recalcStockInRowMetrics(medSel);
  });
}

function applyAiPrescription(data) {
  if (!data) return;
  if (data.patientName && document.getElementById("pNm")) {
    document.getElementById("pNm").value = String(data.patientName).trim();
    autoCapitalizePatientName();
  }
  if (data.mobile && document.getElementById("pMb")) {
    document.getElementById("pMb").value = String(data.mobile).replace(/[^0-9]/g, "").slice(-10);
    onPatientMobileInput();
  }
  var items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) return;

  document.getElementById("mList").innerHTML = "";
  rCount = 0;
  window.suppressAutoAddRow = true;
  try {
    items.forEach(function(it) {
      var matched = findBestMasterMedMatch(it.medName) || String(it.medName || "").trim();
      if (!matched) return;
      aRow();
      var row = document.getElementById("r_" + rCount);
      if (row) {
        row.querySelector(".sm-input").value = matched;
        onM(rCount);
        var mObj = getSelectedMedObject(row);
        var tabsPerStrip = (mObj && parseFloat(mObj.tabs) > 1) ? Math.round(parseFloat(mObj.tabs)) : 1;
        var calcStrips = 0;
        var calcTabs = 0;

        if (tabsPerStrip > 1 && !it.isPackOnly) {
          var totTabs = parseInt(it.totalTabs, 10) || 0;
          if (totTabs > 0) {
            calcStrips = Math.floor(totTabs / tabsPerStrip);
            calcTabs = totTabs % tabsPerStrip;
          } else {
            calcStrips = parseInt(it.strips, 10) || 0;
            calcTabs = parseInt(it.looseTabs, 10) || 0;
            if (calcStrips === 0 && calcTabs === 0) calcStrips = 1;
          }
        } else {
          calcStrips = parseInt(it.packs || it.strips, 10) || 1;
          calcTabs = 0;
        }

        if (row.querySelector(".sstrip")) row.querySelector(".sstrip").value = String(Math.min(30, Math.max(0, calcStrips)));
        if (row.querySelector(".stab")) row.querySelector(".stab").value = String(Math.min(30, Math.max(0, calcTabs)));
        cRow(rCount);
      }
    });
  } finally {
    window.suppressAutoAddRow = false;
  }
  if (!rCount) aRow();
  cTot();
  saveDraftBill();
}


// ==========================================
// 13. CLOUD AUTO-SYNC FOR APP SETTINGS (GOOGLE SHEET App_Settings TAB)
// ==========================================
var CLOUD_SYNC_KEYS = [
  "mahajan_mr_contacts",
  "mahajan_custom_min_stock",
  "mahajan_audit_reminder_day",
  "mahajan_mr_paid_txn",
  "mahajan_med_paid_txn",
  "mahajan_stock_med_meta",
  "mahajan_stock_rates",
  "mahajan_theme",
  "mahajan_compact_mode",
  "mahajan_font_scale_idx",
  "mahajan_compact_size",
  "mahajan_font_family",
  "mahajan_custom_bg_color",
  "mahajan_show_margin_badge",
  "mahajan_stock_rate_history",
  "mahajan_voice_search_enabled",
  "mahajan_voice_lang",
  "mahajan_bills_log"
];

var _cloudPushTimer = null;
function pushSettingsToCloud() {
  if (!navigator.onLine) return;
  clearTimeout(_cloudPushTimer);
  _cloudPushTimer = setTimeout(function() {
    var payload = {};
    CLOUD_SYNC_KEYS.forEach(function(k) {
      var v = localStorage.getItem(k);
      if (v !== null) payload[k] = v;
    });
    callApi("saveAppSettings", payload).catch(function() {});
  }, 800);
}

function syncSettingsFromCloud() {
  if (!navigator.onLine) return;
  callApi("fetchAppSettings", null)
    .then(function(data) {
      if (!data || typeof data !== "object") return;
      var src = (data.settings && typeof data.settings === "object") ? data.settings : data;
      var updated = false;
      CLOUD_SYNC_KEYS.forEach(function(k) {
        if (src[k] !== undefined && src[k] !== null && src[k] !== "") {
          var valStr = (typeof src[k] === "string") ? src[k] : JSON.stringify(src[k]);
          if (localStorage.getItem(k) !== valStr) {
            localStorage.setItem(k, valStr);
            updated = true;
          }
        }
      });
      if (updated) {
        try {
          var savedTheme = localStorage.getItem("mahajan_theme") || "default-light";
          applyTheme(savedTheme, true);
          applyVoiceSearchUIState();
          renderFilteredStock();
          renderBillsLog();
          renderTodayCounters();
          checkAuditReminder();
        } catch (e) {}
      }
    })
    .catch(function() {});
}

function syncRecentBillsFromSheet() {
  if (!navigator.onLine) return;
  callApi("fetchRecentBills", null)
    .then(function(list) {
      if (!Array.isArray(list) || !list.length) return;
      var local = [];
      try { local = JSON.parse(localStorage.getItem("mahajan_bills_log") || "[]"); } catch (e) { local = []; }
      var byRec = {};
      local.forEach(function(b) {
        var k = String((b && b.recNo) || "").trim().toUpperCase();
        if (k) byRec[k] = b;
      });
      var merged = [];
      var seen = {};
      // Prefer sheet bills (newest first), preserving local fields if missing in sheet
      list.forEach(function(sb) {
        if (!sb || !sb.recNo) return;
        var k = String(sb.recNo).trim().toUpperCase();
        if (seen[k]) return;
        seen[k] = true;
        var lb = byRec[k];
        if (lb && lb.payload && (!sb.payload || !Array.isArray(sb.payload.items) || !sb.payload.items.length)) {
          sb.payload = lb.payload;
        }
        if (lb && lb.pdfUrl && !sb.pdfUrl) sb.pdfUrl = lb.pdfUrl;
        merged.push(sb);
      });
      // Keep any local-only bills not yet in sheet
      local.forEach(function(lb) {
        if (!lb || !lb.recNo) return;
        var k = String(lb.recNo).trim().toUpperCase();
        if (!seen[k]) {
          seen[k] = true;
          merged.push(lb);
        }
      });
      if (merged.length > 50) merged = merged.slice(0, 50);
      localStorage.setItem("mahajan_bills_log", JSON.stringify(merged));
      renderBillsLog();
      renderTodayCounters();
    })
    .catch(function() {});
}


async function switchAiCamera() {
  var list = await getBackCamerasList();
  if (!list || list.length < 2) {
    alert("Is phone/browser mein sirf 1 camera available hai.");
    return;
  }
  _currentBackCamIdx = (_currentBackCamIdx + 1) % list.length;
  var nextCam = list[_currentBackCamIdx];
  if (aiCamStream) {
    aiCamStream.getTracks().forEach(function(t) { t.stop(); });
    aiCamStream = null;
  }
  var st = document.getElementById("aiCamStatus");
  if (st) st.textContent = "🔄 Lens: " + (nextCam.label || ("Camera #" + (_currentBackCamIdx + 1)));
  try {
    aiCamStream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: nextCam.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    });
    var vid = document.getElementById("aiCamVideo");
    if (vid) vid.srcObject = aiCamStream;
  } catch (err) {
    if (st) st.textContent = "⚠️ Lens switch error: " + err.message;
  }
}


// ==========================================
// 14. ADD NEW MEDICINE MODAL & STOCK-OUT TICKER ALERTS
// ==========================================
var stockOutAlertsCache = [];

function populateNewMedCategories() {
  var sel = document.getElementById("nmCategorySel");
  if (!sel) return;
  var cats = {};
  (mData || []).forEach(function(m) {
    var c = String(m.category || m.cat || m.group || "").trim();
    if (c) cats[c] = true;
  });
  var keys = Object.keys(cats).sort();
  var h = "<option value=''>-- Select Category --</option>";
  keys.forEach(function(k) {
    var safe = k.replace(/"/g, "&quot;");
    h += "<option value=\"" + safe + "\">" + k + "</option>";
  });
  h += "<option value='__manual__'>✍️ Manual (Nayi Category Likhein)</option>";
  sel.innerHTML = h;
  var man = document.getElementById("nmCategoryManual");
  if (man) { man.style.display = "none"; man.value = ""; }
}

function onNewMedCategoryChange() {
  var sel = document.getElementById("nmCategorySel");
  var man = document.getElementById("nmCategoryManual");
  if (!sel || !man) return;
  man.style.display = (sel.value === "__manual__") ? "block" : "none";
  if (sel.value === "__manual__") man.focus();
}

function openNewMedModal() {
  populateNewMedCategories();
  document.getElementById("newMedModal").style.display = "flex";
}

function closeNewMedModal() {
  document.getElementById("newMedModal").style.display = "none";
}

function submitNewMedicine() {
  var selVal = (document.getElementById("nmCategorySel").value || "").trim();
  var category = (selVal === "__manual__")
    ? (document.getElementById("nmCategoryManual").value || "").trim()
    : selVal;
  var name = (document.getElementById("nmName").value || "").trim();
  var tabsPerStrip = parseInt(document.getElementById("nmTabsPerStrip").value || "1", 10) || 1;

  if (!category) { alert("Category select karein ya manual likhein!"); return; }
  if (!name) { alert("Medicine name daalein!"); return; }

  var payload = {
    category: category,
    name: name,
    tabsPerStrip: tabsPerStrip
  };

  var btn = document.getElementById("bSaveNewMed");
  btn.disabled = true; btn.textContent = "⏳ Saving...";
  callApi("addNewMedicineMaster", payload)
    .then(function(res) {
      btn.disabled = false; btn.textContent = "💾 Save to Master Stock";
      closeNewMedModal();
      document.getElementById("nmName").value = "";
      document.getElementById("nmTabsPerStrip").value = "10";
      alert("✅ " + ((res && res.msg) ? res.msg : "New medicine added (only 3 cells updated)!"));
      loadStock();
    })
    .catch(function(err) {
      btn.disabled = false; btn.textContent = "💾 Save to Master Stock";
      alert("Error: " + err.message);
    });
}

function loadStockOutTickerAlerts() {
  if (!navigator.onLine) return;
  callApi("fetchStockOutAlerts", null)
    .then(function(list) {
      var raw = Array.isArray(list) ? list : [];
      stockOutAlertsCache = raw.filter(function(x) {
        var st = String((x && x.stockStatus) || "").trim().toLowerCase();
        return st !== "sold out" && st !== "stock out" && st !== "out of stock";
      });
      var bar = document.getElementById("stockOutTickerBar");
      var txt = document.getElementById("stockOutTickerText");
      var listBox = document.getElementById("stockOutSectionList");
      if (!bar || !txt) return;
      if (!stockOutAlertsCache.length) {
        bar.style.display = "none";
        if (listBox) listBox.innerHTML = "";
        return;
      }
      txt.textContent = "🚨 Red-Highlighted Stock Out Pending: " + stockOutAlertsCache.length + " item(s) — Tap to check";
      if (listBox) {
        var h = "";
        stockOutAlertsCache.forEach(function(x) {
          var bNo = String(x.billNo || "").replace(/'/g, "\\'");
          h += "<div style=\'display:flex;justify-content:space-between;align-items:center;gap:6px;background:#fff;border:1px solid #fca5a5;border-radius:8px;padding:6px 8px;margin-bottom:5px;color:#0f172a;font-size:0.82rem;\'>" +
            "<div><b>" + (x.medName || "-") + "</b><br><span style=\'color:#64748b;\'>Batch: " + (x.batch || "-") + " | Bill: " + (x.billNo || "-") + "</span></div>" +
            "<button type=\'button\' class=\'mini-btn\' style=\'background:#2563eb;\' onclick=\'openStockOutBillUpdate(\x22" + bNo + "\x22)\'>Update</button>" +
            "</div>";
        });
        listBox.innerHTML = h;
      }
      bar.style.display = "block";
    })
    .catch(function() {});
}

function toggleStockOutSection() {
  var box = document.getElementById("stockOutSectionList");
  if (!box) return;
  box.style.display = (box.style.display === "none") ? "block" : "none";
}

function onStockOutTickerClick() {
  toggleStockOutSection();
}




function populateStockOutDropdown() {
  var sel = document.getElementById("soPendingSelect");
  if (!sel) return;
  var h = "<option value=\"\">-- Select from Red-Highlighted List (" + (stockOutAlertsCache.length || 0) + ") --</option>";
  (stockOutAlertsCache || []).forEach(function(x, idx) {
    h += "<option value=\"" + idx + "\">" + (x.medName || "-") + " | Batch: " + (x.batch || "-") + " | Bill: " + (x.billNo || "-") + "</option>";
  });
  sel.innerHTML = h;
}

function onStockOutPendingSelect() {
  var sel = document.getElementById("soPendingSelect");
  if (!sel || sel.value === "") return;
  var item = stockOutAlertsCache[parseInt(sel.value, 10)];
  if (!item) return;
  document.getElementById("soBillInput").value = item.billNo || "";
  document.getElementById("soRowNumber").value = item.rowNumber || "";
  document.getElementById("soRowInfo").textContent = "💊 " + (item.medName || "-") + " | Batch: " + (item.batch || "-") + " | Bill: " + (item.billNo || "-");
  document.getElementById("soStatusSel").value = "Sold Out";
  onStockOutStatusChange();
  document.getElementById("soRowCard").style.display = "block";
}

function onStockOutStatusChange() {
  var st = document.getElementById("soStatusSel").value;
  var inp = document.getElementById("soDateInput");
  if (!inp) return;
  if (st === "Sold Out" && !inp.value.trim()) {
    var now = new Date();
    inp.value = String(now.getDate()).padStart(2, "0") + "/" + String(now.getMonth() + 1).padStart(2, "0") + "/" + now.getFullYear();
  }
}

function lookupStockOutRow() {
  var bNo = (document.getElementById("soBillInput").value || "").trim();
  if (!bNo) { alert("Bill number daalein!"); return; }
  var cached = (stockOutAlertsCache || []).find(function(x) {
    return String(x.billNo || "").toLowerCase() === bNo.toLowerCase();
  });
  if (cached) {
    document.getElementById("soRowNumber").value = cached.rowNumber || "";
    document.getElementById("soRowInfo").textContent = "💊 " + (cached.medName || "-") + " | Batch: " + (cached.batch || "-") + " | Bill: " + (cached.billNo || "-");
    document.getElementById("soStatusSel").value = "Sold Out";
    onStockOutStatusChange();
    document.getElementById("soRowCard").style.display = "block";
    return;
  }
  callApi("findStockInBill", bNo).then(function(res) {
    if (!res || !res.found) { alert("Bill number nahi mila."); return; }
    document.getElementById("soRowNumber").value = res.rowNumber || "";
    document.getElementById("soRowInfo").textContent = "💊 " + (res.medName || "-") + " | Bill: " + (res.billNo || "-");
    document.getElementById("soStatusSel").value = res.stockStatus || "Sold Out";
    onStockOutStatusChange();
    document.getElementById("soRowCard").style.display = "block";
  }).catch(function(err) { alert("Error: " + err.message); });
}

function saveStockOutOnly() {
  var rowNo = document.getElementById("soRowNumber").value;
  var bNo = (document.getElementById("soBillInput").value || "").trim();
  var status = document.getElementById("soStatusSel").value;
  var stockOutDate = (document.getElementById("soDateInput").value || "").trim();
  if (!rowNo && !bNo) { alert("Pehle row ya bill select karein!"); return; }

  var btn = document.getElementById("bSaveStockOutOnly");
  btn.disabled = true; btn.textContent = "⏳ Saving...";

  callApi("updateStockOutStatusOnly", {
    rowNumber: rowNo,
    billNo: bNo,
    stockStatus: status,
    stockOutDate: status === "Sold Out" ? stockOutDate : ""
  }).then(function(msg) {
    btn.disabled = false; btn.textContent = "💾 Save Stock-Out Only";
    document.getElementById("stInMsg").innerHTML = "<span style='color:#15803d;'>✓ " + (msg || "Stock-Out status updated (UTR/Payment untouched)!") + "</span>";
    document.getElementById("soRowCard").style.display = "none";
    loadStockOutTickerAlerts();
  }).catch(function(err) {
    btn.disabled = false; btn.textContent = "💾 Save Stock-Out Only";
    alert("Error: " + err.message);
  });
}

function openStockOutBillUpdate(billNo) {
  swTab("i");
  swSub("stockOut");
  if (billNo) {
    document.getElementById("soBillInput").value = billNo;
    lookupStockOutRow();
  }
}

function checkPreviousRateAlert(medName) {
  var box = document.getElementById("prevRateAlertBox");
  if (!box || !medName) return;
  try {
    var hist = JSON.parse(localStorage.getItem("mahajan_stock_rates") || "{}");
    box.innerHTML = hist[medName]
      ? "<div class='alert-box alert-info'>💡 Last recorded rate for <b>" + medName + "</b>: ₹" + parseFloat(hist[medName]).toFixed(2) + "/unit</div>"
      : "";
  } catch (e) {}
}
