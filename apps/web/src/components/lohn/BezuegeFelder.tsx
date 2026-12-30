import {
  EINMALZAHLUNGEN,
  type EinmalzahlungArt,
  ERHOLUNG_HOECHSTENS,
  ESSEN_MAHLZEITEN,
  essenszuschussHoechstens,
  formatEuro,
  GUTSCHEIN_HOECHSTENS,
  INTERNET_HOECHSTENS,
} from "@haben/core";
import type { ReactNode } from "react";
import { Field } from "../Field.tsx";
import { Select } from "../Select.tsx";
import { type BezuegeFehler, type BezuegeWerte, FAHRZEUG } from "./bezuege-werte.ts";

/* Felder für die Bezüge eines Entwurfs neben dem Monatsgehalt */

type FelderProps = {
  w: BezuegeWerte;
  set: (mehr: Partial<BezuegeWerte>) => void;
  fehler: (feld: keyof BezuegeFehler) => string | undefined;
};

function BetragFeld({
  feld,
  label,
  hint,
  pflicht = false,
  w,
  set,
  fehler,
}: FelderProps & { feld: keyof BezuegeFehler; label: string; hint?: ReactNode; pflicht?: boolean }) {
  return (
    <Field label={pflicht ? label : `${label} (optional)`} hint={hint} error={fehler(feld)}>
      {(control) => (
        <input
          {...control}
          inputMode={feld === "mahlzeiten" ? "numeric" : "decimal"}
          required={pflicht}
          placeholder={pflicht ? "0,00" : undefined}
          value={w[feld]}
          onChange={(e) => set({ [feld]: e.target.value })}
        />
      )}
    </Field>
  );
}

function BezeichnungFeld({ label, vorgabe, value, onChange }: { label: string; vorgabe: string; value: string; onChange: (value: string) => void }) {
  return (
    <Field label={`${label} (optional)`} hint="Steht in der Entgeltabrechnung">
      {(control) => <input {...control} maxLength={80} placeholder={vorgabe} value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

export function EinmalzahlungFelder({ nachAustritt = false, ...felder }: FelderProps & { nachAustritt?: boolean }) {
  const { w, set } = felder;
  const arten = Object.entries(EINMALZAHLUNGEN).map(([value, label]) => ({ value, label }));
  return (
    <div className="form-row cols-2">
      <Field
        label="Einmalzahlung"
        announceHint
        hint={w.einmalArt ? "Beherrscht die Person die Gesellschaft, gilt der Tag der Fälligkeit als Zahltag, auch wenn das Geld später fließt" : undefined}
      >
        {(control) => (
          <Select
            {...control}
            value={w.einmalArt}
            onChange={(art) => set({ einmalArt: art as EinmalzahlungArt | "" })}
            options={nachAustritt ? arten : [{ value: "", label: "keine" }, ...arten]}
          />
        )}
      </Field>
      {w.einmalArt && (
        <>
          <BetragFeld {...felder} feld="einmalBetrag" label="Betrag der Einmalzahlung" pflicht />
          <BezeichnungFeld
            label="Bezeichnung"
            vorgabe={EINMALZAHLUNGEN[w.einmalArt]}
            value={w.einmalBezeichnung}
            onChange={(einmalBezeichnung) => set({ einmalBezeichnung })}
          />
          <BetragFeld
            {...felder}
            feld="jahresarbeitslohn"
            label="Voraussichtlicher Jahresarbeitslohn"
            pflicht={nachAustritt}
            hint={
              nachAustritt
                ? "Was die Person dieses Jahr insgesamt verdient, ohne diese Zahlung. In Steuerklasse VI nur der Lohn von dieser Firma, sonst 0,00"
                : "Ohne diese Einmalzahlung. Leer: Haben rechnet ihn aus den Abrechnungen und dem Monatsgehalt"
            }
          />
        </>
      )}
    </div>
  );
}

export function LeistungFelder({ jahr, ...felder }: FelderProps & { jahr: number }) {
  const hoechstens = essenszuschussHoechstens(jahr);
  return (
    <div className="form-row cols-2">
      <BetragFeld {...felder} feld="internet" label="Internetzuschuss im Monat" hint={`Pauschal versteuert, höchstens ${formatEuro(INTERNET_HOECHSTENS)}`} />
      <BetragFeld
        {...felder}
        feld="gutschein"
        label="Gutschein im Monat"
        hint={`Steuerfreier Sachbezug bis ${formatEuro(GUTSCHEIN_HOECHSTENS)}; wird weder ausgezahlt noch gebucht`}
      />
      <BetragFeld
        {...felder}
        feld="erholung"
        label="Erholungsbeihilfe"
        hint={`Pauschal versteuert, höchstens ${formatEuro(ERHOLUNG_HOECHSTENS)} im Kalenderjahr`}
      />
      <BetragFeld {...felder} feld="mahlzeiten" label="Bezuschusste Mahlzeiten" hint={`Eine je Arbeitstag, höchstens ${ESSEN_MAHLZEITEN} im Monat`} />
      {felder.w.mahlzeiten.trim() && (
        <>
          <BetragFeld
            {...felder}
            feld="essenZuschuss"
            label="Essenszuschuss je Mahlzeit"
            pflicht
            hint={`${hoechstens ? `Höchstens ${formatEuro(hoechstens)} (${jahr}) und nie` : "Nie"} mehr als die Mahlzeit kostet`}
          />
          <BetragFeld
            {...felder}
            feld="essenEigenanteil"
            label="Eigenanteil je Mahlzeit"
            hint="Was die Person selbst dazuzahlt; er mindert die pauschale Steuer. Bei verschiedenen Mahlzeiten der kleinste"
          />
        </>
      )}
    </div>
  );
}

export function FahrzeugFelder(felder: FelderProps) {
  const { w, set } = felder;
  return (
    <div className="form-row cols-2">
      <BetragFeld
        {...felder}
        feld="sachbezugLohnwert"
        label="Fahrzeug, Wert im Monat für die Lohnsteuer"
        hint="Etwa für ein Elektroauto oder Dienstrad. Er erhöht Brutto und Lohnsteuer, ausgezahlt wird er nicht. Lohnsteuerfrei: 0,00"
      />
      {w.sachbezugLohnwert.trim() && (
        <>
          <BetragFeld
            {...felder}
            feld="sachbezugUmsatzsteuerwert"
            label="Fahrzeug, Wert im Monat für die Umsatzsteuer"
            pflicht
            hint="Brutto; Haben rechnet 19 % heraus. Bei Elektrofahrzeugen vom vollen Listenpreis. Ohne Umsatzsteuer 0,00"
          />
          <BezeichnungFeld
            label="Bezeichnung des Fahrzeugs"
            vorgabe={FAHRZEUG}
            value={w.sachbezugBezeichnung}
            onChange={(sachbezugBezeichnung) => set({ sachbezugBezeichnung })}
          />
        </>
      )}
    </div>
  );
}
