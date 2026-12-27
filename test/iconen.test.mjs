// Tests the choice of the marker icon, using titles and types of real publications.
//
// getIconName() is cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs). The expected icon is what the
// publication is about, not the output of map.js.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");

/**
 * Get getIconName() from map.js.
 * @returns {!Function} The function.
 */
function extractGetIconName() {
    const queue = [parse(source, { "ecmaVersion": "latest", "range": true })];
    while (queue.length > 0) {
        const node = queue.pop();
        if (node.type === "FunctionDeclaration" && node.id.name === "getIconName") {
            return runInThisContext(`(${source.slice(...node.range)})`);
        }
        queue.push(
            ...Object.values(node)
                .flat()
                .filter((child) => typeof child?.type === "string")
        );
    }
    throw new Error("map.js has no function getIconName");
}

const getIconName = extractGetIconName();

// prettier-ignore
const publications = [
    // [expected icon, type, title]
    ["aanvraag", "andere vergunning", "Aanvraag alcoholvergunning Markt 1"],
    ["ingetrokken", "evenementenvergunning", "Intrekking vergunning kerstmarkt"],
    ["evenement", "evenementenvergunning", "Toestemming voor de Emmaparkloop, Emmapark, Brunssum"],
    ["evenement", "evenementmelding", "Melding voor de Boekenmarkt op zaterdag 7 november in de Andreaskerk te Wijnaldum"],
    ["evenement", "evenementenvergunning", "Besluit (Kapellestraat 13, 3421 CT Oudewater)"],
    ["bar", "exploitatievergunning", "Voorlopige vergunning - Plaszoom 500"],
    ["bar", "andere vergunning", "Ontheffing artikel 35 Alcoholwet Oud-Beijerland"],
    ["bar", "andere vergunning", "Besluit: horecabedrijf Nilaachooru, Hoogstraat 49 5615PA Eindhoven"],
    ["boomkap", "ruimtelijke ordening", "Verleend, reguliere procedure, Langeweideweg 24 Ede, het kappen van 1 zomereik."],
    ["kamerverhuur", "andere vergunning", "Vergunning kamerbewoning Ossenisseweg 88"],
    ["kamerverhuur", "andere vergunning", "Besluit splitsingsvergunning verleend Jacob Obrechtstraat 37 1071KG Amsterdam"],
    ["kamerverhuur", "andere beschikking", "Woningomzetting - Beschikking Verleend, Watervlierstraat 52, 2563 PZ 's-Gravenhage"],
    ["verkeer", "verkeersbesluit of -mededeling", "Voornemen verkeersbesluit Hommelseweg stilstaanverbod"],
    ["verkeer", "ruimtelijke ordening", "het verplaatsen van de bestaande inrit Hooistraat 44C, Druten"],
    ["tvm", "andere beschikking", "Tijdelijke verkeersmaatregelen: Noordbroek"],
    ["reclame", "andere melding", "Melding reclameborden van 5 tot 19-11 hele gemeente - Verbeter de buurt"],
    ["milieu", "andere melding", "Melding graven bodem - Dorpsstraat 476, Assendelft"],
    ["milieu", "andere beschikking", "Besluit voor het verbranden van snoeihout aan de Hobelmansdijk 9, 7025CP Halle"],
    ["milieu", "andere vergunning", "Toestemming voor het lozen van grondwater bij bemaling (9 t/m 30 november 2026), Oude Enschedeseweg ong."],
    ["milieu", "milieu", "Melding Besluit activiteiten leefomgeving voor het onderhouden en repareren van verbrandingsmotoren, gemotoriseerde voertuigen, vliegtuigen, vaartuigen"],
    ["constructie", "andere melding", "Melding het verwijderen van asbest, aan Koopmanslaan 7, 9939PG Tjuchem"],
    ["constructie", "ruimtelijke ordening", "het bouwen van een schuur Kloosterweg 30, Horssen"],
    ["constructie", "bouwen", "Toestemming voor het bouwen van een opslagloods aan Buiten de Waterpoort 8 te Gorinchem"],
    ["constructie", "bouwen", "Omgevingsvergunning - Beschikking Verleend, Laan van Wateringse Veld 462, 2548 CK 's-Gravenhage"],
    ["boot", "andere beschikking", "Mededeling opruimen gezonken vaartuig volgens de Wrakkenwet aan Amstelkade 50 te Amsterdam"],
    ["boot", "andere beschikking", "Besluit ligplaatsvergunning  Zeeburgerpad 190 1018AJ Amsterdam"],
    ["boot", "bouwen", "Verleende omgevingsvergunning, plaatsen van 12 zonnepanelen op het dak van de woonboot, Kalvermarkt 4A 2312LL Leiden"],
    ["wetboek", "algemeen verbindend voorschrift (verordening)", "Verordening op de heffing en de invordering van riool- en waterzorgheffing 2027"],
    ["wetboek", "algemeen verbindend voorschrift (verordening)", "Verordening op de heffing en de invordering van reclamebelasting 2027"],
    ["wetboek", "algemeen verbindend voorschrift (verordening)", "Beleidsregels gehandicaptenparkeerplaatsen 2027"],
    ["gehandicapten", "verkeersbesluit", "Verkeersbesluit gehandicaptenparkeerplaats op kenteken Camera Obscuralaan"],
    ["gehandicapten", "andere beschikking", "Verkeersbesluit Aanwijzing gehandicaptenparkeerplaats (GPP-2026-039917)"],
    ["container", "andere vergunning", "Besluit op aanvraag: plaatsen van een steiger, Waterwijk 139 5658RC Eindhoven"],
    ["container", "andere melding", "Melding plaatsen hijskraan op 10 december 2026 ter hoogte van Overweerse Polderdijk 40, 1442AE Purmerend"],
    ["container", "andere vergunning", "Gemeente Castricum, verleende plaatsen container bouw-sloopafval van 9 oktober tot en met 4 december 2026"],
    ["constructie", "ruimtelijke ordening", "Gemeente Meierijstad - omgevingsvergunning - bouwen van een overkapping en het wijzigen van een gevel - Kraanmeer 3"],
    ["constructie", "ruimtelijke ordening", "Toestemming voor het plaatsen van een dakkapel aan de voorzijde, de Plataan 36, 6942TT Didam"],
    ["grond", "overige overheidsinformatie", "Voorgenomen verkoop strook gemeentegrond bij Abdij 40 Grootebroek"],
    ["grond", "andere voorlichtingsinformatie", "Kennisgeving voornemen tot uitgifte in erfpacht van twee percelen grond Bijlmerplein te Amsterdam"],
    ["standplaats", "andere vergunning", "Gemeente Renkum - Besluit Standplaatsvergunning"],
    ["standplaats", "evenementenvergunning", "Houten, Plein, standplaatsvergunning verkoop Mediterraanse delicatessen en tapas"],
    ["omgevingsplan", "ruimtelijk plan of omgevingsdocument", "Vastgesteld bestemmingsplan De Akker, Lopik, herstelbesluit"],
    ["omgevingsplan", "ruimtelijk plan of omgevingsdocument", "Vastgesteld omgevingsprogramma water en riolering"],
    ["omgevingsplan", "participatie", "Inloopavond ontwerp omgevingsprogramma woningbouw Nieuw Moscou"],
    ["wetboek", "ruimtelijke ordening", "Geweigerde omgevingsvergunning - Noorddijk 102 A, 1521 PE Wormerveer - Afwijken van omgevingsplan"],
    ["uitschrijving", "uitschrijving basisregistratie personen", "Vertrokken met onbekende bestemming (BRP)"],
    ["uitschrijving", "overige overheidsinformatie", "Publicatie genomen besluiten ambtshalve wijziging adresgegevens"],
    ["wetboek", "ander besluit van algemene strekking", "Aanwijzingsbesluit toezichthouders Wet basisregistratie personen Gemeente Alkmaar 2026"],
    ["wetboek", "andere beschikking", "Uitschrijving Landelijk Register Kinderopvang (LRK)"],
    ["kabels", "andere vergunning", "Toestemming voor het leggen van een telecomkabel in de buurt van Guido de Moorlaan 5 te Berkel en Rodenrijs"],
    ["kabels", "andere vergunning", "Toestemming voor het aanleggen van een drinkwaterleiding voor een huisaansluiting in de buurt van Industrieweg 70"],
    ["kabels", "andere beschikking", "Kennisgeving besluit Kabels en leidingen instemmingsbesluit op locatie Leedjes 20, 6665AA Driel"],
    ["wetboek", "ruimtelijke ordening", "Kennisgeving besluit op wijzigen van het gebruik in begeleid wonen, Mozartstraat 23, 6371LS Landgraaf"],
    ["camera", "ander besluit van algemene strekking", "Aanwijzingsbesluit cameratoezicht Marnixstraat en omgeving 2026"],
    ["verkeer", "verkeersbesluit", "Verkeersbesluit Camera Obscuralaan"],
    ["voertuigwrak", "ruimtelijke ordening", "Publicatie autowrak - goudlaan ter hoogte van nummer 101"],
    ["voertuigwrak", "overige overheidsinformatie", "Verwijderen aanhanger op parkeerplaats Luciapad/Schoollaan"],
    ["wetboek", "andere vergunning", "Besluit tot het toekennen van een ontheffing parkeren groot voertuig ter hoogte van Malibongwestraat 18"],
    ["kansspel", "andere vergunning", "Verleende Aanwezigheidsvergunning speelautomaten"],
    ["kansspel", "andere vergunning", "Besluit: aanwezigheidsvergunning horecabedrijf Kafee Kix, Stratumseind 75A 5611ER Eindhoven"],
    ["kamerverhuur", "andere beschikking", "Opkoopbescherming - Beschikking Verleend, Smaragdhorst 342, 2592 RZ 's-Gravenhage"],
    ["hotel", "andere vergunning", "Wet toeristische verhuur, Zeeweg 6, 2586 AK 's-Gravenhage"],
    ["container", "andere vergunning", "Toestemming voor het plaatsen van betonwagen op 8 november 2026 aan Kerkstraat 31 te Mierlo"],
    ["milieu", "andere melding", "Gemeente Tilburg - kennisgeving melding Besluit activiteiten leefomgeving - Bos en Beemdweg, Tilburg"]
];

for (const [icon, type, title] of publications) {
    test(`icoon ${icon}: ${title.slice(0, 80)} (${type})`, () => {
        assert.equal(getIconName(title, type), icon);
    });
}
