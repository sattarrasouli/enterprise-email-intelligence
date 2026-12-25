# Data attribution

`cities.json` is derived from the GeoNames `cities15000` dataset (https://www.geonames.org/),
licensed under Creative Commons Attribution 4.0 (CC BY 4.0): https://creativecommons.org/licenses/by/4.0/

Modifications: filtered to population >= 100,000 plus every Italian city >= 50,000; reduced to
`name`, `aliases`, `country` and `continent`; names shared by several cities are kept only for the most
populous one; English and Italian exonyms (e.g. Rome/Roma) are curated in `scripts/build-cities.ts`.
Rebuild with `node scripts/build-cities.ts <path-to-cities15000.txt>` from `packages/pii`.
