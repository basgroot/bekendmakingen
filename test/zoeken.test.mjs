// Tests the search field: which words are sent to the API, how often, and which publications are listed.
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs). No request is made: fetch is replaced, and
// fixtures/sru-schiermonnikoog-2026-12.json is a real response.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, mock, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const FUNCTION_NAMES = [
    "addLeadingZero",
    "addSearchResults",
    "buildCreatorClause",
    "buildSearchClause",
    "buildSearchUrl",
    "cancelSearch",
    "completeSearchWords",
    "createCoordinate",
    "createPublication",
    "findLoadedPublications",
    "formatDate",
    "formatMonth",
    "getDistanceToOutline",
    "getLicenseIdFromUrl",
    "getLocationType",
    "getPublicationKey",
    "getSearchCompletions",
    "getSearchMarker",
    "getSearchResults",
    "getSearchStatus",
    "getSearchWords",
    "getSearchablePublications",
    "getUrlApi",
    "getUrlToShare",
    "isHistoricalPeriod",
    "isMarkerVisible",
    "isSearching",
    "loadMoreSearchResults",
    "normalizeSearchText",
    "parseSearchResponse",
    "removeDistantLocations",
    "removeSearchMarker",
    "requestSearchResults",
    "scheduleSearch",
    "setBoundary"
];
const CONSTANT_NAMES = [
    "JOINT_BODY_TYPE",
    "MAX_METERS_OUTSIDE_MUNICIPALITY",
    "NATIONAL_BODIES",
    "ORGANISATION_CLAUSES",
    "SEARCH_INTERVAL",
    "SEARCH_KINDS",
    "SEARCH_MAX_COMPLETIONS",
    "SEARCH_MIN_LENGTH",
    "SEARCH_PAGE_SIZE",
    "SEARCH_TERMS"
];
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const allLocations = JSON.parse(readFileSync(new URL("../locations.json", import.meta.url), "utf8"));
const realResponse = readFileSync(new URL("fixtures/sru-schiermonnikoog-2026-12.json", import.meta.url), "utf8");

/**
 * Collect the source of the functions under test, and of the constants they use, from map.js.
 * @returns {string} Source code.
 */
function extractSource() {
    const found = new Map();
    const queue = [parse(source, { "ecmaVersion": "latest", "range": true })];
    while (queue.length > 0) {
        const node = queue.pop();
        const isFunction = node.type === "FunctionDeclaration" && FUNCTION_NAMES.includes(node.id.name);
        const isConstant = node.type === "VariableDeclaration" && CONSTANT_NAMES.includes(node.declarations[0].id.name);
        if (isFunction || isConstant) {
            const { name } = (isFunction ? node : node.declarations[0]).id;
            assert.ok(!found.has(name), `map.js declares ${name} more than once`);
            found.set(name, source.slice(...node.range));
        }
        queue.push(
            ...Object.values(node)
                .flat()
                .filter((child) => typeof child?.type === "string")
        );
    }
    for (const name of [...FUNCTION_NAMES, ...CONSTANT_NAMES]) {
        assert.ok(found.has(name), `map.js has no ${name}; update this test`);
    }
    return [...found.values()].join("\n");
}

const appState = {};
const input = { "value": "" };
const state = { "period": "14d", "requests": [], "respond": null, "shown": 0 };
const stubs = {
    "addMarker": (publication, period, position) => {
        const markerObject = { "url": publication.urlDoc, position, "marker": { "map": null } };
        appState.markersArray.push(markerObject);
        return markerObject;
    },
    "console": { "debug": () => {}, "error": () => {}, "log": () => {}, "warn": () => {} },
    "document": { "getElementById": () => input },
    "fetch": (url, { signal }) => {
        state.requests.push({ url, signal, "time": Date.now() });
        return state.respond();
    },
    "getDaysPassed": (date) => Math.floor((Date.now() - date) / 86400000),
    "getPeriodFilter": () => ({ "periodToShow": state.period }),
    "limitLocations": (locations) => locations.map((location) => ({ "lat": Number(location.split(" ")[0]), "lng": Number(location.split(" ")[1]) })),
    "showSearchResults": () => {
        state.shown += 1;
    }
};
const map = runInThisContext(`(function (appState, ${Object.keys(stubs).join(", ")}) {
${extractSource()}
return { ${FUNCTION_NAMES.join(", ")} };
})`)(appState, ...Object.values(stubs));

/**
 * Create a loaded publication.
 * @param {string} title Title.
 * @param {!object=} fields Fields to replace.
 * @returns {!object} Publication.
 */
function createLoaded(title, fields = {}) {
    return {
        "date": new Date(),
        "urlDoc": "https://zoek.officielebekendmakingen.nl/gmb-2026-" + title.length + ".html",
        "title": title,
        "description": "",
        "location": ["52.1 4.1"],
        "source": "Amsterdam",
        ...fields
    };
}

/**
 * Type in the search field.
 * @param {string} text Text.
 * @returns {void}
 */
function type(text) {
    input.value = text;
    map.scheduleSearch();
}

/**
 * Let the promises of an answer finish.
 * @returns {!Promise<void>} Promise.
 */
function settle() {
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
            channel.port1.close();
            resolve();
        };
        channel.port2.postMessage(null);
    });
}

/**
 * Let time pass in steps of 1 ms, because a timer of node:test sees the clock at the end of a step.
 * @param {number} milliseconds Time.
 * @returns {void}
 */
function passTime(milliseconds) {
    for (let i = 0; i < milliseconds; i += 1) {
        mock.timers.tick(1);
    }
}

/**
 * Get the search part of the query in a URL.
 * @param {!Array<string>} words Words.
 * @returns {!Array<string>} Words sent to the API.
 */
function getSentTerms(words) {
    return [...new Set([...decodeURIComponent(map.buildSearchUrl(words, 1)).matchAll(/textAndIndexes all "([^"]*)"/g)].map((match) => match[1]))];
}

beforeEach(() => {
    Object.assign(appState, {
        "activeMunicipality": "Amsterdam",
        "boundaryBox": null,
        "delayedMarkersArray": [],
        "map": {},
        "markersArray": [],
        "municipalities": allLocations,
        "periodsByKey": new Map([
            ["14d", { "days": 14 }],
            ["2020-05", { "days": null }]
        ]),
        "sources": ["Amsterdam"],
        "publicationsArray": [
            createLoaded("Vergunning Prinsengracht 263-H"),
            createLoaded("Kap Prinsengracht 1016 GV"),
            createLoaded("Feest Prinseneiland"),
            createLoaded("Provinciale weg Prinsengracht", { "source": "Provincie Noord-Holland" })
        ],
        "search": {
            "publications": [],
            "activeIndex": -1,
            "archive": null,
            "isFailed": false,
            "key": "",
            "cache": new Map(),
            "timeoutId": null,
            "abortController": null,
            "lastRequestTime": 0,
            "markerObject": null
        }
    });
    Object.assign(state, {
        "period": "14d",
        "requests": [],
        "respond": () => Promise.resolve({ "ok": true, "json": () => Promise.resolve(JSON.parse(realResponse)) }),
        "shown": 0
    });
});

test("pas zoeken vanaf drie tekens", () => {
    assert.deepEqual(map.getSearchWords("pr"), []);
    assert.deepEqual(map.getSearchWords("  p r "), ["p", "r"]);
    assert.deepEqual(map.getSearchWords("..a.."), []);
    assert.deepEqual(map.getSearchWords("Prinsengracht, 263-H"), ["prinsengracht", "263-h"]);
});

test("tekens met een betekenis in de zoektaal verdwijnen", () => {
    const words = map.getSearchWords('dam" OR (dt.title="x*") \\ & 1');
    assert.doesNotMatch(words.join(" "), /["*()=\\&]/);
    const url = map.buildSearchUrl(words, 11);
    assert.equal(new URL(url).searchParams.get("maximumRecords"), "10");
    assert.equal(new URL(url).searchParams.get("startRecord"), "11");
    assert.deepEqual(map.getSearchWords("'s-Gravenweg"), ["'s-gravenweg"]);
});

test("alleen de actieve instantie wordt doorzocht", () => {
    const query = new URL(map.buildSearchUrl(["prinsengracht"], 1)).searchParams.get("query");
    assert.match(query, /dt\.creator=+"Amsterdam"/);
    assert.match(query, /w\.organisatietype/);
    assert.match(query, /sortBy dt\.available \/sort\.descending$/);
    assert.deepEqual(
        map.findLoadedPublications(["prinsengracht"]).map((publication) => publication.source),
        ["Amsterdam", "Amsterdam"]
    );
});

test("een half woord wordt aangevuld, en ook gezocht zoals getypt", () => {
    assert.deepEqual(getSentTerms(["prinsengr"]), ["prinsengr", "prinsengracht"]);
    // The most used word:
    assert.deepEqual(getSentTerms(["prins"]), ["prins", "prinsengracht"]);
    assert.deepEqual(getSentTerms(["prinsengr", "263"]), ["prinsengr 263", "prinsengracht 263"]);
    assert.deepEqual(getSentTerms(["prinsengracht"]), ["prinsengracht"]);
    assert.deepEqual(getSentTerms(["onbekend"]), ["onbekend"]);
});

test("een onderwerp wordt aangevuld met de vergunning, het besluit, de ontheffing of de melding", () => {
    for (const isLast of [true, false]) {
        assert.deepEqual(map.getSearchCompletions("woonvorming", isLast), ["woonvormingsvergunning"]);
        assert.deepEqual(map.getSearchCompletions("onttrekking", isLast), ["onttrekkingsvergunning"]);
        assert.deepEqual(map.getSearchCompletions("delegatie", isLast), ["delegatiebesluit"]);
        assert.ok(map.getSearchCompletions("evenement", isLast).includes("evenementenvergunning"));
        assert.deepEqual(map.getSearchCompletions("busmelding", isLast), ["bus-melding"]);
    }
});

test("een half woord wordt aangevuld met een veelgebruikte term, of met de rest van de soort", () => {
    for (const isLast of [true, false]) {
        assert.deepEqual(map.getSearchCompletions("omgevingsverg", isLast), ["omgevingsvergunning"]);
        assert.deepEqual(map.getSearchCompletions("kapvergunnin", isLast), ["kapvergunning"]);
        assert.deepEqual(map.getSearchCompletions("stookvergunn", isLast), ["stookvergunning"]);
        // The start of Overgang and Zilvergracht, and words that are complete.
        for (const word of ["overg", "zilverg", "aangemeld", "boom", "schoolstraat", "omgevingsvergunning", "1016", "da"]) {
            assert.deepEqual(map.getSearchCompletions(word, isLast), [], word);
        }
    }
    assert.ok(map.getSearchCompletions("dakk", true).includes("dakkapel"));
    assert.deepEqual(map.getSearchCompletions("dakk", false), []);
    assert.ok(map.getSearchCompletions("ver", true).length <= 4);
});

test("aanvullingen gaan als alternatief mee in hetzelfde verzoek", () => {
    const getQuery = (words) => new URL(map.buildSearchUrl(words, 1)).searchParams.get("query");
    assert.match(getQuery(["woonvorming"]), / AND \(cql\.textAndIndexes any "woonvorming woonvormingsvergunning"\) sortBy/);
    assert.match(
        getQuery(["woonvorming", "prinsengracht"]),
        / AND \(\(cql\.textAndIndexes all "prinsengracht" AND cql\.textAndIndexes any "woonvorming woonvormingsvergunning"\)\) sortBy/
    );
    // The street of the loaded publications and a postcode still work.
    assert.match(getQuery(["kapvergunn", "prinsengr"]), /all "prinsengr" AND .* OR .*all "prinsengracht" AND /);
    assert.match(getQuery(["kapvergunn", "1016", "gv"]), /all "1016 gv" AND .* OR .*all "1016gv" AND /);
});

test("een postcode wordt met en zonder spatie gevonden", () => {
    assert.deepEqual(getSentTerms(["1016gv"]).sort(), ["1016 gv", "1016gv"]);
    assert.deepEqual(getSentTerms(["1016", "gv"]).sort(), ["1016 gv", "1016gv"]);
    assert.equal(map.findLoadedPublications(["1016gv"]).length, 1);
    assert.equal(map.findLoadedPublications(["1016", "gv"]).length, 1);
});

test("geladen publicaties: delen van woorden, elk woord nodig, accenten maken niet uit", () => {
    appState.publicationsArray.push(createLoaded("Café aan de Súdwei", { "description": "terras" }));
    assert.equal(map.findLoadedPublications(["sengrac"]).length, 2);
    assert.equal(map.findLoadedPublications(["sengrac", "263"]).length, 1);
    assert.equal(map.findLoadedPublications(["cafe", "sudw", "terras"]).length, 1);
});

test("hooguit een verzoek per 800 ms, met de laatste tekst", async () => {
    mock.timers.enable({ "apis": ["setTimeout", "Date"], "now": 1000000 });
    try {
        for (const text of ["pri", "prin", "prins", "prinse", "prinsen", "prinseng", "prinsengr", "prinsengra", "prinsengrac"]) {
            type(text);
            passTime(150);
        }
        passTime(5000);
        const times = state.requests.map((request) => request.time);
        assert.deepEqual(times, [1000001, 1000801, 1001601]);
        assert.match(decodeURIComponent(state.requests[1].url), /"prinseng"/);
        assert.match(decodeURIComponent(state.requests[2].url), /"prinsengrac"/);
        assert.equal(state.requests[0].signal.aborted, true);
        await settle();
    } finally {
        mock.timers.reset();
    }
});

test("dezelfde zoekvraag gaat niet nogmaals naar de API", async () => {
    mock.timers.enable({ "apis": ["setTimeout", "Date"], "now": 1000000 });
    try {
        type("schier");
        mock.timers.tick(1);
        type("schier ");
        await settle();
        assert.equal(state.requests.length, 1);
        assert.equal(state.requests[0].signal.aborted, false);
        assert.ok(appState.search.archive.publications.length > 0);
        type("");
        assert.equal(appState.search.archive, null);
        type("schier");
        mock.timers.tick(5000);
        assert.equal(state.requests.length, 1);
        assert.ok(appState.search.archive.publications.length > 0);
    } finally {
        mock.timers.reset();
    }
});

test("een fout wordt gemeld, zonder nieuwe poging", async () => {
    mock.timers.enable({ "apis": ["setTimeout", "Date"], "now": 1000000 });
    try {
        state.respond = () => Promise.resolve({ "ok": false, "status": 503 });
        type("prinsengracht");
        mock.timers.tick(1);
        await settle();
        mock.timers.tick(60000);
        assert.equal(state.requests.length, 1);
        assert.equal(appState.search.isFailed, true);
        assert.equal(state.shown, 1);
        assert.match(map.getSearchStatus(2), /lukt nu niet/);
    } finally {
        mock.timers.reset();
    }
});

test("antwoord van de API: geen, een of meer publicaties", () => {
    const { records, numberOfRecords } = JSON.parse(realResponse).searchRetrieveResponse;
    const parseRecords = (total, record) => {
        const result = { "numberOfRecords": total };
        if (record !== undefined) {
            result.records = { record };
        }
        return map.parseSearchResponse({ "searchRetrieveResponse": result });
    };
    assert.deepEqual(parseRecords(0), { "publications": [], "total": 0, "recordCount": 0 });
    assert.equal(parseRecords(1, records.record[0]).publications.length, 1);
    const all = parseRecords(numberOfRecords, records.record);
    assert.equal(all.publications.length, records.record.length);
    assert.equal(all.publications[0].source, "Amsterdam");
    assert.throws(() => map.parseSearchResponse({ "searchRetrieveResponse": { "diagnostics": {} } }), /Unexpected response/);
});

test("een zoekresultaat verliest een locatie ver buiten de gemeente", () => {
    const parseReal = () => map.parseSearchResponse(JSON.parse(realResponse)).publications.flatMap(({ location }) => location).length;
    const boundary = (file) => JSON.parse(readFileSync(new URL(`../boundaries/${file}.json`, import.meta.url), "utf8")).coordinates.flat();
    appState.activeMunicipality = "Schiermonnikoog";
    const total = parseReal();
    assert.ok(total > 0);
    map.setBoundary("Schiermonnikoog", boundary("schiermonnikoog"));
    assert.equal(parseReal(), total);
    appState.activeMunicipality = "Weert";
    map.setBoundary("Weert", boundary("weert"));
    assert.equal(parseReal(), 0);
});

test("de lijst: eerst de geladen publicaties, daarna die uit het archief", () => {
    appState.publicationsArray[1].date = new Date(Date.now() + 1000);
    assert.match(map.getSearchStatus(2), /^Zoeken in het archief/);
    assert.deepEqual(
        map.getSearchResults(["sengrac"]).publications.map((publication) => publication.title),
        ["Kap Prinsengracht 1016 GV", "Vergunning Prinsengracht 263-H"]
    );
    // The archive has no part of a word, so the loaded ones stay:
    appState.search.archive = { "publications": [], "total": 0, "nextRecord": Infinity };
    assert.equal(map.getSearchResults(["sengrac"]).total, 2);
    const archive = { "publications": [createLoaded("Prinsengracht")], "total": 4841, "nextRecord": 2 };
    appState.search.archive = archive;
    assert.equal(map.getSearchResults(["prinsengracht"]), archive);
    assert.equal(map.getSearchStatus(4841), "4.841 publicaties, nieuwste eerst.");
    assert.equal(map.getSearchStatus(1), "1 publicatie.");
});

/**
 * Let the API answer with a page of records.
 * @param {number} total Number of matches.
 * @param {number} count Number of records on every page.
 * @returns {void}
 */
function respondWithPages(total, count) {
    state.respond = () => {
        const start = Number(new URL(state.requests.at(-1).url).searchParams.get("startRecord"));
        const [example] = JSON.parse(realResponse).searchRetrieveResponse.records.record;
        const record = Array.from({ "length": Math.min(count, total - start + 1) }, (_, index) => {
            const copy = structuredClone(example);
            copy.recordData.gzd.enrichedData.preferredUrl = `https://zoek.officielebekendmakingen.nl/gmb-2026-${start + index}.html`;
            return copy;
        });
        const answer = { "searchRetrieveResponse": { "numberOfRecords": total, "records": { record } } };
        return Promise.resolve({ "ok": true, "json": () => Promise.resolve(answer) });
    };
}

test("Toon meer: de volgende tien erbij, tot het einde, en ook hooguit een verzoek per 800 ms", async () => {
    mock.timers.enable({ "apis": ["setTimeout", "Date"], "now": 1000000 });
    try {
        respondWithPages(25, 10);
        type("schier");
        passTime(1);
        await settle();
        const { search } = appState;
        assert.equal(search.archive.publications.length, 10);
        map.loadMoreSearchResults();
        map.loadMoreSearchResults(); // A double click.
        passTime(799);
        assert.equal(state.requests.length, 1);
        passTime(1);
        await settle();
        assert.equal(search.archive.publications.length, 20);
        map.loadMoreSearchResults();
        passTime(800);
        await settle();
        assert.deepEqual(
            state.requests.map((request) => new URL(request.url).searchParams.get("startRecord")),
            ["1", "11", "21"]
        );
        assert.equal(new Set(search.archive.publications.map((publication) => publication.urlDoc)).size, 25);
        // The button disappears:
        assert.ok(search.archive.nextRecord > search.archive.total);
        // Typing something else and back keeps everything that was loaded:
        type("");
        type("schier");
        assert.equal(search.archive.publications.length, 25);
        assert.equal(state.requests.length, 3);
    } finally {
        mock.timers.reset();
    }
});

test("Toon meer: na een fout blijft de lijst staan", async () => {
    mock.timers.enable({ "apis": ["setTimeout", "Date"], "now": 1000000 });
    try {
        respondWithPages(25, 10);
        type("schier");
        passTime(1);
        await settle();
        state.respond = () => Promise.reject(new Error("offline"));
        map.loadMoreSearchResults();
        passTime(800);
        await settle();
        assert.equal(appState.search.archive.publications.length, 10);
        assert.equal(map.getSearchStatus(25), "Meer tonen lukt nu niet. Probeer het later opnieuw.");
        assert.equal(map.isSearching(), false);
    } finally {
        mock.timers.reset();
    }
});

test("Toon meer: een verschoven publicatie staat er niet dubbel in, en een lege pagina is het einde", () => {
    const [first, second] = [1, 2].map((id) => createLoaded("Kap", { "urlDoc": "https://zoek.officielebekendmakingen.nl/gmb-2026-" + id + ".html" }));
    map.addSearchResults({ "publications": [first], "total": 3, "recordCount": 1 }, 1);
    map.addSearchResults({ "publications": [first, second], "total": 4, "recordCount": 2 }, 2);
    assert.deepEqual(appState.search.archive, { "publications": [first, second], "total": 4, "nextRecord": 4 });
    map.addSearchResults({ "publications": [], "total": 4, "recordCount": 0 }, 4);
    assert.equal(appState.search.archive.nextRecord, Infinity);
});

test("een oude publicatie krijgt een tijdelijke marker, en een link naar haar maand", () => {
    const old = createLoaded("Oud", { "date": new Date(2020, 4, 7), "urlDoc": "https://zoek.officielebekendmakingen.nl/gmb-2020-7.html" });
    const markerObject = map.getSearchMarker(old);
    assert.equal(markerObject.marker.map, appState.map);
    assert.deepEqual(markerObject.position, { "lat": 52.1, "lng": 4.1 });
    globalThis.location = { "href": "https://bouwmelding.nl/?in=Amsterdam&period=14d&pub=gmb-2020-7" };
    assert.equal(new URL(map.getUrlToShare("gmb-2020-7")).searchParams.get("period"), "2020-05");
    assert.equal(new URL(map.getUrlToShare("gmb-2026-1")).searchParams.get("period"), "14d");
    delete globalThis.location;
    map.removeSearchMarker();
    assert.equal(markerObject.marker.map, null);
    assert.equal(appState.markersArray.length, 0);
    // Without a location it goes to the center:
    assert.deepEqual(map.getSearchMarker({ ...old, "location": [] }).position, allLocations.Amsterdam.center);
});

test("een publicatie op de kaart gebruikt haar eigen marker", () => {
    const [shown, delayed] = appState.publicationsArray;
    const existing = { "url": shown.urlDoc, "marker": {} };
    appState.markersArray.push(existing);
    assert.equal(map.getSearchMarker(shown), existing);
    appState.delayedMarkersArray.push({ "publication": delayed, "position": { "lat": 1, "lng": 2 } });
    assert.deepEqual(map.getSearchMarker(delayed).position, { "lat": 1, "lng": 2 });
    assert.equal(appState.delayedMarkersArray.length, 0);
    assert.equal(appState.search.markerObject, null);
});
