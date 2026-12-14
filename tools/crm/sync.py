#!/usr/bin/env python3
"""Gleicht alle Trello-Karten mit der Supabase-Datenbank ab und legt daraus Kundenkonten an.

Läuft als GitHub Action (stündlich und per Knopfdruck). Kundendaten landen NUR in Supabase,
nie im (öffentlichen) Repository.

Umgebungsvariablen (GitHub-Secrets):
  TRELLO_KEY, TRELLO_TOKEN     – Trello-API (nur Lesen)
  SUPABASE_URL                 – z. B. https://abcd.supabase.co
  SUPABASE_SERVICE_ROLE_KEY    – service_role-Schlüssel (umgeht RLS, nur hier verwenden)
  CRM_BOARDS                   – optional: Board-Links/IDs, durch Komma oder Zeilenumbruch getrennt
  FU_PARTNER                   – optional: wie bei der Fallübersicht; deren Boards werden mit abgeglichen

Zuordnung: Karten mit gleicher Telefonnummer, E-Mail, FIN oder gleichem Namen + PLZ gehören zum
selben Kunden. Von Hand zugeordnete Karten (zuordnung = 'manuell') werden nicht verändert,
von Hand gepflegte Stammdaten (customers.manuell) werden nicht überschrieben.
"""
import json, os, re, sys, time, uuid, urllib.parse, urllib.request, urllib.error
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

HIER = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HIER, '..', 'falluebersicht'))
from build import parse_desc, DONE, CLOSED  # gleiche Leseregeln wie die Fallübersicht
sys.path.insert(0, HIER)
import teile  # Ersatzteile aus Kommentaren

TRELLO = 'https://api.trello.com/1'


# ---------------------------------------------------------------- HTTP-Helfer
def _http(req, versuche=4):
    letzter = None
    for v in range(versuche):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read()
                return json.loads(body) if body else None, r.headers
        except urllib.error.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                letzter = f"HTTP {e.code}: {e.read()[:200]!r}"; time.sleep(5 * (v + 1)); continue
            raise RuntimeError(f'HTTP {e.code} bei {req.full_url.split("?")[0]}: {e.read()[:300]!r}') from None
        except (urllib.error.URLError, OSError) as e:  # Verbindungsabbruch, Zeitüberschreitung
            letzter = e
            time.sleep(5 * (v + 1))
    raise RuntimeError(f'nicht erreichbar: {req.full_url.split("?")[0]} ({letzter!r})')


def trello(pfad, methode='GET', **params):
    q = urllib.parse.urlencode(params)
    auth = f'OAuth oauth_consumer_key="{os.environ["TRELLO_KEY"]}", oauth_token="{os.environ["TRELLO_TOKEN"]}"'
    req = urllib.request.Request(f'{TRELLO}{pfad}?{q}', method=methode, headers={'Authorization': auth, 'Accept': 'application/json'})
    return _http(req, versuche=1 if methode != 'GET' else 4)[0]


class DB:
    def __init__(self, url, key):
        self.base = url.rstrip('/') + '/rest/v1'
        self.h = {'apikey': key, 'Content-Type': 'application/json'}
        if key.startswith('eyJ'):  # alter service_role-JWT; neue sb_secret_-Schlüssel nur im apikey-Header
            self.h['Authorization'] = f'Bearer {key}'

    def select(self, tabelle, spalten='*', filter_=''):
        out, off = [], 0
        while True:
            h = dict(self.h, Range=f'{off}-{off + 999}')
            url = f'{self.base}/{tabelle}?select={spalten}' + (f'&{filter_}' if filter_ else '')
            rows, _ = _http(urllib.request.Request(url, headers=h))
            out += rows or []
            if not rows or len(rows) < 1000: return out
            off += 1000

    def delete(self, tabelle, ids):
        for i in range(0, len(ids), 100):
            liste = ','.join(ids[i:i + 100])
            req = urllib.request.Request(f'{self.base}/{tabelle}?id=in.({liste})', method='DELETE', headers=dict(self.h, Prefer='return=minimal'))
            _http(req)

    def patch(self, tabelle, filter_, werte):
        req = urllib.request.Request(f'{self.base}/{tabelle}?{filter_}', method='PATCH', data=json.dumps(werte).encode(),
                                     headers=dict(self.h, Prefer='return=minimal'))
        _http(req)

    def delete_where(self, tabelle, filter_):
        req = urllib.request.Request(f'{self.base}/{tabelle}?{filter_}', method='DELETE', headers=dict(self.h, Prefer='return=minimal'))
        _http(req)

    def upsert(self, tabelle, rows, konflikt, ignorieren=False):
        prefer = 'resolution=' + ('ignore' if ignorieren else 'merge') + '-duplicates,return=minimal'
        for i in range(0, len(rows), 200):
            teil = rows[i:i + 200]
            req = urllib.request.Request(f'{self.base}/{tabelle}?on_conflict={konflikt}', method='POST',
                                         data=json.dumps(teil, ensure_ascii=False).encode(),
                                         headers=dict(self.h, Prefer=prefer))
            _http(req)


# ---------------------------------------------------------------- Trello lesen
def board_id(s):
    m = re.search(r'/b/([A-Za-z0-9]+)', s)
    return m.group(1) if m else s.strip()


def boards_aus_env():
    ids = [board_id(x) for x in re.split(r'[,\n]', os.environ.get('CRM_BOARDS', '')) if x.strip()]
    try:
        ids += [board_id(p['board']) for p in json.loads(os.environ.get('FU_PARTNER') or '[]')]
    except ValueError:
        pass
    return list(dict.fromkeys(ids))


def alle_karten(bid):
    karten, before = [], None
    felder = 'name,desc,due,dueComplete,dateLastActivity,shortUrl,url,idList,labels,closed'
    while True:
        p = dict(fields=felder, limit=1000)
        if before: p['before'] = before
        teil = trello(f'/boards/{bid}/cards/all', **p)
        karten += teil
        if len(teil) < 1000: return karten
        before = min(k['id'] for k in teil)


def kommentare(bid, seit, filter_='commentCard'):
    out, before = [], None
    for _ in range(200):
        p = dict(filter=filter_, limit=1000, fields='data,date', memberCreator_fields='fullName')
        if seit: p['since'] = seit
        if before: p['before'] = before
        teil = trello(f'/boards/{bid}/actions', **p)
        out += teil
        if len(teil) < 1000: break
        before = teil[-1]['id']
    return out


# ---------------------------------------------------------------- Zuordnung
def norm_tel(s):
    d = re.sub(r'\D', '', s or '')
    if d.startswith('0049'): d = '0' + d[4:].lstrip('0')
    elif d.startswith('49') and len(d) > 10: d = '0' + d[2:].lstrip('0')
    return d if len(d) >= 6 else ''


def norm_name(s):
    s = (s or '').lower()
    s = re.sub(r'\b(herr|frau|divers|dr\.?|prof\.?)\b', ' ', s)
    for a, b in (('ä', 'ae'), ('ö', 'oe'), ('ü', 'ue'), ('ß', 'ss')):
        s = s.replace(a, b)
    return ' '.join(sorted(re.findall(r'[a-z]+', s)))


def schluessel(f):
    keys = []
    for t in re.split(r'[,/;]| oder ', f.get('Telefon', '')) + list(f.get('_tel_extra') or []):
        if norm_tel(t) and ('tel', norm_tel(t)) not in keys: keys.append(('tel', norm_tel(t)))
    mail = (f.get('E-Mail') or '').strip().lower()
    if re.match(r'[^@\s]+@[^@\s]+\.[a-z]{2,}$', mail): keys.append(('email', mail))
    fin = norm_fin(f.get('FIN'))
    if echte_fin(fin): keys.append(('fin', fin))
    plz = re.sub(r'\D', '', f.get('PLZ', ''))[:5]
    nm = norm_name(f.get('Name'))
    if nm and len(plz) == 5: keys.append(('name_plz', f'{nm}|{plz}'))
    return keys


ALIASE = {
    'name': 'Name', 'name, vorname': 'Name', 'vorname, name': 'Name', 'name/vorname': 'Name', 'vorname name': 'Name', 'kunde': 'Name',
    'strasse': 'Strasse', 'straße': 'Strasse', 'str.': 'Strasse', 'anschrift': 'Strasse', 'adresse': 'Strasse',
    'plz': 'PLZ', 'postleitzahl': 'PLZ', 'ort': 'Ort', 'wohnort': 'Ort', 'stadt': 'Ort',
    'telefon': 'Telefon', 'tel': 'Telefon', 'tel.': 'Telefon', 'telefonnummer': 'Telefon', 'mobil': 'Telefon2', 'handy': 'Telefon2', 'mobilnummer': 'Telefon2',
    'e-mail': 'E-Mail', 'email': 'E-Mail', 'mail': 'E-Mail',
    'fahrzeugmodell': 'Fahrzeug', 'fahrzeug': 'Fahrzeug', 'modell': 'Fahrzeug',
    'fahrgestellnummer': 'FIN', 'fahrgestellnr': 'FIN', 'fahrgestellnr.': 'FIN', 'fahrgestell-nr': 'FIN', 'fin': 'FIN', 'vin': 'FIN',
    'km-stand': 'km', 'km stand': 'km', 'kilometerstand': 'km', 'kaufdatum': 'Kaufdatum',
}
RE_MAIL = re.compile(r'[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}')
RE_TEL = re.compile(r'(?<!\d)(?<!\d\.)(?:\+49|0049|0)[\s\-/]?[1-9][\d\s\-/]{5,16}\d(?![\d.])')
RE_FIN = re.compile(r'\b[A-Z0-9]{17}\b')
EIGENE = ('alpha-mobil', 'alphamobil')


def lesen(karte):
    """Kartendaten wie die Fallübersicht lesen und um ältere, unbeschriftete Formate ergänzen."""
    desc = karte.get('desc') or ''
    f = parse_desc(desc)
    sauber = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', desc).replace('**', '')
    for z in sauber.splitlines():
        m = re.match(r'\s*([A-Za-zÄÖÜäöüß.,/\- ]{2,30}?)\s*(?::|\t)\s*(.+)$', z)
        if not m: continue
        feld = ALIASE.get(m.group(1).strip().lower())
        wert = m.group(2).strip()
        if feld and wert and wert not in ('-', '.', '–'):
            f.setdefault(feld, wert[:120])
    text = (karte.get('name') or '') + '\n' + sauber
    if not f.get('E-Mail'):
        mails = [x for x in RE_MAIL.findall(text) if not any(e in x.lower() for e in EIGENE)]
        if mails: f['E-Mail'] = mails[0]
    tels = [t for t in RE_TEL.findall(text) if 9 <= len(re.sub(r'\D', '', t)) <= 14]
    if len(re.sub(r'\D', '', f.get('Telefon', ''))) < 6:
        f.pop('Telefon', None)
        ersatz = f.get('Telefon2') or (tels[0].strip() if tels else '')
        if ersatz: f['Telefon'] = ersatz
    f['_tel_extra'] = [f.get('Telefon2', '')] + tels
    if not f.get('FIN'):
        for kand in RE_FIN.findall(text.upper()):
            if sum(ch.isdigit() for ch in kand) >= 4 and sum(ch.isalpha() for ch in kand) >= 2:
                f['FIN'] = kand; break
    if not f.get('PLZ'):
        m = re.match(r'\D{0,20}?(\d{5})\s+([A-ZÄÖÜ][\wäöüß\-]+)', karte.get('name') or '')
        if m:
            f['PLZ'] = m.group(1); f.setdefault('Ort', m.group(2))
    if not f.get('Name'):
        # Titel wie "49088 Osnabrück, Funke Sven – ..." → Name hinter Ort und Komma
        m = re.search(r'\d{5}\s+[A-ZÄÖÜ][\wäöüß\-]+(?:\s[A-ZÄÖÜ][\wäöüß\-]+)?\s*,\s*((?:[A-ZÄÖÜ][a-zäöüß\-]+\s?){2,3})', karte.get('name') or '')
        if m: f['Name'] = m.group(1).strip()
    return f


def norm_fin(s):
    s = re.sub(r'[^A-Z0-9]', '', (s or '').upper())
    return s.replace('O', '0').replace('I', '1').replace('Q', '0')


def echte_fin(fin):
    """Nur echte Fahrgestellnummern verbinden Kunden – keine Platzhalter wie 000000000, Modellcodes oder 'nicht vorhanden'."""
    return (len(fin) == 17 and len(set(fin)) > 4
            and sum(c.isdigit() for c in fin) >= 4 and sum(c.isalpha() for c in fin) >= 2)


def angelegt(card_id):
    return datetime.fromtimestamp(int(card_id[:8], 16), timezone.utc).isoformat()


class UF:
    def __init__(self): self.p = {}
    def find(self, x):
        self.p.setdefault(x, x)
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]; x = self.p[x]
        return x
    def union(self, a, b): self.p[self.find(a)] = self.find(b)


def strasse_plz_ort(f):
    return f.get('Strasse'), re.sub(r'\D', '', f.get('PLZ', ''))[:5] or None, f.get('Ort')


# ---------------------------------------------------------------- Ablauf
def main():
    fehlt = [v for v in ('TRELLO_KEY', 'TRELLO_TOKEN', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY') if not os.environ.get(v)]
    if fehlt:
        print('::error::Noch nicht eingerichtet – fehlende GitHub-Secrets: ' + ', '.join(fehlt) + '. Nichts geändert.')
        sys.exit(1)
    boards = boards_aus_env()
    if not boards:
        print('::error::Keine Boards angegeben (Variable CRM_BOARDS oder Secret FU_PARTNER). Nichts geändert.')
        sys.exit(1)
    db = DB(os.environ['SUPABASE_URL'], os.environ['SUPABASE_SERVICE_ROLE_KEY'])
    jetzt = datetime.now(timezone.utc).isoformat(timespec='seconds')
    status = {r['key']: r['value'] for r in db.select('sync_state')}
    seit = status.get("kommentare_seit") or None  # leer = alle Kommentare neu holen
    listen_seit = status.get("listen_seit") or None  # Listenwechsel für die Zeitleiste; leer = alle holen

    partner, karten, work = [], [], []
    for bid in boards:
        try:
            b = trello(f'/boards/{bid}', fields='name,shortLink,url')
        except RuntimeError as e:
            print(f'::warning::Board {bid} übersprungen (kein Zugriff?): {e}')
            continue
        partner.append({'id': b['id'], 'name': b['name'], 'short_link': b.get('shortLink'), 'url': b.get('url')})
        alle_listen = trello(f'/boards/{bid}/lists', filter='all', fields='name,closed')
        listen = {l['id']: l['name'] for l in alle_listen}
        liste_archiviert = {l['id'] for l in alle_listen if l.get('closed')}
        ks = alle_karten(bid)
        for k in ks:
            k['_board'] = b['id']; k['_liste'] = listen.get(k.get('idList'), '–')
            # Karte in archivierter Liste zählt wie eine archivierte Karte (wie in der Team-Übersicht)
            k['_archiviert'] = bool(k.get('closed')) or k.get('idList') in liste_archiviert
        karten += ks
        for cl in trello(f'/boards/{bid}/checklists', checkItems='all', checkItem_fields='name,state', fields='idCard,name'):
            for it in cl.get('checkItems') or []:
                work.append({'id': it['id'], 'case_id': cl['idCard'], 'art': 'check', 'text': it['name'][:2000],
                             'erledigt': it.get('state') == 'complete', 'datum': None, 'autor': None})
        for a in kommentare(bid, seit):
            cid = ((a.get('data') or {}).get('card') or {}).get('id')
            if not cid: continue
            work.append({'id': a['id'], 'case_id': cid, 'art': 'kommentar', 'text': ((a.get('data') or {}).get('text') or '')[:4000],
                         'erledigt': None, 'datum': a.get('date'), 'autor': (a.get('memberCreator') or {}).get('fullName')})
        # Listenwechsel (Karte verschoben) für die Zeitleiste im Kundenkonto
        for a in kommentare(bid, listen_seit, 'updateCard:idList'):
            d = a.get('data') or {}
            cid = (d.get('card') or {}).get('id')
            von, nach = (d.get('listBefore') or {}).get('name'), (d.get('listAfter') or {}).get('name')
            if not cid or not nach: continue
            work.append({'id': a['id'], 'case_id': cid, 'art': 'liste', 'text': f'Von „{von or "?"}“ nach „{nach}“'[:2000],
                         'erledigt': None, 'datum': a.get('date'), 'autor': (a.get('memberCreator') or {}).get('fullName')})
        print(f"{b['name']}: {len(ks)} Karten")

    if not partner:
        print('::error::Kein einziges Board lesbar – TRELLO_KEY/TRELLO_TOKEN prüfen. Nichts geändert.')
        sys.exit(1)
    db.upsert('partners', partner, 'id')

    # Bestand aus der Datenbank
    vorhanden = {r['id']: r for r in db.select('cases', 'id,customer_id,zuordnung')}
    key_kunde = {(r['kind'], r['value']): r['customer_id'] for r in db.select('customer_keys')}
    kunden = {r['id']: r for r in db.select('customers', 'id,manuell')}

    # Karten über gemeinsame Merkmale zu Gruppen verbinden
    uf, felder, keys, namen = UF(), {}, {}, {}
    for k in karten:
        f = lesen(k); felder[k['id']] = f
        keys[k['id']] = schluessel(f)
        for key in keys[k['id']]:
            nm = norm_name(f.get('Name'))
            if nm: namen.setdefault(key, set()).add(nm)
    # Ein Merkmal (Telefon, E-Mail, FIN) verbindet nur Karten mit passendem Namen. Taucht es bei
    # verschiedenen Personen auf (Haushalt, Händler, weiterverkauftes Fahrzeug), wird es nicht genutzt.
    def passt(a, b):
        return bool({t for t in a.split() if len(t) >= 3} & {t for t in b.split() if len(t) >= 3})
    sammel = {key for key, n in namen.items()
              if key[0] != 'name_plz' and any(not passt(a, b) for a in n for b in n)}
    for k in karten:
        keys[k['id']] = [key for key in keys[k['id']] if key not in sammel]
    for k in karten:
        uf.find(('card', k['id']))
        for key in keys[k['id']]:
            uf.union(('card', k['id']), ('key',) + key)
    gruppen = {}
    for k in karten:
        alt = vorhanden.get(k['id'])
        if alt and alt.get('zuordnung') == 'manuell': continue
        if not keys[k['id']]: continue  # ohne Merkmal: bleibt im Eingang "ohne Kundenkonto"
        gruppen.setdefault(uf.find(('card', k['id'])), []).append(k)

    neue_kunden, kunden_upd, key_rows, fahrzeuge, zuordnung = [], [], [], {}, {}
    vergeben = set()
    # größte Gruppen zuerst: sie behalten ihr bisheriges Konto, falls früher zu viel zusammengelegt wurde
    for gk in sorted(gruppen.values(), key=len, reverse=True):
        # vorhandenes Konto wiederverwenden (über Karte oder Merkmal), sonst neu anlegen
        treffer = [vorhanden[k['id']]['customer_id'] for k in gk if vorhanden.get(k['id'], {}).get('customer_id') in kunden]
        treffer += [key_kunde[key] for k in gk for key in keys[k['id']] if key_kunde.get(key) in kunden]
        treffer = [t for t in treffer if t not in vergeben]
        if treffer:
            cid = max(set(treffer), key=treffer.count)
        else:
            cid = str(uuid.uuid4())
        vergeben.add(cid)
        neu = cid not in kunden
        gk.sort(key=lambda k: k['id'])  # alt → neu
        daten = {}
        for k in gk:  # neuere Karten überschreiben ältere Angaben
            f = felder[k['id']]
            s, p, o = strasse_plz_ort(f)
            for feld, wert in (('name', f.get('Name')), ('firma', f.get('Firma')), ('strasse', s), ('plz', p), ('ort', o),
                               ('telefon', f.get('Telefon')), ('email', f.get('E-Mail'))):
                if wert: daten[feld] = wert
            daten['partner_id'] = k['_board']
            if f.get('Fahrzeug') or f.get('FIN'):
                fin = norm_fin(f.get('FIN'))
                sk = fin or 'modell:' + (f.get('Fahrzeug') or '').strip().lower()
                v = fahrzeuge.setdefault((cid, sk), {'customer_id': cid, 'schluessel': sk})
                for feld, wert in (('modell', f.get('Fahrzeug')), ('fin', f.get('FIN')), ('km', f.get('km')),
                                   ('kaufdatum', f.get('Kaufdatum')), ('inspektion', f.get('Inspektion'))):
                    if wert: v[feld] = wert
                v['aktualisiert'] = jetzt
        if not daten.get('name'):
            daten['name'] = (gk[-1].get('name') or 'Unbekannt')[:120]
        daten.update(id=cid, aktualisiert=jetzt)
        if neu:
            neue_kunden.append(daten); kunden[cid] = {'id': cid, 'manuell': False}
        elif not kunden[cid].get('manuell'):
            kunden_upd.append(daten)
        for k in gk:
            zuordnung[k['id']] = cid
            for key in keys[k['id']]:
                key_rows.append({'kind': key[0], 'value': key[1], 'customer_id': cid})

    # Alle Zeilen einer Anfrage brauchen dieselben Spalten
    spalten = ['id', 'name', 'firma', 'strasse', 'plz', 'ort', 'telefon', 'email', 'partner_id', 'aktualisiert']
    einheitlich = lambda rows, cols: [{c: r.get(c) for c in cols} for r in rows]
    # Zwei Gruppen können auf dasselbe Konto zeigen: je Konto nur eine Zeile senden
    db.upsert('customers', einheitlich(list({r['id']: r for r in neue_kunden + kunden_upd}.values()), spalten), 'id')
    db.upsert('customer_keys', list({(r['kind'], r['value']): r for r in key_rows}.values()), 'kind,value')
    vcols = ['customer_id', 'schluessel', 'modell', 'fin', 'km', 'kaufdatum', 'inspektion', 'aktualisiert']
    db.upsert('vehicles', einheitlich(list(fahrzeuge.values()), vcols), 'customer_id,schluessel')

    faelle = []
    for k in karten:
        alt = vorhanden.get(k['id']) or {}
        manuell = alt.get('zuordnung') == 'manuell'
        liste = k['_liste']
        st = 'erledigt' if DONE.search(liste) else 'geschlossen' if CLOSED.search(liste) else 'offen'
        faelle.append({
            'id': k['id'], 'partner_id': k['_board'],
            'customer_id': alt.get('customer_id') if manuell else zuordnung.get(k['id']),
            'zuordnung': 'manuell' if manuell else 'auto',
            'titel': (k.get('name') or '')[:300], 'beschreibung': (k.get('desc') or '')[:20000],
            'liste': liste, 'status': st, 'archiviert': k['_archiviert'],
            'faellig': k.get('due'), 'faellig_erledigt': k.get('dueComplete'),
            'angelegt': angelegt(k['id']), 'letzte_aktivitaet': k.get('dateLastActivity'),
            'url': k.get('shortUrl') or k.get('url'), 'felder': {a: b for a, b in felder[k['id']].items() if not a.startswith('_') and a != 'Telefon2'},
            'labels': [l.get('name') for l in (k.get('labels') or []) if l.get('name')],
            'synced_at': jetzt,
        })
    db.upsert('cases', faelle, 'id')
    # Konten, die durch bessere Zuordnung leer geworden sind (automatisch angelegt, nie bearbeitet), entfernen
    belegt = {f['customer_id'] for f in faelle if f['customer_id']}
    belegt |= {r['customer_id'] for r in vorhanden.values() if r.get('zuordnung') == 'manuell' and r.get('customer_id')}
    leer = [r['id'] for r in db.select('customers', 'id,manuell,notiz') if r['id'] not in belegt and not r.get('manuell') and not r.get('notiz')]
    db.delete('customers', leer)
    bekannt = {k['id'] for k in karten}
    db.upsert('case_work', [w for w in work if w['case_id'] in bekannt], 'id')
    n_teile = ersatzteile(db, jetzt)
    n_tour = tour_kommentare(db)
    db.upsert('sync_state', [{'key': 'kommentare_seit', 'value': jetzt}, {'key': 'listen_seit', 'value': jetzt},
                             {'key': 'letzter_abgleich', 'value': jetzt}], 'key')

    ohne = sum(1 for f in faelle if not f['customer_id'])
    zeile = (f'{len(karten)} Karten aus {len(partner)} Boards · {len(neue_kunden)} neue Kundenkonten · '
             f'{len(kunden_upd)} aktualisiert · {ohne} Karten ohne Kundenkonto')
    zeile += f' · {len(leer)} leere Konten zusammengeführt · {n_teile} Ersatzteile aus Kommentaren'
    if n_tour: zeile += f' · {n_tour} Tour-Rückmeldungen nach Trello'
    print(zeile)
    print('::notice::' + zeile)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as f:
            f.write('- ' + zeile + '\n')


def tour_kommentare(db):
    """Rückmeldungen aus der Techniker-Ansicht, die das Handy nicht selbst nach Trello schreiben konnte, als Kommentar nachtragen."""
    try:
        offen = db.select('tour_rueckmeldungen', 'id,card_id,status,notiz,zeit,touren(name,datum)',
                          'trello_gesendet=is.null&card_id=not.is.null&status=neq.offen&order=zeit')
    except RuntimeError as e:  # Tabelle fehlt (Migration 010 noch nicht angewendet)
        print(f'::warning::Tour-Rückmeldungen nicht gelesen: {e}')
        return 0
    n = 0
    for r in offen:
        t = r.get('touren') or {}
        zeit = datetime.fromisoformat(r['zeit'].replace('Z', '+00:00')).astimezone(ZoneInfo('Europe/Berlin')).strftime('%H:%M')
        datum = ''
        if t.get('datum'):
            j, m, tg = t['datum'].split('-'); datum = f' ({tg}.{m}.{j})'
        text = (f"Tour {t.get('name') or ''}{datum}: " + ('erledigt' if r['status'] == 'erledigt' else 'Kunde nicht angetroffen') +
                f' um {zeit}' + (f" – {r['notiz']}" if r.get('notiz') else ''))
        try:
            trello(f"/cards/{r['card_id']}/actions/comments", methode='POST', text=text)
        except RuntimeError as e:
            print(f'::warning::Tour-Kommentar nicht nach Trello geschrieben (Token nur lesend?): {e}')
            return n
        db.patch('tour_rueckmeldungen', f"id=eq.{r['id']}", {'trello_gesendet': datetime.now(timezone.utc).isoformat()})
        n += 1
    return n


def ersatzteile(db, jetzt):
    """Alle Kommentare bei jedem Lauf neu auswerten, damit verbesserte Regeln auch für alte Kommentare gelten."""
    rows = []
    for w in db.select('case_work', 'id,case_id,text,datum', 'art=eq.kommentar'):
        for i, t in enumerate(teile.erkennen(w.get('text') or '')):
            rows.append({'id': f"{w['id']}:{i}", 'case_id': w['case_id'], 'work_id': w['id'], 'teil': t['teil'],
                         'menge': t.get('menge'), 'status': t.get('status'), 'lf': t.get('lf'), 're': t.get('re'),
                         'umlagerung': t.get('umlagerung'), 'satz': (t.get('satz') or '')[:500],
                         'datum': w.get('datum'), 'synced_at': jetzt})
    db.upsert('case_parts', rows, 'id')
    # Treffer, die nach geänderten Regeln oder gelöschten Kommentaren nicht mehr vorkommen
    db.delete_where('case_parts', 'synced_at=lt.' + urllib.parse.quote(jetzt))
    return len(rows)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(f'::error::Abgleich fehlgeschlagen: {e}')
        raise
