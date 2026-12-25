/** Invented names only; any resemblance to real people is coincidental. */
/** Whitespace-separated; an underscore joins a multi-word entry (De_Luca stays "De Luca"). */
const words = (s: string) => s.trim().split(/\s+/).map((w) => w.replaceAll("_", " "));

const EN_FIRST_INVENTED = words(`Aldous Briony Cedric Delphine Edmund Fenella Gideon Hester Ignatius Jocasta
Kendrick Lavinia Maxwell Nerissa Orlando Philippa Quentin Rosalind Sebastian Tabitha Ulric Verity Winston
Ximena Yorick Zelda Alaric Beatrix Corwin Dahlia Ewan Freya Gareth Hollis Imogen Jasper Kestrel Leofric
Marisol Niamh Oswin Perdita Radcliffe Seán Thea Zoë Renée Siobhán Chloë Barnaby`);

const EN_LAST_INVENTED = words(`Harrowgate Pennywhistle Ashcombe Blackthorne Cresswell Dunmore Fairweather
Gallowglass Hartnoll Ivybridge Kettleby Lockhaven Marlowe-Finch Nettlefold Ormerod Pemberthy Quillfeather
Ravenscroft Stillwater Thistlewood Underhill Valtrey Wetherby Yardley Zennor O'Halloran D'Arcy-Wynne
McAllaster O'Fennimore Brannigan-Cole Kingsmere Larkspur Moonbeam Northcutt Oakenshield Pellingham Quarmby
Rushworth Sparrowhawk Tolliver Umberfield Vexford Wiltshaw Ashgrove Bellweather Cobblestone Dewhurst
Elderkin Fogwell Gravesend Van_der_Berg Le_Fevre De_Courcy`);

const IT_FIRST_INVENTED = words(`Aurelio Benedetta Corrado Domitilla Ercole Fiammetta Gaudenzio Ippolita
Leandro Mafalda Nazario Ortensia Pancrazio Quirino Romilda Settimio Tarquinia Ubaldo Vittoriana Zeffiro
Adelmo Brunilde Clemente Dorotea Egidio Fabiola Gualtiero Immacolata Lamberto Marzia Nicolò Olimpia
Piergiorgio Rosalinda Sabatino Tiziana Ugolino Violante Amedeo Bernardetta Cesare Eufemia Faustino Genoveffa
Italo Lucrezia Massimiliano Noemi Osvaldo Perpetua`);

const IT_LAST_INVENTED = words(`Brambilloni Cascaterra Dell'Orto D'Altavilla Fiorentelli Garzonetti
Lombardozzi Montefalcone Nardelloni Orsolani Pettirossi Quagliarini Ramoscelli Sant'Angelo Tagliaferri
Ubertoni Valsecchi Zanzottera Albertazzi Bonfantini Cavallotti Dall'Ava D'Amelioni Fumagallo Gastaldelli
Landolfini Marcantoni Nicoletti-Rho Pescarolo Quintarelli Rondinelli Scaramuzzi Trevisanello Vanzaghi
Zucchelli Barbagallo Cesaroni Dall'Oglio De_Santoro Fontanarosa Galimberti Iannarelli Lo_Giudice Maraschi
Negrisoli Paganelli Rovatti Santarelli Tamburrini Vigorelli De_Luca Dell'Acqua Di_Stefano Della_Valle`);

/** Common given names and surnames mixed in with the invented ones; the combinations stay fictional. */
export const EN_COMMON_FIRST = words("James Sarah Michael Emma Daniel Laura David Emily Thomas Olivia John Hannah");
export const EN_COMMON_LAST = words("Smith Johnson Williams Brown Jones Taylor Davies Wilson Evans Walker");
export const IT_COMMON_FIRST = words("Marco Giulia Luca Francesca Alessandro Chiara Matteo Sara Giovanni Elena Paolo Anna");
export const IT_COMMON_LAST = words("Rossi Bianchi Russo Ferrari Esposito Romano Colombo Ricci Marino Greco");

export const FOLD = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");

export const EN_FIRST = [...EN_FIRST_INVENTED, ...EN_COMMON_FIRST];
export const EN_LAST = [...EN_LAST_INVENTED, ...EN_COMMON_LAST];
export const IT_FIRST = [...IT_FIRST_INVENTED, ...IT_COMMON_FIRST];
export const IT_LAST = [...IT_LAST_INVENTED, ...IT_COMMON_LAST];
