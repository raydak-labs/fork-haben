import type { Cents } from "../money.ts";
import { sachbezugKfzAus } from "./dienstwagen.ts";
import type { Bestandteil, LohnabrechnungEingabe, LohnabrechnungErgebnis, Sachbezug } from "./typen.ts";

/*
 * Eingetragener steuerpflichtiger Sachbezug als laufender Arbeitslohn, neben dem Dienstwagen aus den Stammdaten
 * (dienstwagen.ts): Er erhöht Brutto und Lohnsteuer und geht nach dem Netto wieder ab,
 * weil der Beschäftigte ihn schon hat. Beide Werte trägt der Nutzer ein; Haben prüft nicht, wie sie ermittelt sind.
 *
 * Sie können verschieden sein: Für die Lohnsteuer zählt der Listenpreis eines Elektrofahrzeugs nur zum Teil (§ 6 Abs. 1
 * Nr. 4 EStG), für die Umsatzsteuer immer ganz (Abschn. 15.23 Abs. 11 UStAE). Die Überlassung an das Personal ist dort eine
 * entgeltliche Leistung (Abs. 8 bis 10), der lohnsteuerliche Wert ein Bruttowert, aus dem die Steuer herauszurechnen ist
 * (Abs. 11 Satz 2, https://www.steuerschroeder.de/steuergesetze/ustae/15.23).
 */

type Fehler = Extract<LohnabrechnungErgebnis, { ok: false }>;

const ganzNichtNegativ = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function pruefeSachbezug(e: LohnabrechnungEingabe, s: Sachbezug): Fehler | null {
  if (e.stammdaten.art !== "ggf") {
    return { ok: false, grund: "nicht-unterstuetzt", meldung: "Ein steuerpflichtiger Sachbezug ist nur für Gesellschafter-Geschäftsführer unterstützt." };
  }
  if (!s.bezeichnung.trim()) return { ok: false, grund: "ungueltig", meldung: "Der Sachbezug braucht eine Bezeichnung." };
  return ganzNichtNegativ(s.lohnwert) && ganzNichtNegativ(s.umsatzsteuerwert) && s.lohnwert + s.umsatzsteuerwert > 0
    ? null
    : { ok: false, grund: "ungueltig", meldung: "Der Sachbezug braucht einen Wert für die Lohnsteuer oder die Umsatzsteuer." };
}

export const sachbezugBestandteil = (s: Sachbezug): Bestandteil => ({
  bezeichnung: s.bezeichnung.trim(),
  betrag: s.lohnwert,
  laufend: true,
  steuerpflichtig: true,
  pauschalBesteuert: false,
  svPflichtig: false,
  gesamtbrutto: true,
  sachbezug: { umsatzsteuerwert: s.umsatzsteuerwert },
});

/** Der eingetragene Sachbezug einer gespeicherten Abrechnung, ohne den Dienstwagen aus den Stammdaten */
export function sachbezugAus(bestandteile: readonly Bestandteil[]): Sachbezug | undefined {
  for (const { bezeichnung, betrag, sachbezug } of bestandteile) {
    if (sachbezug && sachbezug !== "kfz") return { bezeichnung, lohnwert: betrag, umsatzsteuerwert: sachbezug.umsatzsteuerwert };
  }
  return undefined;
}

/** Eingetragener Sachbezug im Brutto */
export const sachbezugLohnwert = (bestandteile: readonly Bestandteil[]): Cents => sachbezugAus(bestandteile)?.lohnwert ?? 0;

/** Bruttowert aller Sachbezüge für die Umsatzsteuer: beim Dienstwagen der Lohnwert, sonst der eingetragene */
export const sachbezugUmsatz = (bestandteile: readonly Bestandteil[]): Cents =>
  sachbezugKfzAus(bestandteile) + (sachbezugAus(bestandteile)?.umsatzsteuerwert ?? 0);

/** Jeder Sachbezug im Brutto, auch der Dienstwagen; die Auszahlung enthält ihn nicht */
export const sachbezugImBrutto = (bestandteile: readonly Bestandteil[]): Cents => bestandteile.reduce((s, b) => (b.sachbezug ? s + b.betrag : s), 0);
