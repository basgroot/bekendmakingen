// Tests how many markers a publication gets, and where (limitLocations, findUniquePosition).
// A publication carries every corner of its area, which can be thousands of points.
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs). The areas are drawn in meters, so the
// expected number of markers can be calculated by hand: one per 25 meters, at most 100, and
// a single one in the middle when the area is smaller than 50 meters.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const FUNCTION_NAMES = [
    "computeDistanceBetween",
    "createCoordinate",
    "findUniquePosition",
    "getCoveredArea",
    "limitLocations",
    "selectSpreadCoordinates"
];
const CONSTANT_NAMES = ["MARKER_MERGE_SIZE_METERS", "MARKER_SPACING_METERS", "MAX_MARKERS_PER_PUBLICATION"];
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");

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
const errors = [];
const { computeDistanceBetween, findUniquePosition, limitLocations } = runInThisContext(`(function (appState, console) {
${extractSource()}
return { computeDistanceBetween, findUniquePosition, limitLocations };
})`)(appState, { "error": (message) => errors.push(message), "warn": () => {} });

beforeEach(() => {
    appState.occupiedPositions = new Set();
    errors.length = 0;
});

const ORIGIN = { "lat": 52.1, "lng": 5.1 };
const METERS_PER_DEGREE = 111195; // Of latitude, on the sphere that map.js uses.

/**
 * Create a location at a distance from the origin.
 * @param {number} east Meters to the east.
 * @param {number} north Meters to the north.
 * @returns {string} Location, formatted as "lat lng".
 */
function place(east, north) {
    const lng = ORIGIN.lng + east / (METERS_PER_DEGREE * Math.cos((ORIGIN.lat * Math.PI) / 180));
    return ORIGIN.lat + north / METERS_PER_DEGREE + " " + lng;
}

/**
 * Create a straight line to the east.
 * @param {number} length Length in meters.
 * @param {number} count Number of points.
 * @returns {!Array<string>} Locations.
 */
function createLine(length, count) {
    return Array.from({ "length": count }, (_, i) => place((length * i) / (count - 1), 0));
}

/**
 * Write the coordinates as locations, to compare them with the input.
 * @param {!Array<!object>} coordinates Coordinates.
 * @returns {!Array<string>} Locations.
 */
function toLocations(coordinates) {
    return coordinates.map(({ lat, lng }) => lat + " " + lng);
}

/**
 * Measure how far an area reaches in one direction.
 * @param {!Array<string>} locations Locations.
 * @returns {{north: number, south: number, east: number, west: number}} Outer bounds.
 */
function getBounds(locations) {
    const lats = locations.map((location) => Number(location.split(" ")[0]));
    const lngs = locations.map((location) => Number(location.split(" ")[1]));
    return { "north": Math.max(...lats), "south": Math.min(...lats), "east": Math.max(...lngs), "west": Math.min(...lngs) };
}

test("afstand in meters, in beide richtingen", () => {
    assert.ok(Math.abs(computeDistanceBetween({ "lat": 52, "lng": 5 }, { "lat": 53, "lng": 5 }) - 111195) < 1);
    // A degree of longitude is shorter: 111195 * cos(60°).
    assert.ok(Math.abs(computeDistanceBetween({ "lat": 60, "lng": 5 }, { "lat": 60, "lng": 5.01 }) - 555.97) < 0.1);
    assert.equal(computeDistanceBetween(ORIGIN, ORIGIN), 0);
});

test("zonder locatie geen marker, en een adres krijgt er een", () => {
    assert.deepEqual(limitLocations([]), []);
    assert.deepEqual(limitLocations(["53.4704617995266 6.16666063806982"]), [{ "lat": 53.4704617995266, "lng": 6.16666063806982 }]);
});

test("onleesbare locatie wordt overgeslagen", () => {
    assert.deepEqual(limitLocations(["NaN NaN", "", "52.1 5.1", "52.1"]), [{ "lat": 52.1, "lng": 5.1 }]);
    assert.deepEqual(limitLocations(["NaN NaN"]), []);
});

test("perceel van 20 bij 30 meter krijgt een marker in het midden", () => {
    const markers = limitLocations([place(0, 0), place(20, 0), place(20, 30), place(0, 30)]);
    assert.equal(markers.length, 1);
    const [lat, lng] = place(10, 15).split(" ").map(Number);
    assert.ok(computeDistanceBetween(markers[0], { lat, lng }) < 0.01);
});

// [length in meters, number of points, number of markers]
// prettier-ignore
const lines = [
    [49, 2, 1], // Smaller than a marker icon
    [51, 2, 2],
    [5000, 2, 2], // Far apart, but there are only two points
    [100, 5, 4],
    [100, 3, 3], // Never more markers than points
    [1000, 501, 40],
    [2500, 501, 100],
    [10000, 4001, 100] // Upper bound
];

for (const [length, count, expected] of lines) {
    test(`lijn van ${length} meter met ${count} punten: ${expected} marker(s)`, () => {
        const locations = createLine(length, count);
        const markers = toLocations(limitLocations(locations));
        assert.equal(new Set(markers).size, markers.length, "no marker may be used twice");
        assert.equal(markers.length, expected);
        if (expected > 1) {
            assert.ok(
                markers.every((marker) => locations.includes(marker)),
                "markers belong on a point of the publication"
            );
        }
    });
}

test("markers staan verdeeld over de hele lijn", () => {
    const locations = createLine(2000, 1001);
    const markers = limitLocations(locations);
    for (const location of locations) {
        const [lat, lng] = location.split(" ").map(Number);
        const nearest = Math.min(...markers.map((marker) => computeDistanceBetween(marker, { lat, lng })));
        assert.ok(nearest <= 30, `the nearest marker is ${Math.round(nearest)} meters away`);
    }
});

test("de buitenste punten blijven staan bij een dicht getekend gebied met losse delen", () => {
    // A circle of 3000 points, with a single point far away on every side.
    const circle = Array.from({ "length": 3000 }, (_, i) => place(60 * Math.cos((i * Math.PI) / 1500), 60 * Math.sin((i * Math.PI) / 1500)));
    const outer = [place(3, 2000), place(1500, 7), place(-5, -1800), place(-2500, 1)];
    circle.splice(1501, 0, ...outer);
    const markers = toLocations(limitLocations(circle));
    assert.ok(markers.length <= 100);
    for (const location of outer) {
        assert.ok(markers.includes(location), `${location} has no marker`);
    }
    assert.deepEqual(getBounds(markers), getBounds(circle));
});

test("een klein gebied verliest hooguit de breedte van een marker", () => {
    // With two or three markers there is no room for all four outermost points.
    for (let length = 50; length <= 120; length += 1) {
        for (const height of [0, 5, 20]) {
            const locations = Array.from({ "length": 9 }, (_, i) => place((length * i) / 8, i % 2 === 0 ? 0 : height));
            const before = getBounds(locations);
            const after = getBounds(toLocations(limitLocations(locations)));
            const east = (before.east - after.east) * METERS_PER_DEGREE * Math.cos((ORIGIN.lat * Math.PI) / 180);
            const west = (after.west - before.west) * METERS_PER_DEGREE * Math.cos((ORIGIN.lat * Math.PI) / 180);
            assert.ok(Math.max(east, west) <= 50, `${length} by ${height} meters loses ${Math.round(Math.max(east, west))} meters`);
        }
    }
});

test("publicaties op hetzelfde adres krijgen elk een eigen plek, vlak bij elkaar", () => {
    const positions = Array.from({ "length": 25 }, () => findUniquePosition(ORIGIN));
    assert.deepEqual(positions[0], ORIGIN);
    assert.equal(new Set(positions.map(({ lat, lng }) => lat + "|" + lng)).size, 25);
    for (let i = 1; i < positions.length; i += 1) {
        const distance = computeDistanceBetween(positions[i - 1], positions[i]);
        assert.ok(distance > 1 && distance < 5, `marker moved ${distance} meters`);
    }
    assert.deepEqual(ORIGIN, { "lat": 52.1, "lng": 5.1 }, "the location itself must not change");
    assert.deepEqual(errors, []);
});

test("een andere locatie schuift niet op", () => {
    findUniquePosition(ORIGIN);
    assert.deepEqual(findUniquePosition({ "lat": 52.2, "lng": 5.1 }), { "lat": 52.2, "lng": 5.1 });
});
