import {
  amountError,
  type Bestandteil,
  type Cents,
  EINMALZAHLUNGEN,
  type EinmalzahlungArt,
  einmalzahlungAus,
  formatDecimal,
  formatEuro,
  type LeistungArt,
  leistungVon,
  parseEuro,
  sachbezugAus,
} from "@haben/core";
import type { FieldErrors } from "../../lib/use-submit-check.ts";
import type { entwurfNeuBerechnenFn } from "../../server/functions/lohn.ts";

/* Bezüge eines Entwurfs neben dem Monatsgehalt: Text im Formular und Eingabe für den Server */

type Entwurf = Parameters<typeof entwurfNeuBerechnenFn>[0]["data"];
type Bezuege = Pick<Entwurf, "einmalzahlung" | "leistungen">;
type Leistungen = NonNullable<Bezuege["leistungen"]>;

export interface BezuegeWerte {
  einmalArt: EinmalzahlungArt | "";
  einmalBezeichnung: string;
  einmalBetrag: string;
  jahresarbeitslohn: string;
  internet: string;
  gutschein: string;
  erholung: string;
  mahlzeiten: string;
  essenZuschuss: string;
  essenEigenanteil: string;
  sachbezugLohnwert: string;
  sachbezugUmsatzsteuerwert: string;
  sachbezugBezeichnung: string;
}

/** So heißt ein überlassenes Fahrzeug auf der Abrechnung, wenn keine Bezeichnung eingetragen ist */
export const FAHRZEUG = "Fahrzeug";

export function bezuegeWerte(bestandteile: readonly Bestandteil[]): BezuegeWerte {
  const e = einmalzahlungAus(bestandteile);
  const leistung = (art: LeistungArt) => {
    const betrag = leistungVon(bestandteile, art);
    return betrag > 0 ? formatDecimal(betrag) : "";
  };
  const eigene = (bezeichnung: string | undefined, vorgabe: string) => (!bezeichnung || bezeichnung === vorgabe ? "" : bezeichnung);
  const sachbezug = sachbezugAus(bestandteile);
  const essen = bestandteile.find((b) => b.leistung?.essen)?.leistung?.essen;
  return {
    einmalArt: e?.art ?? "",
    einmalBezeichnung: e ? eigene(e.bezeichnung, EINMALZAHLUNGEN[e.art]) : "",
    einmalBetrag: e ? formatDecimal(e.betrag) : "",
    jahresarbeitslohn: e && !e.geschaetzt ? formatDecimal(e.jahresarbeitslohn) : "",
    internet: leistung("internet"),
    gutschein: leistung("gutschein"),
    erholung: leistung("erholung"),
    mahlzeiten: essen ? String(essen.mahlzeiten) : "",
    essenZuschuss: essen ? formatDecimal(essen.zuschuss) : "",
    essenEigenanteil: essen?.eigenanteil ? formatDecimal(essen.eigenanteil) : "",
    sachbezugLohnwert: sachbezug ? formatDecimal(sachbezug.lohnwert) : "",
    sachbezugUmsatzsteuerwert: sachbezug ? formatDecimal(sachbezug.umsatzsteuerwert) : "",
    sachbezugBezeichnung: eigene(sachbezug?.bezeichnung, FAHRZEUG),
  };
}

type Betrag = { wert: Cents; fehler: string | null };

/** Leer ist 0; `null` erlaubt auch eine eingetragene Null, sonst muss der Betrag größer sein */
function betrag(text: string, name: string, regel: { pflicht?: boolean; beispiel?: Cents; null?: boolean } = {}): Betrag {
  const wert = text.trim() ? parseEuro(text) : 0;
  const leerErlaubt = !regel.pflicht && !text.trim();
  if (leerErlaubt || (wert !== null && (wert > 0 || (wert === 0 && regel.null && text.trim())))) return { wert: wert ?? 0, fehler: null };
  return { wert: 0, fehler: amountError(name, regel.beispiel, { optional: !regel.pflicht }) };
}

type EinmalFehler = FieldErrors<"einmalBetrag" | "jahresarbeitslohn">;
export type BezuegeFehler = EinmalFehler & FieldErrors<Exclude<keyof BezuegeWerte, keyof EinmalFehler | "einmalArt" | `${string}Bezeichnung`>>;

/** Eingabe für den Server und je Feld die Meldung, wenn es sich nicht lesen lässt */
export function leseEinmalzahlung(w: BezuegeWerte, nachAustritt = false): { einmalzahlung: Bezuege["einmalzahlung"]; fehler: EinmalFehler } {
  if (!w.einmalArt) return { einmalzahlung: null, fehler: { einmalBetrag: null, jahresarbeitslohn: null } };
  const zahlung = betrag(w.einmalBetrag, "den Betrag der Einmalzahlung", { pflicht: true, beispiel: 5000_00 });
  const jahr = betrag(w.jahresarbeitslohn, "den voraussichtlichen Jahresarbeitslohn", { pflicht: nachAustritt, beispiel: 72_000_00, null: true });
  return {
    einmalzahlung: {
      art: w.einmalArt,
      bezeichnung: w.einmalBezeichnung.trim() || EINMALZAHLUNGEN[w.einmalArt],
      betrag: zahlung.wert,
      jahresarbeitslohn: w.jahresarbeitslohn.trim() ? jahr.wert : null,
    },
    fehler: { einmalBetrag: zahlung.fehler, jahresarbeitslohn: jahr.fehler },
  };
}

export function leseBezuege(w: BezuegeWerte, nachAustritt = false): { bezuege: Bezuege; fehler: BezuegeFehler } {
  const { einmalzahlung, fehler } = leseEinmalzahlung(w, nachAustritt);
  const internet = betrag(w.internet, "den Internetzuschuss", { beispiel: 30_00 });
  const gutschein = betrag(w.gutschein, "den Gutschein", { beispiel: 50_00 });
  const erholung = betrag(w.erholung, "die Erholungsbeihilfe", { beispiel: 156_00 });
  // Ohne Mahlzeiten oder Lohnwert sind die Felder dazu ausgeblendet; was dort noch steht, zählt nicht
  const essen = Boolean(w.mahlzeiten.trim());
  const zuschuss = betrag(w.essenZuschuss, "den Essenszuschuss je Mahlzeit", { pflicht: true, beispiel: 7_00 });
  const eigenanteil = betrag(w.essenEigenanteil, "den Eigenanteil je Mahlzeit", { beispiel: 3_00, null: true });
  const fahrzeug = Boolean(w.sachbezugLohnwert.trim());
  const lohnwert = betrag(w.sachbezugLohnwert, "den Wert des Fahrzeugs für die Lohnsteuer", { beispiel: 120_00, null: true });
  const umsatzsteuerwert = betrag(w.sachbezugUmsatzsteuerwert, "den Wert des Fahrzeugs für die Umsatzsteuer", { pflicht: true, beispiel: 240_00, null: true });
  const ohneWert = fahrzeug && !lohnwert.fehler && !umsatzsteuerwert.fehler && lohnwert.wert + umsatzsteuerwert.wert === 0;
  const leistungen: Leistungen = [
    ...(internet.wert ? [{ art: "internet" as const, betrag: internet.wert }] : []),
    ...(gutschein.wert ? [{ art: "gutschein" as const, betrag: gutschein.wert }] : []),
    ...(erholung.wert ? [{ art: "erholung" as const, betrag: erholung.wert }] : []),
    ...(essen ? [{ art: "essen" as const, mahlzeiten: Number(w.mahlzeiten), zuschuss: zuschuss.wert, eigenanteil: eigenanteil.wert }] : []),
    ...(fahrzeug
      ? [
          {
            art: "sachbezug" as const,
            bezeichnung: w.sachbezugBezeichnung.trim() || FAHRZEUG,
            lohnwert: lohnwert.wert,
            umsatzsteuerwert: umsatzsteuerwert.wert,
          },
        ]
      : []),
  ];
  return {
    bezuege: { einmalzahlung, leistungen },
    fehler: {
      ...fehler,
      internet: internet.fehler,
      gutschein: gutschein.fehler,
      erholung: erholung.fehler,
      mahlzeiten: !essen || /^[1-9]\d?$/.test(w.mahlzeiten.trim()) ? null : "Trag die Zahl der bezuschussten Mahlzeiten ein, etwa 15.",
      essenZuschuss: essen ? zuschuss.fehler : null,
      essenEigenanteil: essen ? eigenanteil.fehler : null,
      sachbezugLohnwert: ohneWert ? "Trag für das Fahrzeug einen Wert ein oder leer das Feld." : lohnwert.fehler,
      sachbezugUmsatzsteuerwert: fahrzeug ? umsatzsteuerwert.fehler && `${umsatzsteuerwert.fehler.slice(0, -1)}, ohne Umsatzsteuer 0,00.` : null,
    },
  };
}

export type Abschnitt = "einmalzahlung" | "leistungen" | "fahrzeug";

export const ABSCHNITT_FELDER: Record<Abschnitt, readonly (keyof BezuegeFehler)[]> = {
  einmalzahlung: ["einmalBetrag", "jahresarbeitslohn"],
  leistungen: ["internet", "gutschein", "erholung", "mahlzeiten", "essenZuschuss", "essenEigenanteil"],
  fahrzeug: ["sachbezugLohnwert", "sachbezugUmsatzsteuerwert"],
};

const LEISTUNG_KURZ = { internet: "Internetzuschuss", gutschein: "Gutschein", erholung: "Erholungsbeihilfe" } as const;

/** Was je Abschnitt eingetragen ist, für die Zeile zum Aufklappen */
export function bezuegeKurz(w: BezuegeWerte): Record<Abschnitt, string> {
  const { bezuege, fehler } = leseBezuege(w);
  const { einmalzahlung, leistungen = [] } = bezuege;
  const texte = leistungen.flatMap((l) => {
    if (l.art === "sachbezug") return [];
    return l.art === "essen" ? [`Essenszuschuss ${formatEuro(l.mahlzeiten * l.zuschuss)}`] : [`${LEISTUNG_KURZ[l.art]} ${formatEuro(l.betrag)}`];
  });
  const fahrzeug = leistungen.find((l) => l.art === "sachbezug");
  const lesbar = (abschnitt: Abschnitt, text: string) => (ABSCHNITT_FELDER[abschnitt].some((feld) => fehler[feld] !== null) ? "unvollständig" : text);
  return {
    einmalzahlung: lesbar("einmalzahlung", einmalzahlung ? `${einmalzahlung.bezeichnung} ${formatEuro(einmalzahlung.betrag)}` : "keine"),
    leistungen: lesbar("leistungen", texte.join(", ") || "keine"),
    fahrzeug: lesbar("fahrzeug", fahrzeug ? `${fahrzeug.bezeichnung} ${formatEuro(fahrzeug.lohnwert)}` : "keins"),
  };
}
