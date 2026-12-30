import { monatsgrenzen } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";
import { nachPruefung } from "../../lib/felder-pruefen.ts";
import { useAction } from "../../lib/use-action.ts";
import { einmalzahlungNachAustrittFn, type getLohn } from "../../server/functions/lohn.ts";
import { DatumFeld } from "../DatumFeld.tsx";
import { Field } from "../Field.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { bezuegeWerte, type BezuegeWerte, EinmalzahlungFelder, leseEinmalzahlung } from "./BezuegeFelder.tsx";

const LEER: BezuegeWerte = { ...bezuegeWerte([]), einmalArt: "tantieme" };

/** Legt den Entwurf für eine Einmalzahlung an, deren Empfänger im Monat nicht mehr beschäftigt ist */
export function NachAustritt({ monat }: { monat: Awaited<ReturnType<typeof getLohn>>["monat"] }) {
  const router = useRouter();
  const anlegen = useServerFn(einmalzahlungNachAustrittFn);
  const { busy, notice, setNotice, run } = useAction();
  const headingId = useId();
  const { year, month, name, ausgeschieden } = monat;
  const [person, setPerson] = useState("");
  const [zahltag, setZahltag] = useState(monatsgrenzen(year, month).letzter);
  const [w, setW] = useState(LEER);
  const employeeId = ausgeschieden.find((e) => e.id === person)?.id ?? ausgeschieden[0]?.id;

  if (!employeeId && !notice) return null;
  return (
    <section className="card stack" aria-labelledby={headingId}>
      <h2 id={headingId} style={{ margin: 0 }}>
        Einmalzahlung nach dem Austritt
      </h2>
      {employeeId && (
        <form
          noValidate
          className="stack"
          style={{ gap: 12 }}
          aria-labelledby={headingId}
          onSubmit={nachPruefung((event) => {
            event.preventDefault();
            const gelesen = leseEinmalzahlung(w);
            if (!gelesen.ok) {
              setNotice({ tone: "danger", text: gelesen.meldung });
              return;
            }
            const { einmalzahlung } = gelesen;
            if (!einmalzahlung) return;
            void run(async () => {
              await anlegen({ data: { employeeId, year, month, zahltag, einmalzahlung } });
              setW(LEER);
              await router.invalidate();
            }, "Entwurf angelegt.");
          })}
        >
          <p className="small muted" style={{ margin: 0 }}>
            Zum Beispiel eine Tantieme für ein früheres Jahr, die im {name} gezahlt wird.
          </p>
          <div className="form-row cols-2">
            <Field label="Person">
              {(control) => (
                <select {...control} value={employeeId} onChange={(e) => setPerson(e.target.value)}>
                  {ausgeschieden.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Zahltag">{(control) => <DatumFeld {...control} value={zahltag} onChange={setZahltag} required />}</Field>
            <EinmalzahlungFelder w={w} set={(mehr) => setW((alt) => ({ ...alt, ...mehr }))} nachAustritt />
          </div>
          <div className="actions">
            <button type="submit" className="btn" disabled={busy}>
              Entwurf anlegen
            </button>
          </div>
        </form>
      )}
      <NoticeBanner notice={notice} />
    </section>
  );
}
