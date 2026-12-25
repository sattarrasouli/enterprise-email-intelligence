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
  /** Implicit phrasings with no trigger word, e.g. "my chemo on Tuesday". Gold type HEALTH. */
  HEALTH_EVENT: string[];
  /** Implicit phrasings, e.g. "Friday prayers". Gold type RELIGION. */
  RELIGION_EVENT: string[];
};

export const PHRASES: Record<Lang, Phrases> = {
  en: {
    JOB_TITLE: words("senior accountant|nurse practitioner|warehouse supervisor|high school teacher|civil engineer|hospital pharmacist|bus driver|paralegal|dental hygienist|payroll manager|site electrician|data analyst"),
    EMPLOYER: words("Brightwater Logistics|Nordhaven Foods|Copperfield Insurance|Kestrel Aerospace|Lindgren Textiles|Marlowe Pharma|Ostrava Freight|Pinecrest Hospital Trust|Quillon Software|Redfern Utilities|Tolland Rail|Waverly Bank"),
    ORG: words("Halcyon Systems|Brookline Partners|Tidewater Group|Alderwick Consulting|Northgate Holdings|Sundial Analytics|Fernhill Capital|Granite Peak Ltd"),
    NATIONALITY: words("Portuguese|Egyptian|Norwegian|Peruvian|Vietnamese|Ghanaian|Polish|Chilean|Estonian|Kenyan|Bolivian|Slovenian"),
    HEALTH: words("type 2 diabetes|chronic migraines|a herniated disc|hypertension|severe asthma|clinical depression|rheumatoid arthritis|an anxiety disorder|multiple sclerosis|epilepsy|breast cancer|HIV|a heart condition|bipolar disorder|Crohn's disease"),
    RELIGION: words("Catholic|Muslim|Jewish|Buddhist|Sikh|Greek Orthodox|Hindu|Methodist|Lutheran|Baptist|Presbyterian|Quaker"),
    ETHNICITY: words("Roma|Han Chinese|Kurdish|Hispanic|Afro-Caribbean|Berber|Pashtun|Sami|Uyghur|Hmong|Maori|Tamil"),
    SEXUAL_ORIENTATION: words("gay|bisexual|lesbian|heterosexual|asexual|pansexual|straight|queer|homosexual|demisexual|openly gay|gay and proud"),
    POLITICAL: words("a Social Democrat party member|an active Green party campaigner|a Conservative party donor|a Libertarian activist|a socialist party organiser|a Liberal Democrat councillor|a Communist party member|a nationalist party supporter|a centre-right party delegate|a local anarchist collective member|a Christian Democrat voter|a far-left activist"),
    UNION: words("a member of the teachers' union|a shop steward at the transport workers' union|an officer of the nurses' union|a dockworkers' union delegate|a member of the miners' union|a union rep for the postal workers|an organiser for the rail workers' union|a member of the bakers' union|a delegate of the metalworkers' union|a union steward at the hospital|a member of the civil servants' union|a branch secretary of the shipbuilders' union"),
    BIOMETRIC: words("fingerprint scan|facial recognition template|iris scan|voiceprint sample|palm vein scan|retina scan|gait signature|DNA sample|hand geometry scan|keystroke dynamics profile|ear shape scan|face geometry map"),
    STREET: words("Willow Lane|Quarry Road|Foxglove Close|Tanners Row|Beacon Hill|Mill Street|Orchard Way|Harbour View"),
    HEALTH_EVENT: words("my chemo on Tuesday|dialysis|my insulin injections|the oncology ward|physio for my back|my methadone appointment|my HIV check-up|the cardiology follow-up|my therapy session|my dialysis slot|the psychiatric review|my antidepressant refill"),
    RELIGION_EVENT: words("Friday prayers|Sunday Mass|the Sabbath|Ramadan fasting|the Diwali celebrations|Yom Kippur|the Easter vigil|Vesak day|Eid prayers|the evening rosary|Gurpurab|the synagogue service"),
  },
  it: {
    JOB_TITLE: words("contabile senior|infermiere professionale|capo magazziniere|insegnante di liceo|ingegnere civile|farmacista ospedaliero|autista di autobus|tecnico paghe|igienista dentale|elettricista di cantiere|analista dati|responsabile acquisti"),
    EMPLOYER: words("Officine Tarantelli|Cantieri Vallemagra|Assicurazioni Pontelungo|Lanificio Montorsoli|Pastificio Bellaria|Farmacologica Ardenza|Trasporti Sanbernardo|Azienda Ospedaliera Rivalta|Softlab Quintana|Energie Fiumalbo|Banca Pievesestina|Ferrovie Altopiano"),
    ORG: words("Studio Alberoni e Soci|Gruppo Castelvecchio|Consulenze Marinetti|Holding Pian del Lago|Analytica Sorrentini|Capitali Torrechiara|Cooperativa Il Girasole|Meccanica Boscoverde"),
    NATIONALITY: words("portoghese|egiziano|norvegese|peruviano|vietnamita|ghanese|polacco|cileno|estone|keniano|boliviano|sloveno"),
    HEALTH: words("diabete di tipo 2|emicrania cronica|un'ernia del disco|ipertensione|asma grave|depressione clinica|artrite reumatoide|un disturbo d'ansia|sclerosi multipla|epilessia|un tumore al seno|HIV|una cardiopatia|disturbo bipolare|morbo di Crohn"),
    RELIGION: words("cattolico|musulmano|ebreo|buddista|sikh|ortodosso|induista|valdese|luterano|battista|presbiteriano|quacchero"),
    ETHNICITY: words("rom|cinese han|curdo|ispanico|afrocaraibico|berbero|pashtun|sami|uiguro|hmong|maori|tamil"),
    SEXUAL_ORIENTATION: words("gay|bisessuale|omosessuale|eterosessuale|asessuale|pansessuale|lesbica|queer|etero|demisessuale|apertamente gay|dichiaratamente omosessuale"),
    POLITICAL: words("iscritto a un partito socialdemocratico|attivista dei Verdi|finanziatore di un partito conservatore|militante libertario|organizzatore di un partito socialista|consigliere comunale di centrosinistra|tesserato del partito comunista|sostenitore di un partito nazionalista|delegato di un partito di centrodestra|membro di un collettivo anarchico|elettore democristiano|attivista di estrema sinistra"),
    UNION: words("iscritto al sindacato degli insegnanti|delegato sindacale dei trasporti|dirigente del sindacato degli infermieri|rappresentante sindacale dei portuali|iscritto al sindacato dei minatori|delegato dei lavoratori postali|organizzatore del sindacato dei ferrovieri|iscritto al sindacato dei panificatori|delegato dei metalmeccanici|rappresentante sindacale in ospedale|iscritto al sindacato dei dipendenti pubblici|segretario di sezione del sindacato dei cantieri navali"),
    BIOMETRIC: words("scansione dell'impronta digitale|template di riconoscimento facciale|scansione dell'iride|campione di impronta vocale|scansione delle vene del palmo|scansione della retina|firma dell'andatura|campione di DNA|geometria della mano|profilo della dinamica di digitazione|scansione dell'orecchio|mappa della geometria del volto"),
    STREET: words("Via dei Tigli|Via delle Cave|Viale dei Glicini|Vicolo dei Conciatori|Via del Colle|Via del Mulino|Corso dei Frutteti|Via Porto Vecchio"),
    HEALTH_EVENT: words("la chemio di martedì|la dialisi|le mie iniezioni di insulina|il reparto di oncologia|la fisioterapia per la schiena|il controllo per l'HIV|il follow-up cardiologico|la seduta di psicoterapia|la visita psichiatrica|il ritiro del metadone|il ciclo di radioterapia|la seduta di dialisi"),
    RELIGION_EVENT: words("la preghiera del venerdì|la messa della domenica|lo Shabbat|il digiuno del Ramadan|la festa del Diwali|lo Yom Kippur|la veglia pasquale|il Vesak|la preghiera dell'Eid|il rosario serale|il Gurpurab|il servizio in sinagoga"),
  },
};
