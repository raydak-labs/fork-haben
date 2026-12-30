import { amountError, formatDecimal, formatEuro, istNachAustritt, laufendesEntgelt, parseEuro, sachbezugKfzAus } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useId, useState } from "react";
import { formatDate } from "../../lib/format.ts";
import type { useAction } from "../../lib/use-action.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { entwurfLoeschenFn, entwurfNeuBerechnenFn, festschreibenFn } from "../../server/functions/lohn.ts";
import { Accordion } from "../Accordion.tsx";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { Field } from "../Field.tsx";
import { EinklappAbschnitt } from "../firma/EinklappAbschnitt.tsx";
import { type Abrechnung, abrechnungFakten } from "./abrechnung-fakten.ts";
import { type BezuegeFehler, bezuegeKurz, bezuegeWerte, leseBezuege } from "./bezuege-werte.ts";
import { EinmalzahlungFelder, FahrzeugFelder, LeistungFelder } from "./BezuegeFelder.tsx";

/* Einen Entwurf neu rechnen, löschen oder festschreiben */

type Aktion = ReturnType<typeof useAction>;
type Abschnitt = "einmalzahlung" | "leistungen" | "fahrzeug";

const FELDER: Record<Abschnitt, readonly (keyof BezuegeFehler)[]> = {
  einmalzahlung: ["einmalBetrag", "jahresarbeitslohn"],
  leistungen: ["internet", "gutschein", "erholung", "mahlzeiten", "essenZuschuss", "essenEigenanteil"],
  fahrzeug: ["sachbezugLohnwert", "sachbezugUmsatzsteuerwert"],
};

/** Angaben im Formular, ihre Fehler und ob sie vom gerechneten Entwurf abweichen */
function useEntwurfAngaben(p: Abrechnung) {
  const laufend = laufendesEntgelt(p.bestandteile);
  const monatsgehalt = p.mitarbeiter.lohn.monatsgehalt;
  const nachAustritt = istNachAustritt(p.mitarbeiter.lohn.austritt, p.year, p.month);
  const gespeichert = bezuegeWerte(p.bestandteile);
  const [entgelt, setEntgelt] = useState(laufend === monatsgehalt || nachAustritt ? "" : formatDecimal(laufend));
  const [w, setW] = useState(gespeichert);
  const [offen, setOffen] = useState<Record<Abschnitt, boolean>>({ einmalzahlung: false, leistungen: false, fahrzeug: false });
  const betrag = entgelt.trim() ? parseEuro(entgelt) : null;
  const { bezuege, fehler } = leseBezuege(w, nachAustritt);
  const errors = { ...fehler, entgelt: entgelt.trim() && (betrag ?? 0) <= 0 ? amountError("das Entgelt", monatsgehalt, { optional: true }) : null };
  const submit = useSubmitCheck(errors);
  const abweichend =
    Object.values(errors).some((e) => e !== null) ||
    (!nachAustritt && (betrag ?? monatsgehalt) !== laufend) ||
    JSON.stringify(bezuege) !== JSON.stringify(leseBezuege(gespeichert, nachAustritt).bezuege);
  return {
    nachAustritt,
    abweichend,
    eingabe: { id: p.id, entgelt: betrag, ...bezuege },
    entgelt: { wert: entgelt, set: setEntgelt, fehler: submit.error("entgelt") },
    felder: { w, set: (mehr: Partial<typeof w>) => setW((alt) => ({ ...alt, ...mehr })), fehler: submit.error },
    form: submit.form,
    check() {
      setOffen((alt) => {
        const mitFehler = (a: Abschnitt) => FELDER[a].some((feld) => fehler[feld] !== null);
        return {
          einmalzahlung: alt.einmalzahlung || mitFehler("einmalzahlung"),
          leistungen: alt.leistungen || mitFehler("leistungen"),
          fahrzeug: alt.fahrzeug || mitFehler("fahrzeug"),
        };
      });
      return submit.check();
    },
    abschnitt: (a: Abschnitt) => ({ offen: offen[a], onOffen: (neu: boolean) => setOffen((alt) => ({ ...alt, [a]: neu })) }),
  };
}

type Angaben = ReturnType<typeof useEntwurfAngaben>;

function Bezuege({ p, angaben }: { p: Abrechnung; angaben: Angaben }) {
  const id = useId();
  const { felder, abschnitt } = angaben;
  if (p.mitarbeiter.lohn.art !== "ggf") return null;
  if (angaben.nachAustritt) return <EinmalzahlungFelder {...felder} nachAustritt />;
  const kurz = bezuegeKurz(felder.w);
  return (
    <Accordion inKarte>
      <EinklappAbschnitt id={`${id}-einmal`} ebene={4} titel="Einmalzahlung" kurz={kurz.einmalzahlung} {...abschnitt("einmalzahlung")}>
        <EinmalzahlungFelder {...felder} />
      </EinklappAbschnitt>
      <EinklappAbschnitt id={`${id}-leistungen`} ebene={4} titel="Leistungen neben dem Gehalt" kurz={kurz.leistungen} {...abschnitt("leistungen")}>
        <LeistungFelder {...felder} jahr={p.year} />
      </EinklappAbschnitt>
      <EinklappAbschnitt id={`${id}-fahrzeug`} ebene={4} titel="Überlassenes Fahrzeug" kurz={kurz.fahrzeug} {...abschnitt("fahrzeug")}>
        <FahrzeugFelder {...felder} />
      </EinklappAbschnitt>
    </Accordion>
  );
}

function EntwurfFormular({ p, angaben, aktion, children }: { p: Abrechnung; angaben: Angaben; aktion: Aktion; children: ReactNode }) {
  const router = useRouter();
  const neu = useServerFn(entwurfNeuBerechnenFn);
  const { entgelt } = angaben;
  const dienstwagen = sachbezugKfzAus(p.bestandteile);
  return (
    <form
      ref={angaben.form}
      noValidate
      className="stack"
      style={{ gap: 12 }}
      aria-label="Entwurf neu berechnen"
      onSubmit={(event) => {
        event.preventDefault();
        if (!angaben.check()) return;
        void aktion.run(async () => {
          const { auszahlung } = await neu({ data: angaben.eingabe });
          await router.invalidate();
          aktion.setNotice({ tone: "ok", text: `Entwurf neu berechnet: Auszahlung ${formatEuro(auszahlung)}.` });
        });
      }}
    >
      {!angaben.nachAustritt && (
        <div className="form-row cols-2">
          <Field
            label="Entgelt dieses Monats"
            error={entgelt.fehler}
            hint={`Leer lassen für das Monatsgehalt${dienstwagen > 0 ? ". Den Sachbezug Dienstwagen rechnet Haben hinzu." : ""}`}
          >
            {(control) => (
              <input
                {...control}
                inputMode="decimal"
                value={entgelt.wert}
                onChange={(e) => entgelt.set(e.target.value)}
                placeholder={formatEuro(p.mitarbeiter.lohn.monatsgehalt)}
              />
            )}
          </Field>
        </div>
      )}
      <Bezuege p={p} angaben={angaben} />
      <div className="actions">
        <button type="submit" className="btn btn-sm" disabled={aktion.busy}>
          Neu berechnen
        </button>
        {children}
      </div>
    </form>
  );
}

function Loeschen({ p, name, aktion, nachAustritt }: { p: Abrechnung; name: string; aktion: Aktion; nachAustritt: boolean }) {
  const router = useRouter();
  const loeschen = useServerFn(entwurfLoeschenFn);
  const [offen, setOffen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-sm btn-danger" disabled={aktion.busy} onClick={() => setOffen(true)}>
        Entwurf löschen
      </button>
      <ConfirmDialog
        open={offen}
        title={`Entwurf mit Zahltag ${formatDate(p.zahltag)} löschen?`}
        facts={abrechnungFakten(name, p)}
        confirmLabel="Entwurf löschen"
        danger
        onConfirm={() =>
          void aktion.run(async () => {
            await loeschen({ data: p.id });
            await router.invalidate();
          })
        }
        onClose={() => setOffen(false)}
      >
        <p>
          Der Entwurf verschwindet; es ist noch nichts gebucht. Einen neuen legt {nachAustritt ? "„Einmalzahlung nach dem Austritt“" : "„Monat abrechnen“"} an.
        </p>
      </ConfirmDialog>
    </>
  );
}

export function EntwurfAktionen({ p, name, aktion }: { p: Abrechnung; name: string; aktion: Aktion }) {
  const router = useRouter();
  const fest = useServerFn(festschreibenFn);
  const angaben = useEntwurfAngaben(p);
  const [bestaetigen, setBestaetigen] = useState(false);
  const { busy, setNotice, run } = aktion;
  const sperre = p.fehlend.length > 0 || p.veraltet;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <EntwurfFormular p={p} angaben={angaben} aktion={aktion}>
        <Loeschen p={p} name={name} aktion={aktion} nachAustritt={angaben.nachAustritt} />
      </EntwurfFormular>
      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || sperre}
          onClick={() =>
            angaben.abweichend
              ? setNotice({ tone: "danger", text: "Du hast Angaben geändert. Berechne den Entwurf neu und prüf ihn, bevor du ihn festschreibst." })
              : setBestaetigen(true)
          }
        >
          Festschreiben
        </button>
      </div>
      <ConfirmDialog
        open={bestaetigen}
        title={`Abrechnung mit Zahltag ${formatDate(p.zahltag)} festschreiben?`}
        facts={abrechnungFakten(name, p)}
        confirmLabel="Festschreiben"
        onConfirm={() =>
          void run(async () => {
            await fest({ data: { id: p.id } });
            await router.invalidate();
          }, "Abrechnung festgeschrieben.")
        }
        onClose={() => setBestaetigen(false)}
      >
        <p>Festgeschrieben ist die Abrechnung unveränderbar und gebucht; korrigieren geht dann nur mit Storno.</p>
      </ConfirmDialog>
    </div>
  );
}
