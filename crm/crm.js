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

  /* Kommentare aus Trello lesbar machen (E-Mail-Verläufe, @-Erwähnungen, Trello-Markdown).
   * Alles wird zuerst escaped, danach nur feste Muster in eigenes HTML verwandelt. */
  var KM_ZITAT = [
    /^[ \t]*Am .{4,120}?schrieb\b.*$/im,
    /^[ \t]*On .{4,120}?wrote:.*$/im,
    /^[ \t]*-{2,}\s*(Ursprüngliche Nachricht|Original Message|Weitergeleitete Nachricht|Forwarded message)\s*-*.*$/im,
    /^[ \t]*(Von|From)[ \t]*:.*\n(?:.*\n){0,3}?[ \t]*(Gesendet|Sent|Datum|Date|An|To|Betreff|Subject)[ \t]*:/im,
    /^[ \t]*>/m
  ];
  var KM_RAUSCHEN = /^[ \t]*(Gesendet mit der mobilen Mail App|Von meinem (iPhone|iPad|Smartphone|Samsung.*) gesendet|Gesendet von meinem .*|Sent from my .*|Gesendet von Outlook.*|Get Outlook for .*|Diese Nachricht wurde von meinem .* gesendet\.?)[ \t]*$/gim;
  function kmSauber(t) {
    return String(t == null ? '' : t)
      .replace(/\r/g, '').replace(/[​‌‍⁠﻿]/g, '').replace(/ /g, ' ')
      .replace(/\\([<>\[\]_*#-])/g, '$1')
      .replace(/<?\[([^\]\n]{1,200})\]\(mailto:[^)\s]+(?:\s+"[^"]*")?\)\\?>?/g, '<$1>')
      .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g, function (m, txt, url) { return txt === url ? url : txt + ' (' + url + ')'; })
      .replace(KM_RAUSCHEN, '')
      .replace(/^[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  function kmTeilen(t) {
    var pos = -1;
    KM_ZITAT.forEach(function (re) { var m = re.exec(t); if (m && (pos < 0 || m.index < pos)) pos = m.index; });
    if (pos < 0) return { neu: t, zitat: '' };
    return { neu: t.slice(0, pos).trim(), zitat: t.slice(pos).trim() };
  }
  function kmKopf(z) {
    var f = function (re) { var m = re.exec(z); return m ? m[1].replace(/<[^>]*>|"/g, '').replace(/\s+/g, ' ').trim() : ''; };
    return {
      von: f(/^[ \t]*(?:Von|From)[ \t]*:[ \t]*(.+)$/im) || f(/^[ \t]*Am .{4,60}? (?:um .{4,8} )?schrieb[ \t]+(.+?)[:]?$/im),
      betreff: f(/^[ \t]*(?:Betreff|Subject)[ \t]*:[ \t]*(.+)$/im)
    };
  }
  // escaped Text -> HTML mit fett, Links und @-Erwähnungen
  function kmZeilen(t) {
    return esc(t)
      .replace(/\*\*([^*\n]{1,200})\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])@([a-z0-9_]{3,40})\b/gi, function (m, vor, n) { return vor + '<span class="km-at">' + (n.toLowerCase() === 'board' ? 'an alle' : '@' + n) + '</span>'; })
      .replace(/https?:\/\/[^\s<>"')]+/g, function (u) { return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + (u.length > 50 ? u.slice(0, 47) + '…' : u) + '</a>'; })
      .replace(/^[ \t]*[-•*][ \t]+/gm, '• ');
  }
  // Volle Darstellung eines Kommentars (Popup, Verlauf)
  function komHTML(text) {
    var t = kmSauber(text), ki = /^🤖\s*KI-Prüfung:?\s*/.test(t);
    if (ki) t = t.replace(/^🤖\s*KI-Prüfung:?\s*/, '');
    var s = kmTeilen(t), kopf = s.zitat ? kmKopf(s.zitat) : null, mail = !!(kopf && (kopf.von || kopf.betreff));
    var neu = s.neu, zitat = s.zitat;
    if (!neu && zitat) { // nur eingefügte Mail: Kopfzeilen weg, Inhalt zeigen
      var body = zitat.replace(/^(?:[ \t]*(?:Am .{4,120}?schrieb.*|(?:Von|From|Gesendet|Sent|Datum|Date|An|To|Cc|Betreff|Subject)[ \t]*:.*)?\n)+/i, '');
      var weiter = kmTeilen(body.replace(/^\s+/, '')); neu = weiter.neu; zitat = weiter.zitat;
    }
    var badges = (ki ? '<span class="km-tag ki">KI-Prüfung</span>' : '') + (mail ? '<span class="km-tag mail">E-Mail</span>' : '') +
      (kopf && kopf.betreff ? '<span class="km-betreff">' + esc(kopf.betreff) + '</span>' : '');
    var lang = neu.length > 450 || neu.split('\n').length > 8;
    return '<div class="km">' + (badges ? '<div class="km-kopf">' + badges + '</div>' : '') +
      (neu ? '<div class="km-text' + (lang ? ' zu' : '') + '">' + kmZeilen(neu) + '</div>' + (lang ? '<button type="button" class="km-mehr">Ganzen Text anzeigen</button>' : '') : '') +
      (zitat ? '<details class="km-zitat"><summary>' + (mail ? 'Vorherige E-Mail' + (kopf.von ? ' von ' + esc(kopf.von) : '') : 'Zitierter Text') + '</summary><div class="km-text">' + kmZeilen(kmSauber(zitat)) + '</div></details>' : '') + '</div>';
  }
  // Kurzfassung als einfacher Text (Vorschauen, Tooltips)
  function komKurz(text, n) {
    var t = kmSauber(text).replace(/^🤖\s*KI-Prüfung:?\s*/, 'KI-Prüfung: '), s = kmTeilen(t), x = s.neu || s.zitat;
    x = x.replace(/\*\*/g, '').replace(/(^|\s)@board\b/gi, '$1').replace(/\s+/g, ' ').trim();
    return n && x.length > n ? x.slice(0, n - 1) + '…' : x;
  }
  // gleiche Kommentare (z. B. doppelt eingefügte Mails) nur einmal zeigen
  function komEinmal(liste) {
    var ges = {};
    return liste.filter(function (x) { var k = komKurz(x.text).toLowerCase().replace(/[^a-z0-9äöüß]/g, '').slice(0, 300); if (!k) return true; if (ges[k]) { ges[k].doppelt = (ges[k].doppelt || 1) + 1; return false; } ges[k] = x; return true; });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.km-mehr, .km-zitat > summary');
    if (!b) return;
    e.stopPropagation();
    if (b.classList.contains('km-mehr')) { var tx = b.previousElementSibling; var zu = tx.classList.toggle('zu'); b.textContent = zu ? 'Ganzen Text anzeigen' : 'Weniger anzeigen'; }
  }, true);
  var KCOLS = ['Offen', 'Diese Woche', 'In Arbeit', 'Warten', 'Erledigt'];
  var BEREICHE = ['Büro', 'Lager', 'Werkstatt', 'Fuhrpark', 'Partner', 'IT', 'Vertrieb'];
  var state = { filter: 'alle', q: '', sel: null, partners: {}, tasks: [], chan: null, lastSync: '' };

  function client() {
    if (sb) return sb;
    if (!CFG.url || !CFG.anonKey || !window.supabase) return null;
    sb = window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, detectSessionInUrl: true } });
    sb.auth.onAuthStateChange(function (ev) {
      if (ev === 'PASSWORD_RECOVERY') return setTimeout(newPassword, 300);
      if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') { rechteCache = { mail: null, p: null }; rerender(); if (window.onCrmAuth) window.onCrmAuth(ev); }
    });
    return sb;
  }
  var current = null;

  /* Rechte pro E-Mail: Tabelle crm_rechte, gepflegt im Admin-Bereich, durchgesetzt per RLS
   * (supabase/migrations/010_rechte.sql). Hier nur fürs Ein-/Ausblenden der Menüpunkte. */
  var RECHTE = [['plz', 'PLZ-Karte', 'Werkstattsuche'], ['dashboard', 'Dashboard', 'Offene Karten, Auswertung'], ['customers', 'Kunden', 'Kundenkonten lesen und bearbeiten'],
    ['schnellaktionen', 'Anrufen / E-Mail', 'Knöpfe im Kundenkonto'], ['werkstaetten', 'Werkstätten', 'Anlegen und bearbeiten'], ['cases', 'Fallübersicht', 'Fälle auf der Karte'], ['tour', 'Tourenplaner', 'Touren planen']];
  var rechteCache = { mail: null, p: null };
  // null = nicht im CRM angemeldet, sonst Liste der Rechte (Admins: alle + 'admin')
  function meineRechte() {
    var c = client(); if (!c) return Promise.resolve(null);
    return c.auth.getSession().then(function (r) {
      var s = r.data && r.data.session;
      if (!s) { rechteCache = { mail: null, p: null }; return null; }
      var mail = String(s.user.email || '').toLowerCase();
      if (rechteCache.mail !== mail || !rechteCache.p) {
        rechteCache = { mail: mail, p: c.rpc('meine_rechte').then(function (x) { if (x.error) { rechteCache.p = null; throw x.error; } return x.data || []; }) };
      }
      return rechteCache.p;
    });
  }
  function hatRecht(r) { return meineRechte().then(function (l) { return !!l && l.indexOf(r) >= 0; }).catch(function () { return false; }); }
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
  function rerender() { if (current === 'customers') renderCustomers(); else if (current === 'kanban') renderKanban(); else if (current === 'werkstaetten') renderWerkstaetten(); else if (current === 'rechte') renderRechteSeite(); else if (current === 'wiedervorlagen') renderWiedervorlagen(); }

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
        '<p class="dash-hint" id="' + id + '-hint">Melde dich mit deiner E-Mail und deinem CRM-Passwort an. Welche Bereiche du danach siehst, legt der Admin fest.</p>' +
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
          : 'Melde dich mit deiner E-Mail und deinem CRM-Passwort an. Welche Bereiche du danach siehst, legt der Admin fest.';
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
      sb.from('cases').select('titel,liste,status,archiviert,faellig_erledigt').is('customer_id', null).eq('archiviert', false).eq('status', 'offen').limit(5000)
    ]).then(function (r) {
      (r[0].data || []).forEach(function (p) { state.partners[p.id] = p.name; });
      state.lastSync = r[1].data ? r[1].data.value : '';
      state.inboxCount = (r[2].data || []).filter(istOffen).length;
    });
  }
  var pName = function (id) { return state.partners[id] || ''; };
  var stBadge = function (c) {
    // Farbe nach den Regeln der Seite „Fälle“: nur wirklich offene Karten blau/gelb
    var cls = istOffen(c) ? (/eingang|neu/i.test(c.liste || '') ? 'amber' : 'blue')
      : c.status === 'geschlossen' ? '' : (c.status === 'erledigt' || c.faellig_erledigt || AUS_LISTE.test(c.liste || '')) ? 'ok' : '';
    return '<span class="crm-badge ' + cls + '">' + esc(c.liste || c.status) + (c.archiviert ? ' · archiviert' : '') + '</span>';
  };

  function renderCustomers() {
    current = 'customers';
    needLogin('crm-customers', 'Kundenkonten', 'CRM').then(function (ok) {
      if (!ok) return false;
      return meineRechte().catch(function () { return []; }).then(function (l) {
        if (l && l.indexOf('customers') >= 0) return true;
        shell('crm-customers', l && l.length ? 'Kundenkonten' : 'Kein Zugriff', 'CRM', '<div class="dash-panel crm-login"><div class="dash-panel-title">Kein Zugriff</div><p class="dash-hint">' +
          (l && l.length ? 'Für deine E-Mail sind die Kundenkonten nicht freigeschaltet.' : 'Für deine E-Mail ist noch kein Menüpunkt freigeschaltet.') + ' Freigaben vergibt der Admin im Admin-Bereich.</p></div>');
        userLine('crm-customers');
        return false;
      });
    }).then(function (ok) {
      if (!ok) return;
      shell('crm-customers', 'Kundenkonten', 'CRM',
        '<div id="crm-stats"></div>' +
        '<div class="crm-layout"><section class="dash-panel crm-lst"><div class="crm-lh"><input type="search" class="crm-input" id="crm-q" placeholder="Name, PLZ, Ort, Telefon, FIN" aria-label="Kunden suchen" value="' + esc(state.q) + '">' +
        '<div class="crm-seg" id="crm-tabs"></div></div><div class="crm-lc" id="crm-lc"></div><div class="crm-list" id="crm-list"><div class="dash-empty">Wird geladen …</div></div></section>' +
        '<div id="crm-detail"><div class="dash-panel"><div class="dash-empty">Wird geladen …</div></div></div></div>');
      var t; $('crm-q').addEventListener('input', function (e) { clearTimeout(t); t = setTimeout(function () { state.q = e.target.value.trim(); loadList(); }, 250); });
      loadMeta().then(function () { userLine('crm-customers'); tabs(); loadList(); if (state.sel) showCustomer(state.sel); dubLaden(true).then(function () { if ($('crm-tabs')) tabs(); }).catch(function () {}); });
      loadStats().then(function (S) { var el = $('crm-stats'); if (el) { el.innerHTML = crmStatsHTML(S); } }).catch(function () {});
    });
  }
  function tabs() {
    var T = [['alle', 'Alle'], ['offen', 'Offen'], ['inbox', 'Ohne Konto', state.inboxCount], ['dubletten', 'Dubletten', state.dubCount]];
    $('crm-tabs').innerHTML = T.map(function (x) { return '<button type="button" class="crm-tab' + (state.filter === x[0] ? ' on' : '') + '" data-f="' + x[0] + '">' + x[1] + (x[2] != null ? '<span class="n">' + x[2] + '</span>' : '') + '</button>'; }).join('');
    $('crm-tabs').onclick = function (e) { var b = e.target.closest('[data-f]'); if (!b) return; state.filter = b.dataset.f; tabs(); loadList(); };
  }
  function ilikeOr(cols, q) { var s = '*' + q.replace(/[,()*]/g, ' ') + '*'; return cols.map(function (c) { return c + '.ilike.' + s; }).join(','); }

  function loadList() {
    var list = $('crm-list'); if (!list) return;
    var q = state.q;
    var lc = $('crm-lc'); if (lc) lc.textContent = '';
    if (state.filter === 'dubletten') return dubListe(list);
    if (state.filter === 'inbox') {
      var qq = sb.from('cases').select('id,titel,liste,status,angelegt,partner_id,felder,archiviert,faellig_erledigt').is('customer_id', null).eq('archiviert', false).eq('status', 'offen').order('angelegt', { ascending: false }).limit(200);
      if (q) qq = qq.or(ilikeOr(['titel', 'beschreibung'], q));
      return qq.then(function (r) {
        if (r.error) { list.innerHTML = '<div class="dash-error">' + esc(r.error.message) + '</div>'; return; }
        var karten = (r.data || []).filter(istOffen);
        if (lc) lc.textContent = karten.length + ' offene Karten ohne Kundenkonto';
        list.innerHTML = karten.map(function (c) {
          return '<button type="button" class="crm-item" data-case="' + esc(c.id) + '"><b>' + esc(c.titel) + '</b><span>' + esc(pName(c.partner_id)) + ' · ' + fmtD(c.angelegt) + '</span></button>';
        }).join('') || '<div class="dash-empty">Alle offenen Karten haben ein Kundenkonto.</div>';
      });
    }
    var base = sb.from('customer_overview').select('id,kunden_nr,name,firma,plz,ort,faelle,offen,letzte_aktivitaet', { count: 'exact' }).order('letzte_aktivitaet', { ascending: false, nullsFirst: false }).limit(150);
    var finIds = Promise.resolve(null);
    if (q) {
      base = base.or(ilikeOr(['name', 'firma', 'plz', 'ort', 'telefon', 'email'], q));
      if (q.length >= 4) finIds = sb.from('vehicles').select('customer_id').ilike('fin', '*' + q.replace(/[,()*]/g, '') + '*').limit(50).then(function (r) { return (r.data || []).map(function (v) { return v.customer_id; }); });
    }
    // „Offen“ nach den Regeln der Seite „Fälle“ (nicht über die Spalte offen der Datenbank-Sicht)
    var offenP = offeneFaelle();
    if (state.filter === 'offen') { var basis = base; base = offenP.then(function (o) { var ids = Object.keys(o); return ids.length ? basis.in('id', ids) : { data: [], count: 0 }; }); }
    Promise.all([base, finIds, offenP]).then(function (r) {
      var OF = r[2];
      if (r[0].error) { list.innerHTML = '<div class="dash-error">' + esc(r[0].error.message) + '</div>'; return; }
      var gesamt = r[0].count, rows = r[0].data || [], extra = (r[1] || []).filter(function (id) { return !rows.some(function (x) { return x.id === id; }); });
      if (state.filter === 'offen') extra = extra.filter(function (id) { return OF[id]; });
      var more = extra.length ? sb.from('customer_overview').select('id,kunden_nr,name,firma,plz,ort,faelle,offen,letzte_aktivitaet').in('id', extra) : Promise.resolve({ data: [] });
      return more.then(function (m) {
        rows = (m.data || []).concat(rows);
        var ids = rows.map(function (k) { return k.id; });
        return Promise.all([
          ids.length ? sb.from('vehicles').select('customer_id,modell').in('customer_id', ids).order('aktualisiert', { ascending: false }) : { data: [] }
        ]).then(function (x) {
          var fz = {}, ue = {};
          (x[0].data || []).forEach(function (v) { if (v.modell && !fz[v.customer_id]) fz[v.customer_id] = v.modell; });
          rows.forEach(function (k) { var o = OF[k.id] || []; k.offen = o.length; if (o.some(fallUeber)) ue[k.id] = 1; });
          var n = Math.max(gesamt || 0, rows.length);
          if (lc) lc.textContent = nf(n) + (q ? ' Treffer' : (state.filter === 'offen' ? ' Kunden mit offenem Fall' : ' Kunden')) + (n > rows.length ? ' · die ' + rows.length + ' zuletzt aktiven' : ' · zuletzt aktiv zuerst');
          list.innerHTML = rows.map(function (k) {
            var pill = ue[k.id] ? '<span class="crm-badge red">überfällig</span>' : k.offen ? '<span class="crm-badge blue">' + k.offen + ' offen</span>' : '<span class="crm-badge">' + k.faelle + (k.faelle === 1 ? ' Fall' : ' Fälle') + '</span>';
            return '<button type="button" class="crm-item crm-row' + (k.id === state.sel ? ' on' : '') + '" data-cust="' + k.id + '"><b>' + esc(k.name || k.firma || 'Ohne Namen') + '</b><time>' + esc(rel(k.letzte_aktivitaet)) + '</time><span>' +
              esc([[k.plz, k.ort].filter(Boolean).join(' '), fz[k.id]].filter(Boolean).join(' · ') || '–') + '</span>' + pill + '</button>';
          }).join('') || '<div class="dash-empty">Keine Treffer.</div>';
          // Rechte Seite nie leer: ohne Auswahl (oder wenn die Auswahl nicht mehr in der Liste ist) den ersten Kunden zeigen
          if (rows.length && !rows.some(function (k) { return k.id === state.sel; })) showCustomer(rows[0].id, true);
          else if (!rows.length) { var d = $('crm-detail'); if (d) d.innerHTML = '<div class="dash-panel"><div class="dash-empty">Kein Kunde gefunden.</div></div>'; }
        });
      });
    });
  }

  // Wie auf der Seite „Fälle“ (index.html) und in crm_stats: offen = Karte mit PLZ im Titel, nicht archiviert,
  // nicht als erledigt abgehakt und nicht in einer ausgeschlossenen Liste (Erledigt, Fertig, Storniert …)
  var AUS_LISTE = /erledigt|fertig|storniert|gesperrt|keine\s*r(ü|ue)ckmeldung|keine\s*reaktion|kb\s*an\s*kd|abgelehnt|rechnung\s*schreiben/i;
  function istOffen(c) {
    return c.status === 'offen' && !c.archiviert && !c.faellig_erledigt && /\b\d{5}\b/.test(c.titel || '') && !AUS_LISTE.test(c.liste || '');
  }
  // Offene Fälle je Kunde (für Liste, Filter „Offen“ und Kennzeichnung), 2 Minuten zwischengespeichert
  var offenCache = null;
  function offeneFaelle() {
    if (offenCache && Date.now() - offenCache.t < 120000) return offenCache.p;
    var p = sb.from('cases').select('customer_id,titel,liste,status,archiviert,faellig,faellig_erledigt,angelegt').eq('status', 'offen').eq('archiviert', false).not('customer_id', 'is', null).limit(5000).then(function (r) {
      if (r.error) throw r.error;
      var m = {};
      (r.data || []).forEach(function (c) { if (istOffen(c)) (m[c.customer_id] = m[c.customer_id] || []).push(c); });
      return m;
    }).catch(function () { offenCache = null; return {}; });
    offenCache = { t: Date.now(), p: p };
    return p;
  }
  // Wie im Dashboard: überfällig = Fälligkeit überschritten oder seit 6+ Wochen im System
  function fallUeber(c) {
    var jetzt = Date.now();
    if (c.faellig && new Date(c.faellig).getTime() < jetzt) return true;
    return !!c.angelegt && jetzt - new Date(c.angelegt).getTime() >= 42 * 864e5;
  }
  function rel(iso) {
    if (!iso) return '';
    var t = Math.floor((Date.now() - new Date(iso).getTime()) / 864e5);
    if (isNaN(t)) return '';
    if (t < 1) return 'heute';
    if (t < 14) return 'vor ' + t + ' T';
    if (t < 63) return 'vor ' + Math.round(t / 7) + ' W';
    if (t < 365) return 'vor ' + Math.round(t / 30.4) + ' M';
    return 'vor ' + Math.floor(t / 365) + ' J';
  }
  var STEPS = ['Neu', 'Terminiert', 'In Bearbeitung', 'Warten', 'Erledigt'];
  function stepOf(c) {
    if (!istOffen(c)) return 4;
    var l = String(c.liste || '').toLowerCase();
    if (/warte|ersatzteil|rückmeld|ruckmeld|schwebend/.test(l)) return 3;
    if (/termin|tour|runde|\bkw\s?\d|\d{1,2}\.\d{1,2}/.test(l)) return 1;
    if (/neu|eingang|anfrage/.test(l)) return 0;
    return 2;
  }
  var tage = function (a, b) { return Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a)) / 864e5)); };
  var nummer = function (v) { var m = String(v || '').replace(/\./g, '').match(/\d+/); return m ? +m[0] : null; };

  function showCustomer(id, still) {
    state.sel = id;
    document.querySelectorAll('#crm-list .crm-item').forEach(function (b) { b.classList.toggle('on', b.dataset.cust === id); });
    var box = $('crm-detail'); if (!box) return;
    box.innerHTML = '<div class="dash-panel"><div class="dash-empty">Wird geladen …</div></div>';
    Promise.all([
      sb.from('customers').select('*').eq('id', id).single(),
      sb.from('vehicles').select('*').eq('customer_id', id).order('aktualisiert', { ascending: false }),
      sb.from('cases').select('id,titel,liste,status,archiviert,faellig_erledigt,angelegt,letzte_aktivitaet,faellig,url,partner_id,zuordnung,felder,customer_id,case_work(id,art,text,erledigt,datum,autor),case_parts(id,teil,menge,status,lf,re,umlagerung,satz,datum),crm_wiedervorlagen(case_id,aufgabe,faellig,wer)').eq('customer_id', id).order('angelegt', { ascending: false }),
      sb.from('crm_verlauf').select('*').eq('customer_id', id).order('erstellt', { ascending: false }).limit(300)
    ]).then(function (r) {
      if (state.sel !== id) return;
      if (r[0].error) { box.innerHTML = '<div class="dash-panel"><div class="dash-error">' + esc(r[0].error.message) + '</div></div>'; return; }
      var k = r[0].data, vs = fahrzeuge(r[1].data || []), cs = r[2].data || [], vl = r[3].data || [];
      state.cust = k;
      var name = k.name || k.firma || 'Ohne Namen';
      var offene = cs.filter(istOffen);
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

      // Kilometerstand je Fall (aus den Kartenfeldern)
      var km = cs.slice().reverse().map(function (c) { return [new Date(c.angelegt), nummer((c.felder || {}).km)]; }).filter(function (x) { return x[1] != null && x[1] < 500000; });

      var kmJahr = km.length >= 2 ? Math.round((km[km.length - 1][1] - km[0][1]) / Math.max(0.25, (km[km.length - 1][0] - km[0][0]) / 315576e5)) : null;
      var ue = akt && offene.length ? fallUeber(akt) : false;
      var ohneBew = akt && offene.length ? tage(akt.letzte_aktivitaet || akt.angelegt) : null;
      var aktKom = akt ? (akt.case_work || []).filter(function (w) { return w.art === 'kommentar'; }).sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); })[0] : null;
      var mm = function (iso) { var d = new Date(iso); return isNaN(d) ? '' : ('0' + (d.getMonth() + 1)).slice(-2) + '.' + d.getFullYear(); };
      var chips = [[k.plz, k.ort].filter(Boolean).join(' '), cs.length > 1 ? 'Stammkunde · ' + cs.length + ' Fälle' : 'Neukunde', partner ? kurz(partner) : '', seit ? 'seit ' + mm(seit) : '', k.manuell ? 'von Hand gepflegt' : ''].filter(Boolean);

      box.innerHTML =
        '<div class="ak-card ak-top"><div><div class="ak-lab">Kunde ' + esc(k.kunden_nr) + '</div><h2 class="ak-name">' + esc(name) + '</h2>' +
        '<div class="ak-chips">' + chips.map(function (c) { return '<span>' + esc(c) + '</span>'; }).join('') + '</div></div>' +
        '<div class="ak-acts"><div class="qa-btns" hidden><button type="button" class="qa-tel" data-qa="tel">Anrufen</button><button type="button" class="qa-wa" data-qa="wa" hidden>WhatsApp</button>' + (k.email ? '<a class="qa-mail" id="qa-mail-direkt" href="mailto:' + esc(encodeURIComponent(k.email).replace(/%40/g, '@')) + '">E-Mail</a><button type="button" class="qa-mail qa-vorlage" data-qa="mail" title="E-Mail mit Vorlage">Mit Vorlage</button>' : '<button type="button" class="qa-mail" data-qa="mail">E-Mail</button>') + '</div>' +
        '<button type="button" class="crm-btn2" id="crm-edit">Bearbeiten</button>' +
        (akt && akt.url ? '<a class="ak-btn" href="' + esc(akt.url) + '" target="_blank" rel="noopener">In Trello öffnen ↗</a>' : '') + '</div></div>' +
        (akt ? (offene.length ?
          '<div class="ak-card ak-akt' + (ue ? ' ue' : '') + '"><div class="ak-ah"><div><div class="ak-lab">Aktueller Fall' + (ue ? ' · überfällig' : '') + (offene.length > 1 ? ' · ' + offene.length + ' offen' : '') + '</div>' +
            '<h3><button type="button" class="ak-lnk ak-akt-t" data-case="' + esc(akt.id) + '">' + esc(akt.titel) + '</button></h3></div><span class="crm-badge ' + (ue ? 'red' : 'blue') + '">' + esc(akt.liste || akt.status) + '</span></div>' +
            '<ol class="ak-steps">' + STEPS.map(function (s, i) { return '<li class="' + (i < step ? 'done' : i === step ? 'now' : '') + '">' + s + '</li>'; }).join('') + '</ol>' +
            '<div class="ak-facts">' + fct('Trello-Board', esc(kurz(pName(akt.partner_id)))) + fct('Angelegt', fmtD(akt.angelegt)) +
              '<div class="' + (ohneBew >= 7 ? 'r' : '') + '"><div class="am-sub" style="margin:0">Ohne Bewegung</div><b>' + (ohneBew ? ohneBew + (ohneBew === 1 ? ' Tag' : ' Tage') : 'heute') + '</b></div>' +
              fct('Letzter Eintrag', aktKom ? '<span title="' + esc(komKurz(aktKom.text, 500)) + '">' + esc(komKurz(aktKom.text, 60)) + '</span>' : '') + '</div></div>'
          : '<div class="ak-card ak-akt"><div class="ak-ah"><div><div class="ak-lab">Kein offener Fall</div><h3 class="ak-akt-leer">Letzter Fall: <button type="button" class="ak-lnk" data-case="' + esc(akt.id) + '">' + esc(akt.titel) + '</button></h3></div>' + stBadge(akt) + '</div></div>') : '') +
        (WIEDERVORLAGEN_AN && offene.length ? '<div class="wv-kunde">' + offene.map(function (c) { return '<div class="wv-fall"><div class="wv-titel">Nächster Schritt' + (offene.length > 1 ? ' · ' + esc(c.titel) : '') + '</div><div data-wv="' + esc(c.id) + '"></div></div>'; }).join('') + '</div>' : '') +
        '<div class="ak-cols"><aside>' +
          '<div class="ak-card"><h3>Kontakt</h3><dl>' +
            (k.telefon ? '<div><dt>Telefon</dt><dd>' + (tel ? '<a href="tel:' + esc(tel) + '">' + esc(k.telefon) + '</a>' : esc(k.telefon)) + '</dd></div>' : '') +
            (k.email ? '<div><dt>E-Mail</dt><dd><a href="mailto:' + esc(k.email) + '">' + esc(k.email) + '</a></dd></div>' : '') +
            (adr ? '<div><dt>Adresse</dt><dd>' + esc(adr) + ' · <a href="https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(adr) + '" target="_blank" rel="noopener">Route</a></dd></div>' : '') +
            (k.firma && k.name ? dl('Firma', k.firma) : '') + dl('Servicepartner', partner) + '</dl></div>' +
          '<div class="ak-card"><h3>' + (vs.length > 1 ? 'Fahrzeuge (' + vs.length + ')' : 'Fahrzeug') + '</h3>' + (vs.length ? vs.map(function (v, i) {
            return (i === 2 ? '<details class="ak-more"><summary>' + (vs.length - 2) + ' weitere</summary>' : '') + '<div class="ak-veh"><b>' + esc(v.modell || 'Fahrzeug') + '</b>' + (v.fin ? '<span class="fin">' + esc(v.fin) + '</span>' : '') + '</div><dl>' +
              (v.km ? '<div><dt>Kilometerstand</dt><dd>' + esc(v.km + (/km/i.test(v.km) ? '' : ' km')) + (i === 0 && kmJahr > 0 ? ' <span class="fin">≈ ' + nf(kmJahr) + ' km/Jahr</span>' : '') + '</dd></div>' : '') +
              dl('Inspektion', v.inspektion) + dl('Kaufdatum', v.kaufdatum) + '</dl>'; }).join('') + (vs.length > 2 ? '</details>' : '') : '<p class="am-sub">Keins erfasst.</p>') + '</div>' +
        '</aside><section class="ak-card ak-main">' +
          '<div class="ak-tabs" role="tablist"><button type="button" data-t="faelle" class="on">Fälle <small>' + cs.length + '</small></button><button type="button" data-t="verlauf">Verlauf</button><button type="button" data-t="teile">Ersatzteile <small>' + teile.length + '</small></button><button type="button" data-t="notiz">Notizen</button></div>' +
          '<div data-p="faelle">' + (cs.length ? cs.map(function (c, i) { return fallZeile(c, i === 0); }).join('') : '<p class="am-sub">Noch keine Fälle.</p>') + '</div>' +
          '<div data-p="verlauf" hidden id="crm-verlauf"></div>' +
          '<div data-p="teile" hidden>' + teileHTML(teile) + '</div>' +
          '<div data-p="notiz" hidden>' + (k.notiz ? '<div class="crm-note">' + esc(k.notiz) + '</div>' : '<p class="am-sub">Noch keine Notiz.</p>') + '<button type="button" class="crm-btn2" id="crm-edit2">Notiz bearbeiten</button></div>' +
        '</section></div>';
      $('crm-edit').onclick = $('crm-edit2').onclick = function () { editCustomer(k); };
      var neuLaden = function () { if (state.sel === id) showCustomer(id); };
      if (WIEDERVORLAGEN_AN) offene.forEach(function (c) { wvBox(box.querySelector('[data-wv="' + c.id.replace(/"/g, '') + '"]'), c, eins(c.crm_wiedervorlagen), neuLaden); });
      var ctx = { k: k, v: v0, akt: akt, teil: teile.length ? teile[0].t.teil : '', termin: akt && akt.faellig ? new Date(akt.faellig).toLocaleString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '', nachher: neuLaden };
      // Schnellaktionen nur mit Recht „Anrufen / E-Mail“ (Admin-Bereich)
      hatRecht('schnellaktionen').then(function (ja) { var qb = box.querySelector('.qa-btns'); if (qb && ja) qb.hidden = false; });
      box.querySelector('.qa-btns').onclick = function (e) { var b = e.target.closest('[data-qa]'); if (b) schnell(b.dataset.qa, ctx); };
      // E-Mail: Klick öffnet direkt das Mailprogramm des Computers (mailto), Vermerk im Verlauf
      var md = $('qa-mail-direkt'); if (md) md.addEventListener('click', function () { verlauf({ customer_id: k.id, case_id: akt ? akt.id : null, art: 'nachricht', text: 'E-Mail an ' + k.email + ' geöffnet' }); });
      var ev = zeitleiste(cs, vl), tlBox = $('crm-verlauf');
      var tlZeichnen = function () { tlBox.innerHTML = tlHTML(ev); };
      tlZeichnen();
      tlBox.onclick = function (e) {
        var f = e.target.closest('[data-tf]'); if (f) { tlAus[f.dataset.tf] = !tlAus[f.dataset.tf]; return tlZeichnen(); }
        var c = e.target.closest('[data-case]'); if (c) openCase(c.dataset.case, neuLaden);
      };
      box.querySelector('.ak-tabs').onclick = function (e) {
        var b = e.target.closest('[data-t]'); if (!b) return;
        box.querySelectorAll('.ak-tabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
        box.querySelectorAll('[data-p]').forEach(function (p) { p.hidden = p.dataset.p !== b.dataset.t; });
      };
      if (!still && window.innerWidth < 860 && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      box.querySelectorAll('.ak-lnk[data-case]').forEach(function (b) { b.addEventListener('click', function () { openCase(b.dataset.case, neuLaden); }); });
      box.querySelectorAll('.ak-ch').forEach(function (b) { b.addEventListener('click', function (e) { if (e.target.closest('a')) return; b.parentNode.classList.toggle('open'); }); });
    });
  }
  // Ein Fall als aufklappbare Zeile im Reiter „Fälle“
  function fallZeile(c, offen) {
    var koms = (c.case_work || []).filter(function (x) { return x.art === 'kommentar'; }).sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); });
    var w = (c.case_work || []).filter(function (x) { return x.art === 'check' && x.erledigt; });
    var tl = {}; (c.case_parts || []).forEach(function (t) { tl[t.teil] = (tl[t.teil] || 0) + (t.menge || 1); });
    var tn = Object.keys(tl);
    return '<div class="ak-fall' + (offen ? ' open' : '') + '"><button type="button" class="ak-ch"><time>' + fmtD(c.angelegt) + '</time><b>' + esc(c.titel) + '<small>' + esc(kurz(pName(c.partner_id))) + '</small></b>' + stBadge(c) + '<i aria-hidden="true">›</i></button>' +
      '<div class="ak-cb">' +
      (koms.length ? '<ul class="ak-work">' + komEinmal(koms).slice(0, 5).map(function (x) { return '<li>' + esc(komKurz(x.text, 400)) + '<small>' + esc(x.autor || '') + (x.autor ? ' · ' : '') + fmtD(x.datum) + '</small></li>'; }).join('') + '</ul>' + (koms.length > 5 ? '<p class="am-sub">… ' + (koms.length - 5) + ' ältere Kommentare</p>' : '') : '') +
      (w.length ? '<ul class="ak-checks">' + w.slice(0, 8).map(function (x) { return '<li>' + esc(x.text) + '</li>'; }).join('') + '</ul>' : '') +
      (tn.length ? '<div class="ak-parts">' + tn.map(function (n) { return '<span>' + esc(n) + (tl[n] > 1 ? ' ' + tl[n] + '×' : '') + '</span>'; }).join('') + '</div>' : '') +
      (!koms.length && !w.length && !tn.length ? '<p class="am-sub">Noch keine Einträge.</p>' : '') +
      '<div class="ak-cl"><button type="button" class="ak-lnk" data-case="' + esc(c.id) + '">Alle Details</button>' + (c.url ? '<a href="' + esc(c.url) + '" target="_blank" rel="noopener">In Trello öffnen ↗</a>' : '') + '</div></div></div>';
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
      koms.slice(0, 3).map(function (x) { return '<div class="crm-case-meta" style="margin-top:6px">' + fmtD(x.datum) + ': ' + esc(komKurz(x.text, 200)) + '</div>'; }).join('') +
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

  function openCase(id, nachher, sofortPlanen) {
    sb.from('cases').select('*,case_work(id,art,text,erledigt,datum,autor),case_parts(id,teil,menge,status,lf,re,umlagerung,satz,datum),crm_wiedervorlagen(case_id,aufgabe,faellig,wer)').eq('id', id).single().then(function (r) {
      if (r.error) return;
      var c = r.data, f = c.felder || {};
      var checks = (c.case_work || []).filter(function (x) { return x.art === 'check'; });
      var wv = eins(c.crm_wiedervorlagen), offen = c.status === 'offen' && !c.archiviert;
      var kom = (c.case_work || []).filter(function (x) { return x.art === 'kommentar'; }).sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); });
      var felder = ['Name', 'Firma', 'Strasse', 'PLZ', 'Ort', 'Telefon', 'E-Mail', 'Fahrzeug', 'FIN', 'km', 'Inspektion', 'Kaufdatum'].filter(function (x) { return f[x]; });
      var d = dialog(esc(c.titel),
        '<p style="margin:0 0 10px">' + stBadge(c) + ' <span class="crm-badge">' + esc(pName(c.partner_id)) + '</span> <span class="dash-meta">angelegt ' + fmtD(c.angelegt) + (c.faellig ? ' · fällig ' + fmtD(c.faellig) : '') + '</span></p>' +
        (WIEDERVORLAGEN_AN && (offen || wv) ? '<div class="wv-titel">Nächster Schritt</div><div id="crm-wv-case" style="margin-bottom:12px"></div>' : '') +
        (felder.length ? '<div class="crm-facts">' + felder.map(function (x) { return fact(x, f[x]); }).join('') + '</div>' : '') +
        (checks.length ? '<div class="crm-sub">Checkliste</div><ul class="crm-work">' + checks.map(function (x) { return '<li>' + '' + esc(x.text) + '</li>'; }).join('') + '</ul>' : '') +
        ((c.case_parts || []).length ? '<div class="crm-sub">Ersatzteile</div>' + teileHTML(c.case_parts.slice().sort(function (a, b) { return (b.datum || '').localeCompare(a.datum || ''); }).map(function (t) { return { t: t, c: c }; }), true) : '') +
        (kom.length ? '<div class="crm-sub">Durchgeführte Arbeiten und Verlauf</div><ul class="crm-work">' + komEinmal(kom).map(function (x) { return '<li>' + komHTML(x.text) + '<small>' + esc(x.autor || '') + ' · ' + fmtD(x.datum) + (x.doppelt ? ' · ' + x.doppelt + '× eingetragen' : '') + '</small></li>'; }).join('') + '</ul>' : '') +
        '<details style="margin-top:12px"><summary style="cursor:pointer;font-weight:600;font-size:13px">Kartenbeschreibung</summary><div class="crm-desc">' + esc(c.beschreibung) + '</div></details>' +
        '<div class="crm-acts">' + (c.url ? '<a class="crm-trello" href="' + esc(c.url) + '" target="_blank" rel="noopener">In Trello öffnen ↗</a>' : '') +
        (c.customer_id ? '' : '<button type="button" class="dash-btn" id="crm-new-from">Neues Kundenkonto anlegen</button>') +
        '<button type="button" class="crm-btn2" id="crm-assign">' + (c.customer_id ? 'Anderem Kunden zuordnen' : 'Bestehendem Kunden zuordnen') + '</button></div><div id="crm-assign-box"></div>');
      var nf = $('crm-new-from'); if (nf) nf.onclick = function () { createFromCase(c, d); };
      var wb = $('crm-wv-case');
      if (wb) { wvBox(wb, c, wv, nachher); if (sofortPlanen && !wv) wvForm(wb, c, null, function (ok) { if (ok) { d.close(); if (nachher) nachher(); } else wvBox(wb, c, null, nachher); }); }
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
    if ((el = e.target.closest('#crm-list [data-dub]'))) return dubZeigen(+el.dataset.dub);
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
    var lmax = S.listen.length ? S.listen[0].n : 1;
    var q = sn ? sa / sn : 0;
    return '<div class="am-strip am-card" style="grid-template-columns:repeat(3,minmax(0,1fr))">' +
      stat('Neue Fälle, letzte 30 Tage', nf(neu30) + '<small>Ø ' + nf(Math.round(neu30 / 30 * 7)) + ' pro Woche</small>') +
      stat('Abschlussquote, letzte 12 Monate', (q * 100).toFixed(1).replace('.', ',') + ' %<small>' + nf(sa) + ' von ' + nf(sn) + '</small>') +
      stat('Älter als 3 Monate', nf(S.alter.alt) + '<small>von ' + nf(S.status.offen) + ' offenen Fällen</small>', S.alter.alt ? 'warn' : '') +
      '</div><div class="am-grid">' +
      card('am-w3', 'Fälle je Monat', 'neu angelegt und davon abgeschlossen', fig('am-f-mon', function (s) { columns(s, mon, [COL.blue, BL]); }) + legend([['Neu', COL.blue], ['Davon abgeschlossen', BL]])) +
      card('', 'Neue Fälle je Board', 'letzte 30 Tage', '<table class="am-tab">' + S.partner.slice().sort(function (a, b) { return b.neu30 - a.neu30; }).map(function (p) {
        return '<tr><td>' + esc(kurz(p.name)) + '</td><td>' + nf(p.neu30) + '</td><td>' + nf(p.offen) + ' offen</td></tr>'; }).join('') + '</table>') +
      card('am-w2', 'Wo die offenen Fälle liegen', 'Trello-Listen mit den meisten offenen Karten', rowBars(S.listen.map(function (l) { return [l.liste, l.n]; }), lmax, function () { return '<i style="width:100%;background:' + COL.blue + '"></i>'; })) +
      '</div><p class="am-note">' + standText(S) + '. Es gelten die Regeln der Team-Übersicht: nur Karten mit PLZ im Titel. Offen heißt nicht archiviert, nicht abgehakt und nicht in einer Liste wie Erledigt, Fertig, Storniert, Gesperrt, Keine Rückmeldung, Keine Reaktion, Kb an Kd, Abgelehnt oder Rechnung schreiben. Geschlossen heißt Abbruch- oder Storno-Liste.</p>';
  }
  function crmStatsHTML(S) {
    var stamm = S.verteilung.f2 + S.verteilung.f3 + S.verteilung.f4;
    return '<div class="am-strip am-card">' +
      stat('Kundenkonten', nf(S.kunden)) +
      stat('Stammkunden (2+ Fälle)', nf(stamm) + '<small>' + Math.round(stamm / (S.kunden || 1) * 100) + ' % aller Kunden</small>') +
      // Ø Durchlaufzeit und Karten ohne Kundenkonto: auf Nicks Wunsch entfernt (14.12.)
      '</div>';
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

  /* ------------------------------------------------------------- Werkstätten */
  // Servicepartner-Netz, früher Blatt „Werkstätten“ der Google-Tabelle (supabase/migrations/007_werkstaetten.sql).
  // Die Werkstattsuche auf der PLZ-Karte liest nur noch diese Tabelle.
  var WF = [['status', 'Status / Kontaktart'], ['kundennr', 'Kundennummer'], ['firma', 'Firma'], ['vorname', 'Vorname'], ['nachname', 'Nachname'],
    ['telefon', 'Telefon'], ['mobil', 'Mobil'], ['email', 'E-Mail'], ['fax', 'Fax / Zusatz'], ['strasse', 'Straße'], ['plz', 'PLZ'], ['ort', 'Ort'],
    ['land', 'Land'], ['kundengruppe', 'Kundengruppe']];
  var WSPALTEN = 'id,kundennr,status,firma,vorname,nachname,telefon,mobil,email,fax,strasse,plz,ort,land,kundengruppe,notiz,lat,lon,geo_adresse,aktualisiert,geaendert_von';
  var ws = { rows: [], q: '', f: 'alle', loaded: false };
  // Labels wie in JTL (Kunde → Label hinzufügen); gespeichert als Text „Aktiv, Eingetragen 2L“
  var LABELS = ['Geschlossen', 'Aktiv', 'Auf Nachfrage', 'Email', 'Nur Telefon', 'Eingetragen 2L', 'Kein Interesse', 'Klärung'];
  var labelKey = function (x) { return String(x || '').toLowerCase().replace(/ä/g, 'ae').replace(/[^a-z0-9]/g, ''); };
  var LABEL_ALIAS = { email: 'Email', email2: 'Email', klaerung: 'Klärung', klarung: 'Klärung', eingetragen2l: 'Eingetragen 2L', eingetragen: 'Eingetragen 2L' };
  LABELS.forEach(function (l) { LABEL_ALIAS[labelKey(l)] = l; });
  function labelListe(v) {
    var seen = {}, out = [];
    String(v || '').split(/\s*[,;|]\s*/).forEach(function (x) {
      x = x.trim(); if (!x) return;
      var l = LABEL_ALIAS[labelKey(x)] || x;
      if (!seen[l]) { seen[l] = 1; out.push(l); }
    });
    return out.sort(function (a, b) { var i = LABELS.indexOf(a), j = LABELS.indexOf(b); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
  }
  var hatLabel = function (w, l) { return labelListe(w.status).indexOf(l) >= 0; };
  var wName = function (w) { return w.firma || [w.vorname, w.nachname].filter(Boolean).join(' ') || 'Ohne Namen'; };
  var wAdr = function (w) { return [w.strasse, [w.plz, w.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '); };

  // Alle Zeilen holen (PostgREST liefert höchstens 1000 pro Abfrage)
  function alleWerkstaetten(cols) {
    var out = [];
    var seite = function (von) {
      return sb.from('werkstaetten').select(cols).order('firma', { ascending: true, nullsFirst: false }).range(von, von + 999).then(function (r) {
        if (r.error) throw r.error;
        out = out.concat(r.data || []);
        return (r.data || []).length === 1000 ? seite(von + 1000) : out;
      });
    };
    return seite(0);
  }

  function loadWerkstaettenFuerSuche() {
    var c = client(); if (!c) return Promise.resolve(null);
    return c.auth.getSession().then(function (r) {
      if (!r.data || !r.data.session) return null;
      return alleWerkstaetten('kundennr,status,firma,vorname,nachname,telefon,mobil,email,strasse,plz,ort,lat,lon').then(function (rows) {
        return rows.map(function (w) {
          return { name: wName(w), phone: w.telefon || '', mobile: w.mobil || '', email: w.email || '', street: w.strasse || '', plz: w.plz || '', city: w.ort || '',
            label: w.status || '', contact: w.firma ? [w.vorname, w.nachname].filter(Boolean).join(' ') : '', kundennr: w.kundennr || '',
            lat: typeof w.lat === 'number' ? w.lat : null, lon: typeof w.lon === 'number' ? w.lon : null };
        });
      });
    });
  }

  // Eine kopierte Zeile (z. B. aus JTL oder der alten Tabelle) in Felder zerlegen.
  // Standardformat (Tab): Status, Nummer, Firma, Nachname, Vorname, Telefon, Mobil, E-Mail, Straße, PLZ, Ort, Land, Kundengruppe[, Fax]
  // Weicht die Zeile davon ab, werden die Felder am Inhalt erkannt (E-Mail, PLZ, Telefonnummern, Status-Wörter …).
  var STATUS_RE = /^(aktiv|e-?mail|nur telefon|auf nachfrage|geschlossen|gesperrt|eingetragen|inaktiv|kein interesse|kl(ä|ae|a)rung)\b/i;
  var LAND_RE = /^(deutschland|österreich|oesterreich|schweiz|niederlande|polen|dänemark|frankreich|luxemburg|belgien|tschechien)$/i;
  var GRUPPE_RE = /^(werkstatt\s*\/\s*händler|werkstatt|händler|endkunde|partner)$/i;
  function parseZeile(line) {
    line = String(line || '').replace(/​/g, '').replace(/\s+$/, '');
    if (!line.trim()) return null;
    var sep = line.indexOf('\t') >= 0 ? '\t' : (line.split(';').length > 3 ? ';' : (line.split('|').length > 3 ? '|' : null));
    var cols = sep ? line.split(sep) : line.split(/\s{2,}|,\s+(?=\d{5}\b)/);
    cols = cols.map(function (c) { return c.trim().replace(/^"(.*)"$/, '$1').trim(); });
    var o = {};
    if (cols.length >= 11 && /^\d{4,5}$/.test(cols[9]) && !/@/.test(cols[8])) {
      ['status', 'kundennr', 'firma', 'nachname', 'vorname', 'telefon', 'mobil', 'email', 'strasse', 'plz', 'ort', 'land', 'kundengruppe', 'fax'].forEach(function (k, i) { if (cols[i]) o[k] = cols[i]; });
    } else {
      var rest = [], plzAt = -1, nameSeen = false, best = -1;
      // Welche fünfstellige Zahl ist die PLZ? Die, auf die ein Ortsname folgt (sonst die letzte); eine davor ist die Kundennummer.
      cols.forEach(function (c, i) {
        if (!/^\d{5}$/.test(c)) return;
        var sc = (/[a-zäöüß]/i.test(cols[i + 1] || '') && !/@/.test(cols[i + 1]) ? 2 : 0) + (/[a-zäöüß].*\d|\d.*[a-zäöüß]/i.test(cols[i - 1] || '') ? 1 : 0);
        if (sc >= best) { best = sc; plzAt = i; }
      });
      cols.forEach(function (c, i) {
        if (!c) return;
        var m;
        if (!o.email && /^[^\s@]+@[^\s@]+\.[^\s@]+/.test(c)) o.email = c;
        else if (i === plzAt) o.plz = c;
        else if (!o.plz && (m = c.match(/^(\d{5})\s+(.+)$/))) { o.plz = m[1]; o.ort = m[2]; plzAt = i; }
        else if (!o.status && STATUS_RE.test(c)) o.status = c;
        else if (!o.land && LAND_RE.test(c)) o.land = c;
        else if (!o.kundengruppe && GRUPPE_RE.test(c)) o.kundengruppe = c;
        else if (!o.kundennr && !nameSeen && /^[1-9]\d{3,6}$/.test(c)) o.kundennr = c;
        else if (/^[+=(]?[\d\s\/()+\-–.]{6,}$/.test(c) && c.replace(/\D/g, '').length >= 6) {
          var mobil = /^(\+|=\+|00)?(49)?\s*\(?0?\)?\s*1[5-7]/.test(c.replace(/^=/, ''));
          if (mobil && !o.mobil) o.mobil = c; else if (!o.telefon) o.telefon = c; else if (!o.mobil) o.mobil = c; else if (!o.fax) o.fax = c;
        } else { rest.push({ c: c, i: i }); nameSeen = true; }
      });
      if (plzAt >= 0) {
        rest = rest.filter(function (x) {
          if (!o.ort && x.i === plzAt + 1) { o.ort = x.c; return false; }
          if (!o.strasse && x.i === plzAt - 1) { o.strasse = x.c; return false; }
          return true;
        });
      }
      if (!o.strasse) rest = rest.filter(function (x) { if (!o.strasse && /\d/.test(x.c) && /(str|weg|platz|allee|ring|damm|gasse|chaussee|ufer|markt|hof)/i.test(x.c)) { o.strasse = x.c; return false; } return true; });
      if (rest[0]) o.firma = rest[0].c;
      if (rest[1]) o.nachname = rest[1].c;
      if (rest[2]) o.vorname = rest[2].c;
      if (rest[3]) o.notiz = rest.slice(3).map(function (x) { return x.c; }).join(' · ');
    }
    if (o.plz) o.plz = String(o.plz).padStart(5, '0');
    if (o.status) o.status = labelListe(o.status).join(', ');
    return o;
  }

  function geocodeW(w) {
    var adr = [w.strasse, [w.plz, w.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    if (!adr || typeof window.geocodeAddressText !== 'function') return Promise.resolve(null);
    return window.geocodeAddressText(adr).then(function (c) { return c ? { lat: c.lat, lon: c.lon, geo_adresse: adr } : null; }).catch(function () { return null; });
  }

  // Seite und Schreiben nur mit Recht „Werkstätten“ (Admin-Bereich); die Datenbank prüft dasselbe
  // (supabase/migrations/010_rechte.sql). Lesen für die Werkstattsuche: Recht „PLZ-Karte“.
  function istWerkstattAdmin() { return hatRecht('werkstaetten'); }
  // Werkstätten sind eine „App“ im Admin-Bereich: Unterseite mit Zurück-Knopf statt eigenem Menüpunkt
  var ZURUECK_ADMIN = '<button type="button" class="dash-link-btn cw-back" onclick="window.zurueckZumAdmin && window.zurueckZumAdmin()">← Admin-Bereich</button>';
  function renderWerkstaetten() {
    current = 'werkstaetten';
    needLogin('crm-werkstaetten', 'Werkstätten', ZURUECK_ADMIN).then(function (ok) {
      if (!ok) return false;
      return istWerkstattAdmin().then(function (admin) {
        if (admin) return true;
        shell('crm-werkstaetten', 'Werkstätten', ZURUECK_ADMIN, '<div class="dash-panel crm-login"><div class="dash-panel-title">Kein Zugriff</div><p class="dash-hint">Für deine E-Mail ist die Werkstätten-Verwaltung nicht freigeschaltet. Freigaben vergibt der Admin im Admin-Bereich.</p></div>');
        userLine('crm-werkstaetten');
        return false;
      });
    }).then(function (ok) {
      if (!ok) return;
      shell('crm-werkstaetten', 'Werkstätten', ZURUECK_ADMIN,
        '<p class="dash-hint">Das Servicepartner-Netz für die Werkstattsuche auf der PLZ-Karte. Änderungen gelten sofort für alle. Beim Speichern wird der Standort aus der Adresse ermittelt.</p>' +
        '<div class="crm-toolbar"><input type="search" class="crm-input" id="cw-q" placeholder="Name, Nummer, PLZ, Ort, Telefon oder E-Mail" value="' + esc(ws.q) + '">' +
        '<div class="crm-tabs" id="cw-tabs"></div><button type="button" class="dash-btn" id="cw-new">+ Werkstatt</button></div>' +
        '<div class="dash-panel"><div id="cw-list"><div class="dash-empty">Wird geladen …</div></div></div>');
      userLine('crm-werkstaetten');
      var t; $('cw-q').addEventListener('input', function (e) { clearTimeout(t); t = setTimeout(function () { ws.q = e.target.value.trim(); drawW(); }, 150); });
      $('cw-new').onclick = function () { werkstattDialog(null); };
      $('cw-tabs').onclick = function (e) { var b = e.target.closest('[data-f]'); if (!b) return; ws.f = b.dataset.f; drawW(); };
      $('cw-list').onclick = function (e) { var r = e.target.closest('[data-w]'); if (!r || e.target.closest('a')) return; werkstattDialog(ws.rows.find(function (x) { return x.id === r.dataset.w; })); };
      loadW();
    });
  }
  function loadW() {
    return alleWerkstaetten(WSPALTEN).then(function (rows) { ws.rows = rows; ws.loaded = true; drawW(); })
      .catch(function (e) { var l = $('cw-list'); if (l) l.innerHTML = '<div class="dash-error">' + esc(e.message || e) + '</div>'; });
  }
  var WFILTER = [['alle', 'Alle']].concat(LABELS.map(function (l) { return [l, l, function (w) { return hatLabel(w, l); }]; }),
    [['ohne_label', 'Ohne Label', function (w) { return !labelListe(w.status).length; }], ['ohne', 'Ohne Standort', function (w) { return w.lat == null; }]]);
  function labelChips(v) {
    return labelListe(v).map(function (l) { return '<span class="crm-badge' + (/^(Geschlossen|Kein Interesse)$/.test(l) ? ' amber' : l === 'Aktiv' ? ' ok' : l === 'Klärung' ? ' blue' : '') + '">' + esc(l) + '</span>'; }).join(' ');
  }
  function drawW() {
    var l = $('cw-list'); if (!l) return;
    var norm = function (v) { return String(v || '').toLowerCase(); }, q = norm(ws.q), qd = ws.q.replace(/\D/g, '');
    $('cw-tabs').innerHTML = WFILTER.map(function (x) { var n = x[2] ? ws.rows.filter(x[2]).length : ws.rows.length; if (!n && x[0] !== ws.f && x[0] !== 'alle' && LABELS.indexOf(x[0]) < 0) return ''; return '<button type="button" class="crm-tab' + (ws.f === x[0] ? ' on' : '') + '" data-f="' + x[0] + '">' + x[1] + '<span class="n">' + n + '</span></button>'; }).join('');
    var fil = (WFILTER.find(function (x) { return x[0] === ws.f; }) || [])[2];
    var rows = ws.rows.filter(function (w) {
      if (fil && !fil(w)) return false;
      if (!q) return true;
      var hay = norm([w.kundennr, w.firma, w.vorname, w.nachname, w.strasse, w.plz, w.ort, w.email, w.status].join(' '));
      return hay.indexOf(q) >= 0 || (qd.length >= 4 && [w.telefon, w.mobil].some(function (p) { return String(p || '').replace(/\D/g, '').indexOf(qd) >= 0; }));
    });
    var tel = function (p) { return p ? '<a href="tel:' + esc(String(p).replace(/[^\d+]/g, '')) + '">' + esc(p) + '</a>' : ''; };
    l.innerHTML = rows.length ? '<div class="cw-wrap"><table class="cw-table"><thead><tr><th>Nr.</th><th>Werkstatt</th><th>Telefon</th><th>E-Mail</th><th>Adresse</th><th>Status</th><th title="Standort für die Werkstattsuche">Karte</th></tr></thead><tbody>' +
      rows.slice(0, 400).map(function (w) {
        return '<tr data-w="' + w.id + '" tabindex="0"><td class="cw-nr">' + esc(w.kundennr || '') + '</td><td><b>' + esc(wName(w)) + '</b>' + (w.firma && (w.vorname || w.nachname) ? '<small>' + esc([w.vorname, w.nachname].filter(Boolean).join(' ')) + '</small>' : '') + '</td>' +
          '<td>' + tel(w.telefon) + (w.mobil ? '<small>' + tel(w.mobil) + '</small>' : '') + '</td><td>' + (w.email ? '<a href="mailto:' + esc(w.email) + '">' + esc(w.email) + '</a>' : '') + '</td>' +
          '<td>' + esc(wAdr(w)) + '</td><td class="cw-labels">' + labelChips(w.status) + '</td>' +
          '<td>' + (w.lat != null ? '✓' : '<span class="crm-badge amber">fehlt</span>') + '</td></tr>';
      }).join('') + '</tbody></table></div>' + (rows.length > 400 ? '<p class="dash-hint">' + (rows.length - 400) + ' weitere, bitte Suche eingrenzen.</p>' : '')
      : '<div class="dash-empty">Keine Treffer.</div>';
  }

  function werkstattDialog(w) {
    var neu = !w; w = w || { land: 'Deutschland', kundengruppe: 'Werkstatt/Händler' };
    var d = dialog(neu ? 'Neue Werkstatt' : esc(wName(w)),
      '<form class="crm-form" id="cw-f">' +
      (neu ? '<label class="wide">Zeile einfügen<textarea class="crm-input" id="cw-paste" rows="2" placeholder="Kopierte Zeile hier einfügen, z. B. aus JTL oder der alten Tabelle. Die Felder werden automatisch ausgefüllt."></textarea></label>' +
      '<p class="dash-hint wide" id="cw-pinfo" style="margin:0"></p>' : '') +
      WF.map(function (x) {
        if (x[0] === 'status') return '<div class="wide cw-ms-wrap"><span class="cw-ms-lab">Labels (wie in JTL)</span><input type="hidden" name="status" value="' + esc(labelListe(w.status).join(', ')) + '">' +
          '<button type="button" class="crm-input cw-ms-btn" id="cw-ms-btn" aria-haspopup="listbox"></button><div class="cw-ms-pop" id="cw-ms-pop" hidden role="listbox" aria-multiselectable="true"></div></div>';
        return '<label>' + x[1] + '<input class="crm-input" name="' + x[0] + '" value="' + esc(w[x[0]] || '') + '"' + (x[0] === 'plz' ? ' inputmode="numeric" maxlength="5"' : '') + '></label>'; }).join('') +
      '<label class="wide">Notiz<textarea class="crm-input" name="notiz">' + esc(w.notiz || '') + '</textarea></label>' +
      '<p class="dash-hint wide" id="cw-geo" style="margin:0">' + (w.lat != null ? 'Standort: ' + w.lat.toFixed(5) + ', ' + w.lon.toFixed(5) + (w.geo_adresse ? ' (' + esc(w.geo_adresse) + ')' : '') : 'Standort wird beim Speichern aus der Adresse ermittelt.') +
      (w.aktualisiert ? '<br>Zuletzt geändert ' + fmtD(w.aktualisiert) + (w.geaendert_von ? ' von ' + esc(w.geaendert_von) : '') : '') + '</p>' +
      '<div class="crm-acts wide"><button class="dash-btn" type="submit" id="cw-save">Speichern</button>' +
      (!neu ? '<button type="button" class="crm-btn2" id="cw-geo-btn">Standort neu ermitteln</button><button type="button" class="crm-btn2" id="cw-del" style="color:var(--danger)">Löschen</button>' : '') + '</div></form>');
    var f = $('cw-f'), multi = null;
    // Mehrfachauswahl der Labels: Knopf zeigt die gewählten, Klick öffnet die Liste mit Häkchen
    var msBtn = $('cw-ms-btn'), msPop = $('cw-ms-pop');
    var msSync = function () {
      var sel = labelListe(f.elements.status.value);
      f.elements.status.value = sel.join(', ');
      msBtn.innerHTML = (sel.length ? labelChips(sel.join(',')) : '<span class="cw-ms-ph">Labels wählen …</span>') + '<span class="cw-ms-caret">▾</span>';
      msPop.innerHTML = LABELS.concat(sel.filter(function (l) { return LABELS.indexOf(l) < 0; })).map(function (l) {
        return '<label class="cw-ms-opt"><input type="checkbox" value="' + esc(l) + '"' + (sel.indexOf(l) >= 0 ? ' checked' : '') + '> ' + esc(l) + '</label>';
      }).join('');
    };
    msBtn.onclick = function () { msPop.hidden = !msPop.hidden; };
    msPop.addEventListener('change', function () {
      f.elements.status.value = [].slice.call(msPop.querySelectorAll('input:checked')).map(function (c) { return c.value; }).join(', ');
      var offen = !msPop.hidden; msSync(); msPop.hidden = !offen;
    });
    d.addEventListener('click', function (e) { if (!msPop.hidden && !e.target.closest('.cw-ms-wrap')) msPop.hidden = true; });
    msSync();
    var fill = function (o) { Object.keys(o).forEach(function (k) { var el = f.elements[k]; if (el && o[k]) el.value = o[k]; }); msSync(); };
    if (neu) $('cw-paste').addEventListener('input', function (e) {
      var lines = e.target.value.split(/\r?\n/).filter(function (x) { return x.trim(); });
      var info = $('cw-pinfo');
      if (!lines.length) { info.textContent = ''; multi = null; return; }
      if (lines.length === 1) {
        var o = parseZeile(lines[0]); multi = null;
        if (!o) return;
        WF.forEach(function (x) { if (x[0] !== 'land' && x[0] !== 'kundengruppe') f.elements[x[0]].value = ''; }); msSync();
        fill(o); if (o.notiz) f.elements.notiz.value = o.notiz;
        info.textContent = 'Felder ausgefüllt. Bitte kurz prüfen und speichern.';
      } else {
        multi = lines.map(parseZeile).filter(Boolean);
        fill(multi[0]);
        info.innerHTML = '<b>' + multi.length + ' Zeilen erkannt.</b> Oben steht die erste. <button type="button" class="dash-link-btn" id="cw-all">Alle ' + multi.length + ' anlegen</button>';
        $('cw-all').onclick = function () { bulkAnlegen(multi, d); };
      }
    });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var row = {};
      new FormData(f).forEach(function (v, k) { row[k] = String(v).trim() || null; });
      if (!row.firma && !row.nachname && !row.vorname) return alertIn(d, 'Bitte mindestens Firma oder Name angeben.');
      if (row.plz && !/^\d{5}$/.test(row.plz)) return alertIn(d, 'Die PLZ muss fünfstellig sein.');
      var save = $('cw-save'); save.disabled = true; save.textContent = 'Standort wird ermittelt …';
      var adrNeu = neu || w.lat == null || ['strasse', 'plz', 'ort'].some(function (k) { return (row[k] || '') !== (w[k] || ''); });
      (adrNeu ? geocodeW(row) : Promise.resolve(false)).then(function (g) {
        if (g) Object.assign(row, g);
        else if (adrNeu) Object.assign(row, { lat: null, lon: null, geo_adresse: null });
        save.textContent = 'Wird gespeichert …';
        var q = neu ? sb.from('werkstaetten').insert(row) : sb.from('werkstaetten').update(row).eq('id', w.id);
        return q.then(function (r) {
          save.disabled = false; save.textContent = 'Speichern';
          if (r.error) return alertIn(d, /duplicate|unique/i.test(r.error.message) ? 'Diese Kundennummer gibt es schon.' : r.error.message);
          d.close(); loadW(); werkstattGeaendert();
          if (adrNeu && !g) setTimeout(function () { alert('Gespeichert, aber der Standort konnte aus der Adresse nicht ermittelt werden. Bitte Adresse prüfen.'); }, 50);
        });
      });
    });
    var gb = $('cw-geo-btn');
    if (gb) gb.onclick = function () {
      var row = {}; new FormData(f).forEach(function (v, k) { row[k] = String(v).trim() || null; });
      gb.disabled = true; gb.textContent = 'Wird ermittelt …';
      geocodeW(row).then(function (g) {
        gb.disabled = false; gb.textContent = 'Standort neu ermitteln';
        if (!g) return alertIn(d, 'Adresse wurde nicht gefunden.');
        sb.from('werkstaetten').update(g).eq('id', w.id).then(function (r) {
          if (r.error) return alertIn(d, r.error.message);
          w.lat = g.lat; w.lon = g.lon; $('cw-geo').textContent = 'Standort: ' + g.lat.toFixed(5) + ', ' + g.lon.toFixed(5) + ' (' + g.geo_adresse + ')';
          loadW(); werkstattGeaendert();
        });
      });
    };
    var del = $('cw-del');
    if (del) del.onclick = function () {
      if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = 'Wirklich löschen?'; return; }
      sb.from('werkstaetten').delete().eq('id', w.id).then(function (r) { if (r.error) return alertIn(d, r.error.message); d.close(); loadW(); werkstattGeaendert(); });
    };
  }

  // Mehrere eingefügte Zeilen auf einmal anlegen (vorhandene Kundennummern werden aktualisiert)
  function bulkAnlegen(list, d) {
    var info = $('cw-pinfo'), ok = 0, fehler = [], i = 0;
    var weiter = function () {
      if (i >= list.length) {
        info.innerHTML = '<b>' + ok + ' von ' + list.length + ' gespeichert.</b>' + (fehler.length ? '<br>' + fehler.map(esc).join('<br>') : '');
        loadW(); werkstattGeaendert(); return;
      }
      var o = Object.assign({ land: 'Deutschland', kundengruppe: 'Werkstatt/Händler' }, list[i++]);
      info.textContent = 'Zeile ' + i + ' von ' + list.length + ' …';
      if (!o.firma && !o.nachname) { fehler.push('Zeile ' + i + ': kein Name erkannt'); return weiter(); }
      geocodeW(o).then(function (g) {
        if (g) Object.assign(o, g);
        var q = o.kundennr ? sb.from('werkstaetten').upsert(o, { onConflict: 'kundennr' }) : sb.from('werkstaetten').insert(o);
        return q.then(function (r) { if (r.error) fehler.push('Zeile ' + i + ' (' + (o.firma || o.nachname) + '): ' + r.error.message); else ok++; });
      }).then(function () { setTimeout(weiter, 600); }); // LocationIQ: höchstens 2 Anfragen pro Sekunde
    };
    weiter();
  }
  // Werkstattsuche auf der Karte neu laden, wenn sich etwas geändert hat
  function werkstattGeaendert() { if (window.onWerkstaettenGeaendert) window.onWerkstaettenGeaendert(); }

  /* ------------------------------------------------------------------ Wiedervorlagen, Schnellaktionen, Dubletten, Verlauf */
  // „Nächster Schritt“ (Wiedervorlagen) vorerst aus (Nick 14.12.: keine Verwendung); Code und Tabelle bleiben
  var WIEDERVORLAGEN_AN = false;
  var heute = function () { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
  var plusTage = function (n, von) { var d = von ? new Date(von + 'T12:00:00') : new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
  var tagText = function (iso) {
    if (!iso) return ''; var t = heute(), diff = Math.round((new Date(iso + 'T12:00:00') - new Date(t + 'T12:00:00')) / 864e5);
    if (diff === 0) return 'heute'; if (diff === 1) return 'morgen'; if (diff === -1) return 'seit gestern';
    if (diff < 0) return 'seit ' + (-diff) + ' Tagen';
    return new Date(iso + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
  };
  var wvKlasse = function (iso) { var t = heute(); return iso < t ? 'rot' : iso === t ? 'org' : 'gruen'; };
  var eins = function (x) { return Array.isArray(x) ? x[0] || null : x || null; };
  var ich = '';
  function meineAdresse() { return client().auth.getUser().then(function (r) { ich = (r.data.user && r.data.user.email) || ''; return ich; }); }
  var kurzWer = function (w) { return String(w || '').replace(/@.*$/, ''); };
  function verlauf(row) { return sb.from('crm_verlauf').insert(row).then(function (r) { if (r.error) console.warn('Verlauf', r.error.message); return r; }); }
  var teamNamen = null;
  function teamListe() {
    if (teamNamen) return Promise.resolve(teamNamen);
    return Promise.all([sb.from('team_members').select('email,name'), sb.from('crm_wiedervorlagen').select('wer').limit(500)]).then(function (r) {
      var s = {}; (r[0].data || []).forEach(function (m) { s[m.name || kurzWer(m.email)] = 1; }); (r[1].data || []).forEach(function (m) { if (m.wer) s[m.wer] = 1; });
      teamNamen = Object.keys(s).sort(); return teamNamen;
    });
  }

  // Formular „Nächster Schritt“ für einen Fall (im Fall-Dialog und im Kundenkonto)
  function wvForm(box, c, wv, fertig) {
    var datum = wv ? wv.faellig : plusTage(1), Q = [['Morgen', 1], ['In 3 Tagen', 3], ['Nächste Woche', 7], ['In 2 Wochen', 14]];
    Promise.all([teamListe(), meineAdresse()]).then(function (r) {
      box.innerHTML = '<form class="crm-form wv-form"><label class="wide">Was ist zu tun?<input class="crm-input" name="aufgabe" required maxlength="300" placeholder="z. B. Kunden wegen Termin zurückrufen" value="' + esc(wv ? wv.aufgabe : '') + '"></label>' +
        '<div class="wide"><div class="wv-lab">Wann?</div><div class="crm-tabs wv-q">' + Q.map(function (q) { return '<button type="button" class="crm-tab' + (plusTage(q[1]) === datum ? ' on' : '') + '" data-d="' + plusTage(q[1]) + '">' + q[0] + '</button>'; }).join('') +
        '<input type="date" class="crm-input wv-date" name="faellig" required value="' + esc(datum) + '"></div></div>' +
        '<label>Wer?<input class="crm-input" name="wer" list="wv-team" value="' + esc(wv ? wv.wer || '' : kurzWer(r[1])) + '"><datalist id="wv-team">' + r[0].map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist></label>' +
        '<div class="crm-acts wide"><button class="dash-btn" type="submit">Speichern</button><button type="button" class="crm-btn2" data-x="abbr">Abbrechen</button></div></form>';
      var f = box.querySelector('form');
      f.querySelector('.wv-q').onclick = function (e) { var b = e.target.closest('[data-d]'); if (!b) return; f.faellig.value = b.dataset.d; f.querySelectorAll('.wv-q .crm-tab').forEach(function (x) { x.classList.toggle('on', x === b); }); };
      f.querySelector('[data-x=abbr]').onclick = function () { fertig(false); };
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var row = { case_id: c.id, aufgabe: f.aufgabe.value.trim(), faellig: f.faellig.value, wer: f.wer.value.trim() || null };
        sb.from('crm_wiedervorlagen').upsert(row).then(function (res) {
          if (res.error) { box.insertAdjacentHTML('beforeend', '<p class="dash-error">' + esc(res.error.message) + '</p>'); return; }
          teamNamen = null;
          verlauf({ customer_id: c.customer_id || null, case_id: c.id, art: 'wiedervorlage', text: row.aufgabe + ' · fällig ' + fmtD(row.faellig) + (row.wer ? ' · ' + row.wer : '') });
          fertig(true);
        });
      });
      f.aufgabe.focus();
    });
  }
  function wvErledigt(c, wv) {
    return sb.from('crm_wiedervorlagen').delete().eq('case_id', c.id).then(function (r) {
      if (!r.error) verlauf({ customer_id: c.customer_id || null, case_id: c.id, art: 'erledigt', text: wv.aufgabe });
      return r;
    });
  }
  // Anzeige des nächsten Schritts mit Knöpfen; neu zeichnen nach jeder Änderung
  function wvBox(box, c, wv, nachher) {
    if (!box) return;
    var neu = function () { sb.from('crm_wiedervorlagen').select('*').eq('case_id', c.id).maybeSingle().then(function (r) { wvBox(box, c, r.data, nachher); if (nachher) nachher(); }); };
    box.innerHTML = wv
      ? '<div class="wv-now"><span class="wv-chip ' + wvKlasse(wv.faellig) + '">' + esc(tagText(wv.faellig)) + '</span><div><b>' + esc(wv.aufgabe) + '</b><span>fällig ' + fmtD(wv.faellig) + (wv.wer ? ' · ' + esc(wv.wer) : '') + '</span></div>' +
        '<div class="wv-btns"><button type="button" class="crm-btn2" data-x="ok">Erledigt</button><button type="button" class="crm-btn2" data-x="edit">Ändern</button></div></div>'
      : '<div class="wv-now leer"><span class="wv-chip gelb">kein nächster Schritt</span><div><b>Für diesen Fall ist nichts geplant.</b></div><div class="wv-btns"><button type="button" class="dash-btn" data-x="edit">Nächsten Schritt setzen</button></div></div>';
    box.onclick = function (e) {
      var b = e.target.closest('[data-x]'); if (!b || !box.contains(b) || b.closest('form')) return;
      if (b.dataset.x === 'ok') wvErledigt(c, wv).then(neu);
      if (b.dataset.x === 'edit') wvForm(box, c, wv, function (ok) { if (ok) neu(); else wvBox(box, c, wv, nachher); });
    };
  }

  // Menüpunkt „Wiedervorlagen“
  var wvState = { tab: 'heute', nurIch: false };
  function renderWiedervorlagen() {
    current = 'wiedervorlagen';
    needLogin('crm-wiedervorlagen', 'Wiedervorlagen', 'CRM').then(function (ok) {
      if (!ok) return;
      shell('crm-wiedervorlagen', 'Wiedervorlagen', 'CRM',
        '<p class="dash-hint">Jeder offene Fall sollte einen nächsten Schritt haben. Oben steht, was überfällig und heute dran ist. Den Schritt setzt du im Fall (Kundenkonto oder Fall antippen).</p>' +
        '<div class="crm-toolbar"><div class="crm-tabs" id="wv-tabs"></div><label class="wv-me"><input type="checkbox" id="wv-me"' + (wvState.nurIch ? ' checked' : '') + '> Nur meine</label></div>' +
        '<div class="dash-panel"><div id="wv-list"><div class="dash-empty">Wird geladen …</div></div></div>');
      userLine('crm-wiedervorlagen');
      $('wv-me').onchange = function (e) { wvState.nurIch = e.target.checked; wvLaden(); };
      Promise.all([loadMeta(), meineAdresse()]).then(wvLaden);
    });
  }
  function wvLaden() {
    var list = $('wv-list'); if (!list) return;
    var t = heute(), w = plusTage(7);
    Promise.all([
      sb.from('crm_wiedervorlagen').select('case_id,aufgabe,faellig,wer,cases(id,titel,partner_id,customer_id,status,archiviert,url,customers(name,firma))').order('faellig').limit(1000),
      sb.from('cases').select('id,crm_wiedervorlagen(case_id)', { count: 'exact', head: true }).eq('status', 'offen').eq('archiviert', false).is('crm_wiedervorlagen', null)
    ]).then(function (r) {
      if (r[0].error) { list.innerHTML = '<div class="dash-error">' + esc(r[0].error.message) + '</div>'; return; }
      var me = kurzWer(ich).toLowerCase();
      var alle = (r[0].data || []).filter(function (x) { var c = eins(x.cases); return c && c.status === 'offen' && !c.archiviert; })
        .filter(function (x) { return !wvState.nurIch || String(x.wer || '').toLowerCase() === me || String(x.wer || '').toLowerCase() === ich.toLowerCase(); });
      var G = { ueber: alle.filter(function (x) { return x.faellig < t; }), heute: alle.filter(function (x) { return x.faellig === t; }),
        woche: alle.filter(function (x) { return x.faellig > t && x.faellig <= w; }), spaeter: alle.filter(function (x) { return x.faellig > w; }) };
      var ohneN = r[1].count;
      var T = [['ueber', 'Überfällig', G.ueber.length], ['heute', 'Heute', G.heute.length], ['woche', 'Nächste 7 Tage', G.woche.length], ['spaeter', 'Später', G.spaeter.length], ['ohne', 'Offene Fälle ohne nächsten Schritt', ohneN == null ? '…' : ohneN]];
      if (wvState.tab === 'heute' && !G.heute.length && G.ueber.length && !wvState.gewaehlt) wvState.tab = 'ueber';
      $('wv-tabs').innerHTML = T.map(function (x) { return '<button type="button" class="crm-tab' + (wvState.tab === x[0] ? ' on' : '') + '" data-t="' + x[0] + '">' + x[1] + '<span class="n">' + x[2] + '</span></button>'; }).join('');
      $('wv-tabs').onclick = function (e) { var b = e.target.closest('[data-t]'); if (!b) return; wvState.tab = b.dataset.t; wvState.gewaehlt = true; wvLaden(); };
      if (wvState.tab === 'ohne') return wvOhne(list);
      var rows = G[wvState.tab] || [];
      list.innerHTML = rows.map(function (x, i) {
        var c = eins(x.cases) || {}, k = eins(c.customers) || {};
        return '<div class="wv-row"><span class="wv-chip ' + wvKlasse(x.faellig) + '">' + esc(tagText(x.faellig)) + '</span><div><b>' + esc(x.aufgabe) + '</b><span>' + esc(c.titel || '') + ' · ' + esc(k.name || k.firma || 'ohne Kundenkonto') + ' · ' + esc(kurz(pName(c.partner_id))) + (x.wer ? ' · ' + esc(x.wer) : '') + '</span></div>' +
          '<div class="wv-btns"><button type="button" class="crm-btn2" data-ok="' + i + '">Erledigt</button><button type="button" class="crm-btn2" data-plus="' + i + '">+1 Tag</button><button type="button" class="crm-btn2" data-open="' + i + '">Öffnen</button></div></div>';
      }).join('') || '<div class="dash-empty">Nichts in dieser Liste.</div>';
      list.onclick = function (e) {
        var b = e.target.closest('button'); if (!b) return;
        var x = rows[+(b.dataset.ok || b.dataset.plus || b.dataset.open)]; if (!x) return; var c = eins(x.cases) || {};
        if (b.dataset.ok != null) wvErledigt(c, x).then(wvLaden);
        else if (b.dataset.plus != null) sb.from('crm_wiedervorlagen').update({ faellig: plusTage(1, x.faellig < heute() ? heute() : x.faellig) }).eq('case_id', x.case_id).then(wvLaden);
        else openCase(x.case_id, wvLaden);
      };
    });
  }
  function wvOhne(list) {
    sb.from('cases').select('id,titel,liste,partner_id,customer_id,letzte_aktivitaet,customers(name,firma),crm_wiedervorlagen(case_id)').eq('status', 'offen').eq('archiviert', false).is('crm_wiedervorlagen', null)
      .order('letzte_aktivitaet', { ascending: false, nullsFirst: false }).limit(200).then(function (r) {
        if (r.error) { list.innerHTML = '<div class="dash-error">' + esc(r.error.message) + '</div>'; return; }
        var rows = r.data || [];
        list.innerHTML = (rows.length === 200 ? '<p class="dash-hint">Die 200 zuletzt bewegten Fälle.</p>' : '') + rows.map(function (c, i) {
          var k = eins(c.customers) || {};
          return '<div class="wv-row"><span class="wv-chip gelb">' + (c.letzte_aktivitaet ? 'zuletzt ' + (function (n) { return n === 0 ? 'heute' : n === 1 ? 'gestern' : 'vor ' + n + ' Tagen'; })(tage(c.letzte_aktivitaet)) : 'ohne Schritt') + '</span><div><b>' + esc(c.titel) + '</b><span>' + esc(k.name || k.firma || 'ohne Kundenkonto') + ' · ' + esc(kurz(pName(c.partner_id))) + ' · ' + esc(c.liste || '') + '</span></div>' +
            '<div class="wv-btns"><button type="button" class="dash-btn" data-open="' + i + '">Schritt setzen</button></div></div>';
        }).join('') || '<div class="dash-empty">Alle offenen Fälle haben einen nächsten Schritt.</div>';
        list.onclick = function (e) { var b = e.target.closest('[data-open]'); if (b) openCase(rows[+b.dataset.open].id, wvLaden, true); };
      });
  }

  // Schnellaktionen: Anrufen, WhatsApp, E-Mail mit Vorlagen
  function waNummer(t) {
    var d = String(t || '').replace(/[^\d+]/g, '');
    if (d.indexOf('+') === 0) d = d.slice(1); else if (d.indexOf('00') === 0) d = d.slice(2); else if (d.indexOf('0') === 0) d = '49' + d.slice(1);
    return d.replace(/\D/g, '');
  }
  function platzhalter(ctx) {
    return { name: ctx.k.name || ctx.k.firma || '', fahrzeug: (ctx.v && ctx.v.modell) || 'Fahrzeug', termin: ctx.termin || '[Termin]', teil: ctx.teil || 'Das Ersatzteil', fall: ctx.akt ? ctx.akt.titel : '' };
  }
  var fuellen = function (t, P) { return String(t || '').replace(/\{(\w+)\}/g, function (m, key) { return P[key] != null && P[key] !== '' ? P[key] : m; }); };
  function schnell(kanal, ctx) {
    var k = ctx.k, tel = String(k.telefon || '').trim(), name = k.name || k.firma || 'Kunde';
    if (kanal === 'tel') {
      var d0 = dialog('Anruf bei ' + esc(name), (tel ? '<p style="margin:0 0 12px"><a class="dash-btn" style="display:inline-block;text-decoration:none" href="tel:' + esc(tel.replace(/[^\d+]/g, '')) + '">' + esc(tel) + ' anrufen</a></p>' : '<p class="dash-error">Keine Telefonnummer hinterlegt.</p>') +
        '<form class="crm-form" id="qa-call"><label class="wide">Notiz zum Anruf (optional)<textarea class="crm-input" name="n" placeholder="z. B. Termin für Donnerstag vereinbart"></textarea></label><div class="crm-acts wide"><button class="crm-btn2" type="submit">Anruf im Verlauf vermerken</button></div></form>');
      $('qa-call').addEventListener('submit', function (e) { e.preventDefault(); verlauf({ customer_id: k.id, case_id: ctx.akt ? ctx.akt.id : null, art: 'anruf', text: 'Anruf' + (e.target.n.value.trim() ? ': ' + e.target.n.value.trim() : '') }).then(function () { d0.close(); if (ctx.nachher) ctx.nachher(); }); });
      return;
    }
    var mail = kanal === 'mail', ziel = mail ? String(k.email || '').trim() : waNummer(tel);
    sb.from('crm_vorlagen').select('*').order('sort').then(function (r) {
      var V = r.data || [], P = platzhalter(ctx);
      var d = dialog((mail ? 'E-Mail an ' : 'WhatsApp an ') + esc(name),
        (ziel ? '<p class="dash-hint" style="margin-top:0">' + (mail ? 'An ' : 'Nummer ') + esc(mail ? ziel : '+' + ziel) + '</p>' : '<p class="dash-error">' + (mail ? 'Keine E-Mail-Adresse hinterlegt.' : 'Keine Telefonnummer hinterlegt.') + '</p>') +
        '<form class="crm-form" id="qa-f"><label class="wide">Vorlage<select class="crm-input" name="v">' + V.map(function (v, i) { return '<option value="' + i + '">' + esc(v.titel) + '</option>'; }).join('') + '<option value="-1">Ohne Vorlage</option></select></label>' +
        (mail ? '<label class="wide">Betreff<input class="crm-input" name="s"></label>' : '') +
        '<label class="wide">Text<textarea class="crm-input qa-text" name="t"></textarea></label>' +
        '<p class="dash-hint wide" style="margin:0">Felder in eckigen oder geschweiften Klammern bitte vor dem Senden ausfüllen.</p>' +
        '<div class="crm-acts wide"><button class="dash-btn" type="submit"' + (ziel ? '' : ' disabled') + '>' + (mail ? 'Im Mailprogramm öffnen' : 'In WhatsApp öffnen') + '</button><button type="button" class="crm-btn2" id="qa-tpl">Vorlagen verwalten</button></div></form>');
      var f = $('qa-f');
      var setze = function () { var v = V[+f.v.value]; f.t.value = v ? fuellen(v.text, P) : ''; if (mail) f.s.value = v ? fuellen(v.betreff || v.titel, P) : ''; };
      f.v.onchange = setze; setze();
      $('qa-tpl').onclick = function () { d.close(); vorlagenVerwalten(function () { schnell(kanal, ctx); }); };
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = f.t.value, v = V[+f.v.value];
        var url = mail ? 'mailto:' + encodeURIComponent(ziel) + '?subject=' + encodeURIComponent(f.s.value) + '&body=' + encodeURIComponent(text)
          : 'https://wa.me/' + ziel + '?text=' + encodeURIComponent(text);
        if (mail) { var a = document.createElement('a'); a.href = url; document.body.appendChild(a); a.click(); a.remove(); } else window.open(url, '_blank', 'noopener');
        verlauf({ customer_id: k.id, case_id: ctx.akt ? ctx.akt.id : null, art: 'nachricht', text: (mail ? 'E-Mail' : 'WhatsApp') + (v ? ' „' + v.titel + '“' : '') + ': ' + text.slice(0, 1500) })
          .then(function () { d.close(); if (ctx.nachher) ctx.nachher(); });
      });
    });
  }
  function vorlagenVerwalten(zurueck) {
    sb.from('crm_vorlagen').select('*').order('sort').then(function (r) {
      var V = r.data || [];
      var d = dialog('Vorlagen verwalten', '<p class="dash-hint" style="margin-top:0">Platzhalter: {name} {fahrzeug} {termin} {teil} {fall}. Änderungen gelten für das ganze Team.</p>' +
        '<div id="vl-list">' + V.map(function (v, i) { return '<div class="wv-row"><div><b>' + esc(v.titel) + '</b><span>' + esc(String(v.text).replace(/\s+/g, ' ').slice(0, 90)) + ' …</span></div><div class="wv-btns"><button type="button" class="crm-btn2" data-e="' + i + '">Bearbeiten</button></div></div>'; }).join('') + '</div>' +
        '<div class="crm-acts"><button type="button" class="dash-btn" data-e="-1">Neue Vorlage</button>' + (zurueck ? '<button type="button" class="crm-btn2" id="vl-back">Zurück zur Nachricht</button>' : '') + '</div><div id="vl-edit"></div>');
      if (zurueck) $('vl-back').onclick = function () { d.close(); zurueck(); };
      d.querySelector('.crm-dbody').addEventListener('click', function (e) {
        var b = e.target.closest('[data-e]'); if (!b) return;
        var v = V[+b.dataset.e] || { titel: '', betreff: '', text: '', sort: V.length + 1 };
        $('vl-edit').innerHTML = '<form class="crm-form" id="vl-f" style="margin-top:14px"><label class="wide">Name<input class="crm-input" name="titel" required value="' + esc(v.titel) + '"></label>' +
          '<label class="wide">Betreff (für E-Mail)<input class="crm-input" name="betreff" value="' + esc(v.betreff || '') + '"></label>' +
          '<label class="wide">Text<textarea class="crm-input qa-text" name="text" required>' + esc(v.text) + '</textarea></label>' +
          '<div class="crm-acts wide"><button class="dash-btn" type="submit">Speichern</button>' + (v.id ? '<button type="button" class="crm-btn2" id="vl-del">Löschen</button>' : '') + '</div></form>';
        var f = $('vl-f'); f.titel.focus();
        f.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var row = { titel: f.titel.value.trim(), betreff: f.betreff.value.trim() || null, text: f.text.value, sort: v.sort };
          (v.id ? sb.from('crm_vorlagen').update(row).eq('id', v.id) : sb.from('crm_vorlagen').insert(row)).then(function (res) { if (res.error) return alertIn(d, res.error.message); d.close(); vorlagenVerwalten(zurueck); });
        });
        if (v.id) $('vl-del').onclick = function () {
          var btn = $('vl-del'); if (btn.dataset.sicher !== '1') { btn.dataset.sicher = '1'; btn.textContent = 'Wirklich löschen?'; return; }
          sb.from('crm_vorlagen').delete().eq('id', v.id).then(function () { d.close(); vorlagenVerwalten(zurueck); });
        };
      });
    });
  }

  // Zeitleiste im Kundenkonto
  var TL_ART = { fall: ['Neuer Fall', '#00223E', 'F'], kommentar: ['Kommentar', '#004177', 'K'], liste: ['Status', '#0f6b5c', 'S'], teil: ['Teile', '#e0782a', 'T'],
    wv: ['Wiedervorlage', '#b58900', 'W'], nachricht: ['Nachricht', '#6a4fb3', 'N'], anruf: ['Nachricht', '#6a4fb3', 'A'], konto: ['Konto', '#667085', 'K'] };
  var TL_FILTER = [['fall', 'Neue Fälle'], ['kommentar', 'Kommentare'], ['liste', 'Status'], ['teil', 'Teile'], ['nachricht', 'Nachrichten']];
  var tlAus = {};
  function zeitleiste(cs, vl) {
    var ev = [], fallName = {};
    cs.forEach(function (c) {
      fallName[c.id] = c.titel;
      if (c.angelegt) ev.push({ d: c.angelegt, a: 'fall', t: c.titel, c: c, m: pName(c.partner_id) });
      (c.case_work || []).forEach(function (w) {
        if (!w.datum) return;
        if (w.art === 'kommentar') ev.push({ d: w.datum, a: 'kommentar', t: w.text, c: c, m: w.autor });
        else if (w.art === 'liste') ev.push({ d: w.datum, a: 'liste', t: 'Karte verschoben: ' + w.text, c: c, m: w.autor });
      });
      (c.case_parts || []).forEach(function (t) { if (t.datum) ev.push({ d: t.datum, a: 'teil', t: (t.menge > 1 ? t.menge + '× ' : '') + t.teil + ' ' + (TEIL_ST[t.status] || t.status || '').toLowerCase() + (beleg(t) ? ' · ' + beleg(t) : ''), c: c }); });
    });
    var faelle = {}; cs.forEach(function (c) { faelle[c.id] = c; });
    (vl || []).forEach(function (v) {
      var a = v.art === 'nachricht' ? 'nachricht' : v.art === 'anruf' ? 'anruf' : v.art === 'zusammengefuehrt' ? 'konto' : 'wv';
      var t = v.art === 'erledigt' ? 'Erledigt: ' + v.text : v.art === 'wiedervorlage' ? 'Nächster Schritt: ' + v.text : v.text;
      ev.push({ d: v.erstellt, a: a, t: t, c: faelle[v.case_id], m: kurzWer(v.wer) });
    });
    ev.sort(function (a, b) { return String(b.d).localeCompare(String(a.d)); });
    return ev;
  }
  function tlHTML(ev) {
    var gruppe = function (a) { return a === 'anruf' ? 'nachricht' : a === 'konto' ? 'wv' : a; };
    var sicht = ev.filter(function (e) { return !tlAus[gruppe(e.a)]; }), tag = '', max = 300;
    return '<div class="crm-tabs tl-f">' + TL_FILTER.map(function (f) { return '<button type="button" class="crm-tab' + (tlAus[f[0]] ? '' : ' on') + '" data-tf="' + f[0] + '">' + f[1] + '</button>'; }).join('') + '</div>' +
      (sicht.length ? '<div class="tl">' + sicht.slice(0, max).map(function (e) {
        var dt = new Date(e.d), t = dt.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }), a = TL_ART[e.a];
        var kopf = t !== tag ? '<div class="tl-day">' + (t === new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) ? 'Heute' : t) + '</div>' : ''; tag = t;
        return kopf + '<div class="tl-ev"' + (e.c ? ' data-case="' + esc(e.c.id) + '" role="button" tabindex="0"' : '') + '><span class="tl-ic" style="background:' + a[1] + '">' + a[2] + '</span>' +
          '<div class="tl-m">' + dt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' · ' + a[0] + (e.m ? ' · ' + esc(e.m) : '') + (e.c ? ' · ' + esc(e.c.titel) : '') + '</div>' +
          '<div class="tl-x">' + (e.a === 'kommentar' ? komHTML(e.t) : esc(String(e.t || '').slice(0, 600))) + '</div></div>';
      }).join('') + '</div>' + (sicht.length > max ? '<p class="am-sub">… ' + (sicht.length - max) + ' ältere Einträge</p>' : '') : '<p class="am-sub">Keine Einträge.</p>');
  }

  // Mögliche Dubletten (Reiter in den Kundenkonten)
  var dub = { liste: null, sel: 0 };
  function dubLaden(neu) {
    if (dub.liste && !neu) return Promise.resolve(dub.liste);
    return sb.rpc('crm_dubletten').then(function (r) {
      if (r.error) throw r.error;
      var rows = r.data || [], ids = {};
      rows.forEach(function (p) { ids[p.a] = 1; ids[p.b] = 1; });
      var alle = Object.keys(ids), teile = [];
      for (var i = 0; i < alle.length; i += 150) teile.push(sb.from('customer_overview').select('id,kunden_nr,name,firma,strasse,plz,ort,telefon,email,faelle,offen,letzte_aktivitaet').in('id', alle.slice(i, i + 150)));
      return Promise.all(teile).then(function (rs) {
        var K = {}; rs.forEach(function (x) { (x.data || []).forEach(function (k) { K[k.id] = k; }); });
        dub.liste = rows.filter(function (p) { return K[p.a] && K[p.b]; }).map(function (p) {
          p.ka = K[p.a]; p.kb = K[p.b]; p.sicher = p.punkte >= 4 || (p.name_passt && p.punkte >= 2); return p; })
          .sort(function (x, y) { return (y.sicher - x.sicher) || (y.punkte - x.punkte); });
        state.dubCount = dub.liste.length;
        return dub.liste;
      });
    });
  }
  function dubListe(list) {
    list.innerHTML = '<div class="dash-empty">Dubletten werden gesucht …</div>';
    dubLaden().then(function (rows) {
      if ($('crm-tabs')) tabs();
      list.innerHTML = rows.map(function (p, i) {
        return '<button type="button" class="crm-item' + (i === dub.sel ? ' on' : '') + '" data-dub="' + i + '"><b>' + esc(p.ka.name || p.ka.firma || '–') + ' / ' + esc(p.kb.name || p.kb.firma || '–') + '</b><span>gleich: ' + esc(p.gruende.join(', ')) +
          ' · <b style="display:inline;color:' + (p.sicher ? 'var(--accent)' : 'var(--text-muted)') + '">' + (p.sicher ? 'sehr wahrscheinlich' : 'möglich') + '</b></span></button>';
      }).join('') || '<div class="dash-empty">Keine möglichen Dubletten gefunden.</div>';
      if (rows.length) dubZeigen(Math.min(dub.sel, rows.length - 1));
      else $('crm-detail').innerHTML = '<div class="dash-panel"><div class="dash-empty">Nichts zu tun.</div></div>';
    }).catch(function (e) { list.innerHTML = '<div class="dash-error">' + esc(e.message) + '</div>'; });
  }
  function dubZeigen(i) {
    var p = dub.liste[i], box = $('crm-detail'); if (!p || !box) return;
    dub.sel = i;
    document.querySelectorAll('#crm-list .crm-item').forEach(function (b) { b.classList.toggle('on', +b.dataset.dub === i); });
    var A = p.ka, B = p.kb;
    var keep = (B.faelle > A.faelle || (B.faelle === A.faelle && B.kunden_nr < A.kunden_nr)) ? 'b' : 'a';
    var F = [['name', 'Name'], ['firma', 'Firma'], ['strasse', 'Straße'], ['plz', 'PLZ'], ['ort', 'Ort'], ['telefon', 'Telefon'], ['email', 'E-Mail']];
    var norm = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9äöüß@.]/g, ''); };
    box.innerHTML = '<div class="dash-panel"><div class="dash-panel-title">Mögliches Duplikat ' + (i + 1) + ' von ' + dub.liste.length + '</div>' +
      '<div class="crm-tabs" style="margin:6px 0 12px">' + p.gruende.map(function (g) { return '<span class="wv-chip gruen">gleich: ' + esc(g) + '</span>'; }).join('') + (p.name_passt ? '' : '<span class="wv-chip gelb">Namen verschieden</span>') + '</div>' +
      '<div class="dub-tw"><table class="ak-table dub"><thead><tr><th></th>' + [['a', A], ['b', B]].map(function (x) {
        return '<th><label class="dub-keep"><input type="radio" name="keep" value="' + x[0] + '"' + (keep === x[0] ? ' checked' : '') + '> Konto ' + x[1].kunden_nr + ' behalten</label><small>' + x[1].faelle + (x[1].faelle === 1 ? ' Fall' : ' Fälle') + (x[1].offen ? ', ' + x[1].offen + ' offen' : '') + ' · <button type="button" class="ak-lnk" data-show="' + x[1].id + '">ansehen</button></small></th>'; }).join('') + '</tr></thead><tbody>' +
      F.map(function (f) {
        var va = A[f[0]], vb = B[f[0]], gleich = norm(va) === norm(vb);
        if (!va && !vb) return '';
        return '<tr><td class="am-sub">' + f[1] + '</td>' + [['a', va], ['b', vb]].map(function (x) {
          return '<td>' + (x[1] ? '<label class="dub-opt"><input type="radio" name="f_' + f[0] + '" value="' + x[0] + '"' + ((gleich ? x[0] === keep : (x[0] === keep ? x[1] : !(x[0] === 'a' ? vb : va))) ? ' checked' : '') + '>' + esc(x[1]) + (gleich ? ' <em>gleich</em>' : '') + '</label>' : '<span class="am-sub">leer</span>') + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="dash-hint">Alle Fälle und Fahrzeuge landen im behaltenen Konto. Der Trello-Abgleich ordnet neue Karten danach diesem Konto zu und überschreibt die gewählten Stammdaten nicht.</p>' +
      '<div class="crm-acts"><button type="button" class="dash-btn" id="dub-go">Zusammenführen</button><button type="button" class="crm-btn2" id="dub-no">Kein Duplikat</button><button type="button" class="crm-btn2" id="dub-next">Überspringen</button></div><div id="dub-msg"></div></div>';
    box.querySelectorAll('[data-show]').forEach(function (b) { b.onclick = function () { state.filter = 'alle'; tabs(); loadList(); showCustomer(b.dataset.show); }; });
    var weiter = function () { dub.liste.splice(i, 1); state.dubCount = dub.liste.length; tabs(); dubListe($('crm-list')); };
    $('dub-next').onclick = function () { if (dub.liste.length) dubZeigen((i + 1) % dub.liste.length); };
    $('dub-no').onclick = function () { sb.from('crm_keine_dubletten').upsert({ a: p.a, b: p.b }).then(function (r) { if (r.error) $('dub-msg').innerHTML = '<p class="dash-error">' + esc(r.error.message) + '</p>'; else weiter(); }); };
    $('dub-go').onclick = function () {
      var k = box.querySelector('input[name=keep]:checked').value, felder = {};
      F.forEach(function (f) { var r = box.querySelector('input[name=f_' + f[0] + ']:checked'); if (r) felder[f[0]] = (r.value === 'a' ? A : B)[f[0]]; });
      var behalten = k === 'a' ? A : B, weg = k === 'a' ? B : A;
      $('dub-go').disabled = true;
      sb.rpc('crm_zusammenfuehren', { p_behalten: behalten.id, p_weg: weg.id, p_felder: felder }).then(function (r) {
        if (r.error) { $('dub-go').disabled = false; $('dub-msg').innerHTML = '<p class="dash-error">' + esc(r.error.message) + '</p>'; return; }
        dub.liste = dub.liste.filter(function (x) { return x.a !== weg.id && x.b !== weg.id; });
        state.dubCount = dub.liste.length; dub.sel = Math.min(i, Math.max(0, dub.liste.length - 1));
        tabs(); dubListe($('crm-list'));
      });
    };
  }

  /* ------------------------------------------------- Admin-Bereich: Nutzer & Rechte */
  var HAUPT_ADMIN = 'nn@alpha-mobil.com'; // bleibt immer Admin (in der Datenbank genauso), damit sich niemand aussperrt
  function renderRechte(elId) {
    var el = $(elId); if (!el) return;
    hatRecht('admin').then(function (admin) {
      if (!admin) { el.innerHTML = ''; return; }
      el.innerHTML = '<div class="dash-panel"><div class="dash-panel-title">Nutzer &amp; Rechte</div><div class="dash-empty">Wird geladen …</div></div>';
      Promise.all([sb.from('crm_rechte').select('*'), sb.rpc('crm_nutzer')]).then(function (r) {
        if (r[0].error || r[1].error) throw (r[0].error || r[1].error);
        var zeilen = {}, std = null;
        (r[0].data || []).forEach(function (x) { if (x.email === '*') std = x; else zeilen[x.email] = { email: x.email, eigen: x, zuletzt: null }; });
        (r[1].data || []).forEach(function (u) { var z = zeilen[u.email] || (zeilen[u.email] = { email: u.email, eigen: null }); z.zuletzt = u.zuletzt; z.konto = true; });
        std = std || { email: '*', rechte: [], admin: false };
        var liste = Object.keys(zeilen).sort().map(function (k) { return zeilen[k]; });
        var box = function (email, recht, an, aus, titel) { return '<td class="ar-c"><input type="checkbox" data-e="' + esc(email) + '" data-r="' + recht + '"' + (an ? ' checked' : '') + (aus ? ' disabled' : '') + ' title="' + esc(titel) + '"></td>'; };
        var zeile = function (z) {
          var e = z.email, eig = z.eigen, haupt = e === HAUPT_ADMIN, isStd = e === '*';
          var rechte = isStd ? std.rechte : (eig ? eig.rechte : std.rechte), adm = haupt || (eig && eig.admin);
          return '<tr class="' + (!isStd && !eig ? 'ar-std' : '') + '"><td><b>' + (isStd ? 'Standard' : esc(e)) + '</b><small>' +
            (isStd ? 'gilt für alle Alpha-Mobil-Adressen ohne eigene Zeile' : (eig ? (adm ? 'Admin · sieht alles' : 'eigene Rechte') : 'nutzt Standard') +
              (z.konto ? (z.zuletzt ? ' · zuletzt ' + fmtD(z.zuletzt) : ' · noch nie angemeldet') : ' · noch kein Zugang angelegt')) + '</small></td>' +
            RECHTE.map(function (x) { return box(e, x[0], adm || rechte.indexOf(x[0]) >= 0, adm, x[1]); }).join('') +
            (isStd ? '<td class="ar-c">–</td><td></td>' : box(e, 'admin', adm, haupt, 'Admin: sieht alles und verwaltet Rechte') +
              '<td class="ar-c">' + (eig && !haupt ? '<button type="button" class="dash-link-btn" data-reset="' + esc(e) + '" title="Eigene Rechte löschen, dann gilt wieder der Standard">Standard</button>' : '') + '</td>') + '</tr>';
        };
        el.innerHTML = '<div class="dash-panel"><div class="am-head"><div class="dash-panel-title" style="margin:0">Nutzer &amp; Rechte</div><span class="dash-meta" id="ar-msg"></span></div>' +
          '<p class="dash-hint">Haken = Menüpunkt sichtbar und nutzbar. Ohne Haken ist der Menüpunkt für diese E-Mail ausgeblendet, und die Datenbank gibt die Daten auch nicht heraus. Änderungen werden sofort gespeichert und gelten beim nächsten Laden der Seite.</p>' +
          '<div class="ar-wrap"><table class="ar-tab"><thead><tr><th>E-Mail</th>' + RECHTE.map(function (x) { return '<th title="' + esc(x[2]) + '">' + esc(x[1]) + '</th>'; }).join('') + '<th>Admin</th><th></th></tr></thead><tbody>' +
          zeile({ email: '*' }) + liste.map(zeile).join('') + '</tbody></table></div>' +
          '<form class="crm-toolbar" id="ar-neu" style="margin:12px 0 0"><input type="email" class="crm-input" required placeholder="neue E-Mail, z. B. name@alpha-mobil.com" style="max-width:360px">' +
          '<button class="dash-btn" type="submit">+ E-Mail hinzufügen</button></form>' +
          '<p class="dash-hint" style="margin:6px 0 0">Neue Personen legen danach selbst ihren Zugang an („Noch kein Passwort? Zugang anlegen“ bei der Anmeldung). Adressen außerhalb von alpha-mobil.com brauchen eine eigene Zeile hier.</p></div>';
        var msg = function (t, fehler) { var m = $('ar-msg'); if (m) { m.textContent = t; m.style.color = fehler ? 'var(--danger, #c0392b)' : ''; } };
        var speichern = function (row) {
          msg('Wird gespeichert …');
          return sb.from('crm_rechte').upsert(row).then(function (x) {
            if (x.error) { msg(x.error.message, true); return renderRechte(elId); }
            msg('Gespeichert ✓');
            if (row.email === rechteCache.mail || row.email === '*') { rechteCache = { mail: null, p: null }; if (window.onCrmAuth) window.onCrmAuth('RECHTE'); }
            renderRechte(elId);
          });
        };
        el.querySelector('tbody').addEventListener('change', function (ev) {
          var cb = ev.target; if (!cb.dataset || !cb.dataset.e) return;
          var e = cb.dataset.e, z = e === '*' ? { eigen: std } : zeilen[e], alt = z.eigen || { rechte: std.rechte, admin: false };
          var row = { email: e, rechte: alt.rechte.slice(), admin: !!alt.admin };
          if (cb.dataset.r === 'admin') row.admin = cb.checked;
          else { row.rechte = row.rechte.filter(function (x) { return x !== cb.dataset.r; }); if (cb.checked) row.rechte.push(cb.dataset.r); }
          speichern(row);
        });
        el.querySelector('tbody').addEventListener('click', function (ev) {
          var b = ev.target.closest('[data-reset]'); if (!b) return;
          msg('Wird gespeichert …');
          sb.from('crm_rechte').delete().eq('email', b.dataset.reset).then(function (x) { if (x.error) return msg(x.error.message, true); msg('Auf Standard zurückgesetzt ✓'); renderRechte(elId); });
        });
        $('ar-neu').addEventListener('submit', function (ev) {
          ev.preventDefault();
          var e = ev.target.querySelector('input').value.trim().toLowerCase(); if (!e) return;
          if (zeilen[e] && zeilen[e].eigen) return msg('Diese E-Mail steht schon in der Liste.', true);
          speichern({ email: e, rechte: std.rechte.slice(), admin: false });
        });
      }).catch(function (e) { el.innerHTML = '<div class="dash-panel"><div class="dash-panel-title">Nutzer &amp; Rechte</div><div class="dash-error">' + esc(e.message || e) + '</div></div>'; });
    });
  }

  // Nutzer & Rechte als eigene Seite (aus der Kachel im Admin-Bereich)
  function renderRechteSeite() {
    current = 'rechte';
    needLogin('crm-rechte', 'Nutzer & Rechte', ZURUECK_ADMIN).then(function (ok) {
      if (!ok) return;
      shell('crm-rechte', 'Nutzer & Rechte', ZURUECK_ADMIN, '<div id="crm-rechte-tab"></div>');
      userLine('crm-rechte');
      renderRechte('crm-rechte-tab');
    });
  }
  // Kurzinfo für die Kachel im Admin-Bereich
  function rechteInfo() {
    return hatRecht('admin').then(function (admin) {
      if (!admin) return null;
      return Promise.all([sb.from('crm_rechte').select('email,rechte,admin'), sb.rpc('crm_nutzer')]).then(function (r) {
        if (r[0].error || r[1].error) throw (r[0].error || r[1].error);
        var rows = r[0].data || [], std = rows.filter(function (x) { return x.email === '*'; })[0] || { rechte: [] };
        var name = function (k) { var f = RECHTE.filter(function (x) { return x[0] === k; })[0]; return f ? f[1] : k; };
        var admins = rows.filter(function (x) { return x.admin; }).map(function (x) { return x.email; });
        if (admins.indexOf(HAUPT_ADMIN) < 0) admins.unshift(HAUPT_ADMIN);
        return { nutzer: (r[1].data || []).length, eigene: rows.filter(function (x) { return x.email !== '*'; }).length, admins: admins, standard: std.rechte.map(name) };
      });
    });
  }

  /* Öffentliche Schnittstelle für index.html */
  window.AMCRM = {
    // Supabase-Client für andere Teile des Dashboards (Tourenplaner)
    client: client,
    show: function (which) { if (which === 'rechte') renderRechteSeite(); else if (which === 'kanban') renderKanban(); else if (which === 'werkstaetten') renderWerkstaetten(); else if (which === 'wiedervorlagen') renderWiedervorlagen(); else renderCustomers(); },
    // Werkstattsuche (PLZ-Karte): Werkstätten nur noch aus Supabase, null = nicht angemeldet
    loadWerkstaetten: loadWerkstaettenFuerSuche,
    istWerkstattAdmin: istWerkstattAdmin,
    // Rechte pro E-Mail: null = nicht angemeldet, sonst Liste (z. B. ['plz','customers','admin'])
    rechte: meineRechte,
    renderRechte: renderRechte,
    rechteInfo: rechteInfo,
    parseWerkstattZeile: parseZeile,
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
