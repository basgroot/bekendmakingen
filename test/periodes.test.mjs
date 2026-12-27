// Tests which period the map loads: the history files that are fetched, and the day from
// which the live API takes over. A mistake there leaves out days without any error message.
//
// The functions are cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { beforeEach, mock, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

// The map works with local dates, so the changes to and from summer time matter.
process.env.TZ = "Europe/Amsterdam";

const FUNCTION_NAMES = [
    "addLeadingZero",
    "appendPublication",
    "configurePeriods",
    "createCoordinate",
    "determineRequestPeriod",
    "formatDate",
    "formatMonth",
    "getDaysPassed",
    "getDistanceToOutline",
    "getHistoryPath",
    "getLiveStartDate",
    "getPublicationsFromHistory",
    "getSources",
    "getStorageName",
    "limitToMunicipality",
    "loadBoundary",
    "getPublicationKey",
    "isHistoricalPeriod",
    "isInsideArea",
    "isMarkerVisible",
    "loadRecentPublications",
    "removeDistantLocations",
    "setBoundary",
    "setPublications"
];
const DAY = 24 * 60 * 60 * 1000;
const RECENT_DAYS = 42;
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const periodsJson = JSON.parse(readFileSync(new URL("../periods.json", import.meta.url), "utf8"));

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
// Replaces everything loadRecentPublications() needs from the browser and the network.
const page = {
    "addMarkers": () => {},
    "console": { "error": () => {}, "log": () => {} },
    "getData": null,
    "hideActiveMunicipalityMarker": () => {},
    "loadDataForMunicipality": null,
    "setLoadingIndicatorVisibility": () => {},
    "showError": (message) => assert.fail(message),
    "updateRecentPublications": () => {}
};
const [firstYear] = source.match(/const FIRST_YEAR_IN_THIS_REPOSITORY = \d+;/);
const map = runInThisContext(`(function (appState, page) {
const { addMarkers, console, hideActiveMunicipalityMarker, setLoadingIndicatorVisibility, showError, updateRecentPublications } = page;
const getData = (path) => page.getData(path);
const loadDataForMunicipality = (municipality) => page.loadDataForMunicipality(municipality);
const MAX_METERS_OUTSIDE_MUNICIPALITY = 10000;
${firstYear}
${extractFunctions()}
return { ${FUNCTION_NAMES.join(", ")} };
})`)(appState, page);

beforeEach(() => {
    Object.assign(appState, {
        "activeMunicipality": "Hoorn",
        "boundaryBox": null,
        "isHistoryActive": false,
        "loadedUrlDocs": new Set(),
        "municipalities": { "Den Haag": { "lookupName": "'s-Gravenhage" }, "Hoorn": {}, "Súdwest-Fryslân": {}, "De Ronde Venen": {} },
        "publicationsArray": [],
        "recentDays": RECENT_DAYS,
        "requestPeriod": {}
    });
});

/**
 * Run a function while the clock shows another moment.
 * @param {string} now Local date and time in the Netherlands.
 * @param {!Function} callback Function to run.
 * @returns {*} Result of the callback; a promise is awaited before the clock is reset.
 */
async function at(now, callback) {
    mock.timers.enable({ "apis": ["Date"], "now": new Date(now) });
    try {
        return await callback();
    } finally {
        mock.timers.reset();
    }
}

/**
 * List all calendar days in a range.
 * @param {string} first First day, formatted as "YYYY-MM-DD".
 * @param {string} last Last day.
 * @returns {!Array<string>} Days.
 */
function listDays(first, last) {
    const days = [];
    for (let time = Date.parse(first); time <= Date.parse(last); time += DAY) {
        days.push(new Date(time).toISOString().slice(0, 10));
    }
    return days;
}

/**
 * Move a calendar day.
 * @param {string} day Day, formatted as "YYYY-MM-DD".
 * @param {number} count Number of days to add.
 * @returns {string} The other day.
 */
function shiftDay(day, count) {
    return new Date(Date.parse(day) + count * DAY).toISOString().slice(0, 10);
}

/**
 * Open the map on a given day, for a municipality with one publication per day.
 * @param {string} today Current day.
 * @param {string} updatedThrough Last day in the history files.
 * @param {!Array<string>} missingMonths Months of which the history file cannot be loaded.
 * @returns {!Promise<{start: string, days: !Array<string>}>} Start of the live request, and the days from history and live together.
 */
async function openMap(today, updatedThrough, missingMonths = []) {
    return await at(today + "T09:30:00", async () => {
        page.getData = async (path) => {
            const month = /(\d{4}-\d{2})\.json$/.exec(path)[1];
            const days = listDays(month + "-01", updatedThrough).filter((day) => day.startsWith(month));
            if (missingMonths.includes(month) || days.length === 0) {
                throw new Error("404");
            }
            // The history files hold UTC midnight.
            return { "publications": days.map((day) => ({ "date": day + "T00:00:00.000Z", "urlDoc": day })) };
        };
        const start = await new Promise((resolve) => {
            page.loadDataForMunicipality = () => resolve(appState.requestPeriod.startDates.Hoorn);
            map.determineRequestPeriod();
            map.loadRecentPublications("Hoorn");
        });
        const days = new Set([...appState.publicationsArray.map(({ urlDoc }) => urlDoc), ...listDays(start, today)]);
        return { start, "days": [...days].sort() };
    });
}

// [today, first day, history files]
// prettier-ignore
const windows = [
    ["2026-12-19", "2026-11-07", ["2026-11", "2026-12"]],
    ["2026-12-31", "2026-11-19", ["2026-11", "2026-12"]],
    ["2027-01-01", "2026-11-20", ["2026-11", "2026-12", "2027-01"]],
    ["2027-01-11", "2026-11-30", ["2026-11", "2026-12", "2027-01"]],
    ["2027-01-12", "2026-12-01", ["2026-12", "2027-01"]],
    ["2027-03-01", "2027-01-18", ["2027-01", "2027-02", "2027-03"]],
    ["2027-03-31", "2027-02-17", ["2027-02", "2027-03"]], // Summer time, and a day February does not have
    ["2027-11-01", "2027-09-20", ["2027-09", "2027-10", "2027-11"]], // Back to winter time
    ["2028-02-29", "2028-01-18", ["2028-01", "2028-02"]],
    ["2028-03-01", "2028-01-19", ["2028-01", "2028-02", "2028-03"]]
];

for (const [today, first, files] of windows) {
    for (const time of ["00:00:00", "23:59:59"]) {
        test(`periode op ${today} om ${time}`, async () => {
            await at(`${today}T${time}`, () => map.determineRequestPeriod());
            assert.equal(appState.requestPeriod.startDateString, first);
            assert.deepEqual(appState.requestPeriod.historyFiles, files);
        });
    }
}

test("geen enkele dag ontbreekt, ook niet rond de jaarwisseling en een schrikkeldag", async () => {
    for (const today of listDays("2026-12-15", "2028-03-31")) {
        // The update workflow runs every three days; a week is a run that was skipped.
        for (const delay of [0, 1, 3, 7]) {
            const { days } = await openMap(today, shiftDay(today, -delay));
            assert.deepEqual(days, listDays(shiftDay(today, -RECENT_DAYS), today), `opened on ${today}, history ${delay} days old`);
        }
    }
});

test("live begint op de laatste dag in de historie, die daarna nog aangevuld kan zijn", async () => {
    assert.equal((await openMap("2027-01-02", "2026-12-31")).start, "2026-12-31");
    assert.equal((await openMap("2027-01-05", "2027-01-04")).start, "2027-01-04");
});

test("zonder bruikbare historie komt de hele periode live", async () => {
    const months = ["2026-11", "2026-12", "2027-01"];
    assert.equal((await openMap("2027-01-05", "2027-01-04", months)).start, "2026-11-24");
    assert.equal((await openMap("2027-01-05", "2026-11-10")).start, "2026-11-24");
});

test("een andere gemeente begint weer met de hele periode", async () => {
    await openMap("2027-01-05", "2027-01-04");
    page.getData = () => Promise.reject(new Error("404"));
    await new Promise((resolve) => {
        page.loadDataForMunicipality = resolve;
        map.loadRecentPublications("Hoorn");
    });
    assert.equal(appState.requestPeriod.startDates.Hoorn, "2026-11-24");
    assert.deepEqual(appState.publicationsArray, []);
});

for (const month of ["2026-11", "2026-12"]) {
    test(`historie van ${month} laadt niet, die van januari wel`, async () => {
        const { days } = await openMap("2027-01-05", "2027-01-04", [month]);
        assert.deepEqual(days, listDays("2026-11-24", "2027-01-05"));
    });
}

// [today, publication date, days passed]
// prettier-ignore
const ages = [
    ["2026-12-19T00:00:00", "2026-12-19T23:59:59", 0],
    ["2027-01-01T00:00:00", "2026-12-31T23:59:59", 1],
    ["2027-01-14T12:00:00", "2026-12-31T00:00:00", 14],
    ["2028-03-01T12:00:00", "2028-02-28T12:00:00", 2],
    ["2027-03-29T00:00:00", "2027-03-28T00:00:00", 1], // This day lasts 23 hours
    ["2027-11-01T00:00:00", "2027-10-31T00:00:00", 1], // This day lasts 25 hours
    ["2026-12-19T12:00:00", "2026-12-20T00:00:00", -1]
];

for (const [now, date, expected] of ages) {
    test(`leeftijd op ${now} van ${date}`, async () => {
        assert.equal(await at(now, () => map.getDaysPassed(new Date(date))), expected);
    });
}

test("periodefilter: de grens telt mee, en 'all' en een maand tonen alles", () => {
    map.configurePeriods({
        "defaultPeriod": "14d",
        "recentDays": RECENT_DAYS,
        "periods": [
            { "key": "14d", "val": "Twee weken", "days": 14, "description": "" },
            { "key": "all", "val": "Alles", "days": null, "description": "" },
            { "key": "2026-11", "val": "November 2026" }
        ]
    });
    assert.equal(map.isMarkerVisible(0, "14d"), true);
    assert.equal(map.isMarkerVisible(14, "14d"), true);
    assert.equal(map.isMarkerVisible(15, "14d"), false);
    assert.equal(map.isMarkerVisible(400, "all"), true);
    assert.equal(map.isMarkerVisible(400, "2026-11"), true);
});

test("periods.json wordt geaccepteerd door de kaart", () => {
    map.configurePeriods(periodsJson);
    assert.equal(appState.initialPeriod, periodsJson.defaultPeriod);
    assert.equal(appState.recentDays, periodsJson.recentDays);
});

// prettier-ignore
const paths = [
    ["Hoorn", "2013-01", ".2013/hoorn-2013-01.json"],
    ["Den Haag", "2025-12", ".2025/'s-gravenhage-2025-12.json"],
    ["Hoorn", "2026-01", "/history/2026/hoorn-2026-01.json"],
    ["Hoorn", "2026-12", "/history/2026/hoorn-2026-12.json"],
    ["Hoorn", "2027-01", "/history/2027/hoorn-2027-01.json"],
    ["Den Haag", "2026-12", "/history/2026/'s-gravenhage-2026-12.json"],
    ["De Ronde Venen", "2026-12", "/history/2026/de-ronde-venen-2026-12.json"],
    ["Súdwest-Fryslân", "2026-12", "/history/2026/súdwest-fryslân-2026-12.json"]
];

for (const [municipality, period, expected] of paths) {
    test(`historiebestand van ${municipality} ${period}`, () => {
        assert.equal(decodeURIComponent(map.getHistoryPath(municipality, period)), expected);
    });
}

test("gemeente met provincie: elk een eigen begindatum, en een ontbrekend bestand of grens stoort niet", async () => {
    await at("2026-12-19T09:30:00", async () => {
        appState.municipalities.Hoorn = {
            "center": { "lat": 52.64, "lng": 5.06 },
            "province": "Provincie Noord-Holland",
            "waterBoards": ["Waterschap X"]
        };
        appState.municipalities["Provincie Noord-Holland"] = {};
        appState.municipalities["Waterschap X"] = {};
        const files = {
            "/boundaries/hoorn.json": {
                "coordinates": [
                    [
                        [
                            [5, 52.6],
                            [5.1, 52.6],
                            [5.1, 52.7],
                            [5, 52.7],
                            [5, 52.6]
                        ]
                    ]
                ]
            },
            "/history/2026/hoorn-2026-11.json": { "publications": [{ "date": "2026-11-30T00:00:00.000Z", "urlDoc": "a", "location": [] }] },
            "/history/2026/hoorn-2026-12.json": { "publications": [{ "date": "2026-12-18T00:00:00.000Z", "urlDoc": "b", "location": [] }] },
            "/history/2026/provincie-noord-holland-2026-11.json": { "publications": [] },
            "/history/2026/provincie-noord-holland-2026-12.json": {
                "publications": [
                    { "date": "2026-12-10T00:00:00.000Z", "urlDoc": "inside", "location": ["52.65 5.05"] },
                    { "date": "2026-12-11T00:00:00.000Z", "urlDoc": "outside", "location": ["52.4 4.9"] }
                ]
            }
        };
        page.getData = async (path) => (files[path] ? structuredClone(files[path]) : Promise.reject(new Error("404")));
        const open = () =>
            new Promise((resolve) => {
                page.loadDataForMunicipality = () =>
                    resolve(appState.publicationsArray.map((publication) => `${publication.urlDoc}: ${publication.source}`));
                map.determineRequestPeriod();
                map.loadRecentPublications("Hoorn");
            });
        assert.deepEqual(await open(), ["a: Hoorn", "b: Hoorn", "inside: Provincie Noord-Holland"]);
        assert.deepEqual(appState.requestPeriod.startDates, {
            "Hoorn": "2026-12-18",
            "Provincie Noord-Holland": "2026-12-11",
            "Waterschap X": "2026-11-07"
        });
        delete files["/boundaries/hoorn.json"];
        assert.deepEqual(await open(), ["a: Hoorn", "b: Hoorn"]);
        assert.deepEqual(appState.sources, ["Hoorn"]);
    });
});
