---
name: bekendmakingen
description: Architecture, data sources, and key logic of the bekendmakingen repo (bouwmelding.nl) — covers the SRU 2.0 API, locations.json structure and CBS verification, history file format, bezwaartermijn calculation, and icon classification.
---

# bekendmakingen (bouwmelding.nl)

This skill describes the architecture, data sources, and key logic of the `bekendmakingen` repository, which powers [bouwmelding.nl](https://bouwmelding.nl/) — an interactive map showing official Dutch government publications (vergunningen, meldingen, besluiten) per gemeente, provincie or waterschap.

---

## Project overview

- **Single-page app**: pure HTML + JS (`map.js`) + CSS (`map.css`), no framework.
- **Runtime dependencies**: Google Maps JavaScript API (loaded at runtime via API key in `index.html`).
- **Build**: `npm run build` runs terser → cleancss to produce `map.min.js` and `map.min.css`. Prettier and ESLint run via the pre-commit hook, not the build script.
- **Hosting**: static files; data and icons served from GitHub Pages (`cdnHost` in `map.js`). Not jsDelivr: that refuses repositories above 50 MB (HTTP 403).

---

## SRU 2.0 API (`manual/`)

The `manual/` directory contains the official API documentation:

| File                           | Version | Notes                                      |
| ------------------------------ | ------- | ------------------------------------------ |
| `Handleiding SRU 2.0 v1.2.pdf` | v1.2    | Earliest included version                  |
| `Handleiding SRU 2.0 v1.3.pdf` | v1.3    |                                            |
| `Handleiding SRU 2.0 v1.4.pdf` | v1.4    | Current / most recent                      |
| `example-amsterdam.json`       | —       | Sample raw SRU JSON response for Amsterdam |

### Base endpoint

```
https://repository.overheid.nl/sru
```

### Live query construction (`loadDataForMunicipality` in `map.js`)

```
https://repository.overheid.nl/sru
  ?query=c.product-area==officielepublicaties
         AND dt.available>={startDate}
         AND dt.creator="{gemeentenaam}"
         sortBy dt.available /sort.descending
  &maximumRecords=500
  &startRecord={n}
  &httpAccept=application/json
```

- `dt.creator` is the municipality name as used by the API (see `lookupName` in `locations.json`). It is the same for the municipality and the province of Utrecht or Groningen, so the query also has a clause on `w.organisatietype` that depends on the `type` (`ORGANISATION_CLAUSES`).
- A municipality is requested together with its province and water boards (`getSources`): `AND ((date, creator and organisation type of the municipality) OR (… province) OR (… water board))`, one part per location (`buildSourceClause`).
- The live query has no end-date clause — it always requests everything from `{startDate}` onward. Each location has its own start date (`getLiveStartDate`): the day of its last publication in the history files, or ~6 weeks back without them. A `dt.available<=` clause only appears in a commented example URL, not in the constructed query.
- Pagination: each page returns `nextRecordPosition`; the code follows it (`maximumRecords=500`, so effectively +500 per page) until the field is absent, fetching and merging all pages.
- Retries: up to `MAX_RETRIES` (= 7) attempts with **linear** back-off — `attemptNumber * 5` seconds (5 s, 10 s, 15 s, …), in `loadDataWithRetries`.

### XML detail endpoint (for bezwaartermijn)

Each publication has a `urlApi` field pointing to the full XML record. `getUrlApi` builds it from the licence ID; the first segment is the blad type (`gmb`, `prb`, `wsb`, `stcrt`):

```
https://repository.overheid.nl/frbr/officielepublicaties/{type}/{year}/{licenseId}/1/xml/{licenseId}.xml
e.g. https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-56454/1/xml/gmb-2023-56454.xml
```

This XML is fetched on demand when a user clicks a marker, to extract the bezwaartermijn. When the URL is not a recognised `zoek.officielebekendmakingen.nl` link, `urlApi` is `"UNAVAILABLE"` and no detail is fetched.

### Key SRU response fields (JSON)

The raw JSON record is nested under `recordData.gzd.originalData`:

- `meta.owmskern.type` — generic publication type string (or array; first element is used). Fallback type source.
- `meta.tpmeta.activiteit.$` — specific activity type (`bouwen`, `slopen`, `kappen`, `milieu`, etc.).
- `meta.tpmeta.typeVerkeersbesluit` — when present, classified first (→ `laadpaal` / `tvm` / `verkeersbesluit`).
- `meta.owmsmantel.available` — ISO date string; the primary **publication date** used by `getDate` and for sorting. Falls back to `meta.tpmeta.datumTijdstipWijzigingWork`, then today.
- `meta.owmskern.title` — title (falls back to `meta.owmsmantel.abstract`); `abstract` is the description (falls back to title).
- `recordData.gzd.enrichedData.preferredUrl` — the publication's `urlDoc`; the licence ID (e.g. `gmb-2023-56454`) is derived from it via `getLicenseIdFromUrl`, not from `owmskern.identifier`.
- `meta.tpmeta.datumEindeReactietermijn`: optional, last day to respond (`YYYY-MM-DD`). Becomes `responseDeadline`, see Bezwaartermijn. Searchable as `w.datumEindeReactietermijn`.
- Geographic data: `meta.tpmeta.gebiedsmarkering` (Punt/Adres/Hectometerpaal/Vlak/Perceel/Weg/Lijn/…); RD (Rijksdriehoek) coordinates are converted to WGS84 lat/lng in `map.js`.

---

## `locations.json`

Located at the repository root. Contains **341 municipalities** (matching the CBS count for 1 January 2027), the **12 provinces** and the **21 water boards** (waterschappen). The site (`map.js`), the sitemap, `scripts/fetch_history.py` and the update workflow read this file.

### Structure

```json
{
  "Amsterdam": {
    "type": "gemeente",
    "code": "GM0363",
    "center": { "lat": 52.37208, "lng": 4.89921 },
    "origin": {
      "year": 2022,
      "municipalities": ["Amsterdam", "Weesp"]
    },
    "province": "Provincie Noord-Holland",
    "waterBoards": ["Waterschap Amstel, Gooi en Vecht", "Hoogheemraadschap Hollands Noorderkwartier", "Hoogheemraadschap van Rijnland"]
  },
  "Den Haag": {
    "type": "gemeente",
    "code": "GM0518",
    "center": { "lat": 52.07667, "lng": 4.29861 },
    "lookupName": "'s-Gravenhage"
  },
  "Provincie Utrecht": {
    "type": "provincie",
    "code": "PV26",
    "center": { "lat": 52.08423, "lng": 5.16386 },
    "marker": { "lat": 52.06303, "lng": 5.15778 },
    "creators": ["Utrecht"]
  }
}
```

| Field         | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `center.lat`  | yes      | WGS84 latitude of the centre. Publications without a location are placed here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `center.lng`  | yes      | WGS84 longitude of the centre. Publications without a location are placed here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `type`        | yes      | `gemeente`, `provincie` or `waterschap`. Selects the tier of government in the query (`w.organisatietype`, `ORGANISATION_CLAUSES` in `map.js` and `scripts/fetch_history.py`), because `dt.creator` is "Utrecht" for both the municipality and the province. Also selects the icon of the marker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `marker`      | no       | Position of the marker, for a province or water board whose `center` is too close to another marker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `code`        | yes      | TOOI code in upper case: `GM0893` (the CBS gemeentecode), `PV26` or `WS0665`. Lowercased it is the TOOI id: `https://identifier.overheid.nl/tooi/id/gemeente/gm0893`. Not usable in SRU queries: the API only knows names.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `url`         | no       | Official website (e.g. `"https://www.amsterdam.nl"`). Present on most entries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `origin`      | no       | Present when the municipality was formed by a merger after the baseline year (2017). Contains `year` (year of merger) and `municipalities` (array of predecessor names).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `lookupName`  | no       | If present, this name is sent to the SRU API instead of the key. Used for municipalities whose official API name differs from the display name (e.g. `Den Haag` → `'s-Gravenhage`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `creators`    | no       | Exact `dt.creator` names for this municipality, e.g. `["Bergen (L)", "Bergen (Li)", "Bergen (LI)"]`. Replaces the partial match on `lookupName` or the key by an exact match on every name in the list, joined with OR, in the live query of the site and in the history scripts; it never expires. Use it where a partial match catches an unrelated creator ("Bergen" also matches Bergen (NH), Bergen op Zoom and Berg en Dal), for an old spelling (Dantumadiel, Dantumadeel), or to keep a dissolved municipality's name after a merger (Hilversum: `Wijdemeren`). An `origin` name that also appears here is not queried separately but covered by the exact query (Hilversum: `Loosdrecht`, whose partial match only finds "Plassenschap Loosdrecht e.o."). Exact matching misses unlisted variants, so list every spelling. Provinces and water boards always have this list, with every name used since 2013, including predecessors. File names still come from `lookupName` or the key. |
| `province`    | gemeente | Key of the province the municipality is in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `waterBoards` | gemeente | Keys of the water boards that cover at least 10 hectares of the municipality, largest part first. Smaller overlaps are nearly all differences between the two sources of the boundaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Provinces and water boards have their type in the key (`Provincie Utrecht`, `Waterschap Limburg`), so keys and file names stay unique.

### Notable `lookupName` mappings

| Key (display name)     | lookupName (API / slug) |
| ---------------------- | ----------------------- |
| Den Haag               | 's-Gravenhage           |
| Den Bosch              | 's-Hertogenbosch        |
| Bergen (Limburg)       | Bergen                  |
| Bergen (Noord-Holland) | Bergen NH               |

### Verifying against CBS

The municipality list is validated against the CBS (Centraal Bureau voor de Statistiek) annual classifications:

- **Baseline**: https://www.cbs.nl/nl-nl/onze-diensten/methoden/classificaties/overig/gemeentelijke-indelingen-per-jaar/indeling-per-jaar/gemeentelijke-indeling-op-1-januari-2017
- **Current (2027)**: https://www.cbs.nl/nl-nl/onze-diensten/methoden/classificaties/overig/gemeentelijke-indelingen-per-jaar/indeling-per-jaar/gemeentelijke-indeling-op-1-januari-2027 — 341 municipalities: Wijdemeren merged into Hilversum (2026 and 2025: 342).
- Excel download: `Gemeenten alfabetisch {year}.xlsx` linked on each CBS page.
- URL pattern: `.../gemeentelijke-indeling-op-1-januari-{year}` — replace `{year}` for other years.

**When a municipality reorganisation occurs**: add the new municipality with an `origin` field listing predecessor names and the year of merger. Pre-2017 mergers are included if the municipality still exists today.

The history of the predecessors lives in the files of the new municipality: there are no separate files for a dissolved municipality (no `weesp-*`, no `wijdemeren-*`). So after a merger, delete the predecessor's history files (also in the repositories of earlier years) and refetch the new municipality with `--full` for every year before the merger. Without `--full` the resume logic (`find_resume`) starts at the last publication already on disk for the new municipality, and the predecessors miss everything before that date. When a predecessor was itself formed by an earlier merger, keep that merger's names in the new `origin` list as well, so they remain searchable in the municipality combobox. Around the merger year every `origin` name is also queried at the SRU API, with a partial match, and an old name can catch an unrelated creator: "Loosdrecht" (merged into Wijdemeren in 2002) only matches "Plassenschap Loosdrecht e.o.". Add such a name to the `creators` list of the new municipality: an `origin` name that appears in `creators` is queried exactly, together with the rest of that list (`build_sources` in `scripts/fetch_history.py`). Hilversum does this for Loosdrecht.

---

## `boundaries/` — boundary per municipality

`boundaries/<gemeente-slug>.json`, with the same slug as in `history/`: a GeoJSON MultiPolygon in WGS84 (`[lng, lat]`), possibly with holes. The map uses it to select the publications of the province and the water boards that concern a municipality, because those have no municipality in their metadata.

- Source: PDOK Bestuurlijke gebieden (municipalities, provinces) and Waterschapsgrenzen IMSO (water boards).
- Simplified to 20 meters and widened by 20 meters, so nothing inside the municipality falls outside. Just across the boundary can count as inside.
- Must be renewed together with `province` and `waterBoards` after a merger and every January, because boundaries are also corrected without a merger. A dissolved municipality has no file.
- Checked by `test/locaties.test.mjs`.

---

## Province and water boards inside a municipality (`map.js`)

Opening a municipality also shows the publications of its `province` and `waterBoards` that concern it, both in the recent view and for a past month. Opening a province or water board shows all of its own publications and nothing else.

`limitToMunicipality` decides, for every publication of a province or water board:

- One or more points of its location are inside the boundary: shown, with only those points.
- No point inside, but the area formed by its points encloses the `center` of the municipality (e.g. the entire province): shown at the `center`.
- Otherwise, or without location: not shown.

Other bodies, such as joint bodies of governments (`regionaal samenwerkingsorgaan`, Vervoerregio Amsterdam), Rijkswaterstaat and the ministries, are not in `locations.json`. Their publications belong to the province in which they are located, with the same rules: without a location they are not shown. They publish in the Staatscourant, mostly with a location since the Omgevingswet of 2024; publications that are only at sea are ignored.

- **Import** (`scripts/fetch_history.py`): all of them, about 2,000 publications per month, of which a third has a location. `OTHER_BODIES_CLAUSE` selects them by what they are not, so a new or renamed body is included by itself. Only parliament, courts and professional organisations such as bailiffs are left out: none of their publications in November 2026 had an area.
- **Live request** (`buildJointBodyClauses` in `map.js`): only the joint bodies and the national bodies in `NATIONAL_BODIES`, for the entire country, about 30 per day, because the API cannot select them by municipality. The others hardly ever have a location, and come from the history files a few days later. For a province that is opened itself all of them only come from the history files, as there is no boundary of a province.

When the only area is a town (`Woonplaats`), the location becomes the `center` of its municipality, where publications of the municipality itself without a location are as well. The municipality follows from a point inside the outline of the town (`get_town_point` in the import, `getTownPoint` in `map.js`), not from its name. For municipalities, provinces and water boards themselves a town is ignored.

`createPublication` adds the name on a line of its own below the description: „Dit is een publicatie van Vervoerregio Amsterdam.” The first line of the popup then has no issuer (`getPublishedText`).

`scripts/fetch_history.py` requests the other bodies once per run, for all provinces together (`fetch_other_bodies`). `find_province` uses the boundaries of the municipalities: a publication goes to the province with most of its points, so it is never in two files. The update workflow therefore also checks out `boundaries/`. When that request fails, or a boundary is missing, all provinces fail and keep their files, otherwise their next run would skip the other bodies.

There is deliberately no exception for publications about an entire province or water board. The points of separate areas are stored as one list, so for a publication with many separate areas the second rule is an approximation.

Publications of the municipality itself are always shown, but `removeDistantLocations` drops their points more than 10 km outside the boundary (`MAX_METERS_OUTSIDE_MUNICIPALITY`), also in search results. Those are mistakes in the source: a tree of Weert at 73 km. Without a point left the marker goes to the `center`. Points closer by stay, because they can be right: Rotterdam also publishes about roadworks in Rijswijk. A point inside the box around the boundary (`setBoundary`) is accepted without comparing it to the boundary, which keeps this fast. The history files keep every point, and a province or water board has no boundary, so nothing is dropped there.

Without the boundary file only the publications of the municipality itself are shown. A missing history file of a province or water board is ignored; a missing one of the municipality is an error for a past month.

---

## `history/` — cached publication data

Pre-fetched and cached SRU data for the period **2013–2026**, served as static JSON from GitHub Pages for historical period queries (avoiding live API calls for past months).

The years 2013 up to and including 2025 each have their own repository, `basgroot/bekendmakingen.<year>`, with the files in the root: `https://basgroot.github.io/bekendmakingen.2025/amsterdam-2025-07.json`. From 2026 on they are in `history/<year>/` of this repository, where the update workflow writes them. `getHistoryPath` in `map.js` chooses with `FIRST_YEAR_IN_THIS_REPOSITORY`; `scripts/cijfers.mjs` and `archief.mjs` in the bouwmelding.nl repository have the same rule. To move another year: fill its repository, wait until GitHub Pages serves it, change that constant and those two scripts, and only then delete the year here. The update workflow looks back two months (`LOOKBACK_MONTHS`), so a year has to stay here until March of the next one.

The files of a year come from `export_history.py` in the bekendmakingen-downloader repository. The year repositories use the SHA-256 object format: create a local one with `git init --object-format=sha256`.

`periods.json` and the history must stay in step: every month offered in the period filter needs a file, and only **completed** months are offered. The running month always has data on disk (the update workflow writes it every three days) but is deliberately absent from `periods.json`, because the recent view already covers it through the live API. `scripts/fetch_history.py` adds a month to `periods.json` automatically once the month is over.

### Directory layout

```
history/
  2026/
    amsterdam-2026-01.json
    amsterdam-2026-02.json
    ...
    rotterdam-2026-01.json
```

### File naming

`<slug>-<YYYY>-<MM>.json`

**Slug derivation** (`get_storage_name` in `scripts/fetch_history.py`): lowercase the name and replace spaces with hyphens. That is all — nothing else is stripped or normalised, so diacritics survive into the file name:

```python
return get_lookup_name(key, data).lower().replace(" ", "-")
```

- `Amsterdam` → `amsterdam`
- `'s-Gravenhage` → `'s-gravenhage`
- `IJsselstein` → `ijsselstein` (plain lowercasing, not normalisation)
- `Noardeast-Fryslân` → `noardeast-fryslân`
- `Súdwest-Fryslân` → `súdwest-fryslân`
- `Provincie Utrecht` → `provincie-utrecht`
- `Waterschap Amstel, Gooi en Vecht` → `waterschap-amstel,-gooi-en-vecht`

Building a file name by stripping the diacritics yields a 404. The non-ASCII names also do not match ASCII-only sparse-checkout patterns, which is why those files stay in the working tree of an otherwise sparse checkout.

If a `lookupName` is present in `locations.json`, the slug is derived from `lookupName` instead of the key.

### File format

```json
{
  "publications": [
    {
      "date": "2017-01-02T00:00:00.000Z",
      "urlDoc": "https://zoek.officielebekendmakingen.nl/gmb-2017-1152.html",
      "urlApi": "https://repository.overheid.nl/frbr/officielepublicaties/gmb/2017/gmb-2017-1152/1/xml/gmb-2017-1152.xml",
      "type": "Overige besluiten van algemene strekking",
      "title": "Verleende omgevingsvergunning ...",
      "description": "Verleende omgevingsvergunning ...",
      "location": ["52.379 4.799"]
    }
  ]
}
```

| Field         | Type                        | Description                                                                                                                 |
| ------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `date`        | string (ISO 8601)           | Publication date                                                                                                            |
| `urlDoc`      | string                      | Human-readable page on officielebekendmakingen.nl                                                                           |
| `urlApi`      | string (or `"UNAVAILABLE"`) | XML endpoint on repository.overheid.nl; `"UNAVAILABLE"` when no XML exists (e.g. PDF-only publications)                     |
| `type`        | string                      | Publication category, e.g. `Vergunningen`, `Verkeersbesluiten`, `Verordeningen`, `Overige besluiten van algemene strekking` |
| `title`       | string                      | Title of the publication                                                                                                    |
| `description` | string                      | Description (often identical to `title`)                                                                                    |
| `location`    | array of strings            | Zero or more `"lat lng"` strings in WGS84; empty array when no location available                                           |

A publication can also have `responseDeadline` (`YYYY-MM-DD`), the last field, only when the SRU record has it (`datumEindeReactietermijn`). `scripts/fetch_history.py` takes it from the response it already receives, without extra requests. Older files do not have it and are deliberately not backfilled.

---

## Icon / type classification (`map.js`)

### Step 1 — `getType()`

Extracts a canonical type string from the raw SRU record, in this order:

1. If `meta.tpmeta.typeVerkeersbesluit` is present, map it to:
   - `laadpaal` — "aanwijzen parkeerplaats voor het opladen van elektrische voertuigen"
   - `tvm` — the three "tijdelijke verkeersmaatregel" / "regelmatig terugkerende" variants
   - `verkeersbesluit` — plaatsing/verwijdering verkeerstekens, fysieke maatregelen, wijziging inrichting weg
2. Else checks `meta.tpmeta.activiteit.$` for a specific activity:
   - `bouwen`, `slopen`, `uitweg en inrit`, `kappen`, `milieu`, `natuur`, `reclame`, `brandveilig gebruik`, `ruimtelijke ordening`
3. Falls back to `meta.owmskern.type` (free-text string from the API, lower-cased).
4. Falls back to `"onbekend"`.

### Step 2 — `getIconName(title, type)`

Maps type + title keywords to an icon name. The order of the checks matters: the first match wins. First the specific checks:

| Icon            | Condition                                                                                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aanvraag`      | Title contains `aanvraag` (not `besluit op aanvraag` / `intrekking aanvraag`), `verlenging` or `opschorten beslistermijn`                                                                                  |
| `ingetrokken`   | Title contains `intrekken`, `intrekking` or `buiten behandeling`                                                                                                                                           |
| `bar`           | Type `brandveilig gebruik`, or title contains `exploitatievergunning` / `alcoholwetvergunning`                                                                                                             |
| `evenement`     | Title contains `evenement` or `loterij`                                                                                                                                                                    |
| `hotel`         | Title contains `bed & breakfast` or `vakantieverhuur`                                                                                                                                                      |
| `boomkap`       | Type `kappen`, or title contains `houtopstand` / `(kap)`                                                                                                                                                   |
| `laadpaal`      | Type `laadpaal`, or title contains `oplaadplaats` / `opladen` / `laadpaal`                                                                                                                                 |
| `tvm`           | Type `tvm`, or title contains `apv vergunning` / `parkeervakken` / `tvm`                                                                                                                                   |
| `gehandicapten` | Title contains `gehandicaptenparkeerplaats` or a spelling of it (not for regulation or policy)                                                                                                             |
| `verkeer`       | Type `verkeersbesluit` or `uitweg en inrit`                                                                                                                                                                |
| `omgevingsplan` | Type `ruimtelijk plan of omgevingsdocument`                                                                                                                                                                |
| `uitschrijving` | Type `uitschrijving basisregistratie personen`                                                                                                                                                             |
| `kamerverhuur`  | Title contains `onttrekkingsvergunning` / `omzettingsvergunning`                                                                                                                                           |
| `boot`          | Type for activities in `oppervlaktewater`, or title is about a mooring, ship, bank protection or the separate word `water`. Not just `water`: that also matches Oudewater, Wateringen and waterzorgheffing |
| `reclame`       | Type `reclame`                                                                                                                                                                                             |
| `milieu`        | Type `milieu` or `natuur`                                                                                                                                                                                  |
| `constructie`   | Type `bouwen` or `slopen`                                                                                                                                                                                  |

Many publications only have a generic type (`andere vergunning`, `ruimtelijke ordening`). For those a second round follows:

| Icon            | Condition                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `omgevingsplan` | Title contains `bestemmingsplan`, `omgevingsvisie`, `voorbereidingsbesluit`, a change of the `omgevingsplan`, … (not for a permit or notification that deviates from the plan) |
| `wetboek`       | Type is regulation or policy (`regelgeving` list), or title contains `subsidie` / `belasting`                                                                                  |
| `uitschrijving` | Title contains `vertrokken … onbekend`, `basisregistratie personen` or `adresgegevens`                                                                                         |
| `camera`        | Title contains `cameratoezicht`, `cameragebied`, …                                                                                                                             |
| `kansspel`      | Title contains `kansspel`, `speelautomaat` or `aanwezigheidsvergunning` (before `bar`)                                                                                         |
| `voertuigwrak`  | Title contains `voertuigwrak`, `autowrak`, …, or a vehicle combined with `bestuursdwang`, `verwijderen`, `wegslepen`, …                                                        |
| `hotel`         | Title contains `toeristische verhuur`, `bed and breakfast` or `b&b`                                                                                                            |
| `standplaats`   | Title contains `standplaats`, `venten` or `ventvergunning`                                                                                                                     |
| `evenement`     | Type starts with `evenement`, or title contains `festiviteit` / `carbid`                                                                                                       |
| `bar`           | Type starts with `exploitatie`, or title contains `alcohol…`, `horeca…`, `terrasvergunning`                                                                                    |
| `boomkap`       | Title contains the word `kappen`, `vellen`, `kapvergunning`, …                                                                                                                 |
| `kamerverhuur`  | Title contains `kamerverhuur`, `kamerbewoning`, `woningomzetting`, `splitsingsvergunning`, `opkoopbescherming`, `leegstandwet`, …                                              |
| `tvm`           | Title contains `tijdelijke verkeersmaatregel`                                                                                                                                  |
| `verkeer`       | Type `verkeersbesluit of -mededeling`, or title contains `inrit`, `uitrit`, `uitweg`, `verkeersbesluit`                                                                        |
| `reclame`       | Title contains `reclame`, `spandoek`, `driehoeksbord`                                                                                                                          |
| `container`     | Title contains `container`, `steiger`, `kraan`, `hoogwerker`, `bouwkeet`, `bouwdepot`, … (an object on the road)                                                               |
| `grond`         | Title contains `gemeentegrond`, `snippergroen`, …, or a sale, lease or rent combined with `grond`, `perceel`, `kavel`, …                                                       |
| `milieu`        | Title is about soil, groundwater, sludge, burning, discharge or mobile crushing, or contains `activiteiten leefomgeving`                                                       |
| `kabels`        | Title contains `kabel`, `leiding` (not `opleiding`), `glasvezel`, `instemmingsbesluit`, …                                                                                      |
| `constructie`   | Title is about asbestos or demolition, or type `ruimtelijke ordening` with a building term in the title                                                                        |
| `wetboek`       | Fallback                                                                                                                                                                       |

Every icon has four files: `img/<name>.svg` (350×450, popup), `img/<name>.png` and `img/<name>-highlight.png` (70×90, shown at 35×45 on the map, so they are sharp on phones) and `img/src/<name>.png` (700×900). The map and the popup load these files from GitHub Pages (`cdnHost`), not from the web server of the site, so a new icon is missing everywhere, also on a local map, until it is on `main`. The choice is tested with real titles in `test/iconen.test.mjs`.

---

## Marker placement (`map.js`)

A publication carries **every vertex** of its area in `location`, so one publication can become thousands of markers: a single Amsterdam polygon has 3842. Left unchecked that is both slow and unreadable — the icons stack on top of each other. Four constants govern this:

| Constant                      | Value | Meaning                                                               |
| ----------------------------- | ----- | --------------------------------------------------------------------- |
| `MARKER_CHUNK_SIZE`           | 200   | Publications rendered per task before yielding to the browser         |
| `MARKER_SPACING_METERS`       | 25    | One marker per this many metres of outline                            |
| `MAX_MARKERS_PER_PUBLICATION` | 100   | Hard cap on top of the spacing, for a trench of several kilometres    |
| `MARKER_MERGE_SIZE_METERS`    | 50    | An area with a shorter diagonal collapses to one marker in its middle |

### How many markers, and which — `limitLocations()`

1. Parse every `location` string through `createCoordinate`, dropping unparseable ones.
2. If the bounding box diagonal is below `MARKER_MERGE_SIZE_METERS`, return **one** coordinate at the centre of that box (`getCoveredArea`). 50 m is the width of a 35 pixel marker icon at the default zoom level 16, so anything smaller would only stack identical icons.
3. Otherwise take the outline length (sum of `computeDistanceBetween` over consecutive points) and derive `markerCount = clamp(round(length / 25), 1, min(100, number of points))`.
4. Pick those coordinates with `selectSpreadCoordinates()`.

The merge test is on the **spread**, not on the marker count. A publication with two points kilometres apart also yields a low count, and must keep both markers.

### `selectSpreadCoordinates()`

Always keeps the four outermost points (north, south, east, west) and fills the rest at an even stride. Sampling by index alone moves nearly every marker to the densest part of the list when a publication covers several separate areas: measured over the publications with more than a hundred coordinates, that lost up to **89%** of the extent. Holding on to the extremes caps the loss at 37 m across all publications.

The extremes are inserted first, so the final `slice(0, markerCount)` cannot drop them when the count is below four.

### Chunked rendering — `addMarkers()` / `addMarkerChunk()`

Placing every marker in one synchronous loop blocked the main thread for seconds. Google Maps requests and paints its tiles from that same thread, so until the loop finished the map could not draw anything and the container kept showing its blue background (`#9CC0F9`, set both in `map.css` and in the Map options). `addMarkerChunk` therefore renders `MARKER_CHUNK_SIZE` publications and hands the thread back with `setTimeout(…, 0)`.

Two invariants make that safe:

- **`endRecord` is fixed when a run starts.** The live API response is appended to `publicationsArray` while the chunks of the history files are still running; without a fixed end the history run would render those too, alongside the `addMarkers` call that was made for them.
- **The publications array is passed along**, not read from `appState`. A chunk that is still scheduled when the user picks another municipality or period sees that `setPublications` replaced the array and stops.

`appState.activeMarkerRuns` counts the runs in flight and `appState.isMoreDataExpected` holds the last caller's `isMoreDataAvailable`. Only the last run to finish hides the loading indicator, sets `isFullyLoaded` and calls `tryOpenPublicationFromUrl` (`finishMarkerRun`). Without that counter the live response — which typically finishes in milliseconds — cleared the loading indicator while the history chunks were still placing markers. A stale run only decrements the counter; it must not clear the indicator of the view that replaced it.

`map.getBounds()` is `undefined` until the first `idle` of the map. Publications can arrive before that: in a background tab, a hidden browser pane, from `file://` or from the browser cache. `prepareToAddMarker` treats missing bounds as "not in view" and moves them to `delayedMarkersArray`; the `idle` handler adds them once the map is drawn. Calling `bounds.contains()` without that check threw once per publication and dropped it.

### Effect

Measured over `history/2026-07` + `2026-08`, 76.430 publications in all 342 municipalities: **699.351 → 294.302 markers (42%)**. Amsterdam over a six week window: 40.843 → 15.206. The worst extent loss of any single publication is 37 m. Computing the reduction costs about 24 ms for Amsterdam, spread over the chunks.

Note that `findUniquePosition` still shifts markers that land on exactly the same coordinate, and that publications without any location are all placed on the `center` of the location.

---

## Bezwaartermijn (objection period)

When a user clicks a marker, `collectBezwaartermijn()` determines whether and how long a formal objection (_bezwaar_) is still possible, from two sources:

1. **Metadata** (`getObjectionDeadline`): `meta.tpmeta.datumEindeReactietermijn` of the SRU record, `responseDeadline` in `map.js`. It takes precedence, is shown as is, and the XML is not requested. About 10% of the omgevingsvergunningen has it (December 2026). It is only in the SRU response, not in the XML.
2. **Text**: otherwise the full XML of the publication is fetched and passed to `parseBekendmaking()`, described below. Not for a publication older than 92 days: the period has passed, so `showExpiredBezwaartermijn` shows the publication date without a request, with "Geen bezwaar meer mogelijk." only when the title is clearly about a decision or permit.

The government also fills the field for applications, extensions, draft decisions and participation, where no objection is possible. `isObjectionProcedure` recognises those by title and type; `getObjectionDeadline` then returns `null`, so they use the text. The same goes for an invalid date, and for one less than 7 or more than 92 days after the publication date: some governments enter the publication date itself or a wrong year (14 of 5774 in November and December 2026).

### Legal basis

Dutch law grants **6 weeks** from the date the decision was sent (_verzenddatum_ / _bekendgemaakt aan belanghebbende_) to file an objection. `maxLooptijd = 6 * 7 + 1` days.

### Date extraction from XML (`getDateFromText()`)

The free-text body of the XML publication is parsed with string matching to find the relevant date. Three patterns are recognised:

> **These matcher strings are load-bearing and some contain non-ASCII characters**, such as `"uw bezwaarschrift moet vóór "` (Alkmaar). If the encoding of `map.js` is corrupted — for example by round-tripping the file through a tool that assumes Windows-1252, turning `vóór` into `vÃ³Ã³r` — the string silently stops matching. No error, no crash: the objection deadline just disappears from the info window for the affected municipalities. Verify non-ASCII characters after any bulk edit of `map.js`.

#### 1. Standard: date of dispatch (`verzenddatum`)

Text in the publication starts with a known prefix such as `"verzonden op"`, `"verzonden:"`, etc.

The extracted date is used directly; days elapsed since that date are subtracted from `maxLooptijd`.

#### 2. Objection start date (`identifiersStartWithObjectionStart`)

Gouda states the date the objection period _starts_ rather than the dispatch date:

- `"de termijn voor het indienen van een bezwaar start op "`

The extracted date is the start of the objection period; one day is subtracted to derive the dispatch date (`result.date.setDate(...- 1)`).

> Note: the similar Aalsmeer phrasing `"de termijn voor het indienen van een bezwaarschrift start op "` is instead matched as a mid-text marker in `identifiersMiddle`, and its date is used directly **without** the −1 day adjustment.

#### 3. Deadline date (`identifiersWithDeadline`)

Some municipalities (e.g. Alkmaar, Heemstede, Dijk en Waard) state the _last_ date to object:

- `"uw bezwaarschrift moet vóór "`
- `"u kunt het college van de gemeente heemstede tot en met "`
- `"u kunt de gemeente tot "`

The extracted date is the deadline; 6 weeks (42 days) are subtracted to derive the dispatch date (`result.date.setDate(...- 7 * 6)`).

### Output displayed in the info window

The first line has the publication date and the government that published: „Gepubliceerd: maandag 21 december 2026 (provincie Noord-Holland).” (`getPublishedText`). That is the location of which the publication was loaded (`publication.source`, `getIssuer`). Before the year of a merger it gets „nu”, as the publication can be from a predecessor.

- If a bezwaartermijn is found:
  - Publication date (from SRU)
  - Bekendgemaakt date (from XML body; not when the deadline comes from the metadata)
  - **"Resterend aantal dagen voor bezwaar: N."** (if N > 0) or **"Geen bezwaar meer mogelijk."**
- If no bezwaartermijn can be determined: only the publication date is shown.
- If the XML cannot be retrieved (error, or no response within 10 seconds): the publication date and a message that the bezwaartermijn could not be retrieved (`showBezwaartermijnUnavailable`). A response that arrives later replaces the message.

---

## Search field (`map.js`)

The field in the bar below the map (`#search` in `index.html`) searches the publications of the active location only, not those of its province or water boards. Switching location empties it (`resetSearch`). The × only hides the text of the bar, the field stays.

From 3 characters (`SEARCH_MIN_LENGTH`):

1. The loaded publications with the words in the title or description are listed at once (`findLoadedPublications`), without a request. This also finds parts of words, and ignores accents.
2. The SRU API searches the full text of the whole archive (`buildSearchUrl`): `cql.textAndIndexes all "…"`, the same as the site of the government and `zoek.js` of bouwmelding.nl. Its matches replace the list, newest first, unless there are none.

The list shows 10 publications (`SEARCH_PAGE_SIZE`). "Toon meer" adds the next 10 (`loadMoreSearchResults`).

The API ignores case but only finds **whole words**: `prinsengr` and `prinsengr*` find nothing. So `completeSearchWords` completes a word with the most used word in the loaded titles, and the text as typed is searched as well. `getSearchCompletions` adds terms from `SEARCH_TERMS` as alternatives in the same request: the permit, decision, exemption or notification about a subject (`woonvorming` → `woonvormingsvergunning`), an unfinished kind at the end (`stookvergunn` → `stookvergunning`), and for the last word any term that starts with it. Postcodes are searched with and without a space. `getSearchWords` drops everything that has a meaning in CQL.

`requestSearchResults` starts at most one request per 800 ms (`SEARCH_INTERVAL`), also for "Toon meer", and while typing only with the last input. An older request is aborted, the same words are not requested twice, and there is no retry after an error.

Selecting a result opens its popup (`selectSearchResult`). A publication outside the selected period gets a temporary marker (`getSearchMarker`), without location in the center; the period stays as it is. "Kopieer link" then contains the month of the publication (`getUrlToShare`), because otherwise the link opens a map without it.

---

## Location of the visitor

Without `?in=` the map opens at the visitor (`getLocationAndLoadData`), and never asks for permission:

1. The device position, only when the visitor allowed it before (`isDevicePositionAllowed`).
2. Otherwise an estimate by IP address: `https://bouwmelding.nl/proxy-server/location.php` (`getLocationByIp`), in the bouwmelding.nl repository. It answers `{}` outside the Netherlands.
3. Otherwise the default municipality, Hoorn.

Only the button "Mijn locatie" (`showDeviceLocation`) makes the browser ask for permission. A device position is looked up in the files of `boundaries/` (`getMunicipalityAtPosition`), because the closest center belongs to another municipality for a quarter of the country.

---

## URL parameters (permalinks)

| Parameter  | Values                              | Effect                                              |
| ---------- | ----------------------------------- | --------------------------------------------------- |
| `?in=`     | name in `locations.json`            | Pre-selects a location (see below)                  |
| `?period=` | `3d`, `7d`, `14d`, `all`, `YYYY-MM` | Pre-selects a time period                           |
| `?zoom=`   | number                              | Sets map zoom level                                 |
| `?center=` | `lat,lng`                           | Sets map centre                                     |
| `?pub=`    | licence ID (e.g. `gmb-2023-56454`)  | Opens the info window for that publication directly |

`?in=` is matched case insensitive (`getMunicipalityFromUrl`). A former municipality from an `origin` list resolves to the municipality it merged into, and the URL is rewritten to the current name: `?in=Weesp` → `?in=Amsterdam`. So does a name from a `creators` list: `?in='s-Gravenhage` → `?in=Den Haag`. Without its province, `?in=Bergen` opens Bergen (Noord-Holland). The combobox uses the same lookup (`getOriginToMunicipality`). A former municipality that was split over several successors (Boarnsterhim) resolves to the last one in `locations.json`.

Provinces and water boards use their full key: `?in=Provincie Utrecht`, `?in=Waterschap Limburg`. A municipality goes before a province of the same name, so `?in=Utrecht` stays the municipality, while `?in=Limburg` opens the province.

---

## Provinces and water boards on the map (`map.js`)

- Every location has a marker with the icon of its type: `img/gemeente.png`, `img/provincie.png` or `img/waterschap.png` (100×122, shown at 50×61). From zoom level 10 (`COAT_OF_ARMS_MIN_ZOOM`) its coat of arms replaces that icon. `getMarkerLabel` puts "Provincie" on a line above the name of a province, and leaves out the type of a water board ("Waterschap Limburg" → "Limburg"). They are visible at every zoom level, like the municipalities.
- There are hundreds, and creating them all at once kept a phone busy for a second while none was in view. `addMunicipalityMarkersInView` therefore runs on every `idle` and only creates those in or near the view (`MUNICIPALITY_MARKER_VIEW_MARGIN`), in chunks of `MUNICIPALITY_MARKER_CHUNK_SIZE`. `appState.municipalityMarkers` only has the created ones; the names of the others are in `municipalitiesWithoutMarker`. `hiddenMunicipality` keeps the marker of the active location hidden when it is created later.
- From zoom level 11 they overlap no other marker; further out there is no room, and municipalities overlap each other as well. Where the `center` is too close to one, the location has a `marker` position beside it. `test/locaties.test.mjs` checks this, including the width of the labels.
- The coats of arms are in `img/wapens/<code>.webp`: the `code` in lower case (`gm0361.webp`), at most 80×80 pixels (shown at 38, so sharp on a phone) and about 3 KB each. `updateCoatsOfArms` runs on every `idle` and only loads the ones in or just outside the view, each one once, so opening a municipality at level 16 loads next to nothing. Until an image is there, or when it is missing, the icon of the type stays (`setMunicipalityMarkerImage`). The border has the colour of the type: blue, brown or teal (`.coatOfArms` in `map.css`).
- The coat of arms of the active location is also the favicon (`updateFavicon`), drawn on a square canvas as PNG. `favicon.ico` stays until it is loaded, and returns when it is missing.
- Source of the coats of arms: Wikimedia Commons, public domain. Drents Overijsselse Delta, Rijn en IJssel, Scheldestromen and Zuiderzeeland have none; those show the symbol from the logo on their website. After a merger, add the file of the new municipality and delete those of the old ones: `test/locaties.test.mjs` checks that every location has exactly one.
- They open at zoom level 11 (`initialZoomLevelRegion`) instead of 16. `getMapScale` spreads and thins out the publication markers accordingly, and the limits of `getPeriodForZoom` shift along.
- The location of the visitor only selects a municipality (`activateClosestMunicipality`).

---

## Dark theme (`map.css`, `map.js`)

The page follows the browser (`prefers-color-scheme`), without a setting of its own. It is only on for a page with `<meta name="color-scheme" content="light dark" />`, like `index.html`. bouwmelding.nl loads `map.min.css` and `map.min.js` from GitHub Pages too, for its home page and for the statistics pages with their own light map. Those stay light until they get this tag as well, which needs dark colors in their `site.css` first.

- `map.css`: the colors that differ are variables at the top of the file. Use those for new elements.
- `map.js`: `isDarkTheme()` has the same condition and sets `colorScheme` and `backgroundColor` of the map. Google Maps only accepts `colorScheme` when the map is created, so after switching the theme of the browser the page changes at once, and the map when reloading.
- Google Maps keeps its info window white on a dark map, so `map.css` colors it.
- `#adOverlay` stays `color-scheme: light`. Otherwise the browser puts a white box behind the frame of an ad.
- `404.html` and `fout.html` have their own dark colors, because everything is in those files.

---

## Coordinate systems

Raw location data from the SRU API sometimes uses **RD New** (Rijksdriehoekstelsel, EPSG:28992). `map.js` contains a conversion function to transform RD coordinates to WGS84 (lat/lng) for Google Maps.

History files always store coordinates in WGS84 (`"lat lng"` string format). Rounded to 5 decimals (`COORDINATE_DECIMALS`, `round_locations`), which is at most 65 centimeters.

In RD x is always smaller than y. Some publications of 2014 have them swapped in the source, which puts them around Germany. `correct_swapped_coordinate` in `scripts/fetch_history.py` (and in `retrieve_history.py` of the bekendmakingen-downloader repository) swaps them back during the import. `map.js` does not: it only reads recent publications from the API, and those had no swapped coordinates (checked in December 2026).

---

## Local testing

The Google Maps API key in `index.html` is restricted by referrer. Besides the production sites (`bouwmelding.nl`, `basgroot.github.io`, `web.archive.org`) it allows exactly these local addresses:

- `http://127.0.0.1:8765/*`: the static server from `.claude/launch.json` (`python -m http.server 8765 --bind 127.0.0.1`). Start it with `preview_start` and the name `bekendmakingen`.
- `index.html` opened as a file from `C:/repos/bekendmakingen/`.

Any other address fails with `RefererNotAllowedMapError` and the map stays blank: `http://localhost:8765` is a different referrer, so is another port, and so is a checkout in another folder. The data still loads, because `getData` reads `periods.json`, `locations.json` and the history from GitHub Pages (`cdnHost`, the `main` branch, and the repositories per year), not from the local files. Only `map.min.js` and `map.min.css` come from the working tree, so run `npm run build` before testing a change to `map.js` (the pre-commit hook does it as well).

Useful checks in the browser console:

- `document.querySelectorAll("gmp-advanced-marker").length` counts the markers on the map.
- `Remaining items to add to the map: N` (logged by the `idle` handler) is the number of delayed markers outside the view; it drops while panning.
- To reproduce a race with the first `idle`, load the page while the browser pane or tab is hidden, then show it. Markers must appear and `Remaining items` must be above zero.

---

## Key files reference

| File                            | Purpose                                                  |
| ------------------------------- | -------------------------------------------------------- |
| `map.js`                        | All application logic (single large monolithic file)     |
| `map.min.js`                    | Minified build output (do not edit)                      |
| `map.css`                       | Styles                                                   |
| `map.min.css`                   | Minified build output (do not edit)                      |
| `index.html`                    | Entry point, Google Maps API key, PWA meta               |
| `.htaccess`                     | Server settings of the Apache test site (caching)        |
| `404.html`, `fout.html`         | Error pages. GitHub Pages only uses `404.html`           |
| `locations.json`                | Municipalities, provinces and water boards               |
| `periods.json`                  | Time period filter options (rolling + monthly 2013–2026) |
| `boundaries/*.json`             | Boundary per municipality                                |
| `history/<year>/*.json`         | Cached monthly publication data per location, from 2026  |
| `manual/*.pdf`                  | SRU 2.0 API documentation (v1.2, v1.3, v1.4)             |
| `manual/example-amsterdam.json` | Sample raw SRU API JSON response                         |
| `.githooks/pre-commit.cjs`      | Pre-commit: prettier → eslint → rebuild min.js/min.css   |
