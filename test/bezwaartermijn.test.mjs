// Tests the objection period (bezwaartermijn) shown in the popup, using real publications.
//
// map.js is one classic browser script: its functions live inside window.initMap and
// cannot be imported. The functions under test are therefore cut out of the source with
// a JavaScript parser and run here unchanged. Renaming one of them fails the test run.
//
// The expected dates are taken from the text of the publications in test/fixtures/, not
// from the output of map.js. To add a wording: save the XML of a publication that uses it
// as test/fixtures/<licence ID>.xml and add a line to the table.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { after, before, mock, test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";
import { JSDOM } from "jsdom";

// The remaining days count from today, so today is fixed.
const TODAY = "2026-12-19T12:00:00+01:00";
const FUNCTION_NAMES = [
    "getAlineas",
    "createCalendarDate",
    "getCalendarDaysDifference",
    "getLegalHolidays",
    "extendLegalDeadline",
    "getIssuer",
    "getLocationType",
    "getNameWithType",
    "getPublishedText",
    "parseBekendmaking"
];
const SENT = "Bekendgemaakt aan belanghebbende: ";
const START = "Start bezwaartermijn: ";
const BEFORE = "In publicatie genoemde grensdatum (vóór): ";
const EXPIRED = "Geen bezwaar meer mogelijk.";

const { window } = new JSDOM("");
const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");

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

// map.js logs every date it cannot parse; that noise is kept out of the test report.
const silentConsole = { "error": () => {}, "debug": () => {} };
const appState = {
    "activeMunicipality": "Hoorn",
    "municipalities": JSON.parse(readFileSync(new URL("../locations.json", import.meta.url), "utf8"))
};
const { getPublishedText, parseBekendmaking } = runInThisContext(
    `(function (document, console, appState) {\n${extractFunctions()}\nreturn { getPublishedText, parseBekendmaking };\n})`
)(window.document, silentConsole, appState);

/**
 * Run a stored publication through map.js, as a click on its marker does.
 * @param {string} licenseId Licence ID, which is also the name of the fixture.
 * @param {string} published Publication date (YYYY-MM-DD).
 * @returns {!Array<string>} Lines of the popup text.
 */
function getPopupLines(licenseId, published) {
    const xml = readFileSync(new URL(`fixtures/${licenseId}.xml`, import.meta.url), "utf8");
    const title = new window.DOMParser().parseFromString(xml, "text/xml").querySelector("gemeenteblad > kop > titel").textContent;
    const popup = window.document.createElement("div");
    popup.id = licenseId;
    window.document.body.replaceChildren(popup);
    parseBekendmaking(xml, { "title": title, "date": new Date(`${published}T00:00:00.000Z`), "urlApi": licenseId, "source": "Hoorn" }, licenseId);
    return popup.innerHTML
        .replaceAll(/<\/?b>/g, "")
        .split(/<br>|\n/)
        .filter((line) => line !== "");
}

const originalTimeZone = process.env.TZ;

before(() => {
    process.env.TZ = "Europe/Amsterdam";
    globalThis.DOMParser = window.DOMParser;
    mock.timers.enable({ "apis": ["Date"], "now": new Date(TODAY) });
});

after(() => {
    mock.timers.reset();
    delete globalThis.DOMParser;
    if (originalTimeZone === undefined) {
        delete process.env.TZ;
    } else {
        process.env.TZ = originalTimeZone;
    }
});

// [description, licence ID, published, published as text, stated date line or null, deadline, remaining days (0 = expired)]
// prettier-ignore
const withDeadline = [
    ["Amsterdam: besluit verzonden op", "gmb-2026-585877", "2026-12-16", "woensdag 16 december 2026", SENT + "maandag 14 december 2026", "maandag 25 januari 2027", 38],
    ["Rotterdam: op dezelfde dag verzonden", "gmb-2026-513766", "2026-11-04", "woensdag 4 november 2026", SENT + "maandag 2 november 2026", "maandag 14 december 2026", 0],
    ["Den Haag: datum achter de kop", "gmb-2026-510313", "2026-11-02", "maandag 2 november 2026", SENT + "maandag 2 november 2026", "maandag 14 december 2026", 0],
    ["Den Haag: datum in de volgende alinea", "gmb-2023-79557", "2023-02-22", "woensdag 22 februari 2023", SENT + "maandag 20 februari 2023", "maandag 3 april 2023", 0],
    ["Utrecht: uiterlijk", "gmb-2026-590204", "2026-12-18", "vrijdag 18 december 2026", null, "woensdag 27 januari 2027", 40],
    ["Eindhoven: datum verzending", "gmb-2026-518340", "2026-11-06", "vrijdag 6 november 2026", SENT + "dinsdag 3 november 2026", "dinsdag 15 december 2026", 0],
    ["Groningen: (verzonden ...)", "gmb-2026-554694", "2026-11-27", "vrijdag 27 november 2026", SENT + "woensdag 25 november 2026", "woensdag 6 januari 2027", 19],
    ["Tilburg: dat tot en met", "gmb-2026-568879", "2026-12-07", "maandag 7 december 2026", null, "donderdag 14 januari 2027", 27],
    ["Tilburg: de gemeente Tilburg tot", "gmb-2026-510915", "2026-11-02", "maandag 2 november 2026", null, "donderdag 10 december 2026", 0],
    ["Tilburg: de gemeente tot en met", "gmb-2026-546337", "2026-11-24", "dinsdag 24 november 2026", null, "maandag 4 januari 2027", 17],
    ["Almere: datum verzending besluit", "gmb-2026-546947", "2026-11-24", "dinsdag 24 november 2026", SENT + "donderdag 19 november 2026", "donderdag 31 december 2026", 13],
    ["Breda: verleend en verzonden", "gmb-2026-521655", "2026-11-09", "maandag 9 november 2026", SENT + "donderdag 5 november 2026", "donderdag 17 december 2026", 0],
    ["Breda: termijn schuift over nieuwjaarsdag en weekend", "gmb-2026-547477", "2026-11-24", "dinsdag 24 november 2026", SENT + "vrijdag 20 november 2026", "maandag 4 januari 2027", 17],
    ["Nijmegen: definitieve beschikking verzonden", "gmb-2026-566417", "2026-12-04", "vrijdag 4 december 2026", SENT + "woensdag 2 december 2026", "woensdag 13 januari 2027", 26],
    ["Arnhem: datum als JJJJ-MM-DD", "gmb-2026-519317", "2026-11-06", "vrijdag 6 november 2026", SENT + "woensdag 28 oktober 2026", "woensdag 9 december 2026", 0],
    ["Enschede: besluit genomen op de aanvraag", "gmb-2026-565720", "2026-12-09", "woensdag 9 december 2026", SENT + "woensdag 2 december 2026", "woensdag 13 januari 2027", 26],
    ["Amersfoort: het besluit is op ... verstuurd", "gmb-2026-510371", "2026-11-02", "maandag 2 november 2026", SENT + "donderdag 29 oktober 2026", "donderdag 10 december 2026", 0],
    ["Amersfoort: verzonden/bekendmaking", "gmb-2026-533483", "2026-11-16", "maandag 16 november 2026", SENT + "donderdag 12 november 2026", "donderdag 24 december 2026", 6],
    ["Amersfoort: verzonden/bekendmaking zonder spatie", "gmb-2026-554604", "2026-11-27", "vrijdag 27 november 2026", SENT + "woensdag 25 november 2026", "woensdag 6 januari 2027", 19],
    ["Zwolle: evenementenvergunning", "gmb-2026-517138", "2026-11-05", "donderdag 5 november 2026", SENT + "dinsdag 3 november 2026", "dinsdag 15 december 2026", 0],
    ["Dordrecht: burgemeester en wethouders tot", "gmb-2026-515241", "2026-11-04", "woensdag 4 november 2026", null, "maandag 14 december 2026", 0],
    ["Zoetermeer: besluit verzonden op de aanvraag", "gmb-2026-510536", "2026-11-02", "maandag 2 november 2026", SENT + "donderdag 29 oktober 2026", "donderdag 10 december 2026", 0],
    ["Zoetermeer: buitenplanse activiteit", "gmb-2026-558140", "2026-12-01", "dinsdag 1 december 2026", SENT + "vrijdag 27 november 2026", "vrijdag 8 januari 2027", 21],
    ["Leeuwarden: verzenddatum van de omgevingsvergunning", "gmb-2026-519289", "2026-11-06", "vrijdag 6 november 2026", SENT + "woensdag 4 november 2026", "woensdag 16 december 2026", 0],
    ["Leeuwarden: het besluit is op ... verzonden", "gmb-2026-509850", "2026-11-02", "maandag 2 november 2026", SENT + "donderdag 29 oktober 2026", "donderdag 10 december 2026", 0],
    ["Leeuwarden: de verzenddatum is", "gmb-2026-553331", "2026-11-27", "vrijdag 27 november 2026", SENT + "woensdag 25 november 2026", "woensdag 6 januari 2027", 19],
    ["Leeuwarden: verzenddatum achter de evenementdata", "gmb-2026-549520", "2026-11-25", "woensdag 25 november 2026", SENT + "maandag 23 november 2026", "maandag 4 januari 2027", 17],
    ["Leeuwarden: geen spatie achter de datum", "gmb-2026-568964", "2026-12-07", "maandag 7 december 2026", null, "donderdag 14 januari 2027", 27],
    ["Ede: besluitdatum zonder dubbele punt", "gmb-2026-534135", "2026-11-16", "maandag 16 november 2026", SENT + "woensdag 11 november 2026", "woensdag 23 december 2026", 5],
    ["Delft: naar de aanvrager verzonden", "gmb-2026-514033", "2026-11-04", "woensdag 4 november 2026", SENT + "maandag 2 november 2026", "maandag 14 december 2026", 0],
    ["Delft: splitsingsvergunning", "gmb-2026-573213", "2026-12-09", "woensdag 9 december 2026", SENT + "maandag 7 december 2026", "maandag 18 januari 2027", 31],
    ["Venlo: bekendgemaakt/verzonden", "gmb-2026-509441", "2026-11-02", "maandag 2 november 2026", SENT + "donderdag 29 oktober 2026", "donderdag 10 december 2026", 0],
    ["Venlo: dubbel op", "gmb-2026-558078", "2026-12-01", "dinsdag 1 december 2026", SENT + "donderdag 19 november 2026", "donderdag 31 december 2026", 13],
    ["Venlo: bekendgemaakt op", "gmb-2026-574887", "2026-12-10", "donderdag 10 december 2026", SENT + "vrijdag 30 oktober 2026", "vrijdag 11 december 2026", 0],
    ["Venlo: rectificatie achter de datum", "gmb-2026-586589", "2026-12-16", "woensdag 16 december 2026", SENT + "maandag 14 december 2026", "maandag 25 januari 2027", 38],
    ["Haarlemmermeer: verzenddatum in een opsomming", "gmb-2026-511345", "2026-11-03", "dinsdag 3 november 2026", SENT + "donderdag 8 oktober 2026", "donderdag 19 november 2026", 0],
    ["Haarlemmermeer: verzenddatum zonder spatie", "gmb-2026-523962", "2026-11-10", "dinsdag 10 november 2026", SENT + "vrijdag 6 november 2026", "vrijdag 18 december 2026", 0],
    ["Hilversum: aanvraag omgevingsvergunning verleend", "gmb-2026-520233", "2026-11-06", "vrijdag 6 november 2026", SENT + "woensdag 4 november 2026", "woensdag 16 december 2026", 0],
    ["Hilversum: termijn loopt nog", "gmb-2026-543746", "2026-11-20", "vrijdag 20 november 2026", SENT + "woensdag 18 november 2026", "woensdag 30 december 2026", 12],
    ["Roosendaal: datum besluit verzonden", "gmb-2026-508823", "2026-11-02", "maandag 2 november 2026", SENT + "donderdag 29 oktober 2026", "donderdag 10 december 2026", 0],
    ["Haarlem: datum in de titel", "gmb-2026-509929", "2026-11-02", "maandag 2 november 2026", SENT + "donderdag 29 oktober 2026", "donderdag 10 december 2026", 0],
    ["Alkmaar: verzenddatum", "gmb-2026-514923", "2026-11-04", "woensdag 4 november 2026", SENT + "maandag 2 november 2026", "maandag 14 december 2026", 0],
    ["Alkmaar: vóór telt als een dag eerder", "gmb-2023-77888", "2023-02-22", "woensdag 22 februari 2023", BEFORE + "vrijdag 31 maart 2023", "donderdag 30 maart 2023", 0],
    ["Heemstede: tot en met", "gmb-2023-77700", "2023-02-22", "woensdag 22 februari 2023", null, "dinsdag 28 maart 2023", 0],
    ["Gouda: start van de termijn", "gmb-2023-37420", "2023-01-27", "vrijdag 27 januari 2023", START + "donderdag 26 januari 2023", "woensdag 8 maart 2023", 0],
    ["Noordoostpolder: datum voor de tekst", "gmb-2023-93843", "2023-03-03", "vrijdag 3 maart 2023", SENT + "woensdag 1 maart 2023", "woensdag 12 april 2023", 0]
];

for (const [description, licenseId, published, publishedText, statedDate, deadline, remainingDays] of withDeadline) {
    test(`${description} (${licenseId})`, () => {
        assert.deepEqual(getPopupLines(licenseId, published), [
            `Gepubliceerd: ${publishedText} (gemeente Hoorn).`,
            ...(statedDate === null ? [] : [`${statedDate}.`]),
            `Einddatum voor bezwaar (tot en met): ${deadline}.`,
            remainingDays === 0 ? EXPIRED : `Resterend aantal dagen voor bezwaar: ${remainingDays}.`
        ]);
    });
}

const withoutDeadline = [
    ["Groningen: aanvraag", "gmb-2026-577382", "2026-12-11", "vrijdag 11 december 2026"],
    ["Den Bosch: aangevraagde vergunning", "gmb-2026-525509", "2026-11-13", "vrijdag 13 november 2026"],
    ["Amstelveen: ontvangen aanvraag", "gmb-2026-510185", "2026-11-02", "maandag 2 november 2026"],
    ["Alkmaar: alleen een ontvangstdatum", "gmb-2026-520244", "2026-11-06", "vrijdag 6 november 2026"],
    ["Breda: datum ontbreekt in de publicatie", "gmb-2026-540299", "2026-11-19", "donderdag 19 november 2026"]
];

for (const [description, licenseId, published, publishedText] of withoutDeadline) {
    test(`geen termijn, ${description} (${licenseId})`, () => {
        assert.deepEqual(getPopupLines(licenseId, published), [`Gepubliceerd: ${publishedText} (gemeente Hoorn).`]);
    });
}

test("op de laatste dag kan bezwaar nog, de dag erna niet meer", () => {
    try {
        mock.timers.setTime(new Date("2027-01-25T23:00:00+01:00").getTime());
        assert.equal(getPopupLines("gmb-2026-585877", "2026-12-16").at(-1), "Resterend aantal dagen voor bezwaar: 1.");
        mock.timers.setTime(new Date("2027-01-26T00:30:00+01:00").getTime());
        assert.equal(getPopupLines("gmb-2026-585877", "2026-12-16").at(-1), EXPIRED);
    } finally {
        mock.timers.setTime(new Date(TODAY).getTime());
    }
});

// [location that published, publication date, issuer in the popup]
// prettier-ignore
const issuers = [
    ["Provincie Noord-Holland", "2026-12-21", "provincie Noord-Holland"],
    ["Waterschap Amstel, Gooi en Vecht", "2026-12-21", "waterschap Amstel, Gooi en Vecht"],
    ["Hoogheemraadschap van Delfland", "2026-12-21", "hoogheemraadschap van Delfland"],
    ["Bergen (Noord-Holland)", "2026-12-21", "gemeente Bergen, Noord-Holland"],
    ["Waterschap Limburg", "2017-01-02", "waterschap Limburg"], // Merged in 2017
    ["Waterschap Limburg", "2016-12-30", "nu waterschap Limburg"],
    ["Amsterdam", "2015-06-01", "gemeente Amsterdam"] // Also existed before the merger
];

for (const [location, published, issuer] of issuers) {
    test(`uitgevende instantie van ${location} in ${published.slice(0, 4)}`, () => {
        // Hoorn is shown; the popup has the name of the province or water board that published.
        const text = getPublishedText({ "date": new Date(`${published}T00:00:00.000Z`), "source": location });
        assert.ok(text.startsWith("Gepubliceerd: ") && text.endsWith(` (${issuer}).`), text);
    });
}
