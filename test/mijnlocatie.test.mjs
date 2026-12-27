// Tests the button "Mijn locatie", and that opening the map never asks for permission. This uses the
// real locations.json and boundaries.
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const FUNCTION_NAMES = [
    "activateClosestMunicipality",
    "computeDistanceBetween",
    "getDevicePosition",
    "getInitialZoomLevel",
    "getLocationAndLoadData",
    "getLocationType",
    "getMunicipalitiesByDistance",
    "getMunicipalityAtPosition",
    "getSources",
    "getStorageName",
    "isDevicePositionAllowed",
    "isInsideArea",
    "loadBoundary",
    "showDeviceLocation"
];
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const locations = JSON.parse(readFileSync(new URL("../locations.json", import.meta.url), "utf8"));
const HOORN = { "lat": 52.6424, "lng": 5.0602 };
const LOOSDRECHT = { "lat": 52.2, "lng": 5.08 }; // In Hilversum, since a merger
const BRUSSELS = { "lat": 50.8467, "lng": 4.3525 };

/**
 * Collect the source of the functions under test from map.js.
 * @returns {string} Source code.
 */
function extractFunctions() {
    const found = new Map();
    const queue = [parse(source, { "ecmaVersion": "latest", "range": true })];
    while (queue.length > 0) {
        const node = queue.pop();
        if (node.type === "FunctionDeclaration" && FUNCTION_NAMES.includes(node.id.name)) {
            found.set(node.id.name, source.slice(...node.range));
        }
        queue.push(
            ...Object.values(node)
                .flat()
                .filter((child) => typeof child?.type === "string")
        );
    }
    assert.deepEqual([...found.keys()].sort(), FUNCTION_NAMES);
    return [...found.values()].join("\n");
}

const createMap = runInThisContext(
    `(function (appState, navigator, document, console, getData, loadData, showToast, isLocationInUrl, internalInitMap, getLocationByIp) {
${extractFunctions()}
return { getLocationAndLoadData, getMunicipalityAtPosition, showDeviceLocation };
})`
);

let appState;
let calls;
let device; // What the browser and the visitor do
let isBoundaryAvailable;
let isMunicipalityInUrl;
let map;

beforeEach(() => {
    calls = [];
    device = { "permission": "prompt", "position": HOORN };
    isBoundaryAvailable = true;
    isMunicipalityInUrl = false;
    const combobox = { "value": "Amsterdam" };
    appState = {
        "activeMunicipality": "Amsterdam",
        "initialZoomLevel": 16,
        "initialZoomLevelRegion": 11,
        "municipalities": locations,
        "map": {
            "getZoom": () => 14,
            "setZoom": (zoom) => calls.push(`zoom ${zoom}`),
            "setCenter": ({ lat, lng }) => calls.push(`center ${lat} ${lng}`)
        }
    };
    const navigator = {
        "permissions": { "query": async () => ({ "state": device.permission }) },
        "geolocation": {
            "getCurrentPosition": (found, failed) => {
                calls.push("position requested");
                if (device.position === null) {
                    failed(new Error("User denied Geolocation"));
                } else {
                    found({ "coords": { "latitude": device.position.lat, "longitude": device.position.lng } });
                }
            }
        }
    };
    map = createMap(
        appState,
        navigator,
        { "getElementById": () => combobox },
        { "log": () => {} },
        async (path) => {
            if (!isBoundaryAvailable) {
                throw new Error("HTTP 404");
            }
            // getStorageName may encode the name for use in a link
            return JSON.parse(readFileSync(new URL(`..${encodeURI(decodeURIComponent(path))}`, import.meta.url), "utf8"));
        },
        () => {
            appState.activeMunicipality = combobox.value;
            calls.push(`load ${combobox.value}`);
        },
        (message) => calls.push(message),
        () => isMunicipalityInUrl,
        () => calls.push(`open ${appState.activeMunicipality}`),
        () => calls.push("location by IP")
    );
});

/**
 * Open the map and wait until it knows where.
 * @returns {Promise<void>} Resolves when the map opened, or uses the IP address.
 */
async function openMap() {
    map.getLocationAndLoadData();
    while (!calls.some((call) => call.startsWith("open ") || call === "location by IP")) {
        await new Promise((resolve) => globalThis.setTimeout(resolve, 5));
    }
}

test("openen vraagt niet om toestemming", async () => {
    for (const permission of ["prompt", "denied"]) {
        calls.length = 0;
        device.permission = permission;
        await openMap();
        assert.deepEqual(calls, ["location by IP"]);
    }
});

test("openen gebruikt toestemming die eerder is gegeven", async () => {
    device.permission = "granted";
    await openMap();
    assert.deepEqual(calls, ["position requested", "open Hoorn"]);
});

test("openen valt terug op het IP-adres als het apparaat geen positie heeft", async () => {
    device = { "permission": "granted", "position": null };
    await openMap();
    assert.deepEqual(calls, ["position requested", "location by IP"]);
});

test("een gemeente in het adres gaat voor", async () => {
    device.permission = "granted";
    isMunicipalityInUrl = true;
    await openMap();
    assert.deepEqual(calls, ["open Amsterdam"]);
});

test("de knop opent de gemeente en gaat naar de bezoeker", async () => {
    await map.showDeviceLocation();
    assert.deepEqual(calls, ["position requested", "load Hoorn", "zoom 16", "center 52.6424 5.0602"]);
});

test("de knop laadt de gemeente die al open is niet opnieuw", async () => {
    appState.activeMunicipality = "Hoorn";
    await map.showDeviceLocation();
    assert.deepEqual(calls, ["position requested", "zoom 16", "center 52.6424 5.0602"]);
});

test("de knop toont een melding zonder positie, en buiten Nederland", async () => {
    device.position = null;
    await map.showDeviceLocation();
    device.position = BRUSSELS;
    await map.showDeviceLocation();
    assert.deepEqual(calls, [
        "position requested",
        "Uw locatie is niet beschikbaar",
        "position requested",
        "Uw locatie ligt niet in een Nederlandse gemeente"
    ]);
});

test("de grens telt, niet het dichtstbijzijnde middelpunt", async () => {
    assert.equal(await map.getMunicipalityAtPosition(LOOSDRECHT), "Hilversum");
    isBoundaryAvailable = false;
    assert.notEqual(await map.getMunicipalityAtPosition(LOOSDRECHT), null);
});

test("het middelpunt van elke gemeente ligt in die gemeente", async () => {
    for (const [name, { type, center }] of Object.entries(locations)) {
        if (type === "gemeente") {
            assert.equal(await map.getMunicipalityAtPosition(center), name);
        }
    }
});
