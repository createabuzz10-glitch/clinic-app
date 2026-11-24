const API_URL = "https://script.google.com/macros/s/AKfycbyqXol264rra-DPH_j6l_JROenNb-L0VOYAVpFYhKMaGZrmsYXTLabBkoBZWCvMTRs/exec";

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

var mData = [], rCount = 0, currentBillPayload = null, lastGeneratedReceipt = null;

function getLocalTodayString() {
  var now = new Date();
  var year = now.getFullYear();
  var month = String(now.getMonth() + 1).padStart(2, '0');
  var day = String(now.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function loadStock() {
  document.getElementById("cStock").innerHTML = "<p style='text-align:center;color:#64748b;font-weight:600;'>Loading stock data...</p>";
  callApi("fetchMasterStock", null)
    .then(function(r) {
      mData = r || [];
      pDrop(mData);
      rCards(mData);
    })
    .catch(function(err) {
      document.getElementById("cStock").innerHTML = "<p style='color:red;text-align:center;font-weight:bold;'>Error: " + err.message + "</p>";
    });
}

window.onload = function() {
  try {
    var t = getLocalTodayString();
    document.getElementById("pD").value = t;
    document.getElementById("inDate").value = t;
    document.getElementById("rNo").value = "INV-" + Math.floor(1000 + Math.random() * 9000);
    aRow();
  } catch (e) {}
  loadStock();
};

function swTab(t) {
  document.getElementById("vS").style.display = (t === "s" ? "block" : "none");
  document.getElementById("vB").style.display = (t === "b" ? "block" : "none");
  document.getElementById("vI").style.display = (t === "i" ? "block" : "none");
  document.getElementById("bS").className = "tab " + (t === "s" ? "active" : "");
  document.getElementById("bB").className = "tab " + (t === "b" ? "active" : "");
  document.getElementById("bI").className = "tab " + (t === "i" ? "active" : "");
  if (t === "i") loadUnpaidDues();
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
  if (m === "dues") loadUnpaidDues();
}

function pDrop(l) {
  var d = document.getElementById("dMed");
  var inM = document.getElementById("inMedName");
  var datalist = document.getElementById("medDatalist");
  d.innerHTML = "<option value=''>-- Select medicine from list --</option>";
  if (inM) inM.innerHTML = "<option value=''>-- Select medicine --</option>";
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

      if (inM) {
        var o2 = document.createElement("option");
        o2.value = item.name;
        o2.textContent = item.name;
        inM.appendChild(o2);
      }

      if (datalist && hasStock) {
        var o3 = document.createElement("option");
        o3.value = item.name;
        o3.label = item.mrp + (isDisc ? " [Discontinued]" : "");
        datalist.appendChild(o3);
      }
    }
  }
}

function rCards(l) {
  var c = document.getElementById("cStock");
  if (!l || !l.length) {
    c.innerHTML = "<p style='text-align:center;color:#888;font-weight:600;'>No medicines found</p>";
    return;
  }
  var h = "";
  for (var i = 0; i < l.length; i++) {
    var m = l[i];
    var isDisc = (m.discontinue && m.discontinue.toString().toLowerCase() === 'yes');
    var numStk = (m.numStock !== undefined) ? m.numStock : parseFloat(m.stock || 0);
    var stockDisp = m.stockStr || m.stock || "0";
    var isSoldOut = (stockDisp === "0" || stockDisp === "" || stockDisp.toLowerCase().indexOf("sold out") > -1);
    if (isSoldOut && numStk <= 0) continue;

    var isLow = (m.status && m.status.toUpperCase().indexOf("LOW") > -1);
    var cardClass = "scard";
    if (isDisc) cardClass += " disc";
    else if (isLow) cardClass += " low";

    h += "<div class='" + cardClass + "'>";
    h += "<div style='font-weight:bold;font-size:14px;color:#0f172a;'>" + (isDisc ? "⚠️ [Discontinued] " : "") + m.name + "</div>";
    h += "<div style='font-size:12px;font-weight:bold;color:#1e40af;margin-top:2px;'>📦 Stock: " + stockDisp + "</div>";
    h += "<div style='font-size:11px;color:#64748b;margin-top:2px;'>🏷️ Batch: " + m.batch + " | 📅 Exp: " + m.expiry + " | 💰 MRP: " + m.mrp + "</div>";
    if (isDisc) {
      h += "<span class='badge' style='background:#ffedd5;color:#c2410c;'>⚠️ Discontinued (Stock Remaining)</span>";
    } else {
      h += "<span class='badge' style='background:" + (isLow ? "#fef3c7;color:#b45309" : "#dcfce7;color:#15803d") + "'>" + m.status + "</span>";
    }
    h += "</div>";
  }
  c.innerHTML = (h === "") ? "<p style='text-align:center;color:#64748b;font-weight:600;'>No active stock available</p>" : h;
}

function fStock() {
  var q = document.getElementById("tSrch").value.toLowerCase().trim();
  document.getElementById("dMed").value = "";
  var f = [];
  for (var i = 0; i < mData.length; i++) {
    if (mData[i].name.toLowerCase().indexOf(q) > -1) f.push(mData[i]);
  }
  rCards(f);
}

function pMed() {
  var v = document.getElementById("dMed").value;
  document.getElementById("tSrch").value = "";
  if (!v) { rCards(mData); return; }
  var f = [];
  for (var i = 0; i < mData.length; i++) {
    if (mData[i].name === v) f.push(mData[i]);
  }
  rCards(f);
}

function aRow() {
  rCount++;
  var c = document.getElementById("mList");
  var d = document.createElement("div");
  d.className = "ibox";
  d.id = "r_" + rCount;
  var q = "";
  for (var j = 1; j <= 30; j++) q += "<option value='" + j + "'>" + j + "</option>";
  d.innerHTML = (rCount > 1 ? "<button class='bdel' onclick='delR(" + rCount + ")'>×</button>" : "") +
    "<label>Type or Select Medicine Name:</label>" +
    "<input type='text' list='medDatalist' class='sm-input' placeholder='Type medicine name...' onchange='onM(" + rCount + ")' oninput='onM(" + rCount + ")'>" +
    "<div class='g3'>" +
      "<div><label>Qty:</label><select class='sq' onchange='cRow(" + rCount + ")'>" + q + "</select></div>" +
      "<div><label>Unit:</label><select class='su' onchange='cRow(" + rCount + ")'><option value='Strip'>Strip</option><option value='Tablet'>Tablet</option><option value='Unit'>Unit</option></select></div>" +
      "<div><label>Amount:</label><input type='text' class='ta' readonly style='background:#f1f5f9;font-weight:bold;'></div>" +
    "</div>" +
    "<div id='bt_" + rCount + "' style='font-size:11px;color:#2563eb;font-weight:bold;margin-top:4px;'></div>";
  c.appendChild(d);
}

function delR(id) {
  var e = document.getElementById("r_" + id);
  if (e) e.remove();
  cTot();
}

function onM(id) {
  var r = document.getElementById("r_" + id);
  if (!r) return;
  var s = r.querySelector(".sm-input").value.trim();
  var m = null;
  for (var i = 0; i < mData.length; i++) {
    if (mData[i].name.toLowerCase() === s.toLowerCase()) { m = mData[i]; break; }
  }
  var infoDiv = document.getElementById("bt_" + id);
  if (m) {
    var isDisc = (m.discontinue && m.discontinue.toString().toLowerCase() === 'yes');
    infoDiv.textContent = "🏷️ Batch: " + m.batch + " | 📅 Exp: " + m.expiry + (m.tabs > 1 ? " | " + m.tabs + " Tab/Strip" : "") + (isDisc ? " [Discontinued]" : "");
  } else {
    infoDiv.textContent = "";
  }
  cRow(id);
}

function cRow(id) {
  var r = document.getElementById("r_" + id);
  if (!r) return;
  var s = r.querySelector(".sm-input").value.trim();
  var m = null;
  for (var i = 0; i < mData.length; i++) {
    if (mData[i].name.toLowerCase() === s.toLowerCase()) { m = mData[i]; break; }
  }
  var q = parseInt(r.querySelector(".sq").value || 1);
  var u = r.querySelector(".su").value;
  var rt = 0;
  if (m) rt = (u === "Tablet" && m.tabs > 1) ? (m.price / m.tabs) : m.price;
  r.querySelector(".ta").value = "₹" + (rt * q).toFixed(2);
  cTot();
}

function cTot() {
  var g = 0;
  var rows = document.querySelectorAll(".ibox");
  for (var i = 0; i < rows.length; i++) {
    g += parseFloat(rows[i].querySelector(".ta").value.replace("₹", "") || 0);
  }
  var d = g * 0.10;
  var mdFinal = g - d;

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

  var grand = mdFinal + consultVal + extraAmt;
  document.getElementById("lTot").textContent = "₹" + g.toFixed(2);
  document.getElementById("lDsc").textContent = "-₹" + d.toFixed(2);
  if (document.getElementById("lNetMed")) document.getElementById("lNetMed").textContent = "₹" + mdFinal.toFixed(2);
  document.getElementById("lGrd").textContent = "₹" + grand.toFixed(2);
}

function openBillPreview() {
  var p = document.getElementById("pNm").value.trim();
  if (!p) { alert("Please enter patient name!"); return; }
  var its = [];
  var rows = document.querySelectorAll(".ibox");
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var nm = r.querySelector(".sm-input").value.trim();
    var q = r.querySelector(".sq").value;
    var u = r.querySelector(".su").value;
    var a = r.querySelector(".ta").value.replace("₹", "");
    var m = null;
    for (var j = 0; j < mData.length; j++) {
      if (mData[j].name.toLowerCase() === nm.toLowerCase()) { m = mData[j]; break; }
    }
    if (nm && parseFloat(a) > 0) {
      var rt = (u === "Tablet" && m && m.tabs > 1) ? (m.price / m.tabs) : (m ? m.price : 0);
      its.push({
        name: nm, batch: m ? m.batch : "-", expiry: m ? m.expiry : "-",
        qtyStr: q + " " + (u === "Tablet" ? "Tab" : (u === "Strip" ? "Strip" : "Unit")),
        rawQty: parseInt(q), unit: u, rate: rt, amount: parseFloat(a)
      });
    }
  }
  if (!its.length) { alert("Please select at least one medicine!"); return; }

  var consultSelVal = document.getElementById("consultSel").value;
  var consultVal = (consultSelVal === "custom") ? (parseFloat(document.getElementById("consultCustomAmt").value) || 0) : (parseFloat(consultSelVal) || 0);
  var extraType = document.getElementById("extraType").value;
  var extraAmt = 0, extraName = "";
  if (extraType === "fb_removal") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = "Foreign Body Removal"; }
  else if (extraType === "ear_cleaning") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = "Ear Cleaning Charges"; }
  else if (extraType === "laryngoscopy") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = "Laryngoscopy Charges"; }
  else if (extraType === "custom") { extraAmt = parseFloat(document.getElementById("extraCustomAmt").value) || 0; extraName = document.getElementById("extraCustomName").value.trim() || "Additional Charges"; }

  currentBillPayload = {
    recNo: document.getElementById("rNo").value,
    date: document.getElementById("pD").value,
    patientName: p,
    mobile: document.getElementById("pMb").value.trim(),
    payMode: document.getElementById("payModeSel").value,
    paidTo: document.getElementById("paidToSel").value,
    doctor: document.getElementById("docSel").value,
    consultAmount: consultVal, extraName: extraName, extraAmount: extraAmt, items: its
  };

  var html = "<p><b>Receipt:</b> " + currentBillPayload.recNo + " | <b>Date:</b> " + currentBillPayload.date + "</p>";
  html += "<p><b>Patient:</b> " + currentBillPayload.patientName + " (" + (currentBillPayload.mobile || "No Mobile") + ")</p>";
  html += "<p><b>Payment:</b> " + currentBillPayload.payMode + " | <b>Dr:</b> " + (currentBillPayload.doctor || "None") + "</p>";
  html += "<table class='preview-table'><thead><tr><th>Item</th><th>Qty</th><th>Amt</th></tr></thead><tbody>";
  var medTotal = 0;
  for (var k = 0; k < its.length; k++) {
    html += "<tr><td>" + its[k].name + "</td><td>" + its[k].qtyStr + "</td><td>₹" + its[k].amount.toFixed(2) + "</td></tr>";
    medTotal += its[k].amount;
  }
  html += "</tbody></table>";

  var discount = medTotal * 0.10;
  var netMedTotal = medTotal - discount;
  var grand = netMedTotal + consultVal + extraAmt;

  html += "<div style='margin-top:8px;background:#f8fafc;padding:8px;border-radius:8px;'>";
  html += "<div>Medicine Subtotal: ₹" + medTotal.toFixed(2) + "</div>";
  html += "<div style='color:#dc2626;'>Discount (10%): -₹" + discount.toFixed(2) + "</div>";
  html += "<div style='color:#16a34a;font-weight:bold;'>Net Medicine Total: ₹" + netMedTotal.toFixed(2) + "</div>";
  if (consultVal > 0) html += "<div style='color:#2563eb;'>Consultation: ₹" + consultVal.toFixed(2) + "</div>";
  if (extraAmt > 0 && extraName) html += "<div style='color:#d97706;'>" + extraName + ": ₹" + extraAmt.toFixed(2) + "</div>";
  html += "<div style='font-size:14px;font-weight:bold;color:#16a34a;margin-top:4px;'>Grand Total: ₹" + grand.toFixed(2) + "</div></div>";

  document.getElementById("previewBody").innerHTML = html;
  document.getElementById("previewModal").style.display = "flex";
}

function closeBillPreview() {
  document.getElementById("previewModal").style.display = "none";
}

function confirmBillSubmit() {
  if (!currentBillPayload) return;
  closeBillPreview();
  var btn = document.getElementById("bPreview");
  btn.disabled = true;
  btn.textContent = "⏳ Generating Bill & Updating Sales Sheet...";
  document.getElementById("stArea").innerHTML = "";

  callApi("generatePatientReceiptPdf", currentBillPayload)
    .then(function(res) {
      btn.disabled = false;
      btn.textContent = "📄 Preview Bill";
      lastGeneratedReceipt = res;

      var areaHtml = "<p style='color:#15803d;font-weight:bold;margin-bottom:8px;'>" + res.msg + "</p>" +
        "<div style='display:flex;gap:6px;justify-content:center;align-items:center;margin-top:6px;flex-wrap:wrap;'>" +
        "<a href='" + res.pdfUrl + "' target='_blank' style='padding:10px 14px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold;font-size:12px;display:inline-block;'>📥 View / Print PDF</a>" +
        "<button type='button' class='bsub btn-wa' onclick='sendWhatsAppNow(\"" + (res.mobile || "") + "\", \"" + (res.pdfUrl || "") + "\", \"" + (res.fileId || "") + "\", \"" + (res.recNo || "") + "\", \"" + (res.patientName || "").replace(/'/g, "\\'") + "\", " + (res.grandTotal || 0) + ")' style='margin:0;width:auto;padding:10px 14px;font-size:12px;'>📱 Send on WhatsApp</button>" +
        "</div>";

      document.getElementById("stArea").innerHTML = areaHtml;

      var t = getLocalTodayString();
      document.getElementById("pD").value = t;
      document.getElementById("inDate").value = t;
      document.getElementById("rNo").value = "INV-" + Math.floor(1000 + Math.random() * 9000);
      document.getElementById("pNm").value = "";
      document.getElementById("pMb").value = "";
      document.getElementById("docSel").value = "";
      document.getElementById("consultSel").value = "0";
      if (document.getElementById("consultInputBox")) document.getElementById("consultInputBox").style.display = "none";
      if (document.getElementById("consultCustomAmt")) document.getElementById("consultCustomAmt").value = "";
      document.getElementById("extraType").value = "none";
      document.getElementById("extraInputBox").style.display = "none";
      document.getElementById("extraCustomName").value = "";
      document.getElementById("extraCustomName").style.display = "none";
      document.getElementById("extraCustomAmt").value = "";
      document.getElementById("mList").innerHTML = "";
      rCount = 0;
      aRow();
      cTot();
    })
    .catch(function(err) {
      btn.disabled = false;
      btn.textContent = "📄 Preview Bill";
      document.getElementById("stArea").innerHTML = "<p style='color:red;'>Error: " + err.message + "</p>";
    });
}

function sendWhatsAppNow(mobileNum, pdfUrl, fileId, recNo, patientName, grandTotal) {
  var phone = mobileNum || (document.getElementById("pMb") ? document.getElementById("pMb").value.trim() : "");
  if (!phone) phone = prompt("Please enter patient 10-digit WhatsApp mobile number:");
  if (!phone) return;

  var cleanPhone = phone.toString().replace(/[^0-9]/g, '');
  if (cleanPhone.length === 10) cleanPhone = '91' + cleanPhone;

  var messageText = "Hello " + (patientName || "Patient") + ",\n\n" +
    "Here is your receipt #" + (recNo || '') + " from Mahajan E.N.T. Clinic." +
    (grandTotal ? "\nTotal Amount: ₹" + parseFloat(grandT
