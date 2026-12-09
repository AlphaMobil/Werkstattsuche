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

HIER = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HIER, '..', 'falluebersicht'))
from build import parse_desc, DONE, CLOSED  # gleiche Leseregeln wie die Fallübersicht

TRELLO = 'https://api.trello.com/1'


# ---------------------------------------------------------------- HTTP-Helfer
def _http(req, versuche=4):
    for v in range(versuche):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read()
                return json.loads(body) if body else None, r.headers
        except urllib.error.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                time.sleep(5 * (v + 1)); continue
            raise RuntimeError(f'HTTP {e.code} bei {req.full_url.split("?")[0]}: {e.read()[:300]!r}') from None
        except urllib.error.URLError:
            time.sleep(5 * (v + 1))
    raise RuntimeError(f'nicht erreichbar: {req.full_url.split("?")[0]}')


def trello(pfad, **params):
    q = urllib.parse.urlencode(params)
    auth = f'OAuth oauth_consumer_key="{os.environ["TRELLO_KEY"]}", oauth_token="{os.environ["TRELLO_TOKEN"]}"'
    req = urllib.request.Request(f'{TRELLO}{pfad}?{q}', headers={'Authorization': auth, 'Accept': 'application/json'})
    return _http(req)[0]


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

    def upsert(self, tabelle, rows, konflikt, ignorieren=False):
        prefer = 'resolution=' + ('ignore' if ignorieren else 'merge') + '-duplicates,return=minimal'
        for i in range(0, len(rows), 500):
            teil = rows[i:i + 500]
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


def kommentare(bid, seit):
    out, before = [], None
    for _ in range(200):
        p = dict(filter='commentCard', limit=1000, fields='data,date', memberCreator_fields='fullName')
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
    for t in re.split(r'[,/;]| oder ', f.get('Telefon', '')):
        if norm_tel(t): keys.append(('tel', norm_tel(t)))
    mail = (f.get('E-Mail') or '').strip().lower()
    if re.match(r'[^@\s]+@[^@\s]+\.[a-z]{2,}$', mail): keys.append(('email', mail))
    fin = re.sub(r'[^A-Z0-9]', '', (f.get('FIN') or '').upper())
    if len(fin) >= 6: keys.append(('fin', fin))
    plz = re.sub(r'\D', '', f.get('PLZ', ''))[:5]
    nm = norm_name(f.get('Name'))
    if nm and len(plz) == 5: keys.append(('name_plz', f'{nm}|{plz}'))
    return keys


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

    partner, karten, work = [], [], []
    for bid in boards:
        try:
            b = trello(f'/boards/{bid}', fields='name,shortLink,url')
        except RuntimeError as e:
            print(f'::warning::Board {bid} übersprungen (kein Zugriff?): {e}')
            continue
        partner.append({'id': b['id'], 'name': b['name'], 'short_link': b.get('shortLink'), 'url': b.get('url')})
        listen = {l['id']: l['name'] for l in trello(f'/boards/{bid}/lists', filter='all', fields='name')}
        ks = alle_karten(bid)
        for k in ks:
            k['_board'] = b['id']; k['_liste'] = listen.get(k.get('idList'), '–')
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
        f = parse_desc(k.get('desc')); felder[k['id']] = f
        keys[k['id']] = schluessel(f)
        for key in keys[k['id']]:
            namen.setdefault(key, set()).add(norm_name(f.get('Name')) or k['id'])
    # Merkmale, die bei vielen verschiedenen Namen vorkommen (z. B. Firmen- oder Werkstattnummer),
    # verbinden keine Kunden – sonst würden fremde Fälle in einem Konto landen.
    sammel = {key for key, n in namen.items() if len(n) > 3}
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
    for gk in gruppen.values():
        # vorhandenes Konto wiederverwenden (über Karte oder Merkmal), sonst neu anlegen
        treffer = [vorhanden[k['id']]['customer_id'] for k in gk if vorhanden.get(k['id'], {}).get('customer_id') in kunden]
        treffer += [key_kunde[key] for k in gk for key in keys[k['id']] if key_kunde.get(key) in kunden]
        if treffer:
            cid = max(set(treffer), key=treffer.count)
        else:
            cid = str(uuid.uuid4())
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
                fin = re.sub(r'[^A-Z0-9]', '', (f.get('FIN') or '').upper())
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
    db.upsert('customers', einheitlich(neue_kunden + kunden_upd, spalten), 'id')
    db.upsert('customer_keys', list({(r['kind'], r['value']): r for r in key_rows}.values()), 'kind,value', ignorieren=True)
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
            'liste': liste, 'status': st, 'archiviert': bool(k.get('closed')),
            'faellig': k.get('due'), 'faellig_erledigt': k.get('dueComplete'),
            'angelegt': angelegt(k['id']), 'letzte_aktivitaet': k.get('dateLastActivity'),
            'url': k.get('shortUrl') or k.get('url'), 'felder': felder[k['id']],
            'labels': [l.get('name') for l in (k.get('labels') or []) if l.get('name')],
            'synced_at': jetzt,
        })
    db.upsert('cases', faelle, 'id')
    bekannt = {k['id'] for k in karten}
    db.upsert('case_work', [w for w in work if w['case_id'] in bekannt], 'id')
    db.upsert('sync_state', [{'key': 'kommentare_seit', 'value': jetzt}, {'key': 'letzter_abgleich', 'value': jetzt}], 'key')

    ohne = sum(1 for f in faelle if not f['customer_id'])
    zeile = (f'{len(karten)} Karten aus {len(partner)} Boards · {len(neue_kunden)} neue Kundenkonten · '
             f'{len(kunden_upd)} aktualisiert · {ohne} Karten ohne Kundenkonto')
    print(zeile)
    print('::notice::' + zeile)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as f:
            f.write('- ' + zeile + '\n')


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(f'::error::Abgleich fehlgeschlagen: {e}')
        raise
