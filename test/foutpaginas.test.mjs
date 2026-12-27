// Tests that the error pages lead to the map on every host, whatever the address was.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

/**
 * Run the script of an error page.
 * @param {string} file File name.
 * @param {string} address Address in the browser.
 * @returns {!Array<string>} Where the search field and the link lead to.
 */
function getTargets(file, address) {
    const html = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(html, /(href|src|action)="(?!https:\/\/|\/"|#)/, "A relative address does not work in a folder");
    const form = { "action": /<form action="([^"]*)"/.exec(html)[1] };
    const link = { "href": /<a href="([^"]*)"/.exec(html)[1] };
    const document = { "querySelector": (selector) => (selector === "form" ? form : link) };
    runInNewContext(/<script>([\s\S]*)<\/script>/.exec(html)[1], { document, "location": new URL(address) });
    return [form.action, link.href].map((target) => new URL(target, address).href);
}

test("de foutpagina's leiden naar de kaart, ook op GitHub Pages", () => {
    for (const file of ["404.html", "fout.html"]) {
        for (const path of ["bestaat-niet", "map/bestaat/niet.html"]) {
            for (const root of ["https://example.com/", "https://basgroot.github.io/bekendmakingen/"]) {
                assert.deepEqual(getTargets(file, root + path), [root, root], root + path);
            }
        }
    }
});
