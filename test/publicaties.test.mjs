// Tests how the live response of the SRU API becomes publications on the map (addPublications).
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs). fixtures/sru-schiermonnikoog-2026-12.json
// is a complete, real response, fetched on 2026-12-19. The expected values come from its
// records, not from the output of map.js.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, mock, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const FUNCTION_NAMES = [
    "addLeadingZero",
    "addPublications",
    "appendPublication",
    "createCoordinate",
    "createPublication",
    "formatDate",
    "getDistanceToOutline",
    "getLicenseIdFromUrl",
    "getLocationType",
    "getPublicationKey",
    "getUrlApi",
    "isInsideArea",
    "limitToMunicipality",
    "removeDistantLocations",
    "setBoundary"
];
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const allLocations = JSON.parse(readFileSync(new URL("../locations.json", import.meta.url), "utf8"));
const response = JSON.parse(readFileSync(new URL("fixtures/sru-schiermonnikoog-2026-12.json", import.meta.url), "utf8"));

/**
 * Collect the source of the functions under test from map.js.
 * @returns {string} Source code of all functions in FUNCTION_NAMES.
 */
function extractFunctions() {
    const found = new Map();
    const queue = [parse(source, { "ecmaVersion": "latest", "range": true })];
    while (queue.length > 0) {
        const node = queue.pop();
        if (node.type === "FunctionDeclaration" && FUNCTION_NAMES.includes(node.id.name)) {
            assert.ok(!found.has(node.id.name), `map.js declares ${node.id.name} more than once`);
            found.set(node.id.name, source.slice(...node.range));
        }
        queue.push(
            ...Object.values(node)
                .flat()
                .filter((child) => typeof child?.type === "string")
        );
    }
    for (const name of FUNCTION_NAMES) {
        assert.ok(found.has(name), `map.js has no function ${name}; update FUNCTION_NAMES in this test`);
    }
    return [...found.values()].join("\n");
}

// map.js logs every unusual record; that noise is kept out of the test report.
const silentConsole = { "debug": () => {}, "error": () => {}, "log": () => {}, "warn": () => {} };
const appState = {};
// The distance, the type of a joint body and the names of the national bodies are constants in map.js.
const [maxDistance] = source.match(/const MAX_METERS_OUTSIDE_MUNICIPALITY = \d+;/);
const [jointBodyType] = source.match(/const JOINT_BODY_TYPE = "[^"]+";/);
const [nationalBodies] = source.match(/const NATIONAL_BODIES = \{[^}]+\};/);
const { addPublications, setBoundary } = runInThisContext(
    `(function (appState, console) {\n${maxDistance}\n${jointBodyType}\n${nationalBodies}\n${extractFunctions()}\nreturn { addPublications, setBoundary };\n})`
)(appState, silentConsole);

beforeEach(() => {
    appState.activeMunicipality = "Schiermonnikoog";
    appState.boundary = null;
    appState.boundaryBox = null;
    appState.loadedUrlDocs = new Set();
    appState.municipalities = allLocations;
    appState.publicationsArray = [];
    appState.sources = ["Schiermonnikoog"];
});

/**
 * Build a record with the fields that matter for one test.
 * @param {!object} meta Fields to replace per section: owmskern, owmsmantel and tpmeta.
 * @param {string} url Link to the publication.
 * @returns {!object} Raw SRU record.
 */
function createRecord(meta = {}, url = "https://zoek.officielebekendmakingen.nl/gmb-2026-1.html") {
    return {
        "recordData": {
            "gzd": {
                "originalData": {
                    "meta": {
                        "owmskern": { "title": "Titel", "type": { "$": "andere vergunning" }, ...meta.owmskern },
                        "owmsmantel": { "available": "2026-04-24", "abstract": "Omschrijving", ...meta.owmsmantel },
                        "tpmeta": { ...meta.tpmeta }
                    }
                },
                "enrichedData": { "preferredUrl": url }
            }
        }
    };
}

/**
 * Run records through map.js, as the live request does.
 * @param {!Array<!object>} records Raw SRU records.
 * @returns {!Array<!object>} Publications.
 */
function load(...records) {
    // addPublications() changes the records, so every test gets its own copy.
    addPublications(structuredClone({ "searchRetrieveResponse": { "numberOfRecords": records.length, "records": { "record": records } } }));
    return appState.publicationsArray;
}

/**
 * Get the locations of a publication with the given area marker(s).
 * @param {*} gebiedsmarkering Area marker, or a list of them.
 * @returns {!Array<string>} Locations.
 */
function getLocations(gebiedsmarkering) {
    const publications = load(createRecord({ "tpmeta": { gebiedsmarkering } }));
    assert.equal(publications.length, 1, "the publication must not disappear");
    return publications[0].location;
}

/**
 * Describe the local calendar day, which is what the map shows.
 * @param {!Date} date Date.
 * @returns {string} YYYY-MM-DD.
 */
function toDay(date) {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

// [licence ID, publication date, type, number of locations, first location, last location]
// prettier-ignore
const realRecords = [
    ["gmb-2026-585111", "2026-12-17", "evenementmelding", 1, "53.4704617995266 6.16666063806982", "53.4704617995266 6.16666063806982"], // Adres
    ["gmb-2026-591766", "2026-12-17", "ruimtelijk plan of omgevingsdocument", 0, undefined, undefined], // Gemeente
    ["gmb-2026-573183", "2026-12-10", "bouwen", 0, undefined, undefined], // Woonplaats
    ["gmb-2026-575186", "2026-12-10", "verkeersbesluit", 2, "53.47801 6.1543282", "53.478291 6.1609754"], // Weg
    ["gmb-2026-573197", "2026-12-10", "evenementenvergunning", 4, "53.47865 6.1623977", "53.478731 6.1610737"], // Weg in three parts
    ["gmb-2026-573186", "2026-12-10", "bouwen", 1, "53.4828346074107 6.1572313157176", "53.4828346074107 6.1572313157176"] // Adres
];

for (const [id, day, type, count, first, last] of realRecords) {
    test(`echt record ${id}`, () => {
        addPublications(structuredClone(response));
        const publication = appState.publicationsArray.find(({ urlDoc }) => urlDoc.endsWith(`/${id}.html`));
        assert.ok(publication, "the publication is missing");
        const [sheet, year] = id.split("-");
        assert.equal(publication.urlApi, `https://repository.overheid.nl/frbr/officielepublicaties/${sheet}/${year}/${id}/1/xml/${id}.xml`);
        assert.equal(toDay(publication.date), day);
        assert.equal(publication.type, type);
        assert.equal(publication.location.length, count);
        assert.equal(publication.location.at(0), first);
        assert.equal(publication.location.at(-1), last);
    });
}

// prettier-ignore
const trafficTypes = [
    ["aanwijzen parkeerplaats voor het opladen van elektrische voertuigen", "laadpaal"],
    ["tijdelijke verkeersmaatregel van kortere duur dan 4 maanden", "tvm"],
    ["tijdelijke verkeersmaatregel van langere duur dan 4 maanden", "tvm"],
    ["regelmatig terugkerende tijdelijke verkeersmaatregel", "tvm"],
    ["plaatsing of verwijdering van verkeerstekens", "verkeersbesluit"],
    ["aanbrengen van voorzieningen ter regeling van het verkeer (fysieke maatregel)", "verkeersbesluit"],
    ["maatregel(en) tot wijziging van de inrichting van de weg", "verkeersbesluit"]
];

for (const [value, type] of trafficTypes) {
    test(`type ${type}: ${value}`, () => {
        assert.equal(load(createRecord({ "tpmeta": { "typeVerkeersbesluit": { "$": value } } }))[0].type, type);
    });
}

test("type: eerste activiteit telt, en gaat voor de rubriek", () => {
    assert.equal(load(createRecord({ "tpmeta": { "activiteit": [{ "$": "kappen" }, { "$": "bouwen" }] } }))[0].type, "kappen");
});

test("type: onbekende activiteit of verkeersmaatregel valt terug op de rubriek", () => {
    const [first, second] = load(
        createRecord({ "tpmeta": { "activiteit": { "$": "nieuw" } } }, "https://zoek.officielebekendmakingen.nl/gmb-2026-1.html"),
        createRecord({ "tpmeta": { "typeVerkeersbesluit": { "$": "nieuw" } } }, "https://zoek.officielebekendmakingen.nl/gmb-2026-2.html")
    );
    assert.equal(first.type, "andere vergunning");
    assert.equal(second.type, "andere vergunning");
});

test("type: rubriek in kleine letters, eerste uit een lijst, en anders onbekend", () => {
    assert.equal(load(createRecord({ "owmskern": { "type": [{ "$": " Beleidsregel " }, { "$": "x" }] } }))[0].type, "beleidsregel");
    appState.loadedUrlDocs.clear();
    const record = createRecord();
    delete record.recordData.gzd.originalData.meta.owmskern.type;
    assert.equal(load(record)[1].type, "onbekend");
});

test("titel en omschrijving vullen elkaar aan als er een ontbreekt of een getal is", () => {
    const [noTitle, noAbstract, nothing] = load(
        createRecord({ "owmskern": { "title": 12 } }, "https://zoek.officielebekendmakingen.nl/gmb-2026-3.html"),
        createRecord({ "owmsmantel": { "abstract": 2024 } }, "https://zoek.officielebekendmakingen.nl/gmb-2026-2.html"),
        createRecord({ "owmskern": { "title": 1 }, "owmsmantel": { "abstract": 2 } }, "https://zoek.officielebekendmakingen.nl/gmb-2026-1.html")
    ).sort((a, b) => b.urlDoc.localeCompare(a.urlDoc));
    assert.deepEqual([noTitle.title, noTitle.description], ["Omschrijving", "Omschrijving"]);
    assert.deepEqual([noAbstract.title, noAbstract.description], ["Titel", "Titel"]);
    assert.deepEqual([nothing.title, nothing.description], ["andere vergunning", "-"]);
});

test("datum valt terug op de wijzigingsdatum, en anders op vandaag", () => {
    const changed = createRecord({ "tpmeta": { "datumTijdstipWijzigingWork": "2026-04-22T12:17:00+02:00" } });
    delete changed.recordData.gzd.originalData.meta.owmsmantel.available;
    assert.equal(toDay(load(changed)[0].date), "2026-04-22");

    const undated = createRecord({}, "https://zoek.officielebekendmakingen.nl/gmb-2026-2.html");
    delete undated.recordData.gzd.originalData.meta.owmsmantel.available;
    mock.timers.enable({ "apis": ["Date"], "now": new Date("2026-12-19T12:00:00+01:00") });
    try {
        assert.equal(toDay(load(undated)[1].date), "2026-12-19");
    } finally {
        mock.timers.reset();
    }
});

test("nieuwste publicatie staat vooraan, ongeacht de volgorde van de API", () => {
    const days = ["2026-04-22", "2026-04-24", "2026-04-23"];
    const records = days.map((available, i) =>
        createRecord({ "owmsmantel": { available } }, `https://zoek.officielebekendmakingen.nl/gmb-2026-${i}.html`)
    );
    assert.deepEqual(
        load(...records).map(({ date }) => toDay(date)),
        ["2026-04-24", "2026-04-23", "2026-04-22"]
    );
});

test("publicatie die al geladen is komt er niet dubbel in", () => {
    load(createRecord());
    assert.equal(load(createRecord()).length, 1);
});

test("link buiten officielebekendmakingen.nl heeft geen detailpagina", () => {
    assert.equal(load(createRecord({}, "https://example.com/1.html"))[0].urlApi, "UNAVAILABLE");
});

test("einde van de reactietermijn komt uit de metadata, als het er is", () => {
    const [publication] = load(createRecord({ "tpmeta": { "datumEindeReactietermijn": "2026-06-03" } }));
    assert.equal(publication.responseDeadline, "2026-06-03");
    const other = load(createRecord({}, "https://zoek.officielebekendmakingen.nl/gmb-2026-2.html"))[1];
    assert.equal(Object.hasOwn(other, "responseDeadline"), false);
});

test("pagina met een enkel record is geen lijst", () => {
    assert.equal(addPublications({ "searchRetrieveResponse": { "numberOfRecords": 501, "records": { "record": createRecord() } } }), true);
    assert.equal(appState.publicationsArray.length, 1);
});

test("leeg of onvolledig antwoord levert niets op", () => {
    assert.equal(addPublications({ "searchRetrieveResponse": { "numberOfRecords": 0 } }), false);
    assert.equal(addPublications({ "searchRetrieveResponse": { "numberOfRecords": 3 } }), false);
    assert.equal(addPublications({ "searchRetrieveResponse": { "numberOfRecords": 3, "records": {} } }), false);
    assert.deepEqual(appState.publicationsArray, []);
});

// prettier-ignore
const areaFormats = [
    ["vlak met een gat", { "Vlak": { "locatiegebied": "POLYGON((5.1 52.1,5.2 52.1,5.1 52.1),(5.3 52.3,5.4 52.4))" } }, ["52.1 5.1", "52.1 5.2", "52.3 5.3", "52.4 5.4"]],
    ["vlak als lijn", { "Vlak": { "locatiegebied": "LINESTRING(5.1 52.1,5.2 52.2)" } }, ["52.1 5.1", "52.2 5.2"]],
    ["vlak als oude reeks punten", { "Vlak": { "locatiegebied": "51.976387,4.6128864 51.976192,4.6125665" } }, ["51.976387 4.6128864", "51.976192 4.6125665"]],
    ["vlak als los punt", { "Vlak": { "locatiegebied": "52.087781,5.1068402" } }, ["52.087781 5.1068402"]],
    ["weg als los punt", { "Weg": { "locatiegebied": "52.087781,5.1068402" } }, ["52.087781 5.1068402"]],
    ["wijk", { "Wijk": { "locatiegebied": "POLYGON((5.1 52.1,5.2 52.2))" } }, ["52.1 5.1", "52.2 5.2"]],
    ["hele gemeente", { "Gemeente": { "gemeentenaam": { "$": "Amsterdam" } } }, []],
    [
        "hectometerpalen", // prb-2026-22255 (N338 in Lathum)
        [
            { "Hectometerpaal": { "geometrie": "POINT(197557.174 443703.596)", "locatiepunt": "51.9801054800726 6.00665240922127" } },
            { "Hectometerpaal": { "geometrie": "POINT(197369.867 443470.086)", "locatiepunt": "51.9780210781635 6.00389732587045" } }
        ],
        ["51.9801054800726 6.00665240922127", "51.9780210781635 6.00389732587045"]
    ],
    ["onbekende vorm naast een punt", [{ "Nieuw": {} }, { "Punt": { "locatiepunt": "52.1 5.1" } }], ["52.1 5.1"]]
];

for (const [name, gebiedsmarkering, expected] of areaFormats) {
    test(`locatie: ${name}`, () => {
        assert.deepEqual(getLocations(gebiedsmarkering), expected);
    });
}

// The API gives both notations for these points, so its own conversion is the expected value.
// prettier-ignore
const rijksdriehoekPoints = [
    ["POINT(155000  463000)", 52.15517, 5.387206], // Amersfoort, the origin of the system
    ["POINT(124328  484971)", 52.3517889103752, 4.93702311343523],
    ["POINT(119920  492169)", 52.4162153771811, 4.87157596471018],
    ["POINT(206120  611013)", 53.4828346074107, 6.1572313157176],
    ["POINT(206120 611013\n        )", 53.4828346074107, 6.1572313157176], // Spacing of prb-2026-8033
    ["POLYGON ((126436.30360450692 478405.4228386071))", 52.2928947027649, 4.96852309600665]
];

for (const [geometrie, lat, lng] of rijksdriehoekPoints) {
    test(`locatie: Rijksdriehoek ${geometrie}`, () => {
        const locations = getLocations({ "Punt": { geometrie } });
        assert.equal(locations.length, 1);
        const [actualLat, actualLng] = locations[0].split(" ").map(Number);
        // 0.00001 degrees is about one metre.
        assert.ok(Math.abs(actualLat - lat) < 0.00001, `latitude ${actualLat} is not ${lat}`);
        assert.ok(Math.abs(actualLng - lng) < 0.00001, `longitude ${actualLng} is not ${lng}`);
    });
}

const goodPoint = { "Punt": { "locatiepunt": "52.1 5.1" } };
// The publication stays, without this location; without any location it is placed on the municipality center.
// prettier-ignore
const brokenAreas = [
    ["punt zonder getal", { "Punt": { "geometrie": "POINT(geen  463000)" } }],
    ["vlak met half punt", { "Vlak": { "locatiegebied": "POLYGON((5.1))" } }],
    ["vlak zonder inhoud", { "Vlak": { "locatiegebied": null } }],
    ["vlak met een woord", { "Vlak": { "locatiegebied": "POLYGON((geen 52.2))" } }],
    ["lege markering", null]
];

for (const [name, broken] of brokenAreas) {
    test(`kapotte locatie: ${name}`, () => {
        assert.deepEqual(getLocations([broken, goodPoint]), ["52.1 5.1"]);
        appState.publicationsArray = [];
        appState.loadedUrlDocs.clear();
        assert.deepEqual(getLocations(broken), []);
    });
}

/**
 * Build a record of a province or water board, with an area.
 * @param {string} organisationType Value of organisatietype.
 * @param {string} creator Value of creator.
 * @param {!Array<!Array<number>>} area Outline of [lng, lat] positions.
 * @param {string} url Link to the publication.
 * @returns {!object} Raw SRU record.
 */
function createRegionRecord(organisationType, creator, area, url) {
    const locatiegebied = `POLYGON((${area.map((position) => position.join(" ")).join(",")}))`;
    return createRecord(
        {
            "owmskern": { "creator": { "$": creator } },
            "tpmeta": { "organisatietype": { "$": organisationType }, "gebiedsmarkering": { "Vlak": { locatiegebied } } }
        },
        url
    );
}

test("gemeente met de publicaties van provincie en waterschappen die haar raken", () => {
    const { center, province, waterBoards } = allLocations.Amsterdam;
    const boundary = JSON.parse(readFileSync(new URL("../boundaries/amsterdam.json", import.meta.url), "utf8"));
    Object.assign(appState, {
        "activeMunicipality": "Amsterdam",
        "boundary": boundary.coordinates.flat(),
        "sources": ["Amsterdam", province, ...waterBoards]
    });
    const agv = "Hoogheemraadschap Amstel, Gooi en Vecht"; // Former name
    const publications = load(
        createRegionRecord(
            "provincie",
            "Noord-Holland",
            [
                [4.5, 52.1],
                [4.5, 53],
                [5.3, 53],
                [5.3, 52.1]
            ],
            "province"
        ),
        createRegionRecord(
            "provincie",
            "Noord-Holland",
            [
                [5.05, 52.64],
                [5.06, 52.64],
                [5.06, 52.65]
            ],
            "Hoorn"
        ),
        createRegionRecord(
            "waterschap",
            agv,
            [
                [4.9, 52.37],
                [4.91, 52.37],
                [4.91, 52.1]
            ],
            "partly"
        ),
        createRecord({ "owmskern": { "creator": { "$": agv } }, "tpmeta": { "organisatietype": { "$": "waterschap" } } }, "no location"),
        createRecord({ "tpmeta": { "organisatietype": { "$": "gemeente" } } }, "municipality without location")
    );
    const found = Object.fromEntries(
        publications.map((publication) => [publication.urlDoc, { "source": publication.source, "location": publication.location }])
    );
    assert.deepEqual(found, {
        "province": { "source": "Provincie Noord-Holland", "location": [`${center.lat} ${center.lng}`] },
        "partly": { "source": "Waterschap Amstel, Gooi en Vecht", "location": ["52.37 4.9", "52.37 4.91"] },
        "municipality without location": { "source": "Amsterdam", "location": [] }
    });
});

test("samenwerkingsverband: alleen binnen de gemeente, met de naam onder de beschrijving", () => {
    const { province, waterBoards } = allLocations.Amsterdam;
    openMunicipality("Amsterdam", "amsterdam");
    appState.sources = ["Amsterdam", province, ...waterBoards];
    const type = "regionaal samenwerkingsorgaan";
    const createJointBodyRecord = (url, creator, ...points) => {
        const gebiedsmarkering = points.map((locatiepunt) => ({ "Punt": { locatiepunt } }));
        return createRecord({ "owmskern": { creator }, "tpmeta": { "organisatietype": { "$": type }, gebiedsmarkering } }, url);
    };
    const vervoerregio = { "$": "Vervoerregio Amsterdam", "scheme": "OVERHEID.RegionaalSamenwerkingsorgaan" };
    const publications = load(
        createJointBodyRecord("https://zoek.officielebekendmakingen.nl/bgr-2026-1.html", vervoerregio, "52.37 4.9", "52.64 5.06"),
        createJointBodyRecord("Hoorn", vervoerregio, "52.64 5.06"),
        createJointBodyRecord("Rotterdam", { "$": "Metropoolregio Rotterdam Den Haag" }, "51.92 4.48"),
        createJointBodyRecord("no location", vervoerregio)
    );
    assert.equal(publications.length, 1);
    assert.equal(publications[0].source, "Provincie Noord-Holland");
    assert.deepEqual(publications[0].location, ["52.37 4.9"]);
    assert.equal(publications[0].title, "Titel");
    assert.equal(publications[0].description, "Omschrijving\nDit is een publicatie van Vervoerregio Amsterdam.");
    assert.equal(publications[0].urlApi, "https://repository.overheid.nl/frbr/officielepublicaties/bgr/2026/bgr-2026-1/1/xml/bgr-2026-1.xml");
});

test("landelijk orgaan: als een samenwerkingsverband, maar een andere dienst niet", () => {
    const { province, waterBoards } = allLocations.Amsterdam;
    openMunicipality("Amsterdam", "amsterdam");
    appState.sources = ["Amsterdam", province, ...waterBoards];
    const createServiceRecord = (url, creator, locatiepunt) =>
        createRecord(
            {
                "owmskern": { "creator": { "$": creator, "scheme": "OVERHEIDop.DienstAgentschapInstellingOfProject" } },
                "tpmeta": { "organisatietype": { "$": "dienst en agentschap" }, "gebiedsmarkering": { "Punt": { locatiepunt } } }
            },
            url
        );
    const publications = load(
        createServiceRecord("https://zoek.officielebekendmakingen.nl/stcrt-2026-1.html", "Rijkswaterstaat", "52.37 4.9"),
        createServiceRecord("Hoorn", "Rijkswaterstaat", "52.64 5.06"),
        createServiceRecord("ministry", "Ministerie van Infrastructuur en Waterstaat", "52.37 4.9"),
        createServiceRecord("other service", "Rijksdienst voor Ondernemend Nederland", "52.37 4.9")
    );
    const nationalPublications = publications.filter((item) => item.description.includes("Dit is een publicatie van"));
    assert.equal(publications.filter((item) => item.urlDoc === "Hoorn").length, 0);
    assert.deepEqual(
        nationalPublications.map((item) => [item.source, item.description]),
        [
            ["Provincie Noord-Holland", "Omschrijving\nDit is een publicatie van Rijkswaterstaat."],
            ["Provincie Noord-Holland", "Omschrijving\nDit is een publicatie van het Ministerie van Infrastructuur en Waterstaat."]
        ]
    );
});

test("woonplaats van een ander orgaan: in het midden van de gemeente, als er niets preciezers is", () => {
    const { province, waterBoards } = allLocations.Oldambt;
    openMunicipality("Oldambt", "oldambt");
    appState.sources = ["Oldambt", province, ...waterBoards];
    const nuclearAuthority = "Autoriteit Nucleaire Veiligheid en Stralingsbescherming";
    const createTown = (west, south) => {
        const [east, north] = [west + 2000, south + 2000];
        const geometrie = `MULTIPOLYGON(((${west} ${south},${east} ${south},${east} ${north},${west} ${north},${west} ${south})))`;
        return { "Woonplaats": { geometrie } };
    };
    const winschoten = createTown(264000, 574000);
    const roosendaal = createTown(90000, 393000);
    const createBodyRecord = (url, organisationType, creator, gebiedsmarkering) =>
        createRecord({ "owmskern": { creator }, "tpmeta": { "organisatietype": { "$": organisationType }, gebiedsmarkering } }, url);
    const publications = load(
        createBodyRecord("one", "zelfstandig bestuursorgaan", nuclearAuthority, winschoten),
        createBodyRecord("two towns", "regionaal samenwerkingsorgaan", "Groningen Seaports", [roosendaal, winschoten]),
        createBodyRecord("more precise", "zelfstandig bestuursorgaan", nuclearAuthority, [winschoten, { "Punt": { "locatiepunt": "53.15 7.04" } }]),
        createBodyRecord("elsewhere", "zelfstandig bestuursorgaan", nuclearAuthority, roosendaal),
        createBodyRecord("unusable", "zelfstandig bestuursorgaan", nuclearAuthority, { "Woonplaats": { "geometrie": "MULTIPOLYGON EMPTY" } }),
        createBodyRecord("municipality", "gemeente", "Oldambt", winschoten)
    );
    const { center } = allLocations.Oldambt;
    const locations = Object.fromEntries(publications.map((item) => [item.urlDoc, item.location]));
    assert.deepEqual(locations, {
        "one": [`${center.lat} ${center.lng}`],
        "two towns": [`${center.lat} ${center.lng}`],
        "more precise": ["53.15 7.04"],
        "municipality": []
    });
    const publication = publications.find((item) => item.urlDoc === "one");
    assert.equal(publication.source, province);
    assert.equal(publication.description, `Omschrijving\nDit is een publicatie van de ${nuclearAuthority}.`);
});

/**
 * Open a municipality with its real boundary.
 * @param {string} municipality Key in locations.json.
 * @param {string} file Name of the boundary file, without extension.
 * @returns {void}
 */
function openMunicipality(municipality, file) {
    const boundary = JSON.parse(readFileSync(new URL(`../boundaries/${file}.json`, import.meta.url), "utf8"));
    Object.assign(appState, { "activeMunicipality": municipality, "sources": [municipality] });
    setBoundary(municipality, boundary.coordinates.flat());
}

/**
 * Create a record of a municipality with separate points.
 * @param {string} url Link to the publication.
 * @param {...string} points Points as "lat lng".
 * @returns {!object} Raw SRU record.
 */
function createPointRecord(url, ...points) {
    const gebiedsmarkering = points.map((locatiepunt) => ({ "Punt": { locatiepunt } }));
    return createRecord({ "tpmeta": { "organisatietype": { "$": "gemeente" }, gebiedsmarkering } }, url);
}

test("een locatie meer dan 10 km buiten de gemeente vervalt, de publicatie niet", () => {
    openMunicipality("Weert", "weert");
    const { lat, lng } = allLocations.Weert.center;
    const publications = load(
        createPointRecord("inside", `${lat} ${lng}`),
        createPointRecord("Amsterdam", "52.37 4.9"),
        createPointRecord("both", "52.37 4.9", `${lat} ${lng}`)
    );
    assert.deepEqual(Object.fromEntries(publications.map(({ urlDoc, location }) => [urlDoc, location])), {
        "inside": [`${lat} ${lng}`],
        "Amsterdam": [],
        "both": [`${lat} ${lng}`]
    });
});

test("de grens ligt op 10 km van de gemeentegrens, niet van het midden", () => {
    openMunicipality("Weert", "weert");
    const positions = appState.boundary.flat();
    const [lng, north] = positions.reduce((a, b) => (b[1] > a[1] ? b : a));
    const kilometer = 1 / 111.195;
    const publications = load(
        createPointRecord("near", `${north + 9.5 * kilometer} ${lng}`),
        // The municipality is lower to the left and right, so straight up is the shortest distance.
        createPointRecord("far", `${north + 10.5 * kilometer} ${lng}`)
    );
    assert.deepEqual(Object.fromEntries(publications.map(({ urlDoc, location }) => [urlDoc, location.length])), { "near": 1, "far": 0 });
});

test("een publicatie van Rotterdam over Rijswijk blijft op haar plek", () => {
    openMunicipality("Rotterdam", "rotterdam");
    const { lat, lng } = allLocations.Rijswijk.center;
    assert.deepEqual(load(createPointRecord("Rijswijk", `${lat} ${lng}`))[0].location, [`${lat} ${lng}`]);
});

test("de grens van een andere gemeente telt niet, en zonder grens blijft alles staan", () => {
    openMunicipality("Weert", "weert");
    Object.assign(appState, { "activeMunicipality": "Amsterdam", "sources": ["Amsterdam"] });
    assert.equal(load(createPointRecord("other boundary", "52.37 4.9"))[0].location.length, 1);
    setBoundary("Amsterdam", null);
    assert.equal(load(createPointRecord("no boundary", "51.25 5.7"))[1].location.length, 1);
});

test("provincie zelf geopend: alles blijft staan", () => {
    Object.assign(appState, { "activeMunicipality": "Provincie Noord-Holland", "sources": ["Provincie Noord-Holland"] });
    assert.equal(load(createRecord({ "tpmeta": { "organisatietype": { "$": "provincie" } } })).length, 1);
});
