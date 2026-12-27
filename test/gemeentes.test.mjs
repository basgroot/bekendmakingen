// Tests which municipality a link opens (?in=), where the map starts, and how that
// municipality is requested from the SRU API. This uses the real locations.json, so a
// municipal reorganisation that breaks existing links shows up here.
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const FUNCTION_NAMES = [
    "buildCreatorClause",
    "getHistoryPath",
    "getInitialMapSettings",
    "getInitialZoomLevel",
    "getLocationType",
    "getMunicipalityFromUrl",
    "getOriginToMunicipality",
    "getStorageName",
    "isLocationInUrl"
];
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const locations = JSON.parse(readFileSync(new URL("../locations.json", import.meta.url), "utf8"));
// Provinces and water boards are tested in locaties.test.mjs, but the lookups below have to work with all of them.
const municipalities = Object.fromEntries(Object.entries(locations).filter(([, data]) => data.type === "gemeente"));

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

const appState = {};
// Takes the place of globalThis, so every test can open its own link.
const browser = { URLSearchParams, "location": { "search": "" } };
const google = {
    "maps": {
        "LatLng": class {
            constructor(lat, lng) {
                Object.assign(this, { lat, lng });
            }
        }
    }
};
const updatedUrls = [];
const [firstYear] = source.match(/const FIRST_YEAR_IN_THIS_REPOSITORY = \d+;/);
const map = runInThisContext(`(function (appState, globalThis, google, updateUrlForLocation, console) {
let originToMunicipalityCache = null;
${firstYear}
${extractFunctions()}
return { ${FUNCTION_NAMES.join(", ")} };
})`)(appState, browser, google, (zoom, { lat, lng }) => updatedUrls.push({ "in": appState.activeMunicipality, zoom, lat, lng }), { "log": () => {} });

beforeEach(() => {
    Object.assign(appState, { "activeMunicipality": "Hoorn", "initialZoomLevel": 16, "initialZoomLevelRegion": 11, "municipalities": locations });
    browser.location.search = "";
    updatedUrls.length = 0;
});

/**
 * Open the map with a link.
 * @param {string} search Query string.
 * @returns {{zoomLevel: number, center: {lat: number, lng: number}}} Map settings.
 */
function open(search) {
    browser.location.search = search;
    return map.getInitialMapSettings();
}

test("elke gemeente opent zichzelf, ongeacht hoofdletters", () => {
    for (const name of Object.keys(municipalities)) {
        for (const variant of [name, name.toLowerCase(), name.toUpperCase()]) {
            assert.equal(map.getMunicipalityFromUrl(variant), name);
        }
    }
});

test("elke vroegere gemeente opent een gemeente waar die in opging", () => {
    for (const { origin } of Object.values(municipalities)) {
        for (const name of origin?.municipalities ?? []) {
            const result = map.getMunicipalityFromUrl(name);
            const isCurrent = municipalities[name] !== undefined;
            assert.ok(isCurrent ? result === name : municipalities[result]?.origin.municipalities.includes(name), `${name} opens ${result}`);
        }
    }
});

test("bestaande gemeente staat niet tussen de vroegere namen in de keuzelijst", () => {
    const formerNames = Object.keys(map.getOriginToMunicipality());
    assert.ok(formerNames.includes("Wijdemeren"));
    assert.deepEqual(
        formerNames.filter((name) => municipalities[name] !== undefined),
        []
    );
});

// [name in the link, municipality]
// prettier-ignore
const links = [
    ["Weesp", "Amsterdam"],
    ["weesp", "Amsterdam"],
    ["Wijdemeren", "Hilversum"], // From January 1, 2027
    ["Hilversum", "Hilversum"], // Also listed as its own origin
    ["Loosdrecht", "Hilversum"], // Merged into Wijdemeren first
    ["'s-Hertogenbosch", "Den Bosch"],
    ["'s-Gravenhage", "Den Haag"], // Official name
    ["'S-GRAVENHAGE", "Den Haag"],
    ["Dantumadeel", "Dantumadiel"], // Old spelling
    ["Bergen", "Bergen (Noord-Holland)"], // The largest of the two
    ["bergen", "Bergen (Noord-Holland)"],
    ["Bergen op Zoom", "Bergen op Zoom"],
    ["bergen (limburg)", "Bergen (Limburg)"],
    ["Bergen NH", "Bergen (Noord-Holland)"],
    ["súdwest-fryslân", "Súdwest-Fryslân"],
    ["Parijs", false],
    ["", false],
    [null, false]
];

for (const [name, expected] of links) {
    test(`?in=${name} opent ${expected || "geen gemeente"}`, () => {
        assert.equal(map.getMunicipalityFromUrl(name), expected);
    });
}

test("link met een vroegere gemeente: naam en midden van de nieuwe gemeente", () => {
    const { zoomLevel, center } = open("?in=Weesp");
    assert.equal(appState.activeMunicipality, "Amsterdam");
    assert.deepEqual(center, municipalities.Amsterdam.center);
    assert.equal(zoomLevel, 16);
    assert.deepEqual(updatedUrls, [{ "in": "Amsterdam", "zoom": 16, ...municipalities.Amsterdam.center }]);
    assert.equal(map.isLocationInUrl(), true);
});

test("naam met spaties, haakjes en accenten in de link", () => {
    open("?in=Bergen+%28Noord-Holland%29");
    assert.equal(appState.activeMunicipality, "Bergen (Noord-Holland)");
    open("?in=S%C3%BAdwest-Frysl%C3%A2n");
    assert.equal(appState.activeMunicipality, "Súdwest-Fryslân");
});

test("onbekende gemeente of geen link: de standaardgemeente blijft staan", () => {
    for (const search of ["", "?in=", "?in=Parijs", "?period=7d"]) {
        assert.deepEqual(open(search).center, municipalities.Hoorn.center);
        assert.equal(appState.activeMunicipality, "Hoorn");
        assert.equal(map.isLocationInUrl(), false);
    }
});

// [link, zoom level, center; null is the center of the municipality]
// prettier-ignore
const views = [
    ["?in=Hoorn&zoom=15.67&center=52.66031%2C5.06090", 15.67, { "lat": 52.66031, "lng": 5.0609 }],
    ["?in=Hoorn&zoom=15.67", 16, null], // Zoom only counts together with a center
    ["?in=Hoorn&center=52.66031%2C5.06090", 16, null],
    ["?in=Hoorn&zoom=14&center=52.66031%2C5.06090", 16, { "lat": 52.66031, "lng": 5.0609 }], // Too many markers in view
    ["?in=Hoorn&zoom=20&center=52.66031%2C5.06090", 16, { "lat": 52.66031, "lng": 5.0609 }],
    ["?in=Hoorn&zoom=ver&center=52.66031%2C5.06090", 16, { "lat": 52.66031, "lng": 5.0609 }],
    ["?in=Hoorn&zoom=17&center=hier", 17, null],
    ["?in=Hoorn&zoom=17&center=52.66031", 17, null]
];

for (const [search, zoomLevel, center] of views) {
    test(`link ${search}`, () => {
        assert.deepEqual(open(search), { zoomLevel, "center": center ?? municipalities.Hoorn.center });
    });
}

test("een link verplaatst het midden in de gemeentelijst niet", () => {
    const before = structuredClone(municipalities.Hoorn.center);
    open("?in=Hoorn&zoom=17&center=52.1%2C5.1");
    assert.deepEqual(municipalities.Hoorn.center, before);
});

// [municipality, part of the query]
// prettier-ignore
const queries = [
    ["Hoorn", 'dt.creator="Hoorn"'],
    ["Den Bosch", "dt.creator=\"'s-Hertogenbosch\""],
    ["Bergen (Noord-Holland)", 'dt.creator="Bergen NH"'],
    ["Súdwest-Fryslân", 'dt.creator="Súdwest-Fryslân"'],
    ["Hilversum", '(dt.creator=="Hilversum" OR dt.creator=="Wijdemeren" OR dt.creator=="Loosdrecht")'],
    ["Bergen (Limburg)", '(dt.creator=="Bergen (L)" OR dt.creator=="Bergen (Li)" OR dt.creator=="Bergen (LI)")']
];

for (const [municipality, expected] of queries) {
    test(`vraag aan de overheid voor ${municipality}`, () => {
        const clause = map.buildCreatorClause(municipality);
        assert.equal(decodeURIComponent(clause), expected);
        assert.doesNotMatch(clause, /["\s&#+]/, "these characters would break the URL");
    });
}

test("elke gemeente heeft een eigen historiebestand", () => {
    const paths = Object.keys(municipalities).map((name) => map.getHistoryPath(name, "2026-12"));
    assert.equal(new Set(paths).size, paths.length);
});

test("geen gemeente vangt met een gedeeltelijke naam ook een andere", () => {
    // The API matches a plain name partially: "Bergen" also finds "Bergen op Zoom". Compared here on whole words.
    const toWords = (name) =>
        " " +
        name
            .toLowerCase()
            .split(/[\s()-]+/)
            .filter(Boolean)
            .join(" ") +
        " ";
    for (const [name, data] of Object.entries(municipalities)) {
        if (data.creators) {
            continue;
        }
        const words = toWords(data.lookupName ?? name);
        const others = Object.keys(municipalities).filter(
            (other) => other !== name && toWords(municipalities[other].lookupName ?? other).includes(words)
        );
        assert.deepEqual(others, [], `${name} needs a "creators" list`);
    }
});
