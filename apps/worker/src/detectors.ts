import type { AppConfig } from "@eei/core";
import type { ModelRegistry } from "@eei/llm";
import { createContextualDetector, createNerDetector, createPatternDetector, type Detector } from "@eei/pii";
import { UserError } from "./startup.js";

// Both texts are invented, and never logged.
const PROBE = "Please call Mario Rossi in Milano at +39 02 1234 5678.";
/** About 3,000 characters, the length of a longer business email with a quoted reply. */
const TYPICAL_MAIL = `Subject: Delivery dates and the open invoice for the Brindle Lane project

Hello Oliver,

thank you for the quick call this morning. As agreed, here is a short summary so that everybody has the same information. The first delivery leaves our warehouse on Tuesday and should reach you two days later. Your colleague Hannah Whitcombe will be on site to receive it; if she is late, the driver can reach her at +44 20 7946 0958 or at hannah.whitcombe@brindle.example. Please ask her to check the boxes before signing, because two of them were damaged last time and we only heard about it a week later.

About the invoice: our accounts team still shows number 20417 as open. Could you ask Priya Nandakumar whether the transfer has gone out? She told me she was away for a medical appointment on Friday, so there is no hurry, but I would like to close the month without open items. If the bank details are the problem, I am happy to send them again on paper.

One more thing: Thomas, our site manager, is 58 and will retire in the spring. His successor has worked with us in Leeds for six years and will join the next meeting. I suggest the second Wednesday of the month, at ten, in your office at 47 Quarry Road. Rebecca Stanhope from our planning team would like to join by phone, since she looks after her father at home on Wednesdays.

Kind regards,
Margaret Ellery
Ellery Building Supplies, Leeds

----- Messaggio originale -----
Oggetto: Consegna e fattura in sospeso

Gentile Margaret,

grazie per la disponibilità. Le confermo che la merce può essere consegnata presso il nostro magazzino in Via dei Tigli 12, a Verona, dal lunedì al venerdì tra le otto e le sedici. Il responsabile è Lorenzo Bellandi, raggiungibile al numero +39 045 123 4567 oppure all'indirizzo lorenzo.bellandi@tiglio.example. La settimana prossima sarà in ferie, quindi per le urgenze può scrivere direttamente a me.

Per quanto riguarda la fattura, la nostra amministrazione ha chiesto una copia con il codice cliente corretto. La collega che segue la pratica, Chiara Montesi, è rientrata ieri dalla maternità e sta recuperando gli arretrati: le chiedo quindi qualche giorno di pazienza. Il pagamento sarà eseguito con bonifico entro la fine del mese, come previsto dal contratto.

Infine, vorremmo discutere le condizioni per il prossimo anno. I volumi sono cresciuti e pensiamo che uno sconto sia ragionevole; possiamo parlarne durante la riunione di marzo, a Verona oppure in videoconferenza. Mi faccia sapere quale data preferisce e quante persone parteciperanno, così prenoto la sala e il pranzo. Se viene anche Tommaso, il vostro nuovo responsabile di cantiere, sarei lieto di mostrargli il deposito e di presentarlo ai colleghi. Per il viaggio consiglio il treno: la stazione dista dieci minuti a piedi dal nostro ufficio e il parcheggio è spesso pieno.

Resto a disposizione per qualsiasi chiarimento e le auguro una buona giornata.

Cordiali saluti,
Stefano Garavelli
Ufficio acquisti, Tiglio Costruzioni
`;
/** The first run downloads the NER model, about 135 MB. */
const MIN_PROBE_TIMEOUT_MS = 120_000;

export function createDetectors(config: AppConfig, registry: ModelRegistry): Detector[] {
  return [
    createPatternDetector({ defaultPhoneCountry: config.pii.defaultPhoneCountry }),
    createNerDetector(),
    createContextualDetector(registry.resolveLocal(config.llm.sanitize)),
  ];
}

export interface ProbeLimits {
  /** For a short text on the first run, which may download and load a model. */
  firstMs: number;
  /** For a text as long as real mail, with the model loaded. */
  typicalMs: number;
}

export const probeLimits = ({ pii }: AppConfig): ProbeLimits => ({
  firstMs: Math.max(MIN_PROBE_TIMEOUT_MS, pii.detectorTimeoutMs),
  // The limit a text of this length, which fits in one chunk, gets later.
  typicalMs: pii.detectorTimeoutMs,
});

/** Runs every detector twice, so one that is broken or too slow stops the start instead of sending mail to review. */
export async function probeDetectors(detectors: Detector[], { firstMs, typicalMs }: ProbeLimits): Promise<void> {
  for (const detector of detectors) {
    const failed = `Detector "${detector.name}" failed its startup check.`;
    const tooSlow =
      `Detector "${detector.name}" is too slow for mail of normal length. ` +
      "Raise PII_DETECTOR_TIMEOUT_MS, or use a smaller or faster model.";
    await probe(detector, PROBE, firstMs, { failed, timedOut: failed });
    await probe(detector, TYPICAL_MAIL, typicalMs, { failed, timedOut: tooSlow });
  }
}

async function probe(
  detector: Detector,
  text: string,
  timeoutMs: number,
  messages: { failed: string; timedOut: string },
): Promise<void> {
  try {
    await withTimeout((signal) => detector.detect(text, signal), timeoutMs);
  } catch (error) {
    // The original error may quote the text or hold connection details.
    throw new UserError(error instanceof ProbeTimeout ? messages.timedOut : messages.failed);
  }
}

class ProbeTimeout extends Error {}

/** Rejects with `ProbeTimeout` after `timeoutMs`, even if `work` ignores its signal. */
async function withTimeout(work: (signal: AbortSignal) => Promise<unknown>, timeoutMs: number): Promise<void> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    // Not AbortSignal.timeout: its timer does not keep the process alive.
    timer = setTimeout(() => {
      // Before aborting, which can make `work` reject with an error of its own.
      reject(new ProbeTimeout());
      controller.abort();
    }, timeoutMs);
  });
  try {
    await Promise.race([work(controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
