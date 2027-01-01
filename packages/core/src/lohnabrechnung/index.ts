import { erstesJahrAltersentlastung, lohnkirchensteuer, lohnsteuer, type LohnsteuerEingabe, lohnsteuerVorlaeufig } from "../lohnsteuer/index.ts";
import type { Cents } from "../money.ts";
import { type SvEingabe, sozialversicherung } from "../sozialversicherung/index.ts";
import { dienstwagenBestandteile, dienstwagenImMonat, dienstwagenUngueltig, sachbezugKfzAus } from "./dienstwagen.ts";
import { nachDemNetto, pauschalBesteuerteLeistungen, rechneLeistungen } from "./leistungen.ts";
import { sachbezugLohnwert } from "./sachbezug.ts";
import { rechneEinmalzahlung } from "./sonstiger-bezug.ts";
import type { Bestandteil, LohnabrechnungEingabe, LohnabrechnungErgebnis, LohnDienstwagen, LohnStammdaten } from "./typen.ts";

export { BESCHAEFTIGUNGSARTEN, EINMALZAHLUNGEN, KONFESSIONEN } from "./typen.ts";
export type {
  Beschaeftigungsart,
  Bestandteil,
  Einmalzahlung,
  EinmalzahlungArt,
  Konfession,
  Leistung,
  LeistungArt,
  LeistungEingabe,
  Lohnabrechnung,
  LohnabrechnungEingabe,
  LohnabrechnungErgebnis,
  LohnDienstwagen,
  LohnKrankenversicherung,
  LohnStammdaten,
  Sachbezug,
} from "./typen.ts";
export { DIENSTWAGEN_LISTENPREIS_MIN, dienstwagenMonatswert, dienstwagenSachbezug, sachbezugKfzAus } from "./dienstwagen.ts";
export { sachbezugAus, sachbezugImBrutto, sachbezugLohnwert, sachbezugUmsatz } from "./sachbezug.ts";
export { einmalzahlungAus, laufendesEntgelt, sonstigeBezuege, voraussichtlicherJahresarbeitslohn } from "./sonstiger-bezug.ts";
export { lohnkonto, lohnkontoCsv, lohnkontoSachbezuege, type Lohnkonto, type LohnkontoMitarbeiter, type LohnkontoZeile } from "./lohnkonto.ts";
export {
  ausgezahlteLeistungen,
  ERHOLUNG_HOECHSTENS,
  ESSEN_MAHLZEITEN,
  essenszuschussHoechstens,
  GUTSCHEIN_HOECHSTENS,
  INTERNET_HOECHSTENS,
  istAusgezahlteLeistung,
  leistungVon,
  nachDemNetto,
  pauschaleSteuer,
  pauschaleSteuerGesamt,
  pauschalBesteuerteLeistungen,
  steuerfreieLeistungen,
  wiederkehrendeLeistungen,
} from "./leistungen.ts";

/*
 * Lohnabrechnung eines Monats aus den Stammdaten eines Mitarbeiters. Gerechnet wird nur mit den Rechenkernen
 * `lohnsteuer` (PAP des BMF), `lohnkirchensteuer` und `sozialversicherung`; hier entstehen nur deren Eingaben aus den
 * Stammdaten und die Summen der Abrechnung nach § 1 Abs. 2 der Entgeltbescheinigungsverordnung (EBV,
 * https://www.gesetze-im-internet.de/entgbv/__1.html). Was Haben nicht sicher kann, kommt als Fehlerwert zurück
 * und wird nicht gerechnet (docs/lohn.md, „Was Haben abrechnet“).
 */

type Fehler = Extract<LohnabrechnungErgebnis, { ok: false }>;
const fehler = (grund: Fehler["grund"], meldung: string): Fehler => ({ ok: false, grund, meldung });

const ganzNichtNegativ = (n: number) => Number.isSafeInteger(n) && n >= 0;
const zwei = (n: number) => String(n).padStart(2, "0");

/** Erster und letzter Tag des Monats, JJJJ-MM-TT */
export function monatsgrenzen(jahr: number, monat: number): { erster: string; letzter: string } {
  const tage = new Date(Date.UTC(jahr, monat, 0)).getUTCDate();
  return { erster: `${jahr}-${zwei(monat)}-01`, letzter: `${jahr}-${zwei(monat)}-${zwei(tage)}` };
}

const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** „Oktober 2026“ */
export const monatsname = (jahr: number, monat: number): string => `${MONATE[monat - 1]} ${jahr}`;

/** Monat ganz nach dem Ende der Beschäftigung */
export const istNachAustritt = (austritt: string | null, jahr: number, monat: number): boolean =>
  austritt !== null && austritt < monatsgrenzen(jahr, monat).erster;

/**
 * Nach dem Austritt gibt es nur noch eine Einmalzahlung. Für sie gelten die Lohnsteuerabzugsmerkmale am Ende des Monats, in
 * dem sie zufließt, und der Jahresarbeitslohn nach den Angaben des Arbeitnehmers (R 39b.6 Abs. 3 LStR).
 */
function pruefeNachAustritt(e: LohnabrechnungEingabe): Fehler | null {
  if (e.stammdaten.art !== "ggf" || !e.einmalzahlung) {
    return fehler("ungueltig", `Im ${monatsname(e.jahr, e.monat)} besteht keine Beschäftigung.`);
  }
  if (e.entgelt || e.leistungen?.length) return fehler("nicht-unterstuetzt", "Nach dem Austritt ist nur eine Einmalzahlung unterstützt.");
  if (!e.zahltag?.startsWith(`${e.jahr}-${zwei(e.monat)}-`)) {
    return fehler(
      "nicht-unterstuetzt",
      "Eine Einmalzahlung nach dem Austritt gehört in den Monat, in dem sie gezahlt oder bei einem beherrschenden Gesellschafter fällig wird. Zahltag und Monat passen nicht zusammen.",
    );
  }
  if (e.einmalzahlung.geschaetzt) {
    return fehler(
      "ungueltig",
      "Nach dem Austritt richtet sich der voraussichtliche Jahresarbeitslohn nach den Angaben der Person (R 39b.6 Abs. 3 LStR). Trag ihn ein.",
    );
  }
  return null;
}

/**
 * Nur ganze Monate: Ein Teilmonat braucht anteilige Beitragsbemessungsgrenzen (SV-Tage) und bei der Lohnsteuer
 * Kalendertage als Lohnzahlungszeitraum; beides rechnet Haben noch nicht.
 */
function pruefeZeitraum(e: LohnabrechnungEingabe): Fehler | null {
  if (!Number.isInteger(e.jahr) || !Number.isInteger(e.monat) || e.monat < 1 || e.monat > 12) return fehler("ungueltig", "Der Monat ist ungültig.");
  const { erster, letzter } = monatsgrenzen(e.jahr, e.monat);
  const { eintritt, austritt } = e.stammdaten;
  const name = monatsname(e.jahr, e.monat);
  if (istNachAustritt(austritt, e.jahr, e.monat)) return pruefeNachAustritt(e);
  if (eintritt > letzter) return fehler("ungueltig", `Im ${name} besteht keine Beschäftigung.`);
  if (eintritt > erster || (austritt !== null && austritt < letzter)) {
    return fehler("nicht-unterstuetzt", `Ein Teilmonat (Eintritt oder Austritt im ${name}) ist nicht unterstützt.`);
  }
  return null;
}

/** Fälle, die Haben je Beschäftigungsart nicht rechnet; gibt die erste Beanstandung zurück. `wagen` ist der Dienstwagen des Monats */
function nichtUnterstuetzt(s: LohnStammdaten, wagen: LohnDienstwagen | null): string | null {
  const pruefungen: [boolean, string][] = [
    [s.art === "ggf" && s.kv.art === "privat" && s.kv.arbeitgeberzuschuss > 0, "einem Zuschuss zur Krankenversicherung für Gesellschafter-Geschäftsführer"],
    [s.art === "minijob" && !s.minijob.pauschsteuer, "einem Minijob mit Lohnsteuer nach den ELStAM statt Pauschsteuer"],
    [s.art === "minijob" && wagen !== null, "einem Dienstwagen im Minijob"],
    [wagen !== null && wagen.antrieb !== "verbrenner", "einem Elektro- oder Hybridfahrzeug als Dienstwagen"],
  ];
  const offen = pruefungen.find(([gilt]) => gilt)?.[1];
  return offen ? `Die Abrechnung mit ${offen} ist nicht unterstützt.` : null;
}

function pruefeBetraege(s: LohnStammdaten, barlohn: Cents, ohneEntgelt: boolean): string | null {
  const pruefungen: [boolean, string][] = [
    [ganzNichtNegativ(s.monatsgehalt) && s.monatsgehalt > 0, "Das Monatsgehalt muss ein positiver Betrag in Cent sein"],
    [ohneEntgelt || (ganzNichtNegativ(barlohn) && barlohn > 0), "Das Entgelt des Monats muss ein positiver Betrag in Cent sein"],
    [
      s.kv.art === "gesetzlich" || (ganzNichtNegativ(s.kv.basisbeitrag) && ganzNichtNegativ(s.kv.arbeitgeberzuschuss)),
      "Die Beiträge zur privaten Versicherung müssen ganze Beträge in Cent sein",
    ],
  ];
  return pruefungen.find(([gilt]) => !gilt)?.[1] ?? (s.dienstwagen ? dienstwagenUngueltig(s.dienstwagen) : null);
}

/** Zahl der Beitragsabschläge in der Pflegeversicherung für das 2. bis 5. Kind unter 25 (PVA im PAP) */
const pva = (kinderUnter25: number) => Math.min(Math.max(kinderUnter25 - 1, 0), 4) as 0 | 1 | 2 | 3 | 4;

/** Eingabe des PAP für einen Monat: ohne SV-Pflicht ohne Renten- und Arbeitslosenversicherung (KRV, ALV) */
function lohnsteuerEingabe(e: LohnabrechnungEingabe, entgelt: Cents): LohnsteuerEingabe {
  const s = e.stammdaten;
  const AJAHR = erstesJahrAltersentlastung(e.geburtsdatum);
  const kv =
    s.kv.art === "privat"
      ? { PKV: 1 as const, PKPV: s.kv.basisbeitrag, PKPVAGZ: s.kv.arbeitgeberzuschuss }
      : {
          PKV: 0 as const,
          KVZ: s.kv.zusatzbeitrag,
          PVS: e.bundesland === "SN" ? (1 as const) : (0 as const),
          PVZ: s.pflege.kinderlosenzuschlag ? (1 as const) : (0 as const),
          PVA: pva(s.pflege.kinderUnter25),
        };
  return {
    LZZ: 2,
    RE4: entgelt,
    STKL: s.steuerklasse,
    ZKF: s.kinderfreibetraege,
    KRV: 1,
    ALV: 1,
    R: s.konfession ? 1 : 0,
    ...(e.jahr >= AJAHR ? { ALTER1: 1, AJAHR } : {}),
    ...(s.faktor !== 1000 ? { f: s.faktor } : {}),
    ...kv,
  };
}

function svEingabe(e: LohnabrechnungEingabe, entgelt: Cents): SvEingabe {
  const s = e.stammdaten;
  if (s.art === "ggf") return { personengruppe: "ggf", entgelt };
  return {
    personengruppe: "minijob",
    entgelt,
    gesetzlichKrankenversichert: s.kv.art === "gesetzlich",
    rvBefreit: s.minijob.rvBefreit,
    pauschsteuer: s.minijob.pauschsteuer,
    u1: s.umlagen.u1 !== null,
  };
}

function bestandteil(s: LohnStammdaten, barlohn: Cents): Bestandteil {
  const pauschal = s.art === "minijob";
  return {
    bezeichnung: pauschal ? "Lohn Minijob" : "Geschäftsführergehalt",
    betrag: barlohn,
    laufend: true,
    steuerpflichtig: !pauschal,
    pauschalBesteuert: pauschal,
    svPflichtig: s.art !== "ggf",
    gesamtbrutto: true,
  };
}

interface Steuern {
  lohnsteuer: Cents;
  soli: Cents;
  kirchensteuer: Cents;
}

/** Steuern auf den laufenden Arbeitslohn; im Minijob mit Pauschsteuer keine (die trägt der Arbeitgeber, `sv.pauschsteuer`) */
function steuern(e: LohnabrechnungEingabe, entgelt: Cents): Fehler | Steuern {
  if (e.stammdaten.art === "minijob" || entgelt === 0) return { lohnsteuer: 0, soli: 0, kirchensteuer: 0 };
  const lst = lohnsteuer(e.jahr, lohnsteuerEingabe(e, entgelt));
  if (!lst.ok) return lst;
  const kirchensteuer = e.stammdaten.konfession ? lohnkirchensteuer(lst.BK, e.bundesland) : 0;
  return { lohnsteuer: lst.LSTLZZ, soli: lst.SOLZLZZ, kirchensteuer };
}

const nachAustrittHinweis = (nachAustritt: boolean): string[] =>
  nachAustritt
    ? [
        "Zahlung nach dem Austritt: Es gelten Steuerklasse und Kirchensteuermerkmal am Ende des Zahlungsmonats (R 39b.6 Abs. 3 LStR). Ruf die ELStAM dafür neu ab und prüf die Stammdaten.",
      ]
    : [];

const plus = (a: Steuern, b: Steuern | undefined): Steuern =>
  b ? { lohnsteuer: a.lohnsteuer + b.lohnsteuer, soli: a.soli + b.soli, kirchensteuer: a.kirchensteuer + b.kirchensteuer } : a;

/**
 * Abrechnung eines ganzen Monats mit laufendem Entgelt, auf Wunsch einer Einmalzahlung (sonstiger-bezug.ts) und Leistungen
 * neben dem Gehalt (leistungen.ts); nach dem Austritt nur einer Einmalzahlung. Zum Barlohn kommt beim
 * Gesellschafter-Geschäftsführer der Sachbezug für einen Dienstwagen (dienstwagen.ts) und ein eingetragener (sachbezug.ts): Beide zählen
 * zum Gesamtbrutto und zum steuerpflichtigen Arbeitslohn und gehen nach dem Netto wieder ab, weil sie nicht ausgezahlt
 * werden. Teilmonate und die übrigen Fälle aus `nichtUnterstuetzt` gibt es nicht; die Rechenkerne lehnen ihre eigenen Fälle
 * selbst ab.
 */
export function lohnabrechnung(e: LohnabrechnungEingabe): LohnabrechnungErgebnis {
  const s = e.stammdaten;
  if (s.art === "beschaeftigt") return fehler("nicht-unterstuetzt", "Bitte sozialversicherungspflichtig Beschäftigte extern abrechnen.");
  const nachAustritt = istNachAustritt(s.austritt, e.jahr, e.monat);
  const barlohn = nachAustritt ? 0 : (e.entgelt ?? s.monatsgehalt);
  const zeitraum = pruefeZeitraum(e);
  if (zeitraum) return zeitraum;
  const ungueltig = pruefeBetraege(s, barlohn, nachAustritt);
  if (ungueltig) return fehler("ungueltig", `${ungueltig}.`);
  const wagen = nachAustritt ? null : dienstwagenImMonat(s.dienstwagen, monatsgrenzen(e.jahr, e.monat));
  const offen = nichtUnterstuetzt(s, wagen);
  if (offen) return fehler("nicht-unterstuetzt", offen);
  const sachbezuege = wagen ? dienstwagenBestandteile(wagen) : [];
  const sachbezugKfz = sachbezugKfzAus(sachbezuege);
  const entgelt = barlohn + sachbezugKfz;
  const sv = sozialversicherung(e.jahr, svEingabe(e, entgelt));
  if (!sv.ok) return sv;
  const leistungen = rechneLeistungen(e);
  if ("ok" in leistungen) return leistungen;
  const sachbezug = sachbezugLohnwert(leistungen.bestandteile);
  const laufend = steuern(e, entgelt + sachbezug);
  if ("ok" in laufend) return laufend;
  const einmal = e.einmalzahlung ? rechneEinmalzahlung(e, e.einmalzahlung, lohnsteuerEingabe(e, entgelt + sachbezug)) : null;
  if (einmal && "ok" in einmal) return einmal;
  const st = plus(laufend, einmal?.bestandteil.sonstigerBezug);
  const brutto = entgelt + sachbezug + (einmal?.bestandteil.betrag ?? 0);
  const { ok: _, ...beitraege } = sv;
  const pauschal = s.art === "minijob";
  const netto = brutto - st.lohnsteuer - st.soli - st.kirchensteuer - beitraege.arbeitnehmer;
  const zuschuss = s.kv.art === "privat" ? s.kv.arbeitgeberzuschuss : 0;
  const bestandteile = [
    ...(nachAustritt ? [] : [bestandteil(s, barlohn)]),
    ...sachbezuege,
    ...(einmal ? [einmal.bestandteil] : []),
    ...leistungen.bestandteile,
  ];
  const auszahlung = netto + nachDemNetto(bestandteile) + zuschuss;
  if (auszahlung < 0) {
    return fehler("nicht-unterstuetzt", "Der Sachbezug ist höher als das Netto; eine Abrechnung mit negativer Auszahlung ist nicht unterstützt.");
  }
  const vorlaeufig = pauschal ? null : lohnsteuerVorlaeufig(e.jahr);
  return {
    ok: true,
    stufe: pauschal ? "B" : "A",
    bestandteile,
    brutto,
    steuerBrutto: pauschal ? 0 : brutto,
    svBrutto: s.art === "ggf" ? 0 : entgelt,
    pauschalBrutto: pauschal ? entgelt : pauschalBesteuerteLeistungen(bestandteile),
    sachbezugKfz,
    ...st,
    sv: beitraege,
    netto,
    auszahlung,
    steuertage: nachAustritt ? 0 : 30,
    svTage: s.art === "ggf" ? 0 : 30,
    hinweise: [...(vorlaeufig ? [vorlaeufig] : []), ...nachAustrittHinweis(nachAustritt)],
  };
}
