/** Invented names only; any resemblance to real people is coincidental. */
const words = (s: string) => s.trim().split(/\s+/);

export const EN_FIRST = words(`Aldous Briony Cedric Delphine Edmund Fenella Gideon Hester Ignatius Jocasta
Kendrick Lavinia Maxwell Nerissa Orlando Philippa Quentin Rosalind Sebastian Tabitha Ulric Verity Winston
Ximena Yorick Zelda Alaric Beatrix Corwin Dahlia Ewan Freya Gareth Hollis Imogen Jasper Kestrel Leofric
Marisol Niamh Oswin Perdita Radcliffe Seán Thea Zoë Renée Siobhán Chloë Barnaby`);

export const EN_LAST = words(`Harrowgate Pennywhistle Ashcombe Blackthorne Cresswell Dunmore Fairweather
Gallowglass Hartnoll Ivybridge Kettleby Lockhaven Marlowe-Finch Nettlefold Ormerod Pemberthy Quillfeather
Ravenscroft Stillwater Thistlewood Underhill Valtrey Wetherby Yardley Zennor O'Halloran D'Arcy-Wynne
McAllaster O'Fennimore Brannigan-Cole Kingsmere Larkspur Moonbeam Northcutt Oakenshield Pellingham Quarmby
Rushworth Sparrowhawk Tolliver Umberfield Vexford Wiltshaw Ashgrove Bellweather Cobblestone Dewhurst
Elderkin Fogwell Gravesend`);

export const IT_FIRST = words(`Aurelio Benedetta Corrado Domitilla Ercole Fiammetta Gaudenzio Ippolita
Leandro Mafalda Nazario Ortensia Pancrazio Quirino Romilda Settimio Tarquinia Ubaldo Vittoriana Zeffiro
Adelmo Brunilde Clemente Dorotea Egidio Fabiola Gualtiero Immacolata Lamberto Marzia Nicolò Olimpia
Piergiorgio Rosalinda Sabatino Tiziana Ugolino Violante Amedeo Bernardetta Cesare Eufemia Faustino Genoveffa
Italo Lucrezia Massimiliano Noemi Osvaldo Perpetua`);

export const IT_LAST = words(`Brambilloni Cascaterra Dell'Orto D'Altavilla Fiorentelli Garzonetti
Lombardozzi Montefalcone Nardelloni Orsolani Pettirossi Quagliarini Ramoscelli Sant'Angelo Tagliaferri
Ubertoni Valsecchi Zanzottera Albertazzi Bonfantini Cavallotti Dall'Ava D'Amelioni Fumagallo Gastaldelli
Landolfini Marcantoni Nicoletti-Rho Pescarolo Quintarelli Rondinelli Scaramuzzi Trevisanello Vanzaghi
Zucchelli Barbagallo Cesaroni Dall'Oglio De Santoro Fontanarosa Galimberti Iannarelli Lo Giudice Maraschi
Negrisoli Paganelli Rovatti Santarelli Tamburrini Vigorelli`);

export const FOLD = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
