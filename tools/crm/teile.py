"""Ersatzteile aus freien Trello-Kommentaren erkennen.

Die Kommentare haben kein festes Muster („Zylinderkopf verbaut“, „Bitte Tacho ausbuchen“,
„teile ausgebucht mit lf 2025137900 re 204144“). Erkannt wird satzweise:
  * ein bekanntes Teil aus der Liste TEILE und
  * ein Hinweis, was damit passiert ist (verbaut, ausgebucht, versendet, bestellt, benötigt).
Mails von Kunden, Formular-Texte und Fragen werden übersprungen.
"""
import re

# (Anzeigename, Muster) – Reihenfolge: speziell vor allgemein, damit z. B. „Zylinderkopf“ nicht auch „Zylinder“ ergibt
TEILE = [
    ('Zylinderkopfdichtung', r'kopf\s*dichtung\w*'), ('Zylinderkopf', r'zylinderk(o|ö)pf\w*|\bat\s*kopf|\bkopf\b'),
    ('Zylinder', r'zylinder(?!k)\w*|zylinderset'), ('Kolben', r'kolben\w*'), ('Motor', r'\bmotor\b|\bat\s*motor|austauschmotor'),
    ('Ventildeckeldichtung', r'ventildeckel\w*'), ('Kurbelwelle', r'kurbelwelle\w*'),
    ('Variomatik', r'vario(matik|matic)?(?!k?riemen)(set|deckel|gewichte|rollen)?\w*'),
    ('Antriebsriemen', r'(antriebs|keil|variomatik|vario)?\s?rie(h)?men\b'),
    ('Kupplung', r'kupplung\w*'), ('Kupplungsglocke', r'kupplungsglocke'),
    ('Batterie', r'(starter)?batterie\w*'), ('Akku', r'\bakku\w*'), ('Ladegerät', r'ladeger(ä|ae)t\w*'), ('BMS', r'\bbms\b'),
    ('Vergaser', r'vergaser\w*'), ('Einspritzdüse', r'einspritz(d(ü|ue)se|duese)\w*|\bdüse\b'),
    ('Einspritzbrücke', r'einspritzbr(ü|ue)cke\w*'), ('Einspritzanlage', r'einspritz(anlage|system|krümmer|pumpe|ung)\w*'),
    ('Benzinpumpe', r'(benzin|kraftstoff|at\s)?pumpe\b(?!nrelais)|benzinpumpe|kraftstoffpumpe'),
    ('Benzinfilter', r'(benzin|kraftstoff)filter\w*'), ('Benzinhahn', r'benzinhahn\w*'),
    ('Kraftstoffschlauch', r'(benzin|kraftstoff)(leitung|schlauch|schläuche)\w*'),
    ('Tankgeber', r'tank(geber|uhr|gebereinheit)\w*'), ('Tank', r'\btank\b'),
    ('Luftfilter', r'luftfilter\w*'), ('Ölfilter', r'(ö|oe)lfilter\w*'),
    ('Zündspule', r'z(ü|ue)ndspule\w*'), ('Zündkerzenstecker', r'z(ü|ue)ndkerzenstecker\w*'), ('Zündkerze', r'z(ü|ue)ndkerze(n)?\b'),
    ('CDI', r'\bcdi\b'), ('Steuergerät (ECU)', r'\becu\b|steuerger(ä|ae)t\w*|steuereinheit\w*|motorsteuerung'),
    ('Pickup', r'pick\s?-?up'), ('Lichtmaschine', r'lichtmaschine\w*|\blima\b'), ('Anlasser', r'anlasser\w*'),
    ('Magnetschalter', r'magnets(c)?h?alter\w*'), ('Relais', r'\w*relais\b'), ('Blinkgeber', r'blinkgeber\w*'),
    ('Regler', r'\bregler\b|gleichrichter\w*'), ('Kabelbaum', r'kabel\s?baum\w*'), ('Steckverbindung', r'steckverbindung\w*|kompaktstecker'),
    ('Zündschloss', r'z(ü|ue)ndschlo(ss|ß)\w*'), ('Schlosssatz', r'schlo(ss|ß)satz\w*|schlossatz'),
    ('Tachoschnecke', r'tacho(schnecke|welle|sensor|antrieb)\w*'), ('Tacho', r'tacho(einheit)?\b|\bdisplay\b'),
    ('Scheinwerfer', r'scheinwerfer(?!birne)\w*'), ('Glühbirne', r'(gl(ü|ue)h|scheinwerfer)?birne\w*|leuchtmittel'),
    ('Rücklicht', r'r(ü|ue)cklicht\w*|bremslicht\b'), ('Blinker', r'\bblinker\b'),
    ('Bedieneinheit', r'bedien(einheit|ungseinheit)\w*|\bbedineinheit'),
    ('Seitenständerschalter', r'seitenst(ä|ae)nderschalter\w*'), ('Bremslichtschalter', r'bremslichtschalter\w*'),
    ('Gaszug', r'gaszug\w*'), ('Bremszug', r'bremszug\w*'), ('Bowdenzug', r'bowdenzug\w*'),
    ('Bremsbeläge', r'brems(bel(ä|ae)ge?|belag)\w*|\bbeläge\b'), ('Bremsscheibe', r'bremsscheibe\w*'),
    ('Bremssattel', r'bremssattel\w*'), ('Bremsleitung', r'brems(schlauch|leitung)\w*|bremschlauch'),
    ('Bremshebel', r'bremshebel\w*'), ('Bremspumpe', r'bremspumpe\w*'), ('Bremse', r'(hydraulik)?bremse(n)?\b'),
    ('Reifen', r'reifen\b'), ('Schlauch', r'(?<![a-zä])schlauch(wechsel)?\b'), ('Felge', r'felge\w*'),
    ('Vorderrad', r'vorderrad\w*'), ('Hinterrad', r'hinterrad\w*'), ('Speichen', r'speichen\b'),
    ('Lenkkopflager', r'lenkkopflager\w*'), ('Kugellager', r'kugellager\w*'),
    ('Gabel', r'gabel(beine|brücke|bein)?\b'), ('Stoßdämpfer', r'sto(ß|ss)d(ä|ae)mpfer\w*|federbein\w*'),
    ('Ständer', r'(haupt|seiten)?st(ä|ae)nder\b(?!schalter)'), ('Feder', r'(druck|haupt\w*)?feder\b'),
    ('Spiegel', r'spiegel\b'), ('Verkleidung', r'\w*verkleidung\w*|\babdeckung\b'),
    ('Auspuff', r'auspuff\w*|kr(ü|ue)mmer\b'), ('Lambdasonde', r'lambda\s?sonde\w*'),
    ('Kaltstarteinrichtung', r'kaltstart\w*'), ('Rückschlagventil', r'r(ü|ue)ckschlagventil\w*'),
    ('Wasserpumpe', r'wasserpumpe\w*'), ('Thermostat', r'thermostat\w*'), ('Kühler', r'k(ü|ue)hler\b'),
    ('Potentiometer', r'potentiometer\w*'), ('Wandler', r'\bwandler\b'), ('Controller', r'controller\b'),
    ('Hupe', r'\bhupe\b'), ('Kette', r'\bkette\b'), ('Ritzel', r'ritzel\w*'), ('Gangschaltung', r'gangschaltung\w*'),
    ('Sitzbank', r'sitzbank\w*'), ('Fernbedienung', r'fernbedienung\w*'), ('Kickstarter', r'kickstarter\w*'),
    ('Isolator', r'isolator\w*|ansaugstutzen\w*'), ('Distanzstück', r'distanzst(ü|ue)ck\w*'),
]
TEILE_RE = [(n, re.compile(m, re.I)) for n, m in TEILE]

STATUS = [  # erster Treffer gewinnt
    ('ausgebucht', r'ausbuch|ausgebucht|austragen|ausgetragen'),
    ('verbaut', r'verbaut|eingebaut|eingesetzt|montiert|ausgetauscht|getauscht|gewechselt|ausgewechselt|erneuert|ersetzt|aus bestand|\bneu\b(?!\s*(einplanen|planen|anmelden|eingestellt|gespannt|terminier|verlegt))'),
    ('versendet', r'versend|versandt|verschickt|im versand|auf dem weg|auf die reise|geht (heute )?(an|zum|zur|direkt)|zusenden|\bsenden\b|schicken|umlager'),
    ('bestellt', r'bestellt|bestellen|nachgeliefert|lieferbar'),
    ('benötigt', r'ben(ö|oe)tigt|br(ä|ae)uchte|muss (komplett )?neu|muss (getauscht|gewechselt|erneuert)|m(ü|ue)ssen (getauscht|gewechselt|erneuert)'),
]
STATUS_RE = [(n, re.compile(m, re.I)) for n, m in STATUS]
NEGATION = re.compile(r'keine ersatzteile|nicht (getauscht|gewechselt|verbaut|erneuert|eingebaut|montiert)|ohne ersatzteile|ersatzteile werden nicht', re.I)
# „soll ersetzt werden“, „muss bei nächster Anfahrt erneuert werden“, „nicht lieferbar“ = noch nicht verbaut, sondern benötigt
OFFEN = re.compile(r'\b(soll|sollen|sollte|muss|m(ü|ue)ssen|m(ü|ue)sste|m(ü|ue)ssten)\b.{0,80}\bwerden\b|nicht lieferbar', re.I)
MAIL = re.compile(r'datenschutz|fahrzeugmodell|betreff:|\bvon:|schrieb am|freundliche(n)? gr(ü|ue)(ß|ss)|sehr geehrte|gesendet (von|mit)|original-nachricht|wrote:|^\s*(guten tag|hallo)\b', re.I)
LF = re.compile(r'\b(?:lf|lieferschein)\s*:?\s*(\d{6,}(?:-\d+)?)', re.I)
RE_NR = re.compile(r'\b(?:re|rechnung)\.?\s*:?\s*(\d{4,})', re.I)
U_NR = re.compile(r'\bU\d{4}-\d{3,5}\b')
MENGE = re.compile(r'(\d{1,2})\s*(?:x|stk\.?|st(ü|ue)ck)\s*$', re.I)


def saetze(text):
    for s in re.split(r'(?<=[.!;\n])\s+|\n+', text or ''):
        s = s.strip(' \t-•*_')
        if len(s) >= 3: yield s


def erkennen(text):
    """Liste von {teil, menge, status, satz, lf, re} aus einem Kommentar."""
    if not text or MAIL.search(text[:400]): return []
    lf = (LF.search(text) or [None, None])[1]
    rn = (RE_NR.search(text) or [None, None])[1]
    um = (U_NR.search(text) or [None])[0]
    out, gesehen = [], set()
    for s in saetze(text):
        if s.rstrip().endswith('?') or NEGATION.search(s): continue
        st = next((n for n, r in STATUS_RE if r.search(s)), None)
        if not st: continue
        if st in ('verbaut', 'bestellt') and OFFEN.search(s): st = 'benötigt'
        rest, teile = s, []
        for name, r in TEILE_RE:
            m = r.search(rest)
            if not m: continue
            vor = MENGE.search(rest[:m.start()])
            teile.append((name, int(vor.group(1)) if vor else None))
            rest = rest[:m.start()] + ' ' * (m.end() - m.start()) + rest[m.end():]  # nicht doppelt zählen
        if not teile and st == 'ausgebucht' and re.search(r'teile|ersatzteil|alles', s, re.I):
            teile = [('Teile (ohne Angabe)', None)]
        for name, menge in teile:
            if (name, st) in gesehen: continue
            gesehen.add((name, st))
            out.append({'teil': name, 'menge': menge, 'status': st, 'satz': s[:240], 'lf': lf, 're': rn, 'umlagerung': um})
    return out
