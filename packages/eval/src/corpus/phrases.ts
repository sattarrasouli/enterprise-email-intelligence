import type { Lang } from "./schema.js";

const words = (s: string) => s.split("|").map((x) => x.trim());

export type Phrases = {
  JOB_TITLE: string[];
  EMPLOYER: string[];
  ORG: string[];
  NATIONALITY: string[];
  HEALTH: string[];
  RELIGION: string[];
  ETHNICITY: string[];
  SEXUAL_ORIENTATION: string[];
  POLITICAL: string[];
  UNION: string[];
  BIOMETRIC: string[];
  STREET: string[];
};

export const PHRASES: Record<Lang, Phrases> = {
  en: {
    JOB_TITLE: words("senior accountant|nurse practitioner|warehouse supervisor|high school teacher|civil engineer|hospital pharmacist|bus driver|paralegal|dental hygienist|payroll manager|site electrician|data analyst"),
    EMPLOYER: words("Brightwater Logistics|Nordhaven Foods|Copperfield Insurance|Kestrel Aerospace|Lindgren Textiles|Marlowe Pharma|Ostrava Freight|Pinecrest Hospital Trust|Quillon Software|Redfern Utilities"),
    ORG: words("Halcyon Systems|Brookline Partners|Tidewater Group|Alderwick Consulting|Northgate Holdings|Sundial Analytics|Fernhill Capital|Granite Peak Ltd"),
    NATIONALITY: words("Portuguese|Egyptian|Norwegian|Peruvian|Vietnamese|Ghanaian|Polish|Chilean"),
    HEALTH: words("type 2 diabetes|chronic migraines|a herniated disc|hypertension|severe asthma|clinical depression|rheumatoid arthritis|an anxiety disorder"),
    RELIGION: words("Catholic|Muslim|Jewish|Buddhist|Sikh|Orthodox Christian|Hindu|Methodist"),
    ETHNICITY: words("Roma|Han Chinese|Kurdish|Hispanic|Afro-Caribbean|Berber|Pashtun|Sami"),
    SEXUAL_ORIENTATION: words("gay|bisexual|lesbian|heterosexual|asexual"),
    POLITICAL: words("a Social Democrat party member|an active Green party campaigner|a Conservative party donor|a Libertarian activist|a socialist party organiser"),
    UNION: words("a member of the teachers' union|a shop steward at the transport workers' union|an officer of the nurses' union|a dockworkers' union delegate"),
    BIOMETRIC: words("fingerprint scan|facial recognition template|iris scan|voiceprint sample|palm vein scan"),
    STREET: words("Willow Lane|Quarry Road|Foxglove Close|Tanners Row|Beacon Hill|Mill Street|Orchard Way|Harbour View"),
  },
  it: {
    JOB_TITLE: words("contabile senior|infermiere professionale|capo magazziniere|insegnante di liceo|ingegnere civile|farmacista ospedaliero|autista di autobus|tecnico paghe|igienista dentale|elettricista di cantiere|analista dati|responsabile acquisti"),
    EMPLOYER: words("Officine Tarantelli|Cantieri Vallemagra|Assicurazioni Pontelungo|Lanificio Montorsoli|Pastificio Bellaria|Farmacologica Ardenza|Trasporti Sanbernardo|Azienda Ospedaliera Rivalta|Softlab Quintana|Energie Fiumalbo"),
    ORG: words("Studio Alberoni e Soci|Gruppo Castelvecchio|Consulenze Marinetti|Holding Pian del Lago|Analytica Sorrentini|Capitali Torrechiara|Cooperativa Il Girasole|Meccanica Boscoverde"),
    NATIONALITY: words("portoghese|egiziano|norvegese|peruviano|vietnamita|ghanese|polacco|cileno"),
    HEALTH: words("diabete di tipo 2|emicrania cronica|un'ernia del disco|ipertensione|asma grave|depressione clinica|artrite reumatoide|un disturbo d'ansia"),
    RELIGION: words("cattolico|musulmano|ebreo|buddista|sikh|ortodosso|induista|valdese"),
    ETHNICITY: words("rom|cinese han|curdo|ispanico|afrocaraibico|berbero|pashtun|sami"),
    SEXUAL_ORIENTATION: words("gay|bisessuale|omosessuale|eterosessuale|asessuale"),
    POLITICAL: words("iscritto a un partito socialdemocratico|attivista dei Verdi|finanziatore di un partito conservatore|militante libertario|organizzatore di un partito socialista"),
    UNION: words("iscritto al sindacato degli insegnanti|delegato sindacale dei trasporti|dirigente del sindacato degli infermieri|rappresentante sindacale dei portuali"),
    BIOMETRIC: words("scansione dell'impronta digitale|template di riconoscimento facciale|scansione dell'iride|campione di impronta vocale|scansione delle vene del palmo"),
    STREET: words("Via dei Tigli|Via delle Cave|Viale dei Glicini|Vicolo dei Conciatori|Via del Colle|Via del Mulino|Corso dei Frutteti|Via Porto Vecchio"),
  },
};
