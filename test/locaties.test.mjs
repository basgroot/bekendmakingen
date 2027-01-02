// Tests the provinces and water boards: which link opens them, how they are requested, their
// zoom level and marker. This uses the real locations.json.
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs).

import assert from "node:assert/strict";
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const FUNCTION_NAMES = [
    "activateClosestMunicipality",
    "addMunicipalityMarker",
    "addMunicipalityMarkersInView",
    "buildCreatorClause",
    "buildJointBodyClauses",
    "buildSourceClause",
    "clearMarkers",
    "computeDistanceBetween",
    "createCoordinate",
    "findUniquePosition",
    "getCoatOfArmsUrl",
    "getCoveredArea",
    "getHistoryPath",
    "getInitialMapSettings",
    "getInitialZoomLevel",
    "getLocationType",
    "getMapScale",
    "getMarkerLabel",
    "getMunicipalitiesByDistance",
    "getMunicipalityFromUrl",
    "getOriginToMunicipality",
    "getSources",
    "getStorageName",
    "getViewFilter",
    "hideActiveMunicipalityMarker",
    "limitLocations",
    "loadDataForMunicipality",
    "selectSpreadCoordinates",
    "setMarkerVisibility",
    "setMunicipalityMarkerImage",
    "updateCoatsOfArms",
    "updateFavicon"
];
const CONSTANT_NAMES = [
    "COAT_OF_ARMS_MIN_ZOOM",
    "COAT_OF_ARMS_VIEW_MARGIN",
    "FAVICON_SIZE",
    "FIRST_YEAR_IN_THIS_REPOSITORY",
    "JOINT_BODY_TYPE",
    "MARKER_MERGE_SIZE_METERS",
    "MARKER_SPACING_METERS",
    "MAX_MARKERS_PER_PUBLICATION",
    "MAX_RETRIES",
    "MUNICIPALITY_MARKER_CHUNK_SIZE",
    "MUNICIPALITY_MARKER_VIEW_MARGIN",
    "NATIONAL_BODIES",
    "ORGANISATION_CLAUSES"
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
const scheduled = []; // Functions passed to setTimeout
const browser = { URLSearchParams, "location": { "search": "" }, "setTimeout": (callback) => scheduled.push(callback) };
const requestedUrls = [];
const images = [];
const drawnBoxes = [];
const favicon = {};

/** Image that loads when the test says so. */
class FakeImage {
    naturalWidth = 0;

    constructor() {
        images.push(this);
    }

    addEventListener(type, listener) {
        this[type] = () => {
            Object.assign(this, type === "load" ? { "naturalWidth": 80, "naturalHeight": 40 } : {});
            listener();
        };
    }
}
const google = {
    "maps": {
        "LatLng": class {
            constructor(lat, lng) {
                Object.assign(this, { lat, lng });
            }
        }
    }
};
const map = runInThisContext(`(function (appState, globalThis, google, fetch, console, Image, document) {
const cdnHost = "https://cdn";
let originToMunicipalityCache = null;
const updateUrlForLocation = () => {};
const setLoadingIndicatorVisibility = () => {};
const loadData = () => {};
const createMarkerIcon = (src) => {
    const icon = { src };
    return { "classList": { "contains": () => false, "toggle": () => {} }, "getElementsByTagName": () => [icon] };
};
class AdvancedMarkerElement {
    constructor(options) {
        Object.assign(this, options);
    }
    addEventListener() {}
}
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
    { "debug": () => {}, "error": assert.fail, "log": () => {}, "warn": () => {} },
    FakeImage,
    {
        "createElement": () => ({ "getContext": () => ({ "drawImage": (image, ...box) => drawnBoxes.push(box) }), "toDataURL": () => "data:wapen" }),
        "querySelector": () => favicon
    }
);

beforeEach(() => {
    Object.assign(appState, {
        "activeMunicipality": "Hoorn",
        "hiddenMunicipality": "",
        "initialZoomLevel": 16,
        "initialZoomLevelRegion": 11,
        "isAddingMunicipalityMarkers": false,
        "map": {},
        "markersArray": [],
        "municipalities": locations,
        "municipalitiesWithoutMarker": Object.keys(locations),
        "municipalityMarkers": [],
        "occupiedPositions": new Set(),
        "requestPeriod": { "startDates": Object.fromEntries(Object.keys(locations).map((name) => [name, "2026-12-01"])) }
    });
    browser.location.search = "";
    requestedUrls.length = 0;
    images.length = 0;
    scheduled.length = 0;
    drawnBoxes.length = 0;
    Object.assign(favicon, { "href": "favicon.ico", "type": "image/x-icon" });
    appState.faviconMunicipality = null;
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
        appState.sources = [name];
        map.loadDataForMunicipality(name, 1);
    }
    assert.match(requestedUrls[0], / AND dt\.creator="Utrecht" AND w\.organisatietype any "gemeente deelgemeente" sortBy /);
    assert.match(requestedUrls[1], / AND \(dt\.creator=="Utrecht"\) AND w\.organisatietype==provincie sortBy /);
    assert.match(requestedUrls[2], /"Waterschap Regge en Dinkel" .*\) AND w\.organisatietype==waterschap sortBy /);
});

test("gemeente, provincie en waterschappen in één verzoek, elk met een eigen begindatum", () => {
    appState.sources = map.getSources("Utrecht");
    assert.deepEqual(appState.sources, [
        "Utrecht",
        "Provincie Utrecht",
        "Hoogheemraadschap De Stichtse Rijnlanden",
        "Waterschap Amstel, Gooi en Vecht"
    ]);
    assert.deepEqual(map.getSources("Provincie Utrecht"), ["Provincie Utrecht"]);
    appState.requestPeriod.startDates["Provincie Utrecht"] = "2026-11-20";
    map.loadDataForMunicipality("Utrecht", 1);
    const [url] = requestedUrls;
    assert.ok(
        url.includes(
            ' AND ((dt.available>=2026-12-01 AND dt.creator="Utrecht" AND w.organisatietype any "gemeente deelgemeente") OR (dt.available>=2026-11-20 AND (dt.creator=="Utrecht") AND w.organisatietype==provincie) OR ('
        ),
        url
    );
    // The joint and national bodies come last, from the day of the province to which they belong.
    assert.match(
        url,
        /organisatietype==waterschap\) OR \(dt\.available>=2026-11-20 AND \(w\.organisatietype=="regionaal samenwerkingsorgaan" OR dt\.creator=="Rijkswaterstaat" OR dt\.creator=="Inspectie Leefomgeving en Transport" OR dt\.creator=="Ministerie van Infrastructuur en Waterstaat" OR dt\.creator=="Ministerie van Onderwijs, Cultuur en Wetenschap" OR dt\.creator=="Autoriteit Nucleaire Veiligheid en Stralingsbescherming"\)\)\) sortBy /
    );
});

test("historiebestand van een provincie en een waterschap", () => {
    assert.equal(map.getHistoryPath("Provincie Utrecht", "2026-11"), "/history/2026/provincie-utrecht-2026-11.json");
    assert.equal(
        decodeURIComponent(map.getHistoryPath("Waterschap Amstel, Gooi en Vecht", "2026-11")),
        "/history/2026/waterschap-amstel,-gooi-en-vecht-2026-11.json"
    );
});

test("de locatie van de bezoeker kiest altijd een gemeente", () => {
    for (const [, { center }] of regions) {
        map.activateClosestMunicipality(center);
        assert.equal(map.getLocationType(appState.activeMunicipality), "gemeente");
    }
});

test("tekst op de marker", () => {
    // prettier-ignore
    const labels = {
        "Bergen (Limburg)": "Bergen (Limburg)",
        "Provincie Noord-Holland": "Provincie\nNoord-Holland",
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

test("elke locatie heeft een wapen, en er zijn geen andere", () => {
    const files = readdirSync(new URL("../img/wapens/", import.meta.url));
    const expected = Object.values(locations).map((data) => `${data.code.toLowerCase()}.webp`);
    assert.deepEqual(files.sort(), expected.sort());
});

/**
 * Create a marker of a municipality, province or water board, as in addMunicipalityMarker.
 * @param {string} municipalityName Key in locations.json.
 * @param {boolean} isOnMap False for the active municipality, whose marker is hidden.
 * @returns {{markerObject: object, icon: {src: string}, classes: Set<string>}} Marker, its image and its CSS classes.
 */
function createMunicipalityMarker(municipalityName, isOnMap = true) {
    const iconUrl = `https://cdn/img/${locations[municipalityName].type}.png`;
    const icon = { "src": iconUrl };
    const classes = new Set();
    const classList = {
        "contains": (name) => classes.has(name),
        "toggle": (name, isOn) => (isOn ? classes.add(name) : classes.delete(name))
    };
    const content = { classList, "getElementsByTagName": () => [icon] };
    const markerObject = { municipalityName, iconUrl, "coatOfArms": null, "marker": { content, "map": isOnMap ? appState.map : null } };
    appState.municipalityMarkers.push(markerObject);
    return { markerObject, icon, classes };
}

/**
 * Show a part of the map.
 * @param {number} zoom Zoom level.
 * @param {string} name Location in the middle of the view.
 * @returns {void}
 */
function showMap(zoom, name) {
    const { lat, lng } = locations[name].center;
    const bounds = { "north": lat + 0.1, "south": lat - 0.1, "east": lng + 0.1, "west": lng - 0.1 };
    Object.assign(appState.map, { "getBounds": () => ({ "toJSON": () => bounds }), "getZoom": () => zoom });
    map.updateCoatsOfArms();
}

test("alleen wapens in beeld worden geladen, en maar één keer", () => {
    const alkmaar = createMunicipalityMarker("Alkmaar");
    createMunicipalityMarker("Maastricht");
    createMunicipalityMarker("Heiloo", false);
    showMap(9, "Alkmaar");
    assert.equal(images.length, 0);
    showMap(10, "Alkmaar");
    showMap(11, "Alkmaar");
    assert.deepEqual(
        images.map((image) => image.src),
        ["https://cdn/img/wapens/gm0361.webp"]
    );
    assert.equal(alkmaar.icon.src, "https://cdn/img/gemeente.png"); // Until the image is there, or when it is missing
    images[0].load();
    assert.equal(alkmaar.icon.src, images[0].src);
    assert.deepEqual([...alkmaar.classes], ["coatOfArms", "coatOfArms-gemeente"]);
});

test("uitgezoomd komt het gewone icoon terug, ook als het wapen dan pas binnen is", () => {
    const { icon, classes } = createMunicipalityMarker("Provincie Utrecht");
    showMap(11, "Provincie Utrecht");
    showMap(9, "Provincie Utrecht");
    images[0].load();
    assert.equal(icon.src, "https://cdn/img/provincie.png");
    showMap(10, "Provincie Utrecht");
    assert.equal(icon.src, images[0].src);
    showMap(9, "Provincie Utrecht");
    assert.equal(icon.src, "https://cdn/img/provincie.png");
    assert.equal(classes.size, 0);
    assert.equal(images.length, 1);
});

test("het wapen van de geopende gemeente is het favicon", () => {
    map.updateFavicon();
    map.updateFavicon();
    assert.equal(images.length, 1);
    assert.equal(images[0].src, "https://cdn/img/wapens/gm0405.webp");
    assert.equal(favicon.href, "favicon.ico");
    images[0].load();
    assert.deepEqual(favicon, { "href": "data:wapen", "type": "image/png" });
    assert.deepEqual(drawnBoxes, [[0, 16, 64, 32]]); // Not stretched

    appState.activeMunicipality = "Provincie Utrecht";
    map.updateFavicon();
    images[1].error();
    assert.deepEqual(favicon, { "href": "favicon.ico", "type": "image/x-icon" });
});

test("een favicon dat te laat binnenkomt, wordt niet meer getoond", () => {
    map.updateFavicon();
    appState.activeMunicipality = "Alkmaar";
    map.updateFavicon();
    images[1].load();
    favicon.href = "data:alkmaar";
    images[0].load();
    assert.equal(favicon.href, "data:alkmaar");
});

test("geen wapens zolang de kaart nog niet getekend is", () => {
    createMunicipalityMarker("Alkmaar");
    appState.map.getBounds = () => undefined;
    map.updateCoatsOfArms();
    assert.equal(images.length, 0);
});

const getMarkerNames = () => appState.municipalityMarkers.map((markerObject) => markerObject.municipalityName);

test("alleen locaties in of vlak bij beeld krijgen een marker, en maar één keer", () => {
    showMap(13, "Alkmaar");
    map.addMunicipalityMarkersInView();
    while (scheduled.length > 0) {
        scheduled.shift()();
    }
    const names = getMarkerNames();
    assert.ok(names.includes("Alkmaar"));
    assert.ok(names.includes("Heiloo"));
    assert.ok(!names.includes("Maastricht"));
    map.addMunicipalityMarkersInView();
    assert.deepEqual(getMarkerNames(), names);
    assert.equal(appState.municipalitiesWithoutMarker.length + names.length, Object.keys(locations).length);

    showMap(13, "Maastricht");
    map.addMunicipalityMarkersInView();
    assert.ok(getMarkerNames().includes("Maastricht"));
});

test("uitgezoomd komen alle markers er in groepjes bij, ook als de kaart intussen beweegt", () => {
    const bounds = { "north": 54, "south": 50, "east": 8, "west": 3 };
    Object.assign(appState.map, { "getBounds": () => ({ "toJSON": () => bounds }), "getZoom": () => 7 });
    map.addMunicipalityMarkersInView();
    const chunkSize = getMarkerNames().length;
    assert.ok(chunkSize > 0 && chunkSize <= 20, `${chunkSize} markers at once`);
    map.addMunicipalityMarkersInView(); // The next "idle" of the map does not start a second series
    assert.equal(getMarkerNames().length, chunkSize);
    assert.equal(scheduled.length, 1);
    while (scheduled.length > 0) {
        scheduled.shift()();
    }
    assert.deepEqual(getMarkerNames().sort(), Object.keys(locations).sort());
    assert.equal(images.length, 0);
});

test("zonder kaartbeeld komen er nog geen markers", () => {
    appState.map.getBounds = () => undefined;
    map.addMunicipalityMarkersInView();
    assert.equal(appState.municipalityMarkers.length, 0);
});

test("de marker van de geopende gemeente blijft verborgen, ook als hij later wordt gemaakt", () => {
    const isOnMap = (name) => appState.municipalityMarkers.find((markerObject) => markerObject.municipalityName === name).marker.map !== null;
    appState.activeMunicipality = "Alkmaar";
    map.hideActiveMunicipalityMarker();
    showMap(13, "Alkmaar");
    map.addMunicipalityMarkersInView();
    while (scheduled.length > 0) {
        scheduled.shift()();
    }
    assert.ok(!isOnMap("Alkmaar"));
    assert.ok(isOnMap("Heiloo"));
    map.clearMarkers("Heiloo");
    assert.ok(isOnMap("Alkmaar"));
    assert.ok(!isOnMap("Heiloo"));
});

/**
 * The box of a marker on the map in pixels, with an estimate of its label on the safe side. The
 * bottom of the marker (61 pixels) is on the position; the label starts 44 pixels from its top (see
 * .coatOfArms in map.css) and sticks out below it.
 * @param {string} name Key in locations.json.
 * @param {number} zoom Zoom level.
 * @returns {{x: number, width: number, top: number, bottom: number}} Middle, width, top and bottom of the box.
 */
function getBox(name, zoom) {
    const { center, marker = center } = locations[name];
    const world = 256 * 2 ** zoom;
    const lat = (marker.lat * Math.PI) / 180;
    const label = map.getMarkerLabel(name);
    const parts = label.split(label.includes("\n") ? "\n" : /[ -]/); // Labels wrap here
    const y = ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * world;
    return {
        "x": ((marker.lng + 180) / 360) * world,
        "width": Math.max(50, 8.5 * Math.max(...parts.map((part) => part.length))),
        "top": y - 61,
        "bottom": y - 61 + Math.max(61, 44 + 15 * parts.length)
    };
}

test("markers van provincies en waterschappen overlappen nergens mee vanaf zoomniveau 11", () => {
    const zoom = 11; // Below this level, municipalities overlap each other as well
    const boxes = Object.keys(locations).map((name) => [name, getBox(name, zoom)]);
    for (const [name] of regions) {
        const box = getBox(name, zoom);
        const overlapping = boxes.filter(
            ([other, { x, width, top, bottom }]) =>
                other !== name && Math.abs(box.x - x) < (box.width + width) / 2 && box.top < bottom && top < box.bottom
        );
        assert.deepEqual(overlapping, [], `${name} needs another "marker" position`);
    }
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

/**
 * Is a position inside the boundary of a municipality?
 * @param {object} boundary GeoJSON MultiPolygon; holes are rings too, so every crossed line counts.
 * @param {{lat: number, lng: number}} position Position.
 * @returns {boolean} True when the position is inside.
 */
function isInside(boundary, { lat, lng }) {
    const crossings = boundary.coordinates.flat().flatMap((ring) =>
        ring.slice(1).filter(([lng2, lat2], index) => {
            const [lng1, lat1] = ring[index];
            return lat1 > lat !== lat2 > lat && lng < lng1 + ((lat - lat1) / (lat2 - lat1)) * (lng2 - lng1);
        })
    );
    return crossings.length % 2 === 1;
}

test("elke gemeente heeft een provincie, waterschappen en een grens", () => {
    const files = [];
    for (const [name, data] of Object.entries(locations)) {
        if (data.type !== "gemeente") {
            assert.ok(!("province" in data) && !("waterBoards" in data), name);
            continue;
        }
        assert.equal(locations[data.province]?.type, "provincie", `${name}: ${data.province}`);
        assert.ok(data.waterBoards.length > 0, name);
        for (const waterBoard of data.waterBoards) {
            assert.equal(locations[waterBoard]?.type, "waterschap", `${name}: ${waterBoard}`);
        }
        const file = `${(data.lookupName ?? name).toLowerCase().replaceAll(" ", "-")}.json`; // Same name as in history/
        files.push(file);
        const boundary = JSON.parse(readFileSync(new URL(`../boundaries/${encodeURIComponent(file)}`, import.meta.url), "utf8"));
        assert.equal(boundary.type, "MultiPolygon");
        assert.ok(isInside(boundary, data.center), `${name}: center outside boundary`);
    }
    // A dissolved municipality has no file
    assert.deepEqual(readdirSync(new URL("../boundaries/", import.meta.url)).sort(), files.sort());
});

test("gemeente in meer waterschappen, en een grens na een fusie", () => {
    assert.deepEqual(locations.Amsterdam.waterBoards, [
        "Waterschap Amstel, Gooi en Vecht",
        "Hoogheemraadschap Hollands Noorderkwartier",
        "Hoogheemraadschap van Rijnland"
    ]);
    const boundary = JSON.parse(readFileSync(new URL("../boundaries/hilversum.json", import.meta.url), "utf8"));
    assert.ok(isInside(boundary, { "lat": 52.2, "lng": 5.08 }), "Loosdrecht was part of Wijdemeren");
    assert.ok(!isInside(boundary, locations.Hoorn.center));
});
