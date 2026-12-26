// Tests the provinces and water boards: which link opens them, how they are requested, their
// zoom level and marker. This uses the real locations.json.
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const FUNCTION_NAMES = [
    "activateClosestMunicipality",
    "buildCreatorClause",
    "computeDistanceBetween",
    "createCoordinate",
    "findUniquePosition",
    "getCoveredArea",
    "getHistoryPath",
    "getInitialMapSettings",
    "getInitialZoomLevel",
    "getLocationType",
    "getMapScale",
    "getMarkerLabel",
    "getMunicipalityFromUrl",
    "getOriginToMunicipality",
    "isMunicipalityMarkerVisible",
    "limitLocations",
    "loadDataForMunicipality",
    "selectSpreadCoordinates",
    "setMarkerVisibility",
    "updateRegionMarkers"
];
const CONSTANT_NAMES = [
    "MARKER_MERGE_SIZE_METERS",
    "MARKER_SPACING_METERS",
    "MAX_MARKERS_PER_PUBLICATION",
    "MAX_RETRIES",
    "ORGANISATION_CLAUSES",
    "REGION_MARKER_ZOOM"
];
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const locations = JSON.parse(readFileSync(new URL("../locations.json", import.meta.url), "utf8"));
const regions = Object.entries(locations).filter(([, data]) => data.type !== "gemeente");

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
const browser = { URLSearchParams, "location": { "search": "" } };
const requestedUrls = [];
const google = {
    "maps": {
        "LatLng": class {
            constructor(lat, lng) {
                Object.assign(this, { lat, lng });
            }
        }
    }
};
const map = runInThisContext(`(function (appState, globalThis, google, fetch, console) {
let originToMunicipalityCache = null;
const updateUrlForLocation = () => {};
const setLoadingIndicatorVisibility = () => {};
${extractSource()}
return { ${FUNCTION_NAMES.join(", ")} };
})`)(
    appState,
    browser,
    google,
    (url) => {
        requestedUrls.push(decodeURIComponent(url));
        return new Promise(() => {});
    },
    { "debug": () => {}, "error": assert.fail, "log": () => {}, "warn": () => {} }
);

beforeEach(() => {
    Object.assign(appState, {
        "activeMunicipality": "Hoorn",
        "hiddenMunicipality": "",
        "initialZoomLevel": 16,
        "initialZoomLevelRegion": 11,
        "isRegionVisible": false,
        "map": {},
        "municipalities": locations,
        "municipalityMarkers": [],
        "occupiedPositions": new Set(),
        "requestPeriod": { "startDateString": "2026-12-01" }
    });
    browser.location.search = "";
    requestedUrls.length = 0;
});

// [name in the link, location]
// prettier-ignore
const links = [
    ["Utrecht", "Utrecht"], // The municipality, also for existing links
    ["Groningen", "Groningen"],
    ["Provincie Utrecht", "Provincie Utrecht"],
    ["provincie groningen", "Provincie Groningen"],
    ["Limburg", "Provincie Limburg"],
    ["Waterschap Limburg", "Waterschap Limburg"],
    ["Friesland", "Provincie Fryslân"], // Old name
    ["Waterschap Groot Salland", "Waterschap Drents Overijsselse Delta"], // Merged
    ["Hoogheemraadschap Amstel, Gooi en Vecht", "Waterschap Amstel, Gooi en Vecht"],
    ["Zeeland", "Maashorst"] // A village, and a former municipality
];

for (const [name, expected] of links) {
    test(`?in=${name} opent ${expected}`, () => {
        assert.equal(map.getMunicipalityFromUrl(name), expected);
    });
}

test("elke provincie en elk waterschap opent zichzelf", () => {
    assert.equal(regions.filter(([, { type }]) => type === "provincie").length, 12);
    assert.equal(regions.filter(([, { type }]) => type === "waterschap").length, 21);
    for (const [name] of regions) {
        assert.equal(map.getMunicipalityFromUrl(name.toLowerCase()), name);
    }
});

// [link, zoom level]
// prettier-ignore
const zoomLevels = [
    ["?in=Utrecht", 16],
    ["?in=Provincie+Utrecht", 11],
    ["?in=Provincie+Utrecht&zoom=10.5&center=52.1%2C5.1", 10.5],
    ["?in=Provincie+Utrecht&zoom=17&center=52.1%2C5.1", 17],
    ["?in=Provincie+Utrecht&zoom=9&center=52.1%2C5.1", 11], // Too many markers in view
    ["?in=Utrecht&zoom=11&center=52.1%2C5.1", 16]
];

for (const [search, expected] of zoomLevels) {
    test(`zoomniveau van ${search}`, () => {
        browser.location.search = search;
        assert.equal(map.getInitialMapSettings().zoomLevel, expected);
    });
}

test("de overheidslaag scheidt gemeente en provincie met dezelfde naam", () => {
    for (const name of ["Utrecht", "Provincie Utrecht", "Waterschap Vechtstromen"]) {
        map.loadDataForMunicipality(name, 1);
    }
    assert.match(requestedUrls[0], / AND dt\.creator="Utrecht" AND w\.organisatietype any "gemeente deelgemeente" sortBy /);
    assert.match(requestedUrls[1], / AND \(dt\.creator=="Utrecht"\) AND w\.organisatietype==provincie sortBy /);
    assert.match(requestedUrls[2], /"Waterschap Regge en Dinkel" .*\) AND w\.organisatietype==waterschap sortBy /);
});

test("historiebestand van een provincie en een waterschap", () => {
    appState.activeMunicipality = "Provincie Utrecht";
    assert.equal(map.getHistoryPath("2026-11"), "/history/2026/provincie-utrecht-2026-11.json");
    appState.activeMunicipality = "Waterschap Amstel, Gooi en Vecht";
    assert.equal(decodeURIComponent(map.getHistoryPath("2026-11")), "/history/2026/waterschap-amstel,-gooi-en-vecht-2026-11.json");
});

test("de locatie van de bezoeker kiest altijd een gemeente", () => {
    for (const [, { center }] of regions) {
        map.activateClosestMunicipality(center);
        assert.equal(map.getLocationType(appState.activeMunicipality), "gemeente");
    }
});

test("korte tekst op de marker", () => {
    // prettier-ignore
    const labels = {
        "Bergen (Limburg)": "Bergen (Limburg)",
        "Provincie Noord-Holland": "Noord-Holland",
        "Waterschap De Dommel": "De Dommel",
        "Hoogheemraadschap van Delfland": "Delfland",
        "Hoogheemraadschap De Stichtse Rijnlanden": "De Stichtse Rijnlanden",
        "Wetterskip Fryslân": "Fryslân"
    };
    for (const [name, label] of Object.entries(labels)) {
        assert.equal(map.getMarkerLabel(name), label);
    }
});

test("elk type heeft een icoon", () => {
    for (const type of new Set(Object.values(locations).map((data) => data.type))) {
        assert.ok(existsSync(new URL(`../img/${type}.png`, import.meta.url)), type);
    }
});

/**
 * The box of a marker on the map in pixels, with an estimate of its label on the safe side.
 * @param {string} name Key in locations.json.
 * @param {number} zoom Zoom level.
 * @returns {{x: number, y: number, width: number, height: number}} Middle and size of the box.
 */
function getBox(name, zoom) {
    const { center, marker = center } = locations[name];
    const world = 256 * 2 ** zoom;
    const lat = (marker.lat * Math.PI) / 180;
    const parts = map.getMarkerLabel(name).split(/[ -]/); // Labels wrap here
    return {
        "x": ((marker.lng + 180) / 360) * world,
        "y": ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * world,
        "width": Math.max(50, 8.5 * Math.max(...parts.map((part) => part.length))),
        "height": Math.max(61, 18 * parts.length)
    };
}

test("markers van provincies en waterschappen overlappen nergens mee", () => {
    const zoom = Number(source.match(/REGION_MARKER_ZOOM = ([\d.]+)/)[1]);
    const boxes = Object.keys(locations).map((name) => [name, getBox(name, zoom)]);
    for (const [name] of regions) {
        const box = getBox(name, zoom);
        const overlapping = boxes.filter(
            ([other, { x, y, width, height }]) =>
                other !== name && Math.abs(box.x - x) < (box.width + width) / 2 && Math.abs(box.y - y) < (box.height + height) / 2
        );
        assert.deepEqual(overlapping, [], `${name} needs another "marker" position`);
    }
});

test("markers van provincies en waterschappen verdwijnen bij uitzoomen", () => {
    appState.hiddenMunicipality = "Provincie Utrecht"; // Its publications are shown
    appState.municipalityMarkers = ["Hoorn", "Provincie Utrecht", "Waterschap Limburg"].map((municipalityName) => ({
        municipalityName,
        "marker": { "map": municipalityName === "Hoorn" ? appState.map : null }
    }));
    const getVisible = () => appState.municipalityMarkers.filter(({ marker }) => marker.map !== null).map(({ municipalityName }) => municipalityName);
    map.updateRegionMarkers(11);
    assert.deepEqual(getVisible(), ["Hoorn", "Waterschap Limburg"]);
    map.updateRegionMarkers(10.9);
    assert.deepEqual(getVisible(), ["Hoorn"]);
});

test("uitgezoomd minder markers per gebied, en verder uit elkaar", () => {
    const line = Array.from({ "length": 200 }, (_, index) => `${52 + index * 0.0005} 5.1`); // 11 km
    assert.equal(map.limitLocations(line).length, 100);
    const scale = map.getMapScale("Provincie Utrecht");
    assert.equal(map.getMapScale("Utrecht"), 1);
    assert.equal(map.limitLocations(line, scale).length, 14);
    const { center } = locations["Provincie Utrecht"];
    map.findUniquePosition(center, scale);
    const distance = map.computeDistanceBetween(center, map.findUniquePosition(center, scale));
    assert.ok(distance > 50 && distance < 100, `${distance} m`);
});
