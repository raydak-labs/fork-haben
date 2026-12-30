import {
  amountError,
  type Bestandteil,
  EINMALZAHLUNGEN,
  type EinmalzahlungArt,
  einmalzahlungAus,
  ERHOLUNG_HOECHSTENS,
  ESSEN_MAHLZEITEN,
  formatDecimal,
  formatEuro,
  GUTSCHEIN_HOECHSTENS,
  INTERNET_HOECHSTENS,
  type LeistungArt,
  leistungVon,
  parseEuro,
  sachbezugAus,
} from "@haben/core";
import type { entwurfNeuBerechnenFn } from "../../server/functions/lohn.ts";
import { Field } from "../Field.tsx";

/* Bezüge eines Entwurfs neben dem Monatsgehalt, als Text im Formular „Entwurf neu berechnen“ */

type Entwurf = Parameters<typeof entwurfNeuBerechnenFn>[0]["data"];
type Bezuege = Pick<Entwurf, "einmalzahlung" | "leistungen">;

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

export function bezuegeWerte(bestandteile: readonly Bestandteil[]): BezuegeWerte {
  const e = einmalzahlungAus(bestandteile);
  const leistung = (art: LeistungArt) => {
    const betrag = leistungVon(bestandteile, art);
    return betrag > 0 ? formatDecimal(betrag) : "";
  };
  const sachbezug = sachbezugAus(bestandteile);
  const essen = bestandteile.find((b) => b.leistung?.essen)?.leistung?.essen;
  return {
    einmalArt: e?.art ?? "",
    einmalBezeichnung: e?.bezeichnung ?? "",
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
    sachbezugBezeichnung: sachbezug?.bezeichnung ?? "",
  };
}

type Gelesen<T> = ({ ok: true } & T) | { ok: false; meldung: string };

/** Eingabe für den Server oder die Meldung zum ersten Feld, das sich nicht lesen lässt */
export function leseBezuege(w: BezuegeWerte): Gelesen<{ bezuege: Bezuege }> {
  const einmal = leseEinmalzahlung(w);
  if (!einmal.ok) return einmal;
  const leistungen: NonNullable<Bezuege["leistungen"]> = [];
  for (const [art, name] of [
    ["internet", "den Internetzuschuss"],
    ["gutschein", "den Gutschein"],
    ["erholung", "die Erholungsbeihilfe"],
  ] as const) {
    if (!w[art].trim()) continue;
    const betrag = parseEuro(w[art]);
    if (!betrag || betrag < 0) return { ok: false, meldung: amountError(name, undefined, { optional: true }) };
    leistungen.push({ art, betrag });
  }
  const essen = leseEssen(w);
  if (!essen.ok) return essen;
  const sachbezug = leseSachbezug(w);
  if (!sachbezug.ok) return sachbezug;
  return { ok: true, bezuege: { einmalzahlung: einmal.einmalzahlung, leistungen: [...leistungen, ...essen.leistung, ...sachbezug.leistung] } };
}

function leseSachbezug(w: BezuegeWerte): Gelesen<{ leistung: NonNullable<Bezuege["leistungen"]> }> {
  // Ohne Wert für die Lohnsteuer sind die beiden anderen Felder ausgeblendet; was dort noch steht, zählt nicht
  if (!w.sachbezugLohnwert.trim()) return { ok: true, leistung: [] };
  const lohnwert = parseEuro(w.sachbezugLohnwert);
  if (lohnwert === null || lohnwert < 0)
    return { ok: false, meldung: amountError("den Wert des Sachbezugs für die Lohnsteuer", undefined, { optional: true }) };
  const umsatzsteuerwert = parseEuro(w.sachbezugUmsatzsteuerwert);
  if (umsatzsteuerwert === null || umsatzsteuerwert < 0)
    return { ok: false, meldung: "Trag den Wert des Sachbezugs für die Umsatzsteuer ein, ohne Umsatzsteuer 0,00." };
  return { ok: true, leistung: [{ art: "sachbezug", bezeichnung: w.sachbezugBezeichnung.trim() || "Sachbezug", lohnwert, umsatzsteuerwert }] };
}

function leseEssen(w: BezuegeWerte): Gelesen<{ leistung: NonNullable<Bezuege["leistungen"]> }> {
  // Ohne Mahlzeiten sind die beiden anderen Felder ausgeblendet; was dort noch steht, zählt nicht
  if (!w.mahlzeiten.trim()) return { ok: true, leistung: [] };
  if (!/^\d{1,2}$/.test(w.mahlzeiten.trim()) || Number(w.mahlzeiten) === 0)
    return { ok: false, meldung: "Trag die Zahl der bezuschussten Mahlzeiten ein, etwa 15." };
  const zuschuss = parseEuro(w.essenZuschuss);
  if (!zuschuss || zuschuss < 0) return { ok: false, meldung: amountError("den Essenszuschuss je Mahlzeit", 7_00) };
  const eigenanteil = w.essenEigenanteil.trim() ? parseEuro(w.essenEigenanteil) : 0;
  if (eigenanteil === null || eigenanteil < 0) return { ok: false, meldung: amountError("den Eigenanteil je Mahlzeit", 3_00, { optional: true }) };
  return { ok: true, leistung: [{ art: "essen", mahlzeiten: Number(w.mahlzeiten), zuschuss, eigenanteil }] };
}

export function leseEinmalzahlung(w: BezuegeWerte): Gelesen<{ einmalzahlung: Bezuege["einmalzahlung"] }> {
  if (!w.einmalArt) return { ok: true, einmalzahlung: null };
  const betrag = parseEuro(w.einmalBetrag);
  if (!betrag || betrag < 0) return { ok: false, meldung: amountError("den Betrag der Einmalzahlung") };
  const jahresarbeitslohn = w.jahresarbeitslohn.trim() ? parseEuro(w.jahresarbeitslohn) : null;
  if (w.jahresarbeitslohn.trim() && (jahresarbeitslohn === null || jahresarbeitslohn < 0)) {
    return { ok: false, meldung: amountError("den voraussichtlichen Jahresarbeitslohn", undefined, { optional: true }) };
  }
  const bezeichnung = w.einmalBezeichnung.trim() || EINMALZAHLUNGEN[w.einmalArt];
  return { ok: true, einmalzahlung: { art: w.einmalArt, bezeichnung, betrag, jahresarbeitslohn } };
}

type FelderProps = { w: BezuegeWerte; set: (mehr: Partial<BezuegeWerte>) => void };

export function EinmalzahlungFelder({ w, set, nachAustritt = false }: FelderProps & { nachAustritt?: boolean }) {
  return (
    <>
      <Field label="Einmalzahlung">
        {(control) => (
          <select {...control} value={w.einmalArt} onChange={(e) => set({ einmalArt: e.target.value as BezuegeWerte["einmalArt"] })}>
            {!nachAustritt && <option value="">keine</option>}
            {Object.entries(EINMALZAHLUNGEN).map(([art, name]) => (
              <option key={art} value={art}>
                {name}
              </option>
            ))}
          </select>
        )}
      </Field>
      {w.einmalArt && (
        <>
          <Field label="Betrag der Einmalzahlung">
            {(control) => (
              <input {...control} inputMode="decimal" placeholder="0,00" value={w.einmalBetrag} onChange={(e) => set({ einmalBetrag: e.target.value })} />
            )}
          </Field>
          <Field label="Bezeichnung (optional)" hint="So steht sie in der Entgeltabrechnung">
            {(control) => (
              <input
                {...control}
                maxLength={80}
                placeholder={EINMALZAHLUNGEN[w.einmalArt || "sonstige"]}
                value={w.einmalBezeichnung}
                onChange={(e) => set({ einmalBezeichnung: e.target.value })}
              />
            )}
          </Field>
          <Field
            label={nachAustritt ? "Voraussichtlicher Jahresarbeitslohn" : "Voraussichtlicher Jahresarbeitslohn (optional)"}
            hint={
              nachAustritt
                ? "Ohne diese Einmalzahlung, nach Angaben der Person. Lohn von dieser Firma im selben Jahr zählt mit, in Steuerklasse VI nur dieser"
                : "Ohne diese Einmalzahlung. Leer: Haben rechnet ihn aus den Abrechnungen und dem Monatsgehalt"
            }
          >
            {(control) => <input {...control} inputMode="decimal" value={w.jahresarbeitslohn} onChange={(e) => set({ jahresarbeitslohn: e.target.value })} />}
          </Field>
        </>
      )}
    </>
  );
}

export function LeistungFelder({ w, set }: FelderProps) {
  return (
    <>
      <Field label="Internetzuschuss im Monat (optional)" hint={`Pauschal versteuert, höchstens ${formatEuro(INTERNET_HOECHSTENS)}`}>
        {(control) => <input {...control} inputMode="decimal" value={w.internet} onChange={(e) => set({ internet: e.target.value })} />}
      </Field>
      <Field label="Gutschein im Monat (optional)" hint={`Steuerfreier Sachbezug bis ${formatEuro(GUTSCHEIN_HOECHSTENS)}; wird weder ausgezahlt noch gebucht`}>
        {(control) => <input {...control} inputMode="decimal" value={w.gutschein} onChange={(e) => set({ gutschein: e.target.value })} />}
      </Field>
      <Field label="Erholungsbeihilfe (optional)" hint={`Pauschal versteuert, höchstens ${formatEuro(ERHOLUNG_HOECHSTENS)} im Kalenderjahr`}>
        {(control) => <input {...control} inputMode="decimal" value={w.erholung} onChange={(e) => set({ erholung: e.target.value })} />}
      </Field>
      <Field label="Bezuschusste Mahlzeiten (optional)" hint={`Eine je Arbeitstag, höchstens ${ESSEN_MAHLZEITEN} im Monat`}>
        {(control) => <input {...control} inputMode="numeric" value={w.mahlzeiten} onChange={(e) => set({ mahlzeiten: e.target.value })} />}
      </Field>
      {w.mahlzeiten.trim() && (
        <>
          <Field label="Essenszuschuss je Mahlzeit" hint="Höchstens 3,10 € über dem Sachbezugswert und nie mehr als die Mahlzeit kostet">
            {(control) => (
              <input {...control} inputMode="decimal" placeholder="0,00" value={w.essenZuschuss} onChange={(e) => set({ essenZuschuss: e.target.value })} />
            )}
          </Field>
          <Field
            label="Eigenanteil je Mahlzeit (optional)"
            hint="Was die Person selbst dazuzahlt; er mindert die pauschale Steuer. Bei verschiedenen Mahlzeiten der kleinste"
          >
            {(control) => <input {...control} inputMode="decimal" value={w.essenEigenanteil} onChange={(e) => set({ essenEigenanteil: e.target.value })} />}
          </Field>
        </>
      )}
      <SachbezugFelder w={w} set={set} />
    </>
  );
}

function SachbezugFelder({ w, set }: FelderProps) {
  return (
    <>
      <Field
        label="Steuerpflichtiger Sachbezug im Monat (optional)"
        hint="Wert für die Lohnsteuer, etwa für ein überlassenes Fahrzeug. Er erhöht Brutto und Lohnsteuer, ausgezahlt wird er nicht"
      >
        {(control) => <input {...control} inputMode="decimal" value={w.sachbezugLohnwert} onChange={(e) => set({ sachbezugLohnwert: e.target.value })} />}
      </Field>
      {w.sachbezugLohnwert.trim() && (
        <>
          <Field
            label="Wert des Sachbezugs für die Umsatzsteuer"
            hint="Brutto; Haben rechnet 19 % heraus. Bei Elektrofahrzeugen vom vollen Listenpreis. Ohne Umsatzsteuer 0,00"
          >
            {(control) => (
              <input
                {...control}
                inputMode="decimal"
                placeholder="0,00"
                value={w.sachbezugUmsatzsteuerwert}
                onChange={(e) => set({ sachbezugUmsatzsteuerwert: e.target.value })}
              />
            )}
          </Field>
          <Field label="Bezeichnung des Sachbezugs (optional)" hint="So steht er in der Entgeltabrechnung">
            {(control) => (
              <input
                {...control}
                maxLength={80}
                placeholder="Sachbezug"
                value={w.sachbezugBezeichnung}
                onChange={(e) => set({ sachbezugBezeichnung: e.target.value })}
              />
            )}
          </Field>
        </>
      )}
    </>
  );
}
