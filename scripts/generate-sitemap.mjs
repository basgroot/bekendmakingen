// Write sitemap.xml: the homepage plus one URL per municipality in municipalities.json.
// On bouwmelding.nl the municipality URLs must match the canonical URL set by updateCanonicalUrl in map.js,
// so both are built with URLSearchParams (space becomes "+", other characters are %-encoded).
import { readFileSync, writeFileSync } from "node:fs";

const siteUrl = "https://bouwmelding.nl/";
const outputFile = "sitemap.xml";
const municipalities = JSON.parse(readFileSync("municipalities.json", "utf8"));

/**
 * Escape a string for use in XML text content.
 * @param {string} value Text to escape.
 * @returns {string} Escaped text.
 */
function escapeXml(value) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const urls = [siteUrl];
for (const municipalityName of Object.keys(municipalities).sort((a, b) => a.localeCompare(b, "nl"))) {
    urls.push(siteUrl + "?" + new URLSearchParams({ "in": municipalityName }).toString());
}

const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'];
for (const url of urls) {
    lines.push("    <url><loc>" + escapeXml(url) + "</loc></url>");
}
lines.push("</urlset>", "");

writeFileSync(outputFile, lines.join("\n"));
console.log("Wrote " + urls.length + " URLs to " + outputFile);
