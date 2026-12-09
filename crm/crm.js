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
        '<div class="crm-toolbar"><input type="search" class="crm-input" id="crm-q" placeholder="Name, PLZ, Ort, Telefon, E-Mail oder FIN" value="' + esc(state.q) + '">' +
        '<div class="crm-tabs" id="crm-tabs"></div></div>' +
        '<div class="crm-layout"><div class="dash-panel"><div class="crm-list" id="crm-list"><div class="dash-empty">Wird geladen …</div></div></div>' +
        '<div class="dash-panel" id="crm-detail"><div class="dash-empty">Kunde links auswählen.</div></div></div>');
      var t; $('crm-q').addEventListener('input', function (e) { clearTimeout(t); t = setTimeout(function () { state.q = e.target.value.trim(); loadList(); }, 250); });
      loadMeta().then(function () { userLine('crm-customers'); tabs(); loadList(); if (state.sel) showCustomer(state.sel); });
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

  function showCustomer(id) {
    state.sel = id;
    document.querySelectorAll('#crm-list .crm-item').forEach(function (b) { b.classList.toggle('on', b.dataset.cust === id); });
    var box = $('crm-detail'); if (!box) return;
    box.innerHTML = '<div class="dash-empty">Wird geladen …</div>';
    Promise.all([
      sb.from('customers').select('*').eq('id', id).single(),
      sb.from('vehicles').select('*').eq('customer_id', id).order('aktualisiert', { ascending: false }),
      sb.from('cases').select('id,titel,liste,status,archiviert,angelegt,letzte_aktivitaet,faellig,url,partner_id,zuordnung,case_work(id,art,text,erledigt,datum)').eq('customer_id', id).order('angelegt', { ascending: false })
    ]).then(function (r) {
      if (r[0].error) { box.innerHTML = '<div class="dash-error">' + esc(r[0].error.message) + '</div>'; return; }
      var k = r[0].data, vs = r[1].data || [], cs = r[2].data || [];
      state.cust = k;
      var offen = cs.filter(function (c) { return c.status === 'offen' && !c.archiviert; }).length;
      box.innerHTML = '<div class="crm-acc-head"><div><h2>' + esc(k.name || k.firma || 'Ohne Namen') + '</h2>' +
        '<span class="crm-badge">Kd-Nr. ' + k.kunden_nr + '</span> <span class="crm-badge">seit ' + fmtD(cs.length ? cs[cs.length - 1].angelegt : k.erstellt) + '</span>' +
        (k.partner_id ? ' <span class="crm-badge blue">' + esc(pName(k.partner_id)) + '</span>' : '') + (k.manuell ? ' <span class="crm-badge">von Hand gepflegt</span>' : '') + '</div>' +
        '<button type="button" class="crm-btn2" id="crm-edit">Bearbeiten</button></div>' +
        '<div class="crm-facts">' +
        fact('Adresse', [k.strasse, [k.plz, k.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ')) + fact('Telefon', k.telefon) + fact('E-Mail', k.email) +
        (k.firma && k.name ? fact('Firma', k.firma) : '') + fact('Fälle', cs.length + ', davon ' + offen + ' offen') + '</div>' +
        (k.notiz ? '<div class="crm-note">' + esc(k.notiz) + '</div>' : '') +
        '<div class="crm-sub">Fahrzeuge</div>' + (vs.map(function (v) {
          return '<div class="crm-vehicle"><b>' + esc(v.modell || 'Fahrzeug') + '</b>' + (v.fin ? '<span class="crm-badge">FIN ' + esc(v.fin) + '</span>' : '') +
            (v.km ? '<span class="crm-badge">' + esc(v.km) + ' km</span>' : '') + (v.inspektion ? '<span class="crm-badge amber">Inspektion ' + esc(v.inspektion) + '</span>' : '') + (v.kaufdatum ? '<span class="crm-badge">gekauft ' + esc(v.kaufdatum) + '</span>' : '') + '</div>';
        }).join('') || '<div class="dash-empty" style="text-align:left">Keins erfasst.</div>') +
        '<div class="crm-sub">Fälle und durchgeführte Arbeiten</div><div class="crm-tl">' + cs.map(caseCard).join('') + '</div>';
      $('crm-edit').onclick = function () { editCustomer(k); };
      box.querySelectorAll('[data-case]').forEach(function (b) { b.addEventListener('click', function (e) { if (e.target.closest('a')) return; openCase(b.dataset.case); }); });
    });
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
    sb.from('cases').select('*,case_work(id,art,text,erledigt,datum,autor)').eq('id', id).single().then(function (r) {
      if (r.error) return;
      var c = r.data, f = c.felder || {};
      var checks = (c.case_work || []).filter(function (x) { return x.art === 'check'; });
      var kom = (c.case_work || []).filter(function (x) { return x.art === 'kommentar'; }).sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); });
      var felder = ['Name', 'Firma', 'Strasse', 'PLZ', 'Ort', 'Telefon', 'E-Mail', 'Fahrzeug', 'FIN', 'km', 'Inspektion', 'Kaufdatum'].filter(function (x) { return f[x]; });
      var d = dialog(esc(c.titel),
        '<p style="margin:0 0 10px">' + stBadge(c) + ' <span class="crm-badge">' + esc(pName(c.partner_id)) + '</span> <span class="dash-meta">angelegt ' + fmtD(c.angelegt) + (c.faellig ? ' · fällig ' + fmtD(c.faellig) : '') + '</span></p>' +
        (felder.length ? '<div class="crm-facts">' + felder.map(function (x) { return fact(x, f[x]); }).join('') + '</div>' : '') +
        (checks.length ? '<div class="crm-sub">Checkliste</div><ul class="crm-work">' + checks.map(function (x) { return '<li>' + (x.erledigt ? '✅ ' : '⬜ ') + esc(x.text) + '</li>'; }).join('') + '</ul>' : '') +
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

  /* Öffentliche Schnittstelle für index.html */
  window.AMCRM = {
    show: function (which) { if (which === 'kanban') renderKanban(); else renderCustomers(); },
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
