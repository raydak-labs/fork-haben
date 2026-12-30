import { amountError, type Bestandteil, EINMALZAHLUNGEN, type EinmalzahlungArt, einmalzahlungAus, formatDecimal, parseEuro } from "@haben/core";
import type { entwurfNeuBerechnenFn } from "../../server/functions/lohn.ts";
import { Field } from "../Field.tsx";

/* Bezüge eines Entwurfs neben dem Monatsgehalt, als Text im Formular „Entwurf neu berechnen“ */

type Entwurf = Parameters<typeof entwurfNeuBerechnenFn>[0]["data"];
type Bezuege = Pick<Entwurf, "einmalzahlung">;

export interface BezuegeWerte {
  einmalArt: EinmalzahlungArt | "";
  einmalBezeichnung: string;
  einmalBetrag: string;
  jahresarbeitslohn: string;
}

export function bezuegeWerte(bestandteile: readonly Bestandteil[]): BezuegeWerte {
  const e = einmalzahlungAus(bestandteile);
  return {
    einmalArt: e?.art ?? "",
    einmalBezeichnung: e?.bezeichnung ?? "",
    einmalBetrag: e ? formatDecimal(e.betrag) : "",
    jahresarbeitslohn: e && !e.geschaetzt ? formatDecimal(e.jahresarbeitslohn) : "",
  };
}

/** Eingabe für den Server oder die Meldung zum ersten Feld, das sich nicht lesen lässt */
export function leseBezuege(w: BezuegeWerte): { ok: true; bezuege: Bezuege } | { ok: false; meldung: string } {
  if (!w.einmalArt) return { ok: true, bezuege: { einmalzahlung: null } };
  const betrag = parseEuro(w.einmalBetrag);
  if (!betrag || betrag < 0) return { ok: false, meldung: amountError("den Betrag der Einmalzahlung") };
  const jahresarbeitslohn = w.jahresarbeitslohn.trim() ? parseEuro(w.jahresarbeitslohn) : null;
  if (w.jahresarbeitslohn.trim() && (jahresarbeitslohn === null || jahresarbeitslohn < 0)) {
    return { ok: false, meldung: amountError("den voraussichtlichen Jahresarbeitslohn", undefined, { optional: true }) };
  }
  const bezeichnung = w.einmalBezeichnung.trim() || EINMALZAHLUNGEN[w.einmalArt];
  return { ok: true, bezuege: { einmalzahlung: { art: w.einmalArt, bezeichnung, betrag, jahresarbeitslohn } } };
}

export function BezuegeFelder({ w, set }: { w: BezuegeWerte; set: (mehr: Partial<BezuegeWerte>) => void }) {
  return (
    <div className="form-row cols-2">
      <Field label="Einmalzahlung">
        {(control) => (
          <select {...control} value={w.einmalArt} onChange={(e) => set({ einmalArt: e.target.value as BezuegeWerte["einmalArt"] })}>
            <option value="">keine</option>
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
            label="Voraussichtlicher Jahresarbeitslohn (optional)"
            hint="Ohne diese Einmalzahlung. Leer: Haben rechnet ihn aus den Abrechnungen und dem Monatsgehalt"
          >
            {(control) => <input {...control} inputMode="decimal" value={w.jahresarbeitslohn} onChange={(e) => set({ jahresarbeitslohn: e.target.value })} />}
          </Field>
        </>
      )}
    </div>
  );
}
