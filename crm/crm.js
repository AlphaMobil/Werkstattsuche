/* Alpha-Mobil CRM – Kundenkonten aus Trello-Karten und Kanban für interne Arbeiten.
 * Daten liegen in Supabase (siehe supabase/migrations/001_crm.sql) und werden stündlich
 * von tools/crm/sync.py (GitHub Action) aus Trello übernommen.
 * Im Browser gibt es nur den öffentlichen anon-Schlüssel; gelesen werden darf erst nach dem
 * Login mit einer Team-Adresse (Row Level Security in der Datenbank). */
(function () {
  'use strict';
  var CFG = window.AM_SUPABASE || {};
  var sb = null;
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fmtD = function (iso) { if (!iso) return ''; var d = new Date(iso); return isNaN(d) ? esc(iso) : d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }); };
  var $ = function (id) { return document.getElementById(id); };
  var KCOLS = ['Offen', 'Diese Woche', 'In Arbeit', 'Warten', 'Erledigt'];
  var BEREICHE = ['Büro', 'Lager', 'Werkstatt', 'Fuhrpark', 'Partner', 'IT', 'Vertrieb'];
  var state = { filter: 'alle', q: '', sel: null, partners: {}, tasks: [], chan: null, lastSync: '' };

  function client() {
    if (sb) return sb;
    if (!CFG.url || !CFG.anonKey || !window.supabase) return null;
    sb = window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, detectSessionInUrl: true } });
    sb.auth.onAuthStateChange(function (ev) {
      if (ev === 'PASSWORD_RECOVERY') return setTimeout(newPassword, 300);
      if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') rerender();
    });
    return sb;
  }
  var current = null;
  // Nach dem Link „Passwort vergessen“: neues Passwort festlegen
  function newPassword() {
    var d = dialog('Neues Passwort festlegen', '<form class="crm-form" id="crm-npw"><label class="wide">Neues Passwort (mindestens 8 Zeichen)<input class="crm-input" type="password" minlength="8" required autocomplete="new-password" name="pw"></label>' +
      '<div class="crm-acts wide"><button class="dash-btn" type="submit">Speichern</button></div></form>');
    $('crm-npw').addEventListener('submit', function (e) {
      e.preventDefault();
      sb.auth.updateUser({ password: e.target.pw.value }).then(function (r) {
        if (r.error) return alertIn(d, r.error.message);
        d.close(); if (window.switchToCrmView) window.switchToCrmView('customers'); else rerender();
      });
    });
  }
  function rerender() { if (current === 'customers') renderCustomers(); else if (current === 'kanban') renderKanban(); }

  function shell(id, title, eyebrow, body) {
    $(id).innerHTML = '<div class="dash-inner"><div class="dash-head"><div><div class="dash-eyebrow">' + eyebrow + '</div><h2 class="dash-title">' + title +
      '</h2></div><div class="dash-head-right" id="' + id + '-right"></div></div>' + body + '</div>';
  }

  /* Login (Magic Link per E-Mail) */
  function needLogin(id, title, eyebrow) {
    var c = client();
    if (!c) {
      shell(id, title, eyebrow, '<div class="dash-panel crm-login"><div class="dash-panel-title">Noch nicht eingerichtet</div><p class="dash-hint">In <code>crm/config.js</code> fehlen die Supabase-Adresse und der öffentliche Schlüssel.</p></div>');
      return Promise.resolve(false);
    }
    return c.auth.getSession().then(function (r) {
      if (r.data && r.data.session) return true;
      var mode = 'login';
      shell(id, title, eyebrow, '<form class="dash-panel crm-login" id="' + id + '-login"><div class="dash-panel-title" id="' + id + '-head">Anmelden</div>' +
        '<p class="dash-hint" id="' + id + '-hint">Kundendaten sind geschützt. Melde dich mit deiner Alpha-Mobil-Adresse und deinem CRM-Passwort an.</p>' +
        '<input type="email" required autocomplete="email" placeholder="name@alpha-mobil.com" id="' + id + '-mail">' +
        '<input type="password" required minlength="8" autocomplete="current-password" placeholder="Passwort" id="' + id + '-pw" style="margin-top:8px">' +
        '<button class="dash-btn" type="submit" id="' + id + '-go">Anmelden</button>' +
        '<p class="dash-hint" id="' + id + '-msg" style="margin-top:10px"></p>' +
        '<p class="dash-hint" style="margin:6px 0 0"><button type="button" class="dash-link-btn" id="' + id + '-reg">Noch kein Passwort? Zugang anlegen</button> · ' +
        '<button type="button" class="dash-link-btn" id="' + id + '-forgot">Passwort vergessen</button></p></form>');
      var msg = $(id + '-msg'), pw = $(id + '-pw');
      var deutsch = function (m) {
        var t = String(m || ''), s = t.match(/after (\d+) seconds?/);
        if (s) return 'Bitte ' + s[1] + ' Sekunden warten und dann erneut versuchen.';
        if (/invalid login/i.test(t)) return 'E-Mail oder Passwort stimmt nicht.';
        if (/not confirmed/i.test(t)) return 'Bitte zuerst den Bestätigungslink in der E-Mail öffnen (egal in welchem Browser), dann hier anmelden.';
        if (/already registered/i.test(t)) return 'Für diese Adresse gibt es schon einen Zugang. Bitte anmelden oder „Passwort vergessen“ nutzen.';
        if (/rate limit/i.test(t)) return 'Zu viele Versuche. Bitte ein paar Minuten warten.';
        if (/password/i.test(t) && /(short|least|weak)/i.test(t)) return 'Das Passwort ist zu kurz oder zu einfach (mindestens 8 Zeichen).';
        return 'Fehler: ' + t;
      };
      var setMode = function (m) {
        mode = m;
        $(id + '-head').textContent = m === 'register' ? 'Zugang anlegen' : m === 'forgot' ? 'Passwort zurücksetzen' : 'Anmelden';
        $(id + '-go').textContent = m === 'register' ? 'Zugang anlegen' : m === 'forgot' ? 'Link zum Zurücksetzen schicken' : 'Anmelden';
        pw.style.display = m === 'forgot' ? 'none' : ''; pw.required = m !== 'forgot';
        pw.autocomplete = m === 'register' ? 'new-password' : 'current-password';
        $(id + '-hint').textContent = m === 'register' ? 'Wähle ein Passwort (mindestens 8 Zeichen). Danach bekommst du eine E-Mail mit einem Bestätigungslink. Den einmal öffnen, egal wo, dann hier anmelden.'
          : m === 'forgot' ? 'Du bekommst einen Link per E-Mail. Öffne ihn im Browser, dort legst du ein neues Passwort fest. Danach kannst du dich auch in der App damit anmelden.'
          : 'Kundendaten sind geschützt. Melde dich mit deiner Alpha-Mobil-Adresse und deinem CRM-Passwort an.';
        msg.textContent = '';
      };
      $(id + '-reg').onclick = function () { setMode(mode === 'register' ? 'login' : 'register'); };
      $(id + '-forgot').onclick = function () { setMode(mode === 'forgot' ? 'login' : 'forgot'); };
      $(id + '-login').addEventListener('submit', function (e) {
        e.preventDefault();
        var mail = $(id + '-mail').value.trim(), p = pw.value;
        msg.textContent = 'Einen Moment …';
        var redirect = location.origin + location.pathname;
        var q = mode === 'register' ? c.auth.signUp({ email: mail, password: p, options: { emailRedirectTo: redirect } })
          : mode === 'forgot' ? c.auth.resetPasswordForEmail(mail, { redirectTo: redirect })
          : c.auth.signInWithPassword({ email: mail, password: p });
        q.then(function (res) {
          if (res.error) { msg.textContent = deutsch(res.error.message); return; }
          if (mode === 'register') { setMode('login'); msg.textContent = 'Fast geschafft: Öffne den Bestätigungslink in der E-Mail und melde dich danach hier mit deinem Passwort an.'; return; }
          if (mode === 'forgot') { msg.textContent = 'E-Mail ist unterwegs.'; return; }
          rerender();
        });
      });
      return false;
    });
  }

  function userLine(id) {
    client().auth.getUser().then(function (r) {
      var el = $(id + '-right'); if (!el || !r.data.user) return;
      el.innerHTML = '<span class="dash-updated">' + esc(r.data.user.email) + (state.lastSync ? ' · Trello-Abgleich ' + esc(new Date(state.lastSync).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })) : '') +
        '</span><button class="dash-link-btn" type="button" id="' + id + '-pwset">Passwort festlegen</button><button class="dash-link-btn" type="button" id="' + id + '-logout">Abmelden</button>';
      $(id + '-logout').onclick = function () { sb.auth.signOut(); };
      $(id + '-pwset').onclick = newPassword;
    });
  }

  /* ------------------------------------------------------------------ Kunden */
  function loadMeta() {
    return Promise.all([
      sb.from('partners').select('id,name'),
      sb.from('sync_state').select('value').eq('key', 'letzter_abgleich').maybeSingle(),
      sb.from('cases').select('id', { count: 'exact', head: true }).is('customer_id', null).eq('archiviert', false).eq('status', 'offen')
    ]).then(function (r) {
      (r[0].data || []).forEach(function (p) { state.partners[p.id] = p.name; });
      state.lastSync = r[1].data ? r[1].data.value : '';
      state.inboxCount = r[2].count || 0;
    });
  }
  var pName = function (id) { return state.partners[id] || ''; };
  var stBadge = function (c) {
    var cls = c.status === 'erledigt' ? 'ok' : c.status === 'geschlossen' ? '' : (/eingang|neu/i.test(c.liste || '') ? 'amber' : 'blue');
    return '<span class="crm-badge ' + cls + '">' + esc(c.liste || c.status) + (c.archiviert ? ' · archiviert' : '') + '</span>';
  };

  function renderCustomers() {
    current = 'customers';
    needLogin('crm-customers', 'Kundenkonten', 'CRM').then(function (ok) {
      if (!ok) return;
      shell('crm-customers', 'Kundenkonten', 'CRM',
        '<div id="crm-stats"></div><div class="crm-toolbar"><input type="search" class="crm-input" id="crm-q" placeholder="Name, PLZ, Ort, Telefon, E-Mail oder FIN" value="' + esc(state.q) + '">' +
        '<div class="crm-tabs" id="crm-tabs"></div></div>' +
        '<div class="crm-layout"><div class="dash-panel"><div class="crm-list" id="crm-list"><div class="dash-empty">Wird geladen …</div></div></div>' +
        '<div id="crm-detail"><div class="dash-panel"><div class="dash-empty">Kunde links auswählen.</div></div></div></div>');
      var t; $('crm-q').addEventListener('input', function (e) { clearTimeout(t); t = setTimeout(function () { state.q = e.target.value.trim(); loadList(); }, 250); });
      loadMeta().then(function () { userLine('crm-customers'); tabs(); loadList(); if (state.sel) showCustomer(state.sel); });
      loadStats().then(function (S) { var el = $('crm-stats'); if (el) { el.innerHTML = crmStatsHTML(S); el.querySelector('details').addEventListener('toggle', drawFigs); } }).catch(function () {});
    });
  }
  function tabs() {
    var T = [['alle', 'Alle Kunden'], ['offen', 'Mit offenen Fällen'], ['inbox', 'Karten ohne Kundenkonto', state.inboxCount]];
    $('crm-tabs').innerHTML = T.map(function (x) { return '<button type="button" class="crm-tab' + (state.filter === x[0] ? ' on' : '') + '" data-f="' + x[0] + '">' + x[1] + (x[2] != null ? '<span class="n">' + x[2] + '</span>' : '') + '</button>'; }).join('');
    $('crm-tabs').onclick = function (e) { var b = e.target.closest('[data-f]'); if (!b) return; state.filter = b.dataset.f; tabs(); loadList(); };
  }
  function ilikeOr(cols, q) { var s = '*' + q.replace(/[,()*]/g, ' ') + '*'; return cols.map(function (c) { return c + '.ilike.' + s; }).join(','); }

  function loadList() {
    var list = $('crm-list'); if (!list) return;
    var q = state.q;
    if (state.filter === 'inbox') {
      var qq = sb.from('cases').select('id,titel,liste,status,angelegt,partner_id,felder,archiviert').is('customer_id', null).eq('archiviert', false).eq('status', 'offen').order('angelegt', { ascending: false }).limit(200);
      if (q) qq = qq.or(ilikeOr(['titel', 'beschreibung'], q));
      return qq.then(function (r) {
        if (r.error) { list.innerHTML = '<div class="dash-error">' + esc(r.error.message) + '</div>'; return; }
        list.innerHTML = (r.data || []).map(function (c) {
          return '<button type="button" class="crm-item" data-case="' + esc(c.id) + '"><b>' + esc(c.titel) + '</b><span>' + esc(pName(c.partner_id)) + ' · ' + fmtD(c.angelegt) + '</span></button>';
        }).join('') || '<div class="dash-empty">Alle offenen Karten haben ein Kundenkonto.</div>';
      });
    }
    var base = sb.from('customer_overview').select('id,kunden_nr,name,firma,plz,ort,faelle,offen,letzte_aktivitaet').order('letzte_aktivitaet', { ascending: false, nullsFirst: false }).limit(150);
    if (state.filter === 'offen') base = base.gt('offen', 0);
    var finIds = Promise.resolve(null);
    if (q) {
      base = base.or(ilikeOr(['name', 'firma', 'plz', 'ort', 'telefon', 'email'], q));
      if (q.length >= 4) finIds = sb.from('vehicles').select('customer_id').ilike('fin', '*' + q.replace(/[,()*]/g, '') + '*').limit(50).then(function (r) { return (r.data || []).map(function (v) { return v.customer_id; }); });
    }
    Promise.all([base, finIds]).then(function (r) {
      if (r[0].error) { list.innerHTML = '<div class="dash-error">' + esc(r[0].error.message) + '</div>'; return; }
      var rows = r[0].data || [], extra = (r[1] || []).filter(function (id) { return !rows.some(function (x) { return x.id === id; }); });
      var more = extra.length ? sb.from('customer_overview').select('id,kunden_nr,name,firma,plz,ort,faelle,offen,letzte_aktivitaet').in('id', extra) : Promise.resolve({ data: [] });
      return more.then(function (m) {
        rows = (m.data || []).concat(rows);
        list.innerHTML = rows.map(function (k) {
          return '<button type="button" class="crm-item' + (k.id === state.sel ? ' on' : '') + '" data-cust="' + k.id + '"><b>' + esc(k.name || k.firma || 'Ohne Namen') + '</b><span>' +
            esc([k.plz, k.ort].filter(Boolean).join(' ')) + ' · ' + k.faelle + (k.faelle === 1 ? ' Fall' : ' Fälle') + (k.offen ? ' · <b style="display:inline;color:var(--accent)">' + k.offen + ' offen</b>' : '') + '</span></button>';
        }).join('') || '<div class="dash-empty">Keine Treffer.</div>';
      });
    });
  }

  var STEPS = ['Neu', 'Terminiert', 'In Bearbeitung', 'Warten', 'Erledigt'];
  function stepOf(c) {
    if (c.status !== 'offen') return 4;
    var l = String(c.liste || '').toLowerCase();
    if (/warte|ersatzteil|rückmeld|ruckmeld|schwebend/.test(l)) return 3;
    if (/termin|tour|runde|\bkw\s?\d|\d{1,2}\.\d{1,2}/.test(l)) return 1;
    if (/neu|eingang|anfrage/.test(l)) return 0;
    return 2;
  }
  var tage = function (a, b) { return Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a)) / 864e5)); };
  var nummer = function (v) { var m = String(v || '').replace(/\./g, '').match(/\d+/); return m ? +m[0] : null; };

  function showCustomer(id) {
    state.sel = id;
    document.querySelectorAll('#crm-list .crm-item').forEach(function (b) { b.classList.toggle('on', b.dataset.cust === id); });
    var box = $('crm-detail'); if (!box) return;
    box.innerHTML = '<div class="dash-panel"><div class="dash-empty">Wird geladen …</div></div>';
    Promise.all([
      sb.from('customers').select('*').eq('id', id).single(),
      sb.from('vehicles').select('*').eq('customer_id', id).order('aktualisiert', { ascending: false }),
      sb.from('cases').select('id,titel,liste,status,archiviert,angelegt,letzte_aktivitaet,faellig,url,partner_id,zuordnung,felder,case_work(id,art,text,erledigt,datum),case_parts(id,teil,menge,status,lf,re,umlagerung,satz,datum)').eq('customer_id', id).order('angelegt', { ascending: false })
    ]).then(function (r) {
      if (r[0].error) { box.innerHTML = '<div class="dash-panel"><div class="dash-error">' + esc(r[0].error.message) + '</div></div>'; return; }
      var k = r[0].data, vs = fahrzeuge(r[1].data || []), cs = r[2].data || [];
      state.cust = k;
      var name = k.name || k.firma || 'Ohne Namen';
      var offene = cs.filter(function (c) { return c.status === 'offen' && !c.archiviert; });
      var akt = offene[0] || cs[0] || null;
      var seit = cs.length ? cs[cs.length - 1].angelegt : k.erstellt;
      var koms = [], checks = 0, teile = [];
      cs.forEach(function (c) { (c.case_parts || []).forEach(function (t) { teile.push({ t: t, c: c }); }); });
      teile.sort(function (a, b) { return (b.t.datum || '').localeCompare(a.t.datum || ''); });
      cs.forEach(function (c) { (c.case_work || []).forEach(function (w) { if (w.art === 'kommentar') koms.push(w); else if (w.erledigt) checks++; }); });
      var erl = cs.filter(function (c) { return c.status === 'erledigt' && c.letzte_aktivitaet; });
      var dauer = erl.length ? Math.round(erl.reduce(function (a, c) { return a + tage(c.angelegt, c.letzte_aktivitaet); }, 0) / erl.length) : null;
      var letzte = cs.reduce(function (a, c) { return c.letzte_aktivitaet && c.letzte_aktivitaet > a ? c.letzte_aktivitaet : a; }, '');
      var partner = k.partner_id ? pName(k.partner_id) : (akt ? pName(akt.partner_id) : '');
      var v0 = vs[0];
      var tags = ['Kunde ' + k.kunden_nr, cs.length > 1 ? 'Stammkunde' : 'Neukunde'];
      if (partner) tags.push(kurz(partner));
      if (offene.length) tags.push(offene.length + ' offen');
      if (k.manuell) tags.push('von Hand gepflegt');
      var adr = [k.strasse, [k.plz, k.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      var tel = String(k.telefon || '').replace(/[^\d+]/g, '');
      var step = akt ? stepOf(akt) : -1;

      // Fälle pro Quartal (letzte 12 Quartale)
      var now = new Date(), qs = [];
      for (var i = 11; i >= 0; i--) { var d = new Date(now.getFullYear(), now.getMonth() - i * 3, 1), qn = Math.floor(d.getMonth() / 3); qs.push(['Q' + (qn + 1) + ' ' + String(d.getFullYear()).slice(2), 0, d.getFullYear() * 4 + qn]); }
      cs.forEach(function (c) { var d = new Date(c.angelegt), key = d.getFullYear() * 4 + Math.floor(d.getMonth() / 3); qs.forEach(function (q) { if (q[2] === key) q[1]++; }); });
      // Kilometerstand je Fall (aus den Kartenfeldern)
      var km = cs.slice().reverse().map(function (c) { return [new Date(c.angelegt), nummer((c.felder || {}).km)]; }).filter(function (x) { return x[1] != null && x[1] < 500000; });

      box.innerHTML =
        '<div class="ak-top"><div><h2 class="ak-name">' + esc(name) + '</h2>' +
        '<div class="ak-meta">' + tags.map(esc).join(' · ') + '</div></div>' +
        '<div class="ak-acts"><button type="button" class="crm-btn2" id="crm-edit">Bearbeiten</button>' +
        (akt && akt.url ? '<a class="ak-btn" href="' + esc(akt.url) + '" target="_blank" rel="noopener">In Trello öffnen ↗</a>' : '') + '</div></div>' +
        (akt ? '<ol class="ak-steps" title="Status von: ' + esc(akt.titel) + '">' + STEPS.map(function (s, i) {
          return '<li class="' + (i < step ? 'done' : i === step ? 'now' : '') + '">' + s + (i === step && akt.liste && step < 4 ? '<small>' + esc(akt.liste) + '</small>' : '') + '</li>'; }).join('') + '</ol>' : '') +
        '<div class="ak-cols"><aside>' +
          '<div class="ak-card"><h3>Kontakt</h3>' +
          '<div class="ak-ic">' + (tel ? '<a href="tel:' + esc(tel) + '">Anrufen</a>' : '<span>Anrufen</span>') + (k.email ? '<a href="mailto:' + esc(k.email) + '">E-Mail</a>' : '<span>E-Mail</span>') +
          (adr ? '<a href="https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(adr) + '" target="_blank" rel="noopener">Route</a>' : '<span>Route</span>') + '</div>' +
          '<dl>' + dl('Kunde seit', fmtD(seit)) + dl('Adresse', adr) + dl('Telefon', k.telefon) + dl('E-Mail', k.email) + (k.firma && k.name ? dl('Firma', k.firma) : '') + dl('Servicepartner', partner) + '</dl></div>' +
          '<div class="ak-card"><h3>' + (vs.length > 1 ? 'Fahrzeuge (' + vs.length + ')' : 'Fahrzeug') + '</h3>' + (vs.length ? vs.map(function (v, i) {
            return (i === 2 ? '<details class="ak-more"><summary>' + (vs.length - 2) + ' weitere</summary>' : '') + '<div class="ak-veh"><b>' + esc(v.modell || 'Fahrzeug') + '</b>' + (v.fin ? '<span class="fin">FIN ' + esc(v.fin) + '</span>' : '') + '</div><dl>' +
              dl('Kilometerstand', v.km ? v.km + (/km/i.test(v.km) ? '' : ' km') : '') + dl('Inspektion', v.inspektion) + dl('Kaufdatum', v.kaufdatum) + '</dl>'; }).join('') + (vs.length > 2 ? '</details>' : '') : '<p class="am-sub">Keins erfasst.</p>') + '</div>' +
        '</aside><section class="ak-card ak-main">' +
          '<div class="ak-tabs" role="tablist"><button type="button" data-t="ueb" class="on">Übersicht</button><button type="button" data-t="faelle">Fälle (' + cs.length + ')</button><button type="button" data-t="teile">Ersatzteile (' + teile.length + ')</button><button type="button" data-t="notiz">Notizen</button></div>' +
          '<div data-p="ueb">' +
            '<div class="am-strip">' + stat('Fälle', cs.length) +
            stat('Tage im aktuellen Status', (offene[0] && offene[0].letzte_aktivitaet ? tage(offene[0].letzte_aktivitaet) : '–')) +
            stat('Kommentare', koms.length) +
            stat('Ø Durchlaufzeit', (dauer != null ? dauer + ' T' : '–')) + '</div>' +
            (akt ? '<div class="ak-facts">' + fct(offene.length ? 'Offener Fall' : 'Letzter Fall', esc(akt.titel)) + fct('Trello-Liste', esc(akt.liste || '')) +
              fct('Trello-Board', esc(pName(akt.partner_id))) + fct('Angelegt', fmtD(akt.angelegt)) + '</div>' : '') +
            '<div class="ak-sec"><div><h3>Verlauf</h3><div class="ak-mini">' +
              fct('Fälle offen', String(offene.length)) + fct('Letzte Aktivität', fmtD(letzte) || '–') + fct('Kommentare', String(koms.length)) + fct('Erledigte Punkte', String(checks)) + '</div></div>' +
              '<div><div class="am-sub">Fälle pro Quartal</div>' + fig('ak-f-q', function (s) { quarters(s, qs); }, 130) + '</div></div>' +
            (km.length >= 2 ? '<div class="ak-sec"><div><h3>Wartung</h3><div class="ak-mini">' +
              fct('Kilometerstand', nf(km[km.length - 1][1]) + ' km') + fct('km pro Jahr', '≈ ' + nf(Math.round((km[km.length - 1][1] - km[0][1]) / Math.max(0.25, (km[km.length - 1][0] - km[0][0]) / 315576e5)))) + '</div></div>' +
              '<div><div class="am-sub">Kilometerstand bei jedem Fall</div>' + fig('ak-f-km', function (s) { kmLine(s, km); }, 170) + '</div></div>' : '') +
            '<h3 style="margin-top:18px">Fälle</h3>' +
            '<div class="ak-tw"><table class="ak-table"><thead><tr><th>Angelegt</th><th>Fall</th><th class="ak-hs">Partner</th><th>Status</th><th class="r">Trello</th></tr></thead><tbody>' +
            cs.map(function (c) { return '<tr data-case="' + esc(c.id) + '"><td>' + fmtD(c.angelegt) + '</td><td><button type="button" class="ak-lnk" data-case="' + esc(c.id) + '">' + esc(c.titel) + '</button></td><td class="ak-hs">' + esc(kurz(pName(c.partner_id))) + '</td><td>' + stBadge(c) + '</td><td class="r">' + (c.url ? '<a href="' + esc(c.url) + '" target="_blank" rel="noopener">Öffnen ↗</a>' : '') + '</td></tr>'; }).join('') +
            '</tbody></table></div></div>' +
          '<div data-p="faelle" hidden><div class="crm-tl">' + cs.map(caseCard).join('') + '</div></div>' +
          '<div data-p="teile" hidden>' + teileHTML(teile) + '</div>' +
          '<div data-p="notiz" hidden>' + (k.notiz ? '<div class="crm-note">' + esc(k.notiz) + '</div>' : '<p class="am-sub">Noch keine Notiz.</p>') + '<button type="button" class="crm-btn2" id="crm-edit2">Notiz bearbeiten</button></div>' +
        '</section></div>';
      $('crm-edit').onclick = $('crm-edit2').onclick = function () { editCustomer(k); };
      box.querySelector('.ak-tabs').onclick = function (e) {
        var b = e.target.closest('[data-t]'); if (!b) return;
        box.querySelectorAll('.ak-tabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
        box.querySelectorAll('[data-p]').forEach(function (p) { p.hidden = p.dataset.p !== b.dataset.t; });
        drawFigs();
      };
      if (window.innerWidth < 860 && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      box.querySelectorAll('.ak-lnk[data-case], .crm-case[data-case]').forEach(function (b) { b.addEventListener('click', function (e) { if (e.target.closest('a')) return; openCase(b.dataset.case); }); });
      drawFigs();
    });
  }
  // Fahrzeuge zusammenfassen: gleiche FIN (Tippfehler O/0, I/1) nur einmal, Platzhalter wie „XXX“ nur ohne echte FIN zeigen
  function fahrzeuge(vs) {
    var norm = function (f) { return String(f || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1').replace(/Q/g, '0'); };
    var echt = function (f) { var n = norm(f); return n.length >= 11 && /\d/.test(n) && /[A-Z]/.test(n); };
    var seen = {}, out = [];
    vs.forEach(function (v) { var key = echt(v.fin) ? norm(v.fin) : 'm:' + String(v.modell || '').toLowerCase(); if (seen[key]) return; seen[key] = 1; out.push(v); });
    var mitFin = out.filter(function (v) { return echt(v.fin); });
    return mitFin.length ? mitFin : out.slice(0, 1);
  }
  // Ersatzteile, die der Abgleich aus den Trello-Kommentaren gelesen hat (tools/crm/teile.py)
  var TEIL_ST = { ausgebucht: 'Ausgebucht', verbaut: 'Verbaut', versendet: 'Versendet', bestellt: 'Bestellt', 'benötigt': 'Benötigt' };
  function beleg(t) { return [t.lf ? 'LF ' + t.lf : '', t.re ? 'RE ' + t.re : '', t.umlagerung ? t.umlagerung : ''].filter(Boolean).join(' · '); }
  function teileHTML(teile, ohneFall) {
    if (!teile.length) return '<p class="am-sub">In den Kommentaren wurden keine Ersatzteile erkannt.</p>';
    var sum = {};
    teile.forEach(function (x) { sum[x.t.teil] = (sum[x.t.teil] || 0) + (x.t.menge || 1); });
    var top = Object.keys(sum).sort(function (a, b) { return sum[b] - sum[a]; });
    return (ohneFall ? '' : '<div class="ak-parts-sum">' + top.map(function (n) { return '<span>' + esc(n) + (sum[n] > 1 ? ' <b>' + sum[n] + '×</b>' : '') + '</span>'; }).join('') + '</div>') +
      '<div class="ak-tw"><table class="ak-table"><thead><tr><th>Datum</th><th>Teil</th><th class="r">Menge</th><th>Status</th>' + (ohneFall ? '' : '<th>Fall</th><th class="ak-hs">Fahrzeug</th>') + '<th class="ak-hs">Beleg</th></tr></thead><tbody>' +
      teile.map(function (x) { var t = x.t, c = x.c || {}, f = c.felder || {};
        return '<tr title="' + esc(t.satz || '') + '"><td>' + fmtD(t.datum) + '</td><td>' + esc(t.teil) + '</td><td class="r">' + (t.menge || 1) + '</td><td>' + esc(TEIL_ST[t.status] || t.status || '') + '</td>' +
          (ohneFall ? '' : '<td><button type="button" class="ak-lnk" data-case="' + esc(c.id) + '">' + esc(c.titel || '') + '</button></td><td class="ak-hs">' + esc([f.Fahrzeug, f.FIN].filter(Boolean).join(' · ')) + '</td>') +
          '<td class="ak-hs">' + esc(beleg(t)) + '</td></tr>'; }).join('') +
      '</tbody></table></div>' + (ohneFall ? '' : '<p class="am-sub" style="margin-top:8px">Automatisch aus den Trello-Kommentaren gelesen, bei jedem Abgleich neu. Mit der Maus über eine Zeile zeigt den Satz aus dem Kommentar.</p>');
  }
  function stat(l, v, cls) { return '<div class="' + (cls || '') + '"><b>' + v + '</b><span>' + l + '</span></div>'; }
  function dl(l, v) { return v ? '<div><dt>' + l + '</dt><dd>' + esc(v) + '</dd></div>' : ''; }
  function fct(l, html) { return '<div><div class="am-sub" style="margin:0">' + l + '</div><b>' + (html || '–') + '</b></div>'; }
  function quarters(s, qs) {
    var W = s.clientWidth, H = s.clientHeight, b = 18, cw = W / qs.length, bw = Math.min(18, cw * 0.55), mx = Math.max(1, Math.max.apply(null, qs.map(function (q) { return q[1]; })));
    var o = '<line x1="0" x2="' + W + '" y1="' + (H - b) + '" y2="' + (H - b) + '" stroke="' + COL.line + '"/>';
    qs.forEach(function (q, i) { var h = q[1] ? (H - b - 14) * q[1] / mx : 3; o += '<rect x="' + (cw * i + (cw - bw) / 2) + '" y="' + (H - b - h) + '" width="' + bw + '" height="' + h + '" rx="3" fill="' + (q[1] ? COL.blue : COL.line) + '"><title>' + q[0] + ': ' + q[1] + '</title></rect>'; if (i % 4 === 0) o += svgT(cw * i + cw / 2, H - 3, q[0], 'text-anchor="middle"'); });
    s.innerHTML = o;
  }
  function kmLine(s, km) {
    var W = s.clientWidth, H = s.clientHeight, l = 44, b = 20, t = 10, mx = Math.max(1, km[km.length - 1][1], Math.max.apply(null, km.map(function (x) { return x[1]; })));
    var step = Math.pow(10, Math.floor(Math.log10(mx))) / 2; mx = Math.ceil(mx / step) * step;
    var x = function (i) { return l + (W - l - 12) * (km.length > 1 ? i / (km.length - 1) : 0.5); }, y = function (v) { return t + (H - b - t) * (1 - v / mx); }, o = '';
    [0, mx / 2, mx].forEach(function (g) { o += '<line x1="' + l + '" x2="' + W + '" y1="' + y(g) + '" y2="' + y(g) + '" stroke="' + COL.line + '"/>' + svgT(l - 6, y(g) + 4, nf(g), 'text-anchor="end"'); });
    var pts = km.map(function (d, i) { return x(i) + ',' + y(d[1]); }).join(' ');
    o += '<polygon points="' + l + ',' + y(0) + ' ' + pts + ' ' + x(km.length - 1) + ',' + y(0) + '" fill="' + COL.blue + '" opacity=".12"/><polyline points="' + pts + '" fill="none" stroke="' + COL.blue + '" stroke-width="2.5"/>';
    km.forEach(function (d, i) { var lab = ('0' + (d[0].getMonth() + 1)).slice(-2) + '/' + String(d[0].getFullYear()).slice(2); o += '<circle cx="' + x(i) + '" cy="' + y(d[1]) + '" r="4" fill="#fff" stroke="' + COL.blue + '" stroke-width="2"><title>' + lab + ': ' + nf(d[1]) + ' km</title></circle>'; if (km.length <= 8 || i % 2 === 0) o += svgT(x(i), H - 4, lab, 'text-anchor="middle"'); });
    s.innerHTML = o;
  }
  function fact(l, v) { return v ? '<div><label>' + l + '</label>' + esc(v) + '</div>' : ''; }
  function caseCard(c) {
    var w = (c.case_work || []).filter(function (x) { return x.art === 'check' && x.erledigt; });
    var koms = (c.case_work || []).filter(function (x) { return x.art === 'kommentar'; }).sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); });
    return '<div class="crm-case' + (c.status !== 'offen' ? ' done' : '') + '" data-case="' + esc(c.id) + '" role="button" tabindex="0"><div class="crm-case-top"><span>' + esc(c.titel) + '</span>' + stBadge(c) + '</div>' +
      '<div class="crm-case-meta">' + fmtD(c.angelegt) + ' · ' + esc(pName(c.partner_id)) + (c.url ? ' · <a class="crm-link" href="' + esc(c.url) + '" target="_blank" rel="noopener">In Trello öffnen ↗</a>' : '') + '</div>' +
      (w.length ? '<ul>' + w.slice(0, 6).map(function (x) { return '<li>' + esc(x.text) + '</li>'; }).join('') + (w.length > 6 ? '<li>… ' + (w.length - 6) + ' weitere</li>' : '') + '</ul>' : '') +
      koms.slice(0, 3).map(function (x) { return '<div class="crm-case-meta" style="margin-top:6px">💬 ' + fmtD(x.datum) + ': ' + esc(String(x.text).slice(0, 200)) + '</div>'; }).join('') +
      (koms.length > 3 ? '<div class="crm-case-meta">… ' + (koms.length - 3) + ' weitere Kommentare</div>' : '') + '</div>';
  }

  /* Dialog */
  function dialog(title, html) {
    var d = document.createElement('div');
    d.className = 'dash-dialog-backdrop'; d.style.display = 'flex';
    d.innerHTML = '<div class="dash-dialog crm-dialog" role="dialog" aria-modal="true"><div class="dash-dialog-head"><div class="dash-panel-title" style="margin:0">' + title +
      '</div><button type="button" class="tp-close" aria-label="Schließen">&times;</button></div><div class="crm-dbody">' + html + '</div></div>';
    var close = function () { d.remove(); document.removeEventListener('keydown', onKey); };
    var onKey = function (e) { if (e.key === 'Escape') close(); };
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('.tp-close')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(d);
    d.close = close;
    return d;
  }

  function openCase(id) {
    sb.from('cases').select('*,case_work(id,art,text,erledigt,datum,autor),case_parts(id,teil,menge,status,lf,re,umlagerung,satz,datum)').eq('id', id).single().then(function (r) {
      if (r.error) return;
      var c = r.data, f = c.felder || {};
      var checks = (c.case_work || []).filter(function (x) { return x.art === 'check'; });
      var kom = (c.case_work || []).filter(function (x) { return x.art === 'kommentar'; }).sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); });
      var felder = ['Name', 'Firma', 'Strasse', 'PLZ', 'Ort', 'Telefon', 'E-Mail', 'Fahrzeug', 'FIN', 'km', 'Inspektion', 'Kaufdatum'].filter(function (x) { return f[x]; });
      var d = dialog(esc(c.titel),
        '<p style="margin:0 0 10px">' + stBadge(c) + ' <span class="crm-badge">' + esc(pName(c.partner_id)) + '</span> <span class="dash-meta">angelegt ' + fmtD(c.angelegt) + (c.faellig ? ' · fällig ' + fmtD(c.faellig) : '') + '</span></p>' +
        (felder.length ? '<div class="crm-facts">' + felder.map(function (x) { return fact(x, f[x]); }).join('') + '</div>' : '') +
        (checks.length ? '<div class="crm-sub">Checkliste</div><ul class="crm-work">' + checks.map(function (x) { return '<li>' + (x.erledigt ? '✅ ' : '⬜ ') + esc(x.text) + '</li>'; }).join('') + '</ul>' : '') +
        ((c.case_parts || []).length ? '<div class="crm-sub">Ersatzteile</div>' + teileHTML(c.case_parts.slice().sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); }).map(function (t) { return { t: t, c: c }; }), true) : '') +
        (kom.length ? '<div class="crm-sub">Durchgeführte Arbeiten und Verlauf</div><ul class="crm-work">' + kom.map(function (x) { return '<li>' + esc(x.text) + '<small>' + esc(x.autor || '') + ' · ' + fmtD(x.datum) + '</small></li>'; }).join('') + '</ul>' : '') +
        '<details style="margin-top:12px"><summary style="cursor:pointer;font-weight:600;font-size:13px">Kartenbeschreibung</summary><div class="crm-desc">' + esc(c.beschreibung) + '</div></details>' +
        '<div class="crm-acts">' + (c.url ? '<a class="crm-trello" href="' + esc(c.url) + '" target="_blank" rel="noopener">In Trello öffnen ↗</a>' : '') +
        (c.customer_id ? '' : '<button type="button" class="dash-btn" id="crm-new-from">Neues Kundenkonto anlegen</button>') +
        '<button type="button" class="crm-btn2" id="crm-assign">' + (c.customer_id ? 'Anderem Kunden zuordnen' : 'Bestehendem Kunden zuordnen') + '</button></div><div id="crm-assign-box"></div>');
      var nf = $('crm-new-from'); if (nf) nf.onclick = function () { createFromCase(c, d); };
      $('crm-assign').onclick = function () { assignBox(c, d); };
    });
  }

  function createFromCase(c, d) {
    var f = c.felder || {};
    var row = { name: f.Name || c.titel, firma: f.Firma || null, strasse: f.Strasse || null, plz: (String(f.PLZ || '').match(/\d{5}/) || [null])[0], ort: f.Ort || null, telefon: f.Telefon || null, email: f['E-Mail'] || null, partner_id: c.partner_id };
    sb.from('customers').insert(row).select('id').single().then(function (r) {
      if (r.error) return alertIn(d, r.error.message);
      var cid = r.data.id, jobs = [sb.from('cases').update({ customer_id: cid, zuordnung: 'manuell' }).eq('id', c.id)];
      if (f.Fahrzeug || f.FIN) jobs.push(sb.from('vehicles').insert({ customer_id: cid, schluessel: f.FIN ? String(f.FIN).toUpperCase().replace(/[^A-Z0-9]/g, '') : 'modell:' + String(f.Fahrzeug).trim().toLowerCase(), modell: f.Fahrzeug || null, fin: f.FIN || null, km: f.km || null, inspektion: f.Inspektion || null, kaufdatum: f.Kaufdatum || null }));
      Promise.all(jobs).then(function () { d.close(); state.filter = 'alle'; state.inboxCount = Math.max(0, (state.inboxCount || 1) - 1); tabs(); loadList(); showCustomer(cid); });
    });
  }
  function assignBox(c, d) {
    var box = $('crm-assign-box');
    box.innerHTML = '<div style="margin-top:12px"><input type="search" class="crm-input" id="crm-as-q" placeholder="Kunden suchen (Name, PLZ, Telefon)"><div id="crm-as-res" class="crm-list" style="max-height:220px;margin-top:6px"></div></div>';
    var t; $('crm-as-q').focus();
    $('crm-as-q').addEventListener('input', function (e) {
      clearTimeout(t); var q = e.target.value.trim();
      t = setTimeout(function () {
        if (q.length < 2) return;
        sb.from('customers').select('id,name,plz,ort').or(ilikeOr(['name', 'plz', 'ort', 'telefon'], q)).limit(20).then(function (r) {
          $('crm-as-res').innerHTML = (r.data || []).map(function (k) { return '<button type="button" class="crm-item" data-to="' + k.id + '"><b>' + esc(k.name) + '</b><span>' + esc([k.plz, k.ort].join(' ')) + '</span></button>'; }).join('') || '<div class="dash-empty">Keine Treffer.</div>';
        });
      }, 250);
    });
    $('crm-as-res').onclick = function (e) {
      var b = e.target.closest('[data-to]'); if (!b) return;
      sb.from('cases').update({ customer_id: b.dataset.to, zuordnung: 'manuell' }).eq('id', c.id).then(function (r) {
        if (r.error) return alertIn(d, r.error.message);
        d.close(); loadMeta().then(function () { tabs(); loadList(); showCustomer(b.dataset.to); });
      });
    };
  }
  function alertIn(d, m) { var p = document.createElement('p'); p.className = 'dash-error'; p.textContent = m; d.querySelector('.crm-dbody').appendChild(p); }

  function editCustomer(k) {
    var F = [['name', 'Name'], ['firma', 'Firma'], ['strasse', 'Straße'], ['plz', 'PLZ'], ['ort', 'Ort'], ['telefon', 'Telefon'], ['email', 'E-Mail']];
    var d = dialog('Kunde bearbeiten', '<form class="crm-form" id="crm-ef">' + F.map(function (x) { return '<label>' + x[1] + '<input class="crm-input" name="' + x[0] + '" value="' + esc(k[x[0]]) + '"></label>'; }).join('') +
      '<label class="wide">Notiz<textarea class="crm-input" name="notiz">' + esc(k.notiz) + '</textarea></label>' +
      '<p class="dash-hint wide">Nach dem Speichern übernimmt der Trello-Abgleich keine Stammdaten mehr für diesen Kunden, neue Fälle werden aber weiter zugeordnet.</p>' +
      '<div class="crm-acts wide"><button class="dash-btn" type="submit">Speichern</button></div></form>');
    $('crm-ef').addEventListener('submit', function (e) {
      e.preventDefault();
      var row = { manuell: true, aktualisiert: new Date().toISOString() };
      new FormData(e.target).forEach(function (v, key) { row[key] = String(v).trim() || null; });
      sb.from('customers').update(row).eq('id', k.id).then(function (r) { if (r.error) return alertIn(d, r.error.message); d.close(); loadList(); showCustomer(k.id); });
    });
  }

  /* ------------------------------------------------------------------ Kanban */
  function renderKanban() {
    current = 'kanban';
    needLogin('crm-kanban', 'Interne Arbeiten', 'Kanban').then(function (ok) {
      if (!ok) return;
      shell('crm-kanban', 'Interne Arbeiten', 'Kanban', '<p class="dash-hint">Alles, was keine Kundenkarte ist: Lager, Büro, Fuhrpark, Partner. Karten ziehen oder antippen zum Bearbeiten. Änderungen sehen alle sofort.</p><div class="crm-board" id="crm-board"><div class="dash-empty">Wird geladen …</div></div>');
      userLine('crm-kanban');
      loadTasks();
      if (!state.chan) state.chan = sb.channel('internal_tasks').on('postgres_changes', { event: '*', schema: 'public', table: 'internal_tasks' }, function () { if (current === 'kanban') loadTasks(); }).subscribe();
    });
  }
  function loadTasks() {
    sb.from('internal_tasks').select('*').order('position').then(function (r) {
      if (r.error) { $('crm-board').innerHTML = '<div class="dash-error">' + esc(r.error.message) + '</div>'; return; }
      state.tasks = r.data || []; drawBoard();
    });
  }
  function drawBoard() {
    var b = $('crm-board'); if (!b) return;
    var today = new Date(); today.setHours(0, 0, 0, 0);
    b.innerHTML = KCOLS.map(function (col) {
      var it = state.tasks.filter(function (x) { return x.spalte === col; });
      return '<div class="crm-col" data-col="' + col + '"><h3>' + col + '<span class="crm-badge">' + it.length + '</span></h3>' + it.map(function (x) {
        var late = x.faellig && col !== 'Erledigt' && new Date(x.faellig) < today;
        return '<div class="crm-task" draggable="true" tabindex="0" data-task="' + x.id + '">' + esc(x.titel) + '<div class="m">' + (x.bereich ? '<span class="crm-badge blue">' + esc(x.bereich) + '</span>' : '') +
          (x.faellig ? '<span class="crm-badge ' + (late ? 'amber' : '') + '">bis ' + fmtD(x.faellig) + '</span>' : '') + (x.zustaendig ? '<span class="crm-av">' + esc(x.zustaendig) + '</span>' : '') + '</div></div>';
      }).join('') + '<button type="button" class="crm-add" data-add="' + col + '">+ Aufgabe</button></div>';
    }).join('');
  }
  function taskDialog(x, col) {
    x = x || { titel: '', spalte: col || 'Offen', bereich: 'Büro', zustaendig: '', faellig: '', beschreibung: '' };
    var d = dialog(x.id ? 'Aufgabe bearbeiten' : 'Neue Aufgabe', '<form class="crm-form" id="crm-tf">' +
      '<label class="wide">Titel<input class="crm-input" name="titel" required value="' + esc(x.titel) + '"></label>' +
      '<label>Spalte<select class="crm-input" name="spalte">' + KCOLS.map(function (c) { return '<option' + (c === x.spalte ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select></label>' +
      '<label>Bereich<select class="crm-input" name="bereich">' + BEREICHE.map(function (c) { return '<option' + (c === x.bereich ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select></label>' +
      '<label>Zuständig (Kürzel)<input class="crm-input" name="zustaendig" maxlength="12" value="' + esc(x.zustaendig) + '"></label>' +
      '<label>Fällig<input class="crm-input" type="date" name="faellig" value="' + esc(x.faellig || '') + '"></label>' +
      '<label class="wide">Beschreibung<textarea class="crm-input" name="beschreibung">' + esc(x.beschreibung) + '</textarea></label>' +
      '<div class="crm-acts wide"><button class="dash-btn" type="submit">Speichern</button>' + (x.id ? '<button type="button" class="crm-btn2" id="crm-tdel" style="color:var(--danger)">Löschen</button>' : '') + '</div></form>');
    $('crm-tf').addEventListener('submit', function (e) {
      e.preventDefault();
      var row = { aktualisiert: new Date().toISOString() };
      new FormData(e.target).forEach(function (v, k) { row[k] = String(v).trim() || null; });
      row.spalte = row.spalte || 'Offen';
      var q = x.id ? sb.from('internal_tasks').update(row).eq('id', x.id) : sb.from('internal_tasks').insert(Object.assign(row, { position: Date.now() }));
      q.then(function (r) { if (r.error) return alertIn(d, r.error.message); d.close(); loadTasks(); });
    });
    var del = $('crm-tdel');
    if (del) del.onclick = function () { if (del.dataset.sure) { sb.from('internal_tasks').delete().eq('id', x.id).then(function () { d.close(); loadTasks(); }); } else { del.dataset.sure = 1; del.textContent = 'Wirklich löschen?'; } };
  }
  var drag = null;
  document.addEventListener('dragstart', function (e) { var t = e.target.closest && e.target.closest('.crm-task'); if (t) { drag = t.dataset.task; e.dataTransfer.effectAllowed = 'move'; } });
  document.addEventListener('dragover', function (e) { var c = e.target.closest && e.target.closest('.crm-col'); if (c && drag) { e.preventDefault(); document.querySelectorAll('.crm-col.over').forEach(function (x) { if (x !== c) x.classList.remove('over'); }); c.classList.add('over'); } });
  document.addEventListener('dragend', function () { drag = null; document.querySelectorAll('.crm-col.over').forEach(function (x) { x.classList.remove('over'); }); });
  document.addEventListener('drop', function (e) {
    var c = e.target.closest && e.target.closest('.crm-col'); if (!c || !drag) return;
    e.preventDefault();
    var t = state.tasks.find(function (x) { return x.id === drag; }); drag = null;
    if (!t || t.spalte === c.dataset.col) return drawBoard();
    t.spalte = c.dataset.col; t.position = Date.now(); drawBoard();
    sb.from('internal_tasks').update({ spalte: t.spalte, position: t.position, aktualisiert: new Date().toISOString() }).eq('id', t.id).then(function (r) { if (r.error) loadTasks(); });
  });
  document.addEventListener('click', function (e) {
    var el;
    if ((el = e.target.closest('#crm-list [data-cust]'))) return showCustomer(el.dataset.cust);
    if ((el = e.target.closest('#crm-list [data-case]'))) return openCase(el.dataset.case);
    if ((el = e.target.closest('#crm-board [data-add]'))) return taskDialog(null, el.dataset.add);
    if ((el = e.target.closest('#crm-board .crm-task'))) return taskDialog(state.tasks.find(function (x) { return x.id === el.dataset.task; }));
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var el = e.target;
    if (el.classList && el.classList.contains('crm-task')) taskDialog(state.tasks.find(function (x) { return x.id === el.dataset.task; }));
    if (el.classList && el.classList.contains('crm-case')) openCase(el.dataset.case);
  });

  /* ------------------------------------------------------------- Auswertung */
  // Diagramme als SVG, gezeichnet in der echten Größe ihres Kastens (ResizeObserver).
  var COL = { navy: '#00223E', blue: '#004177', teal: '#0f6b5c', teal2: '#34b89c', teal3: '#a9dccf', org: '#e0782a', red: '#D14343', grey: '#98A2B3', line: '#E2E5EA', track: '#EEF0F3', mut: '#667085', ink: '#1B2028' };
  var nf = function (n) { return Number(n || 0).toLocaleString('de-DE'); };
  var MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  var svgT = function (x, y, t, o) { return '<text x="' + x + '" y="' + y + '" fill="' + COL.mut + '" font-size="11.5" font-family="Inter,sans-serif" ' + (o || '') + '>' + esc(t) + '</text>'; };
  var figs = [], figRO = null;
  function fig(id, draw, h) { figs.push({ id: id, draw: draw }); return '<div class="am-fig" style="min-height:' + (h || 220) + 'px"><svg id="' + id + '"></svg></div>'; }
  function drawFigs() {
    if (!figRO && window.ResizeObserver) figRO = new ResizeObserver(function (es) { es.forEach(function (e) { var s = e.target.querySelector('svg'); var f = s && figs.find(function (x) { return x.id === s.id; }); if (f && s.clientWidth) f.draw(s); }); });
    figs.forEach(function (f) { var s = $(f.id); if (!s) return; if (figRO) figRO.observe(s.parentNode); if (s.clientWidth) f.draw(s); });
    figs = figs.filter(function (f) { return $(f.id); });
  }
  function columns(s, data, colors) { // data: [[label, v1, v2?], …]
    var W = s.clientWidth, H = s.clientHeight, l = 36, b = 22, t = 8, n = data[0].length - 1;
    var mx = Math.max(1, Math.max.apply(null, data.map(function (d) { return Math.max.apply(null, d.slice(1)); })));
    var step = Math.pow(10, Math.floor(Math.log10(mx))) / 2; mx = Math.ceil(mx / step) * step || 1;
    var cw = (W - l) / data.length, bw = Math.min(n > 1 ? 40 : 34, cw * 0.62), y = function (v) { return t + (H - b - t) * (1 - v / mx); }, o = '';
    for (var g = 0; g <= 4; g++) { var v = mx * g / 4; o += '<line x1="' + l + '" x2="' + W + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="' + COL.line + '"/>' + svgT(l - 6, y(v) + 4, nf(Math.round(v)), 'text-anchor="end"'); }
    data.forEach(function (d, i) {
      var x = l + cw * i + (cw - bw) / 2, w = bw / n;
      for (var j = 0; j < n; j++) o += '<rect x="' + (x + j * w) + '" y="' + y(d[j + 1]) + '" width="' + Math.max(1, w - 1) + '" height="' + Math.max(0, H - b - y(d[j + 1])) + '" rx="3" fill="' + colors[j] + '"><title>' + esc(d[0]) + ': ' + nf(d[j + 1]) + '</title></rect>';
      if (W > 420 || i % 2 === 0) o += svgT(x + bw / 2, H - 6, d[0], 'text-anchor="middle"');
    });
    s.innerHTML = o;
  }
  function legend(items) { return '<div class="am-legend">' + items.map(function (x) { return '<span><i style="background:' + x[1] + '"></i>' + esc(x[0]) + (x[2] != null ? ' ' + nf(x[2]) : '') + '</span>'; }).join('') + '</div>'; }
  function rowBars(rows, max, fill) {
    return '<div class="am-rows">' + rows.map(function (r) {
      return '<div class="am-row"><span title="' + esc(r[0]) + '">' + esc(r[0]) + '</span><div class="am-bar" style="width:' + (r[1] / max * 100) + '%">' + fill(r) + '</div><span class="n">' + nf(r[1]) + '</span></div>';
    }).join('') + '</div>';
  }
  var kurz = function (n) { return String(n || '').replace(/^(GW-)?Auftr(ä|ae)ge\s+/i, '').replace(/\s+\d{4,}$/, '') || n; };
  function card(cls, title, sub, body) { return '<div class="am-card ' + (cls || '') + '"><h3>' + title + '</h3>' + (sub ? '<p class="am-sub">' + sub + '</p>' : '') + body + '</div>'; }
  function kpi(cls, title, sub, val, foot) { return card('am-kpi ' + (cls || ''), title, sub, '<b>' + val + '</b>' + (foot ? '<p class="am-sub">' + foot + '</p>' : '')); }
  function standText(S) { return S.stand ? 'Stand Trello-Abgleich ' + new Date(S.stand).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) + ' Uhr' : ''; }

  function stack(items, colors) {
    var sum = items.reduce(function (a, x) { return a + x[1]; }, 0) || 1;
    return '<div class="am-bar am-stack">' + items.map(function (x, i) { return '<i style="width:' + x[1] / sum * 100 + '%;background:' + colors[i] + '" title="' + esc(x[0]) + ': ' + nf(x[1]) + '"></i>'; }).join('') + '</div>' +
      '<table class="am-tab">' + items.map(function (x, i) { return '<tr><td><i style="background:' + colors[i] + '"></i>' + esc(x[0]) + '</td><td>' + nf(x[1]) + '</td><td>' + Math.round(x[1] / sum * 100) + ' %</td></tr>'; }).join('') + '</table>';
  }
  var BL = '#9fb8d0', BL2 = '#d6e0ea';
  function dashStatsHTML(S) {
    var neu30 = S.partner.reduce(function (a, p) { return a + p.neu30; }, 0);
    var mon = S.monate.map(function (m) { return [MON[+m.m.slice(5) - 1], m.neu, m.abgeschlossen]; });
    var sn = S.monate.reduce(function (a, m) { return a + m.neu; }, 0), sa = S.monate.reduce(function (a, m) { return a + m.abgeschlossen; }, 0);
    var pmax = Math.max.apply(null, S.partner.map(function (p) { return p.gesamt; })), lmax = S.listen.length ? S.listen[0].n : 1;
    var q = sn ? sa / sn : 0;
    return '<div class="am-strip am-card">' +
      stat('Neue Fälle, letzte 30 Tage', nf(neu30) + '<small>Ø ' + nf(Math.round(neu30 / 30 * 7)) + ' pro Woche</small>') +
      stat('Abschlussquote, letzte 12 Monate', (q * 100).toFixed(1).replace('.', ',') + ' %<small>' + nf(sa) + ' von ' + nf(sn) + '</small>') +
      stat('Offene Fälle', nf(S.status.offen) + '<small>' + nf(S.alter.alt) + ' davon älter als 3 Monate</small>') +
      stat('Überfällig', nf(S.ueberfaellig) + '<small>Fälligkeit überschritten oder 6+ Wochen im System · ' + nf(S.ohne_bewegung) + ' seit 7+ Tagen ohne Bewegung</small>', S.ueberfaellig ? 'warn' : '') +
      '</div><div class="am-grid">' +
      card('am-w3', 'Fälle je Monat', 'neu angelegt und davon abgeschlossen', fig('am-f-mon', function (s) { columns(s, mon, [COL.blue, BL]); }) + legend([['Neu', COL.blue], ['Davon abgeschlossen', BL]])) +
      card('', 'Neue Fälle je Board', 'letzte 30 Tage', '<table class="am-tab">' + S.partner.slice().sort(function (a, b) { return b.neu30 - a.neu30; }).map(function (p) {
        return '<tr><td>' + esc(kurz(p.name)) + '</td><td>' + nf(p.neu30) + '</td><td>' + nf(p.offen) + ' offen</td></tr>'; }).join('') + '</table>') +
      card('am-w2', 'Fälle je Board', 'alle Karten mit PLZ', rowBars(S.partner.map(function (p) { return [kurz(p.name), p.gesamt, p]; }), pmax, function (r) {
        var p = r[2]; return '<i style="width:' + p.offen / p.gesamt * 100 + '%;background:' + COL.blue + '"></i><i style="width:' + p.erledigt / p.gesamt * 100 + '%;background:' + BL + '"></i><i style="width:' + p.geschlossen / p.gesamt * 100 + '%;background:' + BL2 + '"></i>'; }) +
        legend([['Offen', COL.blue], ['Erledigt', BL], ['Geschlossen', BL2]])) +
      card('am-w2', 'Wo die offenen Fälle liegen', 'Trello-Listen mit den meisten offenen Karten', rowBars(S.listen.map(function (l) { return [l.liste, l.n]; }), lmax, function () { return '<i style="width:100%;background:' + COL.blue + '"></i>'; })) +
      '</div><p class="am-note">' + standText(S) + '. Es gelten die Regeln der Team-Übersicht: nur Karten mit PLZ im Titel. Offen heißt nicht archiviert, nicht abgehakt und nicht in einer Liste wie Erledigt, Fertig, Storniert, Gesperrt, Keine Rückmeldung, Keine Reaktion, Kb an Kd, Abgelehnt oder Rechnung schreiben. Geschlossen heißt Abbruch- oder Storno-Liste.</p>';
  }
  function crmStatsHTML(S) {
    var stamm = S.verteilung.f2 + S.verteilung.f3 + S.verteilung.f4;
    var reg = S.region.map(function (r) { return [r.r + 'xxxx', r.n]; });
    var ver = [['1 Fall', S.verteilung.f1], ['2 Fälle', S.verteilung.f2], ['3 Fälle', S.verteilung.f3], ['4 und mehr', S.verteilung.f4]];
    var st = [['Offen', S.status.offen], ['Erledigt', S.status.erledigt], ['Geschlossen', S.status.geschlossen]];
    return '<div class="am-strip am-card">' +
      stat('Kundenkonten', nf(S.kunden)) +
      stat('Stammkunden (2+ Fälle)', nf(stamm) + '<small>' + Math.round(stamm / (S.kunden || 1) * 100) + ' % aller Kunden</small>') +
      stat('Ø Durchlaufzeit', String(S.dauer_tage || 0).replace('.', ',') + ' Tage<small>erledigte Fälle, letzte 6 Monate</small>') +
      stat('Karten ohne Kundenkonto', nf(S.ohne_konto) + '<small>' + nf(S.ohne_konto_offen) + ' davon offen</small>', S.ohne_konto_offen ? 'warn' : '') +
      '</div><details class="am-more"><summary>Diagramme anzeigen</summary><div class="am-grid" style="margin-top:12px">' +
      card('am-w2', 'Kunden nach PLZ-Region', 'erste Ziffer der Postleitzahl', fig('am-f-reg', function (s) { columns(s, reg, [COL.blue]); })) +
      card('', 'Fälle pro Kunde', '', stack(ver, [BL2, BL, '#4f7ba3', COL.blue])) +
      card('', 'Status aller Fälle', '', stack(st, [COL.blue, BL, BL2])) +
      '</div></details>';
  }
  var statsCache = {};
  // boards: nur diese Trello-Boards zählen (wie die Team-Übersicht); ohne = alle
  function loadStats(force, boards) {
    var key = (boards || []).join(','), hit = statsCache[key];
    if (hit && !force && Date.now() - hit.t < 5 * 60 * 1000) return Promise.resolve(hit.d);
    var call = function (b) { return sb.rpc('crm_stats', b ? { p_boards: b } : {}); };
    return call(boards && boards.length ? boards : null).then(function (r) {
      if (r.error && boards) return call(null); // ältere Datenbankfunktion ohne Board-Filter
      return r;
    }).then(function (r) { if (r.error) throw r.error; statsCache[key] = { t: Date.now(), d: r.data }; return r.data; });
  }
  function renderDashStats(elId, boards) {
    var el = $(elId), c = client(); if (!el) return;
    if (!c) { el.innerHTML = ''; return; }
    c.auth.getSession().then(function (r) {
      if (!r.data || !r.data.session) {
        el.innerHTML = '<div class="dash-panel"><div class="dash-panel-title">Auswertung</div><p class="dash-hint">Die Auswertung kommt aus dem CRM. <button type="button" class="dash-link-btn" id="' + elId + '-login">Im CRM anmelden</button>, dann erscheinen hier die Kennzahlen.</p></div>';
        $(elId + '-login').onclick = function () { if (window.switchToCrmView) window.switchToCrmView('customers'); };
        return;
      }
      el.innerHTML = '<div class="dash-panel"><div class="dash-empty">Auswertung wird geladen …</div></div>';
      loadStats(false, boards).then(function (S) {
        el.innerHTML = '<div class="am-head"><div class="dash-panel-title" style="margin:0">Auswertung</div><span class="dash-meta">' + (boards && boards.length ? 'dieselben ' + boards.length + ' Boards wie oben' : 'alle Boards') + ', Stand des Trello-Abgleichs</span></div>' + dashStatsHTML(S);
        drawFigs();
      }).catch(function (e) { el.innerHTML = '<div class="dash-panel"><div class="dash-error">Auswertung nicht verfügbar: ' + esc(e.message || e) + '</div></div>'; });
    });
  }

  /* Öffentliche Schnittstelle für index.html */
  window.AMCRM = {
    show: function (which) { if (which === 'kanban') renderKanban(); else renderCustomers(); },
    renderStats: renderDashStats,
    // Aus dem Dashboard: Kundenkonto zu einer Trello-Karte öffnen
    openByCard: function (cardId) {
      if (!client()) return;
      sb.from('cases').select('customer_id').eq('id', cardId).maybeSingle().then(function (r) {
        if (r.data && r.data.customer_id) { state.sel = r.data.customer_id; state.filter = 'alle'; }
        else { state.filter = 'inbox'; }
        renderCustomers();
        if (r.data && !r.data.customer_id) setTimeout(function () { openCase(cardId); }, 400);
      });
    }
  };
  // Nach dem Klick auf den Anmeldelink direkt zu den Kunden
  if (/access_token=|[?&]code=/.test(location.hash + location.search)) window.AMCRM_PENDING = 'customers';
  client();
})();
