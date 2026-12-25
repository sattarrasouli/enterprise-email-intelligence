// Country table: ISO code | English name | continent | Italian name (when different) | extra aliases (comma-separated)
const ROWS = `
AD|Andorra|Europe|
AE|United Arab Emirates|Asia||UAE
AF|Afghanistan|Asia|
AL|Albania|Europe|
AM|Armenia|Asia|
AO|Angola|Africa|
AR|Argentina|South America|
AT|Austria|Europe|
AU|Australia|Oceania|
AZ|Azerbaijan|Asia|Azerbaigian
BA|Bosnia and Herzegovina|Europe|Bosnia ed Erzegovina|Bosnia
BD|Bangladesh|Asia|
BE|Belgium|Europe|Belgio
BF|Burkina Faso|Africa|
BG|Bulgaria|Europe|
BH|Bahrain|Asia|Bahrein
BI|Burundi|Africa|
BJ|Benin|Africa|
BO|Bolivia|South America|
BR|Brazil|South America|Brasile
BS|Bahamas|North America|
BW|Botswana|Africa|
BY|Belarus|Europe|Bielorussia
CA|Canada|North America|
CD|DR Congo|Africa|Repubblica Democratica del Congo
CF|Central African Republic|Africa|Repubblica Centrafricana
CG|Republic of the Congo|Africa|Repubblica del Congo
CH|Switzerland|Europe|Svizzera
CI|Ivory Coast|Africa|Costa d'Avorio
CL|Chile|South America|Cile
CM|Cameroon|Africa|Camerun
CN|China|Asia|Cina
CO|Colombia|South America|
CR|Costa Rica|North America|
CU|Cuba|North America|
CV|Cape Verde|Africa|Capo Verde
CW|Curacao|North America|
CY|Cyprus|Europe|Cipro
CZ|Czechia|Europe|Repubblica Ceca|Czech Republic
DE|Germany|Europe|Germania
DJ|Djibouti|Africa|Gibuti
DK|Denmark|Europe|Danimarca
DO|Dominican Republic|North America|Repubblica Dominicana
DZ|Algeria|Africa|
EC|Ecuador|South America|
EE|Estonia|Europe|
EG|Egypt|Africa|Egitto
EH|Western Sahara|Africa|Sahara Occidentale
ER|Eritrea|Africa|
ES|Spain|Europe|Spagna
ET|Ethiopia|Africa|Etiopia
FI|Finland|Europe|Finlandia
FR|France|Europe|Francia
GA|Gabon|Africa|
GB|United Kingdom|Europe|Regno Unito|UK,Great Britain,England,Scotland,Wales,Inghilterra,Scozia,Galles
GE|Georgia|Asia|
GH|Ghana|Africa|
GM|Gambia|Africa|
GN|Guinea|Africa|
GQ|Equatorial Guinea|Africa|Guinea Equatoriale
GR|Greece|Europe|Grecia
GT|Guatemala|North America|
GW|Guinea-Bissau|Africa|Guinea-Bissau
GY|Guyana|South America|
HK|Hong Kong|Asia|
HN|Honduras|North America|
HR|Croatia|Europe|Croazia
HT|Haiti|North America|
HU|Hungary|Europe|Ungheria
ID|Indonesia|Asia|
IE|Ireland|Europe|Irlanda
IL|Israel|Asia|Israele
IN|India|Asia|
IQ|Iraq|Asia|
IR|Iran|Asia|
IS|Iceland|Europe|Islanda
IT|Italy|Europe|Italia
JM|Jamaica|North America|Giamaica
JO|Jordan|Asia|Giordania
JP|Japan|Asia|Giappone
KE|Kenya|Africa|
KG|Kyrgyzstan|Asia|Kirghizistan
KH|Cambodia|Asia|Cambogia
KP|North Korea|Asia|Corea del Nord
KR|South Korea|Asia|Corea del Sud
KW|Kuwait|Asia|
KZ|Kazakhstan|Asia|Kazakistan
LA|Laos|Asia|
LB|Lebanon|Asia|Libano
LI|Liechtenstein|Europe|
LK|Sri Lanka|Asia|
LR|Liberia|Africa|
LS|Lesotho|Africa|
LT|Lithuania|Europe|Lituania
LU|Luxembourg|Europe|Lussemburgo
LV|Latvia|Europe|Lettonia
LY|Libya|Africa|Libia
MA|Morocco|Africa|Marocco
MC|Monaco|Europe|Principato di Monaco
MD|Moldova|Europe|Moldavia
ME|Montenegro|Europe|
MG|Madagascar|Africa|
MK|North Macedonia|Europe|Macedonia del Nord|Macedonia
ML|Mali|Africa|
MM|Myanmar|Asia|Birmania
MN|Mongolia|Asia|
MO|Macau|Asia|Macao
MR|Mauritania|Africa|
MT|Malta|Europe|
MU|Mauritius|Africa|Mauritius
MV|Maldives|Asia|Maldive
MW|Malawi|Africa|
MX|Mexico|North America|Messico
MY|Malaysia|Asia|Malesia
MZ|Mozambique|Africa|Mozambico
NA|Namibia|Africa|
NE|Niger|Africa|
NG|Nigeria|Africa|
NI|Nicaragua|North America|
NL|Netherlands|Europe|Paesi Bassi|Holland,Olanda
NO|Norway|Europe|Norvegia
NP|Nepal|Asia|
NZ|New Zealand|Oceania|Nuova Zelanda
OM|Oman|Asia|
PA|Panama|North America|
PE|Peru|South America|
PG|Papua New Guinea|Oceania|Papua Nuova Guinea
PH|Philippines|Asia|Filippine
PK|Pakistan|Asia|
PL|Poland|Europe|Polonia
PR|Puerto Rico|North America|Porto Rico
PS|Palestine|Asia|Palestina
PT|Portugal|Europe|Portogallo
PY|Paraguay|South America|
QA|Qatar|Asia|
RE|Reunion|Africa|
RO|Romania|Europe|
RS|Serbia|Europe|
RU|Russia|Europe|
RW|Rwanda|Africa|
SA|Saudi Arabia|Asia|Arabia Saudita
SD|Sudan|Africa|
SE|Sweden|Europe|Svezia
SG|Singapore|Asia|Singapore
SI|Slovenia|Europe|
SK|Slovakia|Europe|Slovacchia
SL|Sierra Leone|Africa|
SM|San Marino|Europe|
SN|Senegal|Africa|
SO|Somalia|Africa|
SR|Suriname|South America|
SS|South Sudan|Africa|Sud Sudan
SV|El Salvador|North America|
SY|Syria|Asia|Siria
SZ|Eswatini|Africa|
TD|Chad|Africa|Ciad
TG|Togo|Africa|
TH|Thailand|Asia|Thailandia
TJ|Tajikistan|Asia|Tagikistan
TL|East Timor|Asia|Timor Est
TM|Turkmenistan|Asia|
TN|Tunisia|Africa|
TR|Turkey|Asia|Turchia|Turkiye
TW|Taiwan|Asia|
TZ|Tanzania|Africa|
UA|Ukraine|Europe|Ucraina
UG|Uganda|Africa|
US|United States|North America|Stati Uniti|USA,United States of America,America,US
UY|Uruguay|South America|
UZ|Uzbekistan|Asia|Uzbekistan
VA|Vatican City|Europe|Citta del Vaticano|Vatican
VE|Venezuela|South America|
VN|Vietnam|Asia|
XK|Kosovo|Europe|
YE|Yemen|Asia|
ZA|South Africa|Africa|Sudafrica
ZM|Zambia|Africa|
ZW|Zimbabwe|Africa|
`;

export type Country = { code: string; name: string; continent: string; names: string[] };

export const COUNTRIES: Country[] = ROWS.trim()
  .split("\n")
  .map((line) => {
    const [code = "", name = "", continent = "", it = "", extra = ""] = line.split("|");
    const names = [name, it, ...extra.split(",")].filter((n) => n.length > 0);
    return { code, name, continent, names };
  });
