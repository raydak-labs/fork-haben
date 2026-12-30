import { monatsgrenzen } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";
import { meldungMitFokus } from "../../lib/fokus-woanders.ts";
import { useAction } from "../../lib/use-action.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { einmalzahlungNachAustrittFn, type getLohn } from "../../server/functions/lohn.ts";
import { Accordion } from "../Accordion.tsx";
import { DatumFeld } from "../DatumFeld.tsx";
import { Field } from "../Field.tsx";
import { EinklappAbschnitt } from "../firma/EinklappAbschnitt.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { Select } from "../Select.tsx";
import { type BezuegeFehler, bezuegeWerte, type BezuegeWerte, leseBezuege } from "./bezuege-werte.ts";
import { EinmalzahlungFelder } from "./BezuegeFelder.tsx";

const LEER: BezuegeWerte = { ...bezuegeWerte([]), einmalArt: "tantieme" };

type Monat = Awaited<ReturnType<typeof getLohn>>["monat"];

/** Legt den Entwurf für eine Einmalzahlung an, deren Empfänger im Monat nicht mehr beschäftigt ist */
export function NachAustritt({ monat }: { monat: Monat }) {
  const router = useRouter();
  const anlegen = useServerFn(einmalzahlungNachAustrittFn);
  const { busy, notice, setNotice, run } = useAction();
  const headingId = useId();
  const { year, month, name, ausgeschieden } = monat;
  const [offen, setOffen] = useState(false);
  const [gewaehlt, setGewaehlt] = useState("");
  const [zahltag, setZahltag] = useState(monat.zahltag ?? monatsgrenzen(year, month).letzter);
  const [w, setW] = useState(LEER);
  const {
    bezuege: { einmalzahlung },
    fehler,
  } = leseBezuege(w, true);
  const submit = useSubmitCheck<keyof BezuegeFehler>(fehler, { feldregeln: true });
  const person = ausgeschieden.find((e) => e.id === gewaehlt) ?? ausgeschieden[0];

  async function absenden(knopf: Element | null) {
    if (!person || !einmalzahlung || !submit.check()) return;
    const ok = await run(async () => {
      await anlegen({ data: { employeeId: person.id, year, month, zahltag, einmalzahlung } });
      setW(LEER);
      await router.invalidate();
    });
    if (ok) setNotice(meldungMitFokus(`Entwurf für ${person.name} angelegt. Prüf ihn oben und schreib ihn fest.`, knopf));
  }

  return (
    <>
      {person && (
        <Accordion>
          <EinklappAbschnitt
            id={headingId}
            ebene={2}
            titel="Einmalzahlung nach dem Austritt"
            kurz={ausgeschieden.length === 1 ? person.name : `${ausgeschieden.length} Personen`}
            offen={offen}
            onOffen={setOffen}
          >
            <form
              ref={submit.form}
              noValidate
              className="stack"
              style={{ gap: 12 }}
              aria-labelledby={headingId}
              onSubmit={(event) => {
                event.preventDefault();
                void absenden(event.currentTarget);
              }}
            >
              <p className="small muted" style={{ margin: 0 }}>
                Zum Beispiel eine Tantieme für ein früheres Jahr, die im {name} gezahlt wird.
              </p>
              <div className="form-row cols-2">
                <Field label="Person">
                  {(control) => (
                    <Select {...control} value={person.id} onChange={setGewaehlt} options={ausgeschieden.map((e) => ({ value: e.id, label: e.name }))} />
                  )}
                </Field>
                <Field label="Zahltag">{(control) => <DatumFeld {...control} value={zahltag} onChange={setZahltag} required />}</Field>
              </div>
              <EinmalzahlungFelder w={w} set={(mehr) => setW((alt) => ({ ...alt, ...mehr }))} fehler={submit.error} nachAustritt />
              <div className="actions">
                <button type="submit" className="btn" disabled={busy}>
                  Entwurf anlegen
                </button>
              </div>
            </form>
          </EinklappAbschnitt>
        </Accordion>
      )}
      <NoticeBanner notice={notice} />
    </>
  );
}
