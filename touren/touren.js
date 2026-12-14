/* Alpha-Mobil Tourenplaner
 * - Touren liegen in Supabase (Tabelle touren, Migration 010), sichtbar für alle im Team nach der CRM-Anmeldung.
 *   Alte Touren aus der Google-Tabelle werden beim ersten Öffnen einmalig übernommen.
 * - Reihenfolge, Strecke und Fahrzeit über das Straßennetz (LocationIQ Matrix + Directions),
 *   bei Ausfall Schätzung aus der Luftlinie.
 * - Tagesplan: Startzeit, Arbeitsdauer je Stopp, Zeitfenster (vormittags, nachmittags, fester Termin),
 *   Ankunftszeiten, optionale Rückfahrt zum Start.
 * - Stopps aus Trello behalten ihre Karte (Kunde, Telefon, Fahrzeug, Auftrag, Links).
 * - Vorschläge: offene Fälle aus dem CRM in der Nähe der Route.
 * - Techniker-Link (tour.html) mit Rückmeldungen (tour_rueckmeldungen), Fortschritt live.
 * - Wochenübersicht: Tage × Service-Partner.
 * Nutzt aus index.html: map, initMapIfNeeded, defaultBases, partnerColors, geocodeAddressText,
 * staticPlzCoordsPromise/staticPlzCoords, LOCATIONIQ_API_KEY, getTrelloConfig, trelloBoardLists,
 * myName, sameName, getTodoUrl, TRELLO_EXCLUDED_LIST_RE, switchToTourView, switchToPlzView, switchToCrmView. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ROUTING = 'https://eu1.locationiq.com/v1/';
  var MAX_PUNKTE = 25;                 // LocationIQ: höchstens 25 Koordinaten je Anfrage
  var FENSTER = { vm: 'vormittags', nm: 'nachmittags', fix: 'fester Termin' };
  var TOUR_TRELLO_BOARD_RE = /norderstedt/i;
  var TOUR_TRELLO_LIST_RE = /^\s*KW\s*\d+/i;
  var TOUR_START_PARTNER = 'Alex';
  var ARCHIV_TAGE = 7;
  var UMWEG_MAX_MIN = 15;

  var T = neueTour();      // die Tour im Planer
  var R = null;            // letztes Berechnungsergebnis
  var touren = [];
  var filter = 'upcoming';
  var modus = 'plan';
  var woche = montag(new Date());
  var rueck = [];          // Rückmeldungen der aktuellen Tour
  var kanal = null;
  var layer = null;
  var faelle = null, faelleZeit = 0, partnerNamen = {};
  var vorschlaege = [];
  var geladen = false, uebernahmeLaeuft = false;

  function neueTour() {
    return { id: '', name: '', datum: '', partner: '', startzeit: '08:00', rueckfahrt: true, dauer_standard: 45, stopps: [leer(''), leer('')] };
  }
  function leer(a) { return { adresse: a || '', dauer: null, fenster: '', fix: '' }; }
  function db() { return window.AMCRM && window.AMCRM.client ? window.AMCRM.client() : null; }
  function zuMin(hhmm) { var m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : null; }
  function uhr(min) { if (min == null || isNaN(min)) return '–'; min = Math.round(min); return String(Math.floor(min / 60) % 24).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0'); }
  function dauerTxt(min) { min = Math.round(min || 0); return Math.floor(min / 60) + ':' + String(min % 60).padStart(2, '0') + ' h'; }
  function isoTag(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function heute() { return isoTag(new Date()); }
  function ausIso(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]) : null; }
  function montag(d) { var x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; }
  function kw(d) { var t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); var n = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - n); var j = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return Math.ceil(((t - j) / 86400000 + 1) / 7); }
  function fmtDatum(iso) { var d = ausIso(iso); return d ? d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }) : 'ohne Datum'; }
  function hk(a, b) { return haversineKm(a.lat, a.lon, b.lat, b.lon); }
  function status(txt, fehler) { var el = $('tp-status'); el.textContent = txt || ''; el.classList.toggle('tp-error', !!fehler); }
  function ich() { return (typeof myName === 'function' && myName()) || ''; }
  function sig(stopps) { return stopps.map(function (s) { return s.adresse.trim() + '|' + (s.dauer || '') + '|' + s.fenster + '|' + s.fix; }).join('\n') + '#' + T.startzeit + T.rueckfahrt + T.dauer_standard; }
  function dauerVon(s) { return s.dauer || T.dauer_standard || 45; }

  /* ------------------------------------------------------------ Formular */
  function metaLesen() {
    T.name = $('tp-tour-name').value.trim();
    T.datum = $('tp-tour-date').value || '';
    T.partner = $('tp-tour-driver').value || '';
    T.startzeit = $('tp-start-time').value || '08:00';
    T.dauer_standard = Math.max(5, +$('tp-dauer').value || 45);
    T.rueckfahrt = $('tp-return').checked;
  }
  function metaSchreiben() {
    $('tp-tour-name').value = T.name || '';
    $('tp-tour-date').value = T.datum || '';
    partnerOptionen(T.partner);
    $('tp-start-time').value = T.startzeit || '08:00';
    $('tp-dauer').value = T.dauer_standard || 45;
    $('tp-return').checked = T.rueckfahrt !== false;
    document.querySelector('#tour-planner-modal .tp-title').textContent = T.id ? (T.name || 'Tour') : 'Neue Tour';
    $('tp-delete-btn').style.display = T.id ? '' : 'none';
    $('tp-save-btn').textContent = T.id ? 'Änderungen speichern' : 'Tour speichern';
  }
  function partnerOptionen(v) {
    var sel = $('tp-tour-driver');
    var namen = Object.keys(defaultBases);
    if (v && namen.indexOf(v) === -1) namen.push(v);
    sel.innerHTML = '<option value="">Service-Partner: –</option>' + namen.map(function (n) { return '<option>' + esc(n) + '</option>'; }).join('');
    sel.value = v || '';
  }

  var DAUERN = [15, 20, 30, 45, 60, 75, 90, 120, 150, 180, 240];
  function stoppsZeichnen() {
    var list = $('tp-addr-list');
    if (T.stopps.length < 2) while (T.stopps.length < 2) T.stopps.push(leer(''));
    list.innerHTML = T.stopps.map(function (s, i) {
      var opts = '';
      if (i > 0) {
        opts = '<div class="tp-stop-opts">' +
          '<select data-f="dauer" title="Arbeitsdauer"><option value="">' + T.dauer_standard + ' min (Standard)</option>' +
          DAUERN.map(function (d) { return '<option value="' + d + '"' + (s.dauer === d ? ' selected' : '') + '>' + d + ' min</option>'; }).join('') + '</select>' +
          '<select data-f="fenster" title="Zeitfenster"><option value="">Zeit egal</option>' +
          ['vm', 'nm', 'fix'].map(function (k) { return '<option value="' + k + '"' + (s.fenster === k ? ' selected' : '') + '>' + (k === 'vm' ? 'Vormittags (bis 12)' : k === 'nm' ? 'Nachmittags (12–17)' : 'Fester Termin') + '</option>'; }).join('') + '</select>' +
          (s.fenster === 'fix' ? '<input type="time" data-f="fix" value="' + esc(s.fix || '09:00') + '">' : '') +
          '</div>' + fallInfo(s);
      }
      return '<div class="tp-addr-block" data-i="' + i + '"><div class="tp-addr-row"><span class="tp-addr-num' + (i ? '' : ' tp-start') + '">' + (i ? i + 1 : 'S') + '</span>' +
        '<input type="text" class="tp-addr-input" data-f="adresse" placeholder="Straße, PLZ Ort" value="' + esc(s.adresse) + '">' +
        '<button type="button" class="tp-addr-remove" data-x="' + i + '" aria-label="Stopp entfernen"' + (T.stopps.length > 2 ? '' : ' style="visibility:hidden"') + '>&times;</button></div>' + opts + '</div>';
    }).join('');
    chipsAbgleichen();
  }
  function fallInfo(s) {
    if (!s.card_id && !s.kunde) return '';
    var zeile = [s.kunde, s.telefon, s.fahrzeug].filter(Boolean).map(esc).join(' · ');
    return '<div class="tp-case">' + (zeile ? '<div>' + zeile + '</div>' : '') + (s.auftrag ? '<div class="tp-case-job">' + esc(s.auftrag) + '</div>' : '') +
      '<div class="tp-case-links">' + (s.card_id ? '<a href="#" data-konto="' + esc(s.card_id) + '">Kundenkonto</a>' : '') +
      (s.url ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">In Trello öffnen</a>' : '') +
      (s.telefon ? '<a href="tel:' + esc(String(s.telefon).replace(/[^\d+]/g, '')) + '">Anrufen</a>' : '') + '</div></div>';
  }
  function chipsAbgleichen() {
    var werte = T.stopps.map(function (s) { return s.adresse.trim(); });
    document.querySelectorAll('#tp-partner-quick .tp-partner-chip').forEach(function (c) {
      var n = werte.filter(function (v) { return v === c.getAttribute('data-address'); }).length;
      c.classList.toggle('tp-chip-active', n > 0);
      c.querySelector('.tp-chip-count').textContent = n > 1 ? '×' + n : '';
    });
  }
  function chipsAufbauen() {
    var box = $('tp-partner-quick');
    if (!box || box.children.length) return;
    box.innerHTML = Object.keys(defaultBases).map(function (p) {
      var b = defaultBases[p] && defaultBases[p][0];
      if (!b) return '';
      return '<button type="button" class="tp-partner-chip" style="--pcolor:' + esc(partnerColors[p] || '#5C6577') + '" data-address="' + esc(b.address) + '" title="' + esc(b.address) + ' – Klick fügt die Adresse als Stopp hinzu"><span class="tp-chip-dot"></span>' + esc(p) + '<span class="tp-chip-count"></span></button>';
    }).join('');
  }
  function stoppHinzu(s) {
    var frei = T.stopps.filter(function (x) { return !x.adresse.trim(); })[0];
    if (frei) Object.assign(frei, s); else T.stopps.push(Object.assign(leer(''), s));
    stoppsZeichnen();
  }

  /* ------------------------------------------------------------ Routing */
  function geocodeFehlende(stopps) {
    var i = 0;
    function weiter() {
      while (i < stopps.length && stopps[i].lat != null && stopps[i]._geo === stopps[i].adresse.trim()) i++;
      if (i >= stopps.length) return Promise.resolve();
      var s = stopps[i];
      status('Adresse ' + (i + 1) + ' von ' + stopps.length + ' wird gesucht …');
      return geocodeAddressText(s.adresse.trim()).then(function (c) {
        if (!c) throw new Error('Adresse „' + s.adresse + '“ nicht gefunden. Bitte prüfen.');
        s.lat = c.lat; s.lon = c.lon; s._geo = s.adresse.trim(); s.ungenau = /nur PLZ/.test(c.display || '');
        i++;
        return new Promise(function (r) { setTimeout(r, 600); }).then(weiter);
      });
    }
    return weiter();
  }
  function koords(pts) { return pts.map(function (p) { return (+p.lon).toFixed(6) + ',' + (+p.lat).toFixed(6); }).join(';'); }
  function holen(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { if (d && d.code && d.code !== 'Ok') throw new Error(d.code); return d; });
  }
  // Fahrzeiten (Minuten) und Strecken (km) zwischen allen Punkten
  function matrix(pts) {
    var url = ROUTING + 'matrix/driving/' + koords(pts) + '?key=' + LOCATIONIQ_API_KEY + '&annotations=distance,duration';
    return holen(url).then(function (d) {
      if (!d.durations) throw new Error('keine Fahrzeiten');
      return {
        echt: true,
        min: d.durations.map(function (z) { return z.map(function (v) { return v == null ? 9999 : v / 60; }); }),
        km: d.distances ? d.distances.map(function (z) { return z.map(function (v) { return (v || 0) / 1000; }); }) : null
      };
    }).catch(function (e) {
      console.warn('Routing (Matrix) nicht erreichbar, Schätzung aus Luftlinie', e);
      var km = pts.map(function (a) { return pts.map(function (b) { return hk(a, b) * 1.3; }); });
      return { echt: false, km: km, min: km.map(function (z) { return z.map(function (v) { return v / 70 * 60; }); }) };
    });
  }
  function fensterVon(s) {
    if (s.fenster === 'vm') return [0, 12 * 60];
    if (s.fenster === 'nm') return [12 * 60, 17 * 60];
    if (s.fenster === 'fix') { var f = zuMin(s.fix); return f == null ? null : [f, f + 15]; }
    return null;
  }
  // Ablauf einer Reihenfolge durchrechnen: Ankunft, Wartezeit, Verspätung gegenüber dem Zeitfenster
  function ablauf(order, legMin, stopps) {
    var t = zuMin(T.startzeit) || 480, fahrt = 0, spaet = 0, an = [t], ab = [t], warn = [];
    for (var k = 1; k < order.length; k++) {
      var d = legMin(order[k - 1], order[k]);
      t += d; fahrt += d;
      var s = stopps[order[k]], w = fensterVon(s), ankunft = t;
      if (w && t < w[0]) t = w[0];
      if (w && t > w[1]) { spaet += t - w[1]; warn.push({ k: k, s: s, an: ankunft }); }
      an.push(t);
      t += dauerVon(s);
      ab.push(t);
    }
    var rueckMin = 0;
    if (T.rueckfahrt && order.length > 1) { rueckMin = legMin(order[order.length - 1], order[0]); t += rueckMin; fahrt += rueckMin; }
    return { an: an, ab: ab, ende: t, fahrt: fahrt, spaet: spaet, warn: warn, rueckMin: rueckMin, kosten: (t - (zuMin(T.startzeit) || 480)) + spaet * 60 };
  }
  // Start fest; Nächster Nachbar, dann Verschieben einzelner Stopps und 2-opt, bis nichts mehr besser wird
  function optimieren(stopps, M) {
    var n = stopps.length, leg = function (a, b) { return M.min[a][b]; };
    var kosten = function (o) { return ablauf(o, leg, stopps).kosten; };
    var nn = [0], frei = [];
    for (var i = 1; i < n; i++) frei.push(i);
    while (frei.length) {
      var last = nn[nn.length - 1], best = 0;
      for (var j = 1; j < frei.length; j++) if (M.min[last][frei[j]] < M.min[last][frei[best]]) best = j;
      nn.push(frei.splice(best, 1)[0]);
    }
    var kandidaten = [nn, stopps.map(function (_, i) { return i; })];
    var bestOrder = null, bestK = Infinity;
    kandidaten.forEach(function (o) {
      var c = o.slice(), ck = kosten(c), besser = true, runden = 0;
      while (besser && runden++ < 200) {
        besser = false;
        for (var a = 1; a < n; a++) for (var b = 1; b < n; b++) {
          if (a === b) continue;
          var x = c.slice(), el = x.splice(a, 1)[0]; x.splice(b, 0, el);
          var xk = kosten(x); if (xk < ck - 1e-6) { c = x; ck = xk; besser = true; }
        }
        for (var p = 1; p < n - 1; p++) for (var q = p + 1; q < n; q++) {
          var y = c.slice(0, p).concat(c.slice(p, q + 1).reverse(), c.slice(q + 1));
          var yk = kosten(y); if (yk < ck - 1e-6) { c = y; ck = yk; besser = true; }
        }
      }
      if (ck < bestK) { bestK = ck; bestOrder = c; }
    });
    return bestOrder;
  }
  function strecke(stopps) {
    var pts = stopps.slice(); if (T.rueckfahrt) pts.push(stopps[0]);
    var url = ROUTING + 'directions/driving/' + koords(pts) + '?key=' + LOCATIONIQ_API_KEY + '&overview=full&geometries=geojson&steps=false';
    return holen(url).then(function (d) {
      var r = d.routes && d.routes[0];
      if (!r) throw new Error('keine Route');
      return { echt: true, legs: r.legs.map(function (l) { return { km: l.distance / 1000, min: l.duration / 60 }; }),
        linie: r.geometry.coordinates.map(function (c) { return [c[1], c[0]]; }) };
    });
  }

  // feste = true: gespeicherte Reihenfolge behalten (beim Öffnen einer Tour), sonst optimieren
  function berechnen(feste) {
    feste = feste === true;
    metaLesen();
    var stopps = T.stopps.filter(function (s) { return s.adresse.trim(); });
    if (stopps.length < 2) return status('Bitte mindestens 2 Adressen eintragen.', true);
    if (stopps.length + (T.rueckfahrt ? 1 : 0) > MAX_PUNKTE) return status('Höchstens ' + (MAX_PUNKTE - (T.rueckfahrt ? 1 : 0)) + ' Adressen je Tour.', true);
    T.stopps = stopps;
    var btn = $('tp-calc-btn');
    btn.disabled = true; btn.textContent = 'Route wird berechnet …';
    return geocodeFehlende(stopps).then(function () {
      if (feste) return null;
      status('Fahrzeiten werden berechnet …');
      return matrix(stopps);
    }).then(function (M) {
      var order = M ? optimieren(stopps, M) : stopps.map(function (_, i) { return i; });
      if (!M) { var km = stopps.map(function (a) { return stopps.map(function (b) { return hk(a, b) * 1.3; }); }); M = { echt: false, km: km, min: km.map(function (z) { return z.map(function (v) { return v / 70 * 60; }); }) }; }
      T.stopps = order.map(function (i) { return stopps[i]; });
      return new Promise(function (r) { setTimeout(r, 600); }).then(function () { return strecke(T.stopps); })
        .catch(function (e) {
          console.warn('Routing (Strecke) nicht erreichbar', e);
          var legs = [], pts = T.stopps.slice(); if (T.rueckfahrt) pts.push(T.stopps[0]);
          var idx = order.slice(); if (T.rueckfahrt) idx.push(order[0]);
          for (var k = 1; k < idx.length; k++) legs.push({ km: M.km ? M.km[idx[k - 1]][idx[k]] : hk(pts[k - 1], pts[k]) * 1.3, min: M.min[idx[k - 1]][idx[k]] });
          return { echt: false, legs: legs, linie: pts.map(function (p) { return [p.lat, p.lon]; }) };
        });
    }).then(function (S) {
      R = { sig: sig(T.stopps), legs: S.legs, linie: S.linie, echt: S.echt };
      planRechnen();
      status('');
      btn.textContent = 'Route neu berechnen';
      stoppsZeichnen();
      ergebnisZeichnen();
      vorschlaegeLaden();
    }).catch(function (e) { status(e.message, true); btn.textContent = 'Route berechnen'; })
      .then(function () { btn.disabled = false; });
  }
  function planRechnen() {
    var idx = T.stopps.map(function (_, i) { return i; });
    var P = ablauf(idx, function (a, b) { return b === 0 ? R.legs[R.legs.length - 1].min : R.legs[b - 1].min; }, T.stopps);
    R.plan = P;
    R.km = R.legs.reduce(function (a, l) { return a + l.km; }, 0);
    T.stopps.forEach(function (s, i) { s.ankunft = uhr(P.an[i]); s.fertig = uhr(P.ab[i]); });
    T.km = Math.round(R.km); T.fahrminuten = Math.round(P.fahrt); T.ende = uhr(P.ende);
    T.gmaps_url = gmapsUrl();
  }
  function gmapsUrl() {
    var p = T.stopps.map(function (s) { return s.lat + ',' + s.lon; });
    var ziel = T.rueckfahrt ? p[0] : p[p.length - 1];
    var mitte = T.rueckfahrt ? p.slice(1) : p.slice(1, -1);
    return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(p[0]) + '&destination=' + encodeURIComponent(ziel) +
      (mitte.length ? '&waypoints=' + encodeURIComponent(mitte.join('|')) : '') + '&travelmode=driving';
  }
  function aktuell() { return R && R.sig === sig(T.stopps.filter(function (s) { return s.adresse.trim(); })); }

  /* ------------------------------------------------------------ Ergebnis */
  function rueckFuer(i) {
    var s = T.stopps[i], letzte = null;
    rueck.forEach(function (r) { if ((s.card_id && r.card_id === s.card_id) || (!r.card_id && r.stopp === i) || (!s.card_id && r.stopp === i)) letzte = r; });
    return letzte && letzte.status !== 'offen' ? letzte : null;
  }
  function chip(s) {
    if (!s.fenster) return '';
    return '<span class="tp-chip ' + (s.fenster === 'fix' ? 'fix' : '') + '">' + (s.fenster === 'fix' ? 'fest ' + esc(s.fix || '') : FENSTER[s.fenster]) + '</span>';
  }
  function ergebnisZeichnen() {
    var res = $('tp-results');
    if (!R || !R.plan) { res.classList.remove('show'); return; }
    var P = R.plan;
    $('tp-stat-km').textContent = Math.round(R.km) + ' km';
    $('tp-stat-time').textContent = dauerTxt(P.fahrt);
    $('tp-stat-end').textContent = uhr(P.ende);
    $('tp-stat-end-label').textContent = T.rueckfahrt ? 'zurück am Start' : 'letzter Stopp fertig';
    $('tp-stat-stops').textContent = String(T.stopps.length - 1);
    $('tp-warn').innerHTML = P.warn.map(function (w) {
      return '<div class="tp-warn">' + esc(w.s.kunde || w.s.adresse) + ': ' + (w.s.fenster === 'fix' ? 'fester Termin ' + esc(w.s.fix) : 'Zeitfenster ' + FENSTER[w.s.fenster]) + ' nicht erreichbar (Ankunft ' + uhr(w.an) + ').</div>';
    }).join('') + (aktuell() ? '' : '<div class="tp-warn neutral">Stopps geändert – bitte „Route neu berechnen“.</div>');
    var erledigt = 0;
    var html = T.stopps.map(function (s, i) {
      var r = i ? rueckFuer(i) : null; if (r && r.status === 'erledigt') erledigt++;
      var leg = i ? R.legs[i - 1] : null;
      return '<div class="tp-stop' + (r ? ' tp-st-' + r.status : '') + '"><div class="tp-stop-num"' + (i ? '' : ' style="background:#1d9e75"') + '>' + (i ? i + 1 : 'S') + '</div>' +
        '<div class="tp-stop-info"><div class="tp-stop-addr">' + esc(s.kunde ? s.kunde + ' · ' + s.adresse : s.adresse) + ' ' + chip(s) + '</div>' +
        (s.auftrag ? '<div class="tp-stop-card">' + esc(s.auftrag) + (s.fahrzeug ? ' · ' + esc(s.fahrzeug) : '') + '</div>' : '') +
        '<div class="tp-stop-leg">' + (i ? '+' + leg.km.toFixed(1).replace('.', ',') + ' km · ' + Math.round(leg.min) + ' min Fahrt · ' + dauerVon(s) + ' min Arbeit' : 'Abfahrt') +
        (s.ungenau ? ' · <span style="color:#b25e09">nur PLZ-Ortung</span>' : '') + '</div>' +
        (r ? '<div class="tp-stop-done">' + (r.status === 'erledigt' ? '✓ erledigt' : '✗ nicht angetroffen') + ' ' + new Date(r.zeit).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + (r.notiz ? ' · ' + esc(r.notiz) : '') + '</div>' : '') +
        '</div><div class="tp-stop-time"><b>' + uhr(P.an[i]) + '</b>' + (i ? '<small>bis ' + uhr(P.ab[i]) + '</small>' : '') + '</div></div>';
    }).join('');
    if (T.rueckfahrt) {
      var l = R.legs[R.legs.length - 1];
      html += '<div class="tp-stop"><div class="tp-stop-num" style="background:#1d9e75">S</div><div class="tp-stop-info"><div class="tp-stop-addr">Zurück am Start</div><div class="tp-stop-leg">+' + l.km.toFixed(1).replace('.', ',') + ' km · ' + Math.round(l.min) + ' min Fahrt</div></div><div class="tp-stop-time"><b>' + uhr(P.ende) + '</b></div></div>';
    }
    $('tp-stops').innerHTML = html;
    $('tp-total').textContent = (R.echt ? 'Berechnet über das Straßennetz.' : 'Routing gerade nicht erreichbar: Schätzung aus der Luftlinie (× 1,3, 70 km/h).') +
      (rueck.length ? ' Fortschritt: ' + erledigt + ' von ' + (T.stopps.length - 1) + ' erledigt.' : '');
    $('tp-gmaps-link').href = T.gmaps_url || '#';
    $('tp-whatsapp-link').href = 'https://wa.me/?text=' + encodeURIComponent(routeText());
    res.classList.add('show');
    karteZeichnen();
  }
  function karteZeichnen() {
    if (typeof map === 'undefined' || !map) return;
    if (!layer) layer = L.layerGroup();
    if (!map.hasLayer(layer)) layer.addTo(map);
    layer.clearLayers();
    if (!R || !R.plan) return;
    L.polyline(R.linie, { color: '#ffffff', weight: 9, opacity: 0.9 }).addTo(layer);
    L.polyline(R.linie, { color: '#004177', weight: 4, opacity: 0.95 }).addTo(layer);
    T.stopps.forEach(function (s, i) {
      var r = i ? rueckFuer(i) : null;
      var farbe = i === 0 ? '#1d9e75' : r && r.status === 'erledigt' ? '#1d9e75' : r ? '#D14343' : '#004177';
      L.marker([s.lat, s.lon], { icon: L.divIcon({ className: 'tp-route-marker', iconSize: [30, 30], iconAnchor: [15, 15],
        html: '<div class="tp-pin" style="background:' + farbe + '">' + (i ? i + 1 : 'S') + '</div>' }) })
        .addTo(layer).bindTooltip(esc((s.kunde ? s.kunde + ' – ' : '') + s.adresse) + ' · ' + uhr(R.plan.an[i]));
    });
    vorschlaege.forEach(function (v, i) {
      L.circleMarker([v.lat, v.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#e0782a', fillOpacity: 1 }).addTo(layer)
        .bindTooltip('Offener Fall: ' + esc(v.kunde || v.titel) + ' · +' + v.umweg + ' min Umweg').on('click', function () { vorschlagAufnehmen(i); });
    });
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(R.linie), { padding: [50, 50] });
    var chip = $('tp-map-chip');
    if (chip) { $('tp-map-chip-text').textContent = 'Route · ' + Math.round(R.km) + ' km · Ende ' + uhr(R.plan.ende); chip.classList.add('show'); }
  }
  function routeText() {
    var z = ['Tourenplan – Alpha-Mobil' + (T.name ? ': ' + T.name : ''), (T.datum ? fmtDatum(T.datum) + ' · ' : '') + 'Start ' + T.startzeit + (T.partner ? ' · ' + T.partner : ''), ''];
    T.stopps.forEach(function (s, i) {
      z.push((i ? (i + 1) + '. ' + (s.ankunft || '') + ' ' : 'S. ' + T.startzeit + ' ') + (s.kunde ? s.kunde + ', ' : '') + s.adresse +
        (s.telefon ? ' (Tel. ' + s.telefon + ')' : '') + (s.auftrag ? ' – ' + s.auftrag : ''));
    });
    if (T.rueckfahrt && T.ende) z.push('Zurück am Start ca. ' + T.ende);
    z.push('', 'Strecke ca. ' + (T.km || 0) + ' km, Fahrzeit ' + dauerTxt(T.fahrminuten));
    if (T.gmaps_url) z.push('', 'Route in Google Maps: ' + T.gmaps_url);
    return z.join('\n');
  }

  /* ------------------------------------------------------------ Offene Fälle in der Nähe */
  function faelleLaden() {
    var c = db();
    if (!c) return Promise.resolve([]);
    if (faelle && Date.now() - faelleZeit < 10 * 60 * 1000) return Promise.resolve(faelle);
    return Promise.all([
      c.from('cases').select('id,titel,liste,url,partner_id,letzte_aktivitaet,angelegt,felder').eq('status', 'offen').eq('archiviert', false).limit(3000),
      c.from('partners').select('id,name'),
      staticPlzCoordsPromise
    ]).then(function (r) {
      if (r[0].error) throw r[0].error;
      (r[1].data || []).forEach(function (p) { partnerNamen[p.id] = p.name; });
      faelle = (r[0].data || []).map(function (k) {
        var f = k.felder || {}, plz = String(f.PLZ || '').replace(/\D/g, '').slice(0, 5), c2 = staticPlzCoords && staticPlzCoords[plz];
        if (!c2 || (typeof TRELLO_EXCLUDED_LIST_RE !== 'undefined' && TRELLO_EXCLUDED_LIST_RE.test(k.liste || ''))) return null;
        return { card_id: k.id, titel: k.titel, url: k.url, liste: k.liste, partner: partnerNamen[k.partner_id] || '', lat: c2[0], lon: c2[1],
          adresse: [f.Strasse, [plz, f.Ort].filter(Boolean).join(' ')].filter(Boolean).join(', '), kunde: f.Name || '', telefon: f.Telefon || '',
          fahrzeug: f.Fahrzeug || '', seit: k.letzte_aktivitaet || k.angelegt };
      }).filter(Boolean);
      faelleZeit = Date.now();
      return faelle;
    });
  }
  function vorschlaegeLaden() {
    var box = $('tp-near');
    if (!R || !R.plan) { box.innerHTML = ''; return; }
    faelleLaden().then(function (alle) {
      var pts = T.stopps.slice(); if (T.rueckfahrt) pts.push(T.stopps[0]);
      var drin = {}; T.stopps.forEach(function (s) { if (s.card_id) drin[s.card_id] = 1; });
      vorschlaege = alle.filter(function (f) { return !drin[f.card_id]; }).map(function (f) {
        var best = Infinity;
        for (var k = 1; k < pts.length; k++) best = Math.min(best, hk(pts[k - 1], f) + hk(f, pts[k]) - hk(pts[k - 1], pts[k]));
        return Object.assign({}, f, { umweg: Math.max(1, Math.round(best * 1.3 / 60 * 60)) });
      }).filter(function (f) { return f.umweg <= UMWEG_MAX_MIN; }).sort(function (a, b) { return a.umweg - b.umweg; }).slice(0, 8);
      box.innerHTML = '<div class="tp-results-title">Passt noch in die Tour <span class="tp-near-n">' + (vorschlaege.length || 'keine') + '</span></div>' +
        (vorschlaege.length ? vorschlaege.map(function (v, i) {
          var tage = v.seit ? Math.round((Date.now() - new Date(v.seit)) / 86400000) : null;
          return '<div class="tp-near-item"><div><b>' + esc(v.kunde || v.titel) + '</b> <span class="tp-chip umweg">+' + v.umweg + ' min Umweg</span>' +
            '<small>' + esc(v.titel) + '</small><small>' + esc([v.partner, v.liste, tage != null ? 'letzte Aktivität vor ' + tage + ' Tagen' : ''].filter(Boolean).join(' · ')) + '</small></div>' +
            '<button type="button" class="tp-mini-btn" data-auf="' + i + '">+ Aufnehmen</button></div>';
        }).join('') : '<div class="tp-saved-empty">Keine offenen Fälle mit Adresse in der Nähe der Route (bis ' + UMWEG_MAX_MIN + ' min Umweg).</div>') +
        '<div class="tp-saved-empty">Offene Fälle aus dem CRM, verortet über die PLZ. Umweg grob geschätzt.</div>';
      karteZeichnen();
    }).catch(function (e) { box.innerHTML = '<div class="tp-saved-empty">Offene Fälle nicht geladen: ' + esc(e.message || e) + '</div>'; });
  }
  function vorschlagAufnehmen(i) {
    var v = vorschlaege[i]; if (!v) return;
    T.stopps.push(Object.assign(leer(v.adresse || ''), { card_id: v.card_id, kunde: v.kunde, telefon: v.telefon, fahrzeug: v.fahrzeug, auftrag: v.titel, url: v.url }));
    stoppsZeichnen();
    berechnen();
  }

  /* ------------------------------------------------------------ Speichern / Laden */
  function anmeldeHinweis(zeigen) {
    var h = $('tp-login-hint');
    h.hidden = !zeigen;
    if (zeigen) h.innerHTML = 'Touren liegen jetzt im CRM. Bitte einmal im CRM anmelden, dann erscheinen die gespeicherten Touren hier. <button type="button" class="tp-mini-btn" id="tp-login-go">Zur Anmeldung</button>';
  }
  function laden() {
    var c = db();
    if (!c) return;
    c.auth.getSession().then(function (r) {
      if (!r.data || !r.data.session) { anmeldeHinweis(true); geladen = false; listeZeichnen(); return; }
      anmeldeHinweis(false);
      return c.from('touren').select('*').order('datum', { ascending: true, nullsFirst: false }).limit(2000).then(function (q) {
        if (q.error) throw q.error;
        touren = q.data || []; geladen = true;
        listeZeichnen(); if (modus === 'woche') wocheZeichnen();
        uebernehmen();
      });
    }).catch(function (e) { status('Touren konnten nicht geladen werden: ' + (e.message || e), true); });
  }
  // Einmalig: alte Touren aus der Google-Tabelle übernehmen (alt_id verhindert Doppelte)
  function uebernehmen() {
    var KEY = 'tourenAusGoogleV1';
    try { if (localStorage.getItem(KEY)) return; } catch (e) { return; }
    if (uebernahmeLaeuft || typeof getTodoUrl !== 'function' || !getTodoUrl()) return;
    uebernahmeLaeuft = true;
    var url = getTodoUrl(); url += (url.indexOf('?') === -1 ? '?' : '&') + 'type=tours';
    fetch(url, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      var alt = (d && Array.isArray(d.tours)) ? d.tours : [];
      var rows = alt.filter(function (t) { return t && t.id && (t.stops || []).length; }).map(function (t) {
        return { alt_id: String(t.id), name: t.name || 'Tour', datum: /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') ? t.date : null, partner: t.driver || null,
          stopps: (t.stops || []).map(function (a) { return leer(String(a)); }), km: t.totalKm || null, gmaps_url: t.gmapsUrl || null,
          erstellt_von: t.createdBy || null };
      });
      if (!rows.length) return 0;
      return db().from('touren').upsert(rows, { onConflict: 'alt_id', ignoreDuplicates: true }).then(function (r) { if (r.error) throw r.error; return rows.length; });
    }).then(function (n) {
      try { localStorage.setItem(KEY, new Date().toISOString()); } catch (e) {}
      if (n) laden();
    }).catch(function (e) { console.warn('Alte Touren nicht übernommen', e); })
      .then(function () { uebernahmeLaeuft = false; });
  }
  function archiviert(t) {
    var grenze = Date.now() - ARCHIV_TAGE * 86400000;
    if (t.datum) { var d = ausIso(t.datum); return d && d.getTime() + 86399000 < grenze; }
    var x = new Date(t.aktualisiert || t.erstellt || '').getTime();
    return !isNaN(x) && x < grenze;
  }
  function listeZeichnen() {
    var list = $('tp-saved-list'); if (!list) return;
    var me = ich(), h = heute();
    var nArch = touren.filter(archiviert).length;
    $('tp-archive-count').textContent = nArch ? '(' + nArch + ')' : '';
    $('tp-saved-count').textContent = touren.length - nArch ? '(' + (touren.length - nArch) + ')' : '';
    var zeigen = touren.filter(function (t) {
      var a = archiviert(t);
      if (filter === 'archive') return a;
      if (a && t.id !== T.id) return false;
      if (filter === 'upcoming') return !t.datum || t.datum >= h;
      if (filter === 'mine') return me && ((typeof sameName === 'function' && (sameName(t.partner, me) || sameName(t.erstellt_von, me))) || String(t.erstellt_von || '').indexOf(me.toLowerCase()) === 0);
      return true;
    });
    if (filter === 'archive') zeigen.reverse();
    list.innerHTML = zeigen.length ? zeigen.map(function (t) {
      var bits = [fmtDatum(t.datum)]; if (t.partner) bits.push(t.partner);
      bits.push((t.stopps || []).length - 1 + ' Stopps'); if (t.ende) bits.push('bis ' + t.ende);
      return '<button type="button" class="tp-saved-item' + (t.id === T.id ? ' active' : '') + (t.datum && t.datum < h ? ' past' : '') + '" data-tour="' + esc(t.id) + '"><b>' + esc(t.name || 'Tour') + '</b><small>' + esc(bits.join(' · ')) + '</small></button>';
    }).join('') : '<div class="tp-saved-empty">' + (!geladen ? 'Nach der Anmeldung erscheinen hier die Touren.' : filter === 'archive' ? 'Das Archiv ist leer. Touren landen hier 7 Tage nach ihrem Datum.' : filter === 'mine' ? 'Noch keine eigenen Touren.' : 'Keine kommenden Touren.') + '</div>';
  }
  function oeffnen(id) {
    var t = touren.filter(function (x) { return x.id === id; })[0]; if (!t) return;
    T = JSON.parse(JSON.stringify(t));
    T.stopps = (T.stopps || []).map(function (s) { return Object.assign(leer(''), s, { _geo: s.lat != null ? s.adresse : undefined }); });
    R = null; rueck = []; vorschlaege = []; $('tp-near').innerHTML = '';
    metaSchreiben(); stoppsZeichnen(); listeZeichnen(); ergebnisZeichnen(); if (layer) layer.clearLayers();
    status('');
    rueckLaden();
    if (T.stopps.length >= 2 && T.stopps.every(function (s) { return s.adresse.trim(); })) berechnen(true);
  }
  function neu(vorgabe) {
    T = Object.assign(neueTour(), vorgabe || {});
    R = null; rueck = []; vorschlaege = []; $('tp-near').innerHTML = ''; abmeldenKanal();
    if (layer) layer.clearLayers();
    var chipEl = $('tp-map-chip'); if (chipEl) chipEl.classList.remove('show');
    metaSchreiben(); stoppsZeichnen(); listeZeichnen(); ergebnisZeichnen(); status('');
    $('tp-import-info').textContent = '';
  }
  function speichern() {
    metaLesen();
    var stopps = T.stopps.filter(function (s) { return s.adresse.trim(); });
    if (!stopps.length) return status('Bitte zuerst Adressen eintragen.', true);
    if (!T.name) { $('tp-tour-name').focus(); return status('Bitte einen Tournamen eingeben.', true); }
    var c = db(); if (!c) return status('CRM-Anbindung fehlt.', true);
    var ok = aktuell();
    var row = { name: T.name, datum: T.datum || null, partner: T.partner || null, startzeit: T.startzeit, rueckfahrt: T.rueckfahrt, dauer_standard: T.dauer_standard,
      stopps: stopps.map(function (s) { var x = Object.assign({}, s); delete x._geo; if (!ok) { delete x.ankunft; delete x.fertig; } return x; }),
      km: ok ? T.km : null, fahrminuten: ok ? T.fahrminuten : null, ende: ok ? T.ende : null, gmaps_url: ok ? T.gmaps_url : null };
    var btn = $('tp-save-btn'); btn.disabled = true; btn.textContent = 'Wird gespeichert …';
    var q = T.id ? c.from('touren').update(row).eq('id', T.id).select().single() : c.from('touren').insert(row).select().single();
    q.then(function (r) {
      if (r.error) throw r.error;
      touren = touren.filter(function (x) { return x.id !== r.data.id; }).concat([r.data]);
      T.id = r.data.id;
      status('✓ Tour gespeichert – für alle im Team sichtbar.' + (ok ? '' : ' (Ohne Uhrzeiten: Route bitte neu berechnen.)'));
      rueckAbo();
    }).catch(function (e) { status('Speichern fehlgeschlagen: ' + (e.message || e), true); })
      .then(function () { btn.disabled = false; metaSchreiben(); listeZeichnen(); });
  }
  function loeschen() {
    if (!T.id || !confirm('Tour „' + (T.name || 'Tour') + '“ für alle löschen?')) return;
    var id = T.id;
    db().from('touren').delete().eq('id', id).then(function (r) {
      if (r.error) return status('Löschen fehlgeschlagen: ' + r.error.message, true);
      touren = touren.filter(function (x) { return x.id !== id; });
      neu(); status('Tour gelöscht.');
    });
  }

  /* ------------------------------------------------------------ Rückmeldungen (Techniker) */
  function rueckLaden() {
    abmeldenKanal();
    if (!T.id || !db()) return;
    db().from('tour_rueckmeldungen').select('*').eq('tour_id', T.id).order('zeit').then(function (r) {
      rueck = r.data || []; ergebnisZeichnen();
    });
    rueckAbo();
  }
  function rueckAbo() {
    if (!T.id || kanal || !db()) return;
    var id = T.id;
    kanal = db().channel('tour-' + id).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tour_rueckmeldungen', filter: 'tour_id=eq.' + id }, function (p) {
      if (T.id !== id) return;
      rueck.push(p.new); ergebnisZeichnen();
    }).subscribe();
  }
  function abmeldenKanal() { if (kanal && db()) { db().removeChannel(kanal); } kanal = null; }
  function technikerLink() {
    if (!T.id) return status('Bitte die Tour zuerst speichern, dann gibt es den Techniker-Link.', true);
    var url = location.origin + location.pathname.replace(/[^/]*$/, '') + 'tour.html?id=' + T.id;
    var fertig = function () { status('✓ Techniker-Link kopiert: ' + url); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(fertig, function () { status(url); });
    else status(url);
  }

  /* ------------------------------------------------------------ Trello-Übernahme */
  function trelloBoard() {
    var ids = Object.keys(trelloBoardLists || {});
    for (var i = 0; i < ids.length; i++) if (TOUR_TRELLO_BOARD_RE.test(trelloBoardLists[ids[i]].name || '')) return { id: ids[i], board: trelloBoardLists[ids[i]] };
    return null;
  }
  function trelloListen() {
    var sel = $('tp-trello-list'); if (!sel) return;
    var b = trelloBoard();
    if (!b) { sel.innerHTML = '<option value="">' + (Object.keys(trelloBoardLists || {}).length ? 'Board „Norderstedt“ nicht gefunden' : 'Trello wird geladen …') + '</option>'; return; }
    var prev = sel.value;
    var kwl = (b.board.lists || []).filter(function (l) { return TOUR_TRELLO_LIST_RE.test(l.name || ''); });
    var tourLike = kwl.filter(function (l) { return /tour|montag|dienstag|mittwoch|donnerstag|freitag|samstag|\d{1,2}\.\d{1,2}/i.test(l.name); });
    var andere = kwl.filter(function (l) { return tourLike.indexOf(l) === -1; });
    var opt = function (l) { return '<option value="' + esc(l.id) + '">' + esc(l.name) + '</option>'; };
    sel.innerHTML = '<option value="">KW-Liste wählen …</option>' + (tourLike.length ? '<optgroup label="Touren">' + tourLike.map(opt).join('') + '</optgroup>' : '') +
      (andere.length ? '<optgroup label="Weitere KW-Listen">' + andere.map(opt).join('') + '</optgroup>' : '');
    if (prev) sel.value = prev;
  }
  function feld(lines, re) {
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(re); if (!m) continue;
      if (m[1] && m[1].trim()) return m[1].trim();
      for (var j = i + 1; j < lines.length && j <= i + 2; j++) {
        var v = lines[j].trim(); if (!v) continue;
        if (/^[A-Za-zÄÖÜäöüß.\- ]{2,30}:\s*$/.test(v)) return '';
        return v;
      }
      return '';
    }
    return '';
  }
  function kartenAdresse(card) {
    var desc = String(card.desc || '').replace(/\*\*/g, '').replace(/\\/g, '');
    var lines = desc.split(/\r?\n/);
    var street = feld(lines, /^\s*(?:stra(?:ss|ß)e|str\.|anschrift|adresse)\s*(?:\/\s*nr\.?)?\s*:\s*(.*)$/i);
    var plz = (feld(lines, /^\s*(?:plz|postleitzahl)\s*:\s*(.*)$/i).match(/\d{5}/) || [''])[0];
    var ort = feld(lines, /^\s*(?:ort|stadt|wohnort)\s*:\s*(.*)$/i);
    var tm = String(card.name || '').match(/^\s*(\d{5})\s+([A-ZÄÖÜ][A-Za-zÄÖÜäöüß\-]+)/);
    if (!plz && tm) plz = tm[1];
    if (!ort && tm && tm[1] === plz) ort = tm[2];
    var info = { kunde: feld(lines, /^\s*(?:name|kunde|vorname,?\s*name|name,?\s*vorname)\s*:\s*(.*)$/i), telefon: feld(lines, /^\s*(?:telefon|tel\.?|telefonnummer|mobil|handy)\s*:\s*(.*)$/i),
      fahrzeug: feld(lines, /^\s*(?:fahrzeug|fahrzeugmodell|modell)\s*:\s*(.*)$/i) };
    if (street && plz) return Object.assign(info, { adresse: street + ', ' + plz + (ort ? ' ' + ort : ''), exakt: true });
    var frei = desc.match(/([A-ZÄÖÜ][A-Za-zÄÖÜäöüß.\-]+(?:\s[A-ZÄÖÜ][A-Za-zÄÖÜäöüß.\-]+)?\s\d{1,4}\s?[a-zA-Z]?)\s*,?\s*(\d{5})\s+([A-ZÄÖÜ][A-Za-zÄÖÜäöüß\-]+)/);
    if (frei) return Object.assign(info, { adresse: frei[1].trim() + ', ' + frei[2] + ' ' + frei[3], exakt: true });
    if (plz) return Object.assign(info, { adresse: plz + (ort ? ' ' + ort : ''), exakt: false });
    return null;
  }
  function datumAusListe(name) {
    var now = new Date(), m = name.match(/(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?/);
    if (m) {
      var y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : now.getFullYear();
      var d = new Date(y, +m[2] - 1, +m[1]);
      if (!m[3] && d - now < -180 * 86400000) d.setFullYear(y + 1);
      if (!m[3] && d - now > 180 * 86400000) d.setFullYear(y - 1);
      return isoTag(d);
    }
    var k = name.match(/KW\s*(\d{1,2})/i), tage = ['montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag'], di = -1;
    tage.forEach(function (t, i) { if (di === -1 && name.toLowerCase().indexOf(t) !== -1) di = i; });
    if (k && di !== -1) {
      var jan4 = new Date(now.getFullYear(), 0, 4), mo = montag(jan4);
      mo.setDate(mo.getDate() + (+k[1] - 1) * 7 + di);
      return isoTag(mo);
    }
    return '';
  }
  function trelloUebernehmen() {
    var sel = $('tp-trello-list'), info = $('tp-import-info'), listId = sel.value;
    if (!listId) { info.textContent = 'Bitte zuerst eine KW-Liste wählen.'; return; }
    var listName = sel.options[sel.selectedIndex].textContent, cfg = getTrelloConfig();
    if (!cfg || !cfg.token) { info.textContent = 'Bitte zuerst mit Trello verbinden.'; return; }
    info.textContent = 'Karten werden gelesen …';
    fetch('https://api.trello.com/1/lists/' + encodeURIComponent(listId) + '/cards?fields=name,desc,shortUrl&key=' + encodeURIComponent(cfg.apiKey) + '&token=' + encodeURIComponent(cfg.token), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (cards) {
        if (!cards.length) { info.textContent = 'In dieser Liste sind keine Karten.'; return; }
        var c = db();
        var crm = c ? c.from('cases').select('id,felder').in('id', cards.map(function (k) { return k.id; })).then(function (r) { return r.data || []; }, function () { return []; }) : Promise.resolve([]);
        return crm.then(function (rows) {
          var felder = {}; rows.forEach(function (r) { felder[r.id] = r.felder || {}; });
          var stopps = [], ungenau = [], fehlt = [];
          cards.forEach(function (k) {
            var a = kartenAdresse(k), f = felder[k.id] || {};
            if (!a) { fehlt.push(k.name); return; }
            if (!a.exakt) ungenau.push(k.name);
            stopps.push(Object.assign(leer(a.adresse), { card_id: k.id, url: k.shortUrl, auftrag: k.name,
              kunde: f.Name || a.kunde || '', telefon: f.Telefon || a.telefon || '', fahrzeug: f.Fahrzeug || a.fahrzeug || '' }));
          });
          var vorhanden = touren.filter(function (t) { return (t.name || '').trim() === listName.trim(); })[0];
          var start = defaultBases[TOUR_START_PARTNER] && defaultBases[TOUR_START_PARTNER][0];
          neu({ id: vorhanden ? vorhanden.id : '', name: listName, datum: datumAusListe(listName), partner: TOUR_START_PARTNER,
            startzeit: vorhanden ? vorhanden.startzeit : '08:00', rueckfahrt: vorhanden ? vorhanden.rueckfahrt : true,
            stopps: [leer(start ? start.address : '')].concat(stopps) });
          if (vorhanden) rueckLaden();
          var msg = '✓ ' + stopps.length + ' von ' + cards.length + ' Karten übernommen' + (vorhanden ? ' (bestehende Tour wird aktualisiert)' : '') + '. Bitte prüfen und „Tour speichern“.';
          if (ungenau.length) msg += '<br><span class="warn">Nur PLZ/Ort gefunden: ' + ungenau.map(esc).join('; ') + '</span>';
          if (fehlt.length) msg += '<br><span class="warn">Keine Adresse gefunden: ' + fehlt.map(esc).join('; ') + '</span>';
          info.innerHTML = msg;
          if (stopps.length) berechnen();
        });
      })
      .catch(function (e) { info.textContent = 'Trello-Liste konnte nicht gelesen werden (' + e.message + ').'; });
  }

  /* ------------------------------------------------------------ PDF */
  function pdf() {
    if (!R || !R.plan) return status('Bitte zuerst die Route berechnen.', true);
    var w = window.open('', '_blank');
    if (!w) return alert('Pop-up wurde blockiert. Bitte Pop-ups für diese Seite erlauben und erneut versuchen.');
    var rows = T.stopps.map(function (s, i) {
      return '<tr><td class="num">' + (i ? i + 1 : 'S') + '</td><td class="zeit">' + (i ? esc(s.ankunft) + '<br><small>bis ' + esc(s.fertig) + '</small>' : esc(T.startzeit)) + '</td><td><b>' + esc(s.kunde || (i ? '' : 'Start')) + '</b>' +
        (s.telefon ? ' · ' + esc(s.telefon) : '') + '<br>' + esc(s.adresse) + (s.fenster ? '<br><em>' + (s.fenster === 'fix' ? 'Fester Termin ' + esc(s.fix) : FENSTER[s.fenster]) + '</em>' : '') + '</td><td>' + esc(s.auftrag || '') +
        (s.fahrzeug ? '<br><small>' + esc(s.fahrzeug) + '</small>' : '') + '</td><td class="leg">' + (i ? R.legs[i - 1].km.toFixed(1).replace('.', ',') : '–') + '</td><td class="ok"></td></tr>';
    }).join('') + (T.rueckfahrt ? '<tr><td class="num">S</td><td class="zeit">' + esc(T.ende) + '</td><td colspan="2">Zurück am Start</td><td class="leg">' + R.legs[R.legs.length - 1].km.toFixed(1).replace('.', ',') + '</td><td></td></tr>' : '');
    var css = '@page{margin:12mm}body{font-family:Arial,Helvetica,sans-serif;color:#1A2B3F;margin:0}h1{font-size:30px;margin:0;color:#112C47}' +
      '.top{display:flex;justify-content:space-between;align-items:center;border-bottom:6px solid #112C47;padding-bottom:10px;margin-bottom:14px}.top img{height:28px}' +
      '.meta{display:flex;gap:12px;margin:12px 0 16px}.meta div{flex:1;background:#F2F6F9;border-radius:6px;padding:8px 10px;font-size:12.5px}.meta span{display:block;font-size:9.5px;font-weight:700;color:#667085;letter-spacing:.05em}' +
      'table{width:100%;border-collapse:collapse}thead td{background:#112C47;color:#fff;font-size:10.5px;font-weight:700;padding:8px 10px}tbody tr:nth-child(odd){background:#F2F6F9}td{padding:8px 10px;font-size:12px;vertical-align:top}' +
      'td.num{font-weight:800;width:20px}td.zeit{white-space:nowrap;font-weight:700}td.leg{text-align:right;white-space:nowrap}td.ok{width:40px;border-left:1px solid #c9d2dc}small{color:#667085}' +
      '.sum{margin-top:12px;font-size:12.5px}.foot{margin-top:20px;font-size:10px;color:#667085;border-top:1px solid #E2E5EA;padding-top:8px}tr{break-inside:avoid}';
    var logo = window.TP_PDF_LOGO ? '<img src="data:image/png;base64,' + window.TP_PDF_LOGO + '" alt="Alpha-Mobil">' : '<b>Alpha-Mobil</b>';
    w.document.open();
    w.document.write('<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8"><title>Tourenplan – ' + esc(T.name || 'Alpha-Mobil') + '</title><style>' + css + '</style></head><body>' +
      '<div class="top">' + logo + '<b style="font-size:11px;letter-spacing:.06em">SERVICE &amp; LOGISTIK</b></div><h1>Tourenplan</h1>' +
      '<div class="meta"><div><span>TOUR</span>' + esc(T.name || '–') + '</div><div><span>DATUM</span>' + esc(T.datum ? fmtDatum(T.datum) : new Date().toLocaleDateString('de-DE')) + '</div><div><span>SERVICE-PARTNER / FAHRER</span>' + esc(T.partner || '–') + '</div><div><span>START / ENDE</span>' + esc(T.startzeit) + ' – ' + esc(T.ende) + '</div></div>' +
      '<table><thead><tr><td>#</td><td>ZEIT</td><td>KUNDE / ADRESSE</td><td>AUFTRAG</td><td class="leg">KM</td><td>✓</td></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="sum">Strecke ca. <b>' + Math.round(R.km) + ' km</b> · Fahrzeit <b>' + dauerTxt(R.plan.fahrt) + '</b>' + (T.gmaps_url ? '<br>Google Maps: <a href="' + esc(T.gmaps_url) + '">' + esc(T.gmaps_url) + '</a>' : '') + '</div>' +
      '<div class="foot">Alpha-Mobil Vertriebsg. mbH · Tangstedter Landstraße 561 · 22851 Norderstedt · Tel. 040 33463740 · shop@alpha-mobil.com</div></body></html>');
    w.document.close();
    setTimeout(function () { w.focus(); w.print(); }, 300);
  }

  /* ------------------------------------------------------------ Wochenübersicht */
  function wocheZeichnen() {
    var box = $('tp-week'); if (!box) return;
    var tage = [0, 1, 2, 3, 4, 5].map(function (i) { var d = new Date(woche); d.setDate(d.getDate() + i); return d; });
    var von = isoTag(tage[0]), bis = isoTag(tage[5]);
    var inWoche = touren.filter(function (t) { return t.datum && t.datum >= von && t.datum <= bis; });
    var partner = Object.keys(defaultBases);
    inWoche.forEach(function (t) { var p = t.partner || '(ohne Partner)'; if (partner.indexOf(p) === -1) partner.push(p); });
    var h = heute();
    var kopf = '<div class="tpw-head"><div><h2>Wochenübersicht · KW ' + kw(tage[0]) + '</h2><small>' + tage[0].toLocaleDateString('de-DE') + ' – ' + tage[5].toLocaleDateString('de-DE') + ' · ' + inWoche.length + ' Touren</small></div>' +
      '<div class="tpw-nav"><button type="button" data-zurueck="1">‹ Planer</button><button type="button" data-w="-1">‹ Vorwoche</button><button type="button" data-w="0">Diese Woche</button><button type="button" data-w="1">Nächste ›</button></div></div>';
    var grid = '<div class="tpw-grid" style="grid-template-columns:120px repeat(6,minmax(130px,1fr))"><div></div>' + tage.map(function (d) {
      return '<div class="tpw-day' + (isoTag(d) === h ? ' heute' : '') + '">' + d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) + '</div>';
    }).join('') + partner.map(function (p) {
      var farbe = partnerColors[p] || '#5C6577';
      return '<div class="tpw-p"><i style="background:' + esc(farbe) + '"></i>' + esc(p) + '</div>' + tage.map(function (d) {
        var iso = isoTag(d);
        var hier = inWoche.filter(function (t) { return t.datum === iso && (t.partner || '(ohne Partner)') === p; });
        return '<div class="tpw-cell">' + hier.map(function (t) {
          return '<button type="button" class="tpw-tour" style="background:' + esc(farbe) + '" data-tour="' + esc(t.id) + '"><b>' + esc(t.name || 'Tour') + '</b>' +
            ((t.stopps || []).length - 1) + ' Stopps' + (t.ende ? ' · bis ' + esc(t.ende) : '') + '</button>';
        }).join('') + '<button type="button" class="tpw-add" data-neu="' + iso + '|' + esc(p) + '" title="Neue Tour für ' + esc(p) + ' am ' + d.toLocaleDateString('de-DE') + '">' + (hier.length ? '+' : 'frei · +') + '</button></div>';
      }).join('');
    }).join('') + '</div>';
    var ohne = touren.filter(function (t) { return !t.datum && !archiviert(t); }).length;
    box.innerHTML = kopf + '<div class="tpw-scroll">' + grid + '</div>' + (ohne ? '<p class="tpw-note">' + ohne + ' Touren ohne Datum sind hier nicht zu sehen (im Planer unter „Alle“).</p>' : '') +
      (!geladen ? '<p class="tpw-note">Bitte im CRM anmelden, dann erscheinen die Touren.</p>' : '');
  }
  function modusSetzen(m) {
    modus = m;
    document.querySelectorAll('.tp-modes button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-mode') === m); });
    document.body.classList.toggle('tp-woche', m === 'woche');
    var box = $('tp-week'), wrap = $('map-wrap');
    if (box && wrap && box.parentNode !== wrap) wrap.appendChild(box);
    if (box) box.hidden = m !== 'woche';
    if (m === 'woche') wocheZeichnen();
    else if (typeof map !== 'undefined' && map) setTimeout(function () { map.invalidateSize(); }, 50);
  }

  /* ------------------------------------------------------------ Ereignisse */
  function binden() {
    var list = $('tp-addr-list');
    list.addEventListener('input', function (e) {
      var b = e.target.closest('[data-i]'), f = e.target.getAttribute('data-f'); if (!b || !f) return;
      var s = T.stopps[+b.getAttribute('data-i')];
      if (f === 'adresse') { s.adresse = e.target.value; chipsAbgleichen(); }
      if (f === 'fix') s.fix = e.target.value;
    });
    list.addEventListener('change', function (e) {
      var b = e.target.closest('[data-i]'), f = e.target.getAttribute('data-f'); if (!b || !f) return;
      var s = T.stopps[+b.getAttribute('data-i')];
      if (f === 'dauer') s.dauer = e.target.value ? +e.target.value : null;
      if (f === 'fenster') { s.fenster = e.target.value; if (s.fenster === 'fix' && !s.fix) s.fix = '09:00'; stoppsZeichnen(); }
      if (R && R.plan && f !== 'adresse') berechnen();
    });
    list.addEventListener('click', function (e) {
      var x = e.target.closest('[data-x]');
      if (x) { if (T.stopps.length > 2) { T.stopps.splice(+x.getAttribute('data-x'), 1); stoppsZeichnen(); } return; }
    });
    document.addEventListener('click', function (e) {
      var k = e.target.closest && e.target.closest('#tour-planner-modal [data-konto]');
      if (!k) return;
      e.preventDefault();
      if (window.switchToCrmView && window.AMCRM) { window.switchToCrmView('customers'); window.AMCRM.openByCard(k.getAttribute('data-konto')); }
    });
    $('tp-partner-quick').addEventListener('click', function (e) {
      var c = e.target.closest('.tp-partner-chip'); if (c) stoppHinzu({ adresse: c.getAttribute('data-address') });
    });
    $('tp-add-addr-btn').addEventListener('click', function () { T.stopps.push(leer('')); stoppsZeichnen(); });
    $('tp-reset-btn').addEventListener('click', function () { neu({ id: T.id, name: $('tp-tour-name').value, datum: $('tp-tour-date').value, partner: $('tp-tour-driver').value }); });
    $('tp-calc-btn').addEventListener('click', function () { berechnen(); });
    $('tp-save-btn').addEventListener('click', speichern);
    $('tp-delete-btn').addEventListener('click', loeschen);
    $('tp-new-tour').addEventListener('click', function () { neu(); });
    $('tp-trello-import').addEventListener('click', trelloUebernehmen);
    $('tp-pdf-btn').addEventListener('click', pdf);
    $('tp-tech-btn').addEventListener('click', technikerLink);
    $('tp-copy-btn').addEventListener('click', function () {
      var b = $('tp-copy-btn'), t = routeText();
      var ok = function () { b.textContent = '✓ Kopiert'; setTimeout(function () { b.textContent = '📋 Liste kopieren'; }, 1600); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(ok, function () {}); 
    });
    ['tp-start-time', 'tp-dauer', 'tp-return'].forEach(function (id) {
      $(id).addEventListener('change', function () { metaLesen(); stoppsZeichnen(); if (R && R.plan) berechnen(); });
    });
    $('tp-tour-name').addEventListener('input', function () { T.name = this.value; });
    $('tp-saved-list').addEventListener('click', function (e) { var b = e.target.closest('[data-tour]'); if (b) oeffnen(b.getAttribute('data-tour')); });
    document.querySelectorAll('#tp-saved-filter button').forEach(function (b) {
      b.addEventListener('click', function () {
        filter = b.getAttribute('data-f');
        document.querySelectorAll('#tp-saved-filter button').forEach(function (x) { x.classList.toggle('active', x === b); });
        listeZeichnen();
      });
    });
    $('tp-login-hint').addEventListener('click', function (e) { if (e.target.id === 'tp-login-go' && window.switchToCrmView) window.switchToCrmView('customers'); });
    $('tp-near').addEventListener('click', function (e) { var b = e.target.closest('[data-auf]'); if (b) vorschlagAufnehmen(+b.getAttribute('data-auf')); });
    document.querySelectorAll('.tp-modes button').forEach(function (b) { b.addEventListener('click', function () { modusSetzen(b.getAttribute('data-mode')); }); });
    $('tp-week').addEventListener('click', function (e) {
      var w = e.target.closest('[data-w]'), t = e.target.closest('[data-tour]'), n = e.target.closest('[data-neu]');
      if (e.target.closest('[data-zurueck]')) return modusSetzen('plan');
      if (w) { var d = +w.getAttribute('data-w'); woche = d ? new Date(woche.getFullYear(), woche.getMonth(), woche.getDate() + 7 * d) : montag(new Date()); wocheZeichnen(); }
      if (t) { modusSetzen('plan'); oeffnen(t.getAttribute('data-tour')); }
      if (n) {
        var p = n.getAttribute('data-neu').split('|'), part = p[1] === '(ohne Partner)' ? '' : p[1], base = defaultBases[part] && defaultBases[part][0];
        modusSetzen('plan');
        neu({ datum: p[0], partner: part, name: (part ? part + ' ' : 'Tour ') + ausIso(p[0]).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }), stopps: [leer(base ? base.address : ''), leer('')] });
      }
    });
    ['tour-planner-btn', 'tour-planner-btn-header'].forEach(function (id) { var b = $(id); if (b) b.addEventListener('click', function () { switchToTourView(); }); });
    $('tp-close-btn').addEventListener('click', function () { if (typeof switchToPlzView === 'function') switchToPlzView(); });
    setInterval(function () { if (window.currentView === 'tour') laden(); }, 2 * 60 * 1000);
    if (window.AMCRM && window.AMCRM.client && db()) db().auth.onAuthStateChange(function (ev) { if ((ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') && window.currentView === 'tour') laden(); });
  }

  window.AMTOUR = {
    open: function () {
      chipsAufbauen(); metaSchreiben(); stoppsZeichnen(); trelloListen(); listeZeichnen(); laden();
      if (R && R.plan) { ergebnisZeichnen(); }
      modusSetzen(modus);
    },
    close: function () {
      if (layer && typeof map !== 'undefined' && map) map.removeLayer(layer);
      var c = $('tp-map-chip'); if (c) c.classList.remove('show');
      document.body.classList.remove('tp-woche');
      var w = $('tp-week'); if (w) w.hidden = true;
    },
    reload: laden,
    trelloUpdated: trelloListen
  };
  binden();
})();
