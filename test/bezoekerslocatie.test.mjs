// Tests that the map always opens, whatever the location script (location.php) answers.
//
// The function is cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");

/**
 * Find the source of a function in map.js.
 * @param {string} name Name of the function.
 * @returns {string} Source code.
 */
function extractFunction(name) {
    const queue = [parse(source, { "ecmaVersion": "latest", "range": true })];
    while (queue.length > 0) {
        const node = queue.pop();
        if (node.type === "FunctionDeclaration" && node.id.name === name) {
            return source.slice(...node.range);
        }
        queue.push(
            ...Object.values(node)
                .flat()
                .filter((child) => typeof child?.type === "string")
        );
    }
    throw new Error(`map.js has no function ${name}`);
}

const createGetLocationByIp = runInThisContext(
    `(function (appState, fetch, console, activateClosestMunicipality, internalInitMap) {\n${extractFunction("getLocationByIp")}\nreturn getLocationByIp;\n})`
);

/**
 * Run getLocationByIp and wait until the map opens.
 * @param {Function} fetch Replacement for fetch.
 * @returns {Promise<{municipality: string, opened: number, errors: number}>} The result.
 */
async function openMap(fetch) {
    const appState = { "activeMunicipality": "Hoorn", "municipalities": { "Hoorn": {}, "Amsterdam": {} } };
    let opened = 0;
    let errors = 0;
    const silentConsole = { "debug": () => {}, "log": () => {}, "error": () => (errors += 1) };
    await new Promise((resolve) => {
        const activateClosest = ({ lat, lng }) => (appState.activeMunicipality = `closest to ${lat} ${lng}`);
        const openTheMap = () => {
            opened += 1;
            resolve();
        };
        createGetLocationByIp(appState, fetch, silentConsole, activateClosest, openTheMap)();
    });
    await new Promise((resolve) => setImmediate(resolve)); // Would the map open twice?
    return { "municipality": appState.activeMunicipality, opened, errors };
}

const answer = (body, status) => async () => new Response(body, { status });

test("de plaats van de bezoeker opent", async () => {
    const result = await openMap(answer('{"city":"Amsterdam","lat":52.3521,"lng":4.9138}', 200));
    assert.deepEqual(result, { "municipality": "Amsterdam", "opened": 1, "errors": 0 });
});

test("een plaats die geen gemeente is opent de dichtstbijzijnde gemeente", async () => {
    const result = await openMap(answer('{"city":"Weesp","lat":52.3,"lng":5.04}', 200));
    assert.deepEqual(result, { "municipality": "closest to 52.3 5.04", "opened": 1, "errors": 0 });
});

// prettier-ignore
const unusable = {
    "foutcode 400": answer('{"error":"Bad Request"}', 400),
    "foutcode 500": answer("", 500),
    "geen verbinding": async () => { throw new TypeError("Failed to fetch"); },
    "PHP-fout in plaats van JSON": answer("<b>Warning</b>: Undefined index", 200),
    "leeg antwoord": answer("", 200),
    "null": answer("null", 200)
};
for (const [name, fetch] of Object.entries(unusable)) {
    test(`de kaart opent met de standaardgemeente bij: ${name}`, async () => {
        assert.deepEqual(await openMap(fetch), { "municipality": "Hoorn", "opened": 1, "errors": 1 });
    });
}

for (const body of ["{}", '{"city":null,"lat":null,"lng":null}']) {
    test(`een onbekende locatie opent de standaardgemeente, zonder foutmelding: ${body}`, async () => {
        assert.deepEqual(await openMap(answer(body, 200)), { "municipality": "Hoorn", "opened": 1, "errors": 0 });
    });
}

test("de kaart opent ook als het script niet antwoordt", async (context) => {
    context.mock.timers.enable({ "apis": ["setTimeout"] });
    const neverAnswers = (url, { signal }) => new Promise((resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
    const result = openMap(neverAnswers);
    context.mock.timers.tick(3000);
    assert.deepEqual(await result, { "municipality": "Hoorn", "opened": 1, "errors": 1 });
});
