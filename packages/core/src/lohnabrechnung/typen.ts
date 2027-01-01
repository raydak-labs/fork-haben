import type { BasisPoints, Cents } from "../money.ts";
import type { CarDrive } from "../private-use.ts";
import type { SvBeitraege } from "../sozialversicherung/index.ts";
import type { Bundesland } from "../steuernummer.ts";

/** Einschließlich der Beschäftigungsart früherer Abrechnungen (Stufe C). */
export const BESCHAEFTIGUNGSARTEN = {
  ggf: "Gesellschafter-Geschäftsführer ohne SV-Pflicht",
  minijob: "Minijob (geringfügig entlohnt)",
  beschaeftigt: "Sozialversicherungspflichtig beschäftigt",
} as const;

export type Beschaeftigungsart = keyof typeof BESCHAEFTIGUNGSARTEN;

/**
 * Kirchensteuermerkmale, die Haben rechnet, mit den Abkürzungen der ELStAM. Andere Religionsgemeinschaften erhebt nicht
 * jedes Land über die Lohnsteuer oder zu anderen Sätzen; sie rechnet Haben nicht.
 */
export const KONFESSIONEN = {
  ev: "evangelisch",
  rk: "römisch-katholisch",
  lt: "evangelisch-lutherisch",
  rf: "evangelisch-reformiert",
  ak: "altkatholisch",
} as const;

export type Konfession = keyof typeof KONFESSIONEN;

/** Krankenversicherung: gesetzlich mit dem Zusatzbeitrag der Kasse, oder privat mit dem Monatsbeitrag zur Basisabsicherung */
export type LohnKrankenversicherung =
  | { art: "gesetzlich"; zusatzbeitrag: BasisPoints }
  | {
      art: "privat";
      /** Beiträge zur privaten Basiskranken- und Pflege-Pflichtversicherung im Monat (PKPV im PAP) */
      basisbeitrag: Cents;
      /** Zuschuss des Arbeitgebers dazu im Monat */
      arbeitgeberzuschuss: Cents;
    };

/** Dienstwagen, den der Arbeitgeber auch für private Fahrten überlässt; bewertet nach der Listenpreismethode (dienstwagen.ts) */
export interface LohnDienstwagen {
  /** Inländischer Bruttolistenpreis bei Erstzulassung mit Sonderausstattung und Umsatzsteuer, in Cent; gerechnet wird abgerundet auf volle 100 € */
  listenpreis: Cents;
  /** Nur Verbrenner rechnet Haben; Elektro- und Hybridfahrzeuge mit gemindertem Listenpreis lehnt die Abrechnung ab */
  antrieb: CarDrive;
  /** Entfernung zwischen Wohnung und erster Tätigkeitsstätte in vollen Kilometern, abgerundet; 0 auch ohne erste Tätigkeitsstätte oder bei belegtem Nutzungsverbot */
  entfernungKm: number;
  /** Überlassen ab und bis, JJJJ-MM-TT; `bis` null ohne Ende. Angefangene Monate zählen voll */
  ab: string;
  bis: string | null;
}

/** Was die Abrechnung aus den Stammdaten eines Mitarbeiters braucht */
export interface LohnStammdaten {
  art: Beschaeftigungsart;
  /** Vereinbartes Monatsgehalt in Cent: der regelmäßige Barlohn der Beschäftigung, ohne Sachbezug */
  monatsgehalt: Cents;
  /** Dienstwagen des Gesellschafter-Geschäftsführers (#2293); fehlt in Stammdaten aus der Zeit davor und heißt dann wie null: keiner */
  dienstwagen?: LohnDienstwagen | null;
  /** Beginn und Ende der Beschäftigung, JJJJ-MM-TT */
  eintritt: string;
  austritt: string | null;
  steuerklasse: 1 | 2 | 3 | 4 | 5 | 6;
  /** Faktor im Faktorverfahren in Tausendsteln; 1000 heißt ohne */
  faktor: number;
  /** Zahl der Kinderfreibeträge in Tausendsteln (0,5 = 500) */
  kinderfreibetraege: number;
  /** Kirchensteuermerkmal, null ohne Kirchensteuerpflicht */
  konfession: Konfession | null;
  kv: LohnKrankenversicherung;
  /** Merkmale der Pflegeversicherung (§ 55 Abs. 3 SGB XI) */
  pflege: { kinderlosenzuschlag: boolean; kinderUnter25: number };
  /** Umlagesätze der Krankenkasse; `u1` null ohne Teilnahme am U1-Verfahren */
  umlagen: { u1: BasisPoints | null; u2: BasisPoints };
  /** Nur im Minijob */
  minijob: { rvBefreit: boolean; pauschsteuer: boolean };
}

/** Einmalzahlungen nach dem Konto, auf das sie gebucht werden */
export const EINMALZAHLUNGEN = {
  tantieme: "Tantieme",
  sonstige: "Andere Einmalzahlung",
} as const;

export type EinmalzahlungArt = keyof typeof EINMALZAHLUNGEN;

export interface Einmalzahlung {
  art: EinmalzahlungArt;
  /** Text auf der Entgeltabrechnung, etwa „Tantieme 2025“ */
  bezeichnung: string;
  betrag: Cents;
  /** Voraussichtlicher Jahresarbeitslohn ohne diese Einmalzahlung (§ 39b Abs. 3 Satz 1 EStG) */
  jahresarbeitslohn: Cents;
  /** Aus Abrechnungen und Monatsgehalt vorgeschlagen, nicht eingetragen */
  geschaetzt: boolean;
}

/** Leistungen neben dem Gehalt, pauschal vom Arbeitgeber versteuert oder steuerfrei (leistungen.ts) */
export type LeistungEingabe =
  | { art: "internet"; betrag: Cents }
  | { art: "gutschein"; betrag: Cents }
  /** `bisher`: im Kalenderjahr schon abgerechnet, für den Höchstbetrag */
  | { art: "erholung"; betrag: Cents; bisher: Cents }
  | ({ art: "essen" } & Essenszuschuss)
  | ({ art: "sachbezug" } & Sachbezug);

export interface Essenszuschuss {
  mahlzeiten: number;
  /** Zuschuss des Arbeitgebers je Mahlzeit */
  zuschuss: Cents;
  /** Was der Beschäftigte je Mahlzeit selbst zahlt */
  eigenanteil: Cents;
}

/** Eingetragener steuerpflichtiger Sachbezug eines Monats, etwa ein überlassener E-Roller (sachbezug.ts) */
export interface Sachbezug {
  /** Text auf der Entgeltabrechnung */
  bezeichnung: string;
  /** Laufender steuerpflichtiger Arbeitslohn; 0, wenn der Bezug nur umsatzsteuerpflichtig ist */
  lohnwert: Cents;
  /** Wert für die Umsatzsteuer, brutto; 0 ohne Umsatzsteuer */
  umsatzsteuerwert: Cents;
}

/** Leistungen, die nicht zum steuerpflichtigen Arbeitslohn gehören */
export type LeistungArt = Exclude<LeistungEingabe["art"], "sachbezug">;

export interface LohnabrechnungEingabe {
  jahr: number;
  /** 1 bis 12 */
  monat: number;
  stammdaten: LohnStammdaten;
  /** Tag der Geburt, JJJJ-MM-TT: Ab dem Jahr nach dem vollendeten 64. Lebensjahr gibt es den Altersentlastungsbetrag (§ 24a EStG) */
  geburtsdatum: string;
  /** Bundesland der Betriebsstätte: Kirchensteuersatz und Pflegeversicherung in Sachsen */
  bundesland: Bundesland;
  /** Laufender Barlohn dieses Monats in Cent; ohne Angabe das Monatsgehalt, nach dem Austritt keiner. Der Sachbezug Dienstwagen kommt aus den Stammdaten hinzu */
  entgelt?: Cents;
  /** Tag der Lohnzahlung, JJJJ-MM-TT; nur für Bezüge nötig, die in das Jahr der Zahlung gehören */
  zahltag?: string;
  einmalzahlung?: Einmalzahlung;
  leistungen?: readonly LeistungEingabe[];
}

/** Steuer auf eine Einmalzahlung; in `lohnsteuer`, `soli` und `kirchensteuer` der Abrechnung enthalten */
export interface SonstigerBezug {
  art: EinmalzahlungArt;
  jahresarbeitslohn: Cents;
  geschaetzt: boolean;
  lohnsteuer: Cents;
  soli: Cents;
  kirchensteuer: Cents;
}

/** Eine Leistung mit der Steuer, die der Arbeitgeber dafür trägt; sie steckt in keiner Steuerspalte der Abrechnung */
export interface Leistung {
  art: LeistungArt;
  /** Bemessungsgrundlage der pauschalen Lohnsteuer */
  pauschal: Cents;
  lohnsteuer: Cents;
  soli: Cents;
  /** Fehlt ohne Kirchensteuerpflicht */
  kirchensteuer?: Cents;
  /** Nur am Essenszuschuss: woraus er berechnet ist */
  essen?: Essenszuschuss;
}

/**
 * Ein Bestandteil des Entgelts mit den Angaben nach § 1 Abs. 2 Nr. 1 EBV: ob er sich auf den steuerpflichtigen
 * Arbeitslohn, das Sozialversicherungsbrutto und das Gesamtbrutto auswirkt und ob er laufend oder einmalig ist
 */
export interface Bestandteil {
  bezeichnung: string;
  betrag: Cents;
  laufend: boolean;
  steuerpflichtig: boolean;
  /** Pauschal besteuert nach § 40a Abs. 2 EStG (Minijob) oder § 40 Abs. 2 EStG (`leistung`) */
  pauschalBesteuert: boolean;
  svPflichtig: boolean;
  gesamtbrutto: boolean;
  /**
   * Sachbezug: zählt zum Gesamtbrutto, wird aber nicht ausgezahlt (§ 1 Abs. 2 Nr. 6 EBV). Dienstwagen („kfz“) oder
   * eingetragener Sachbezug, `betrag` ist dann der Lohnwert. Fehlt beim Barlohn und in Abrechnungen aus der Zeit vor #2293;
   * an ihm erkennen Buchung und Lohnkonto den Sachbezug einer Abrechnung
   */
  sachbezug?: "kfz" | Pick<Sachbezug, "umsatzsteuerwert">;
  /** Nur an einer Einmalzahlung */
  sonstigerBezug?: SonstigerBezug;
  /** Nur an einer Leistung neben dem Gehalt */
  leistung?: Leistung;
}

export interface Lohnabrechnung {
  stufe: "A" | "B";
  bestandteile: Bestandteil[];
  /** Gesamtbruttoentgelt (§ 1 Abs. 2 Nr. 2 Buchst. c EBV) */
  brutto: Cents;
  /** Steuerpflichtiger Arbeitslohn: laufend (RE4 im PAP) und sonstige Bezüge (SONSTB) */
  steuerBrutto: Cents;
  /** Sozialversicherungsbruttoentgelt */
  svBrutto: Cents;
  /** Pauschal besteuerte Bezüge nach § 40a Abs. 2 EStG (Minijob) oder § 40 Abs. 2 EStG (Leistungen) */
  pauschalBrutto: Cents;
  /** Sachbezug Dienstwagen: im Gesamtbrutto und im steuerpflichtigen Arbeitslohn enthalten, aber nicht ausgezahlt (§ 1 Abs. 2 Nr. 6 EBV) */
  sachbezugKfz: Cents;
  lohnsteuer: Cents;
  soli: Cents;
  kirchensteuer: Cents;
  sv: SvBeitraege;
  /** Gesamtbrutto abzüglich Steuern und Anteile des Beschäftigten zur Sozialversicherung (§ 1 Abs. 2 Nr. 4 EBV) */
  netto: Cents;
  /**
   * Netto zuzüglich Leistungen neben dem Gehalt und Zuschuss zur privaten Kranken- und Pflegeversicherung, abzüglich des schon
   * erhaltenen Sachbezugs (§ 1 Abs. 2 Nr. 5 und 7 EBV)
   */
  auszahlung: Cents;
  /** Steuer- und Sozialversicherungstage im Abrechnungszeitraum (§ 1 Abs. 1 Nr. 6 EBV) */
  steuertage: number;
  svTage: number;
  /** Hinweise, die die Rechnung nicht verhindern */
  hinweise: string[];
}

export type LohnabrechnungErgebnis =
  | ({ ok: true } & Lohnabrechnung)
  | { ok: false; grund: "nicht-hinterlegt" | "nicht-unterstuetzt" | "ungueltig"; meldung: string };
