// Tests the head of index.html.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("een preconnect heeft crossorigin, anders gebruikt fetch die verbinding niet", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const links = html.match(/<link rel="preconnect"[^>]*>/g);
    assert.equal(links.length, 3);
    assert.ok(
        links.every((link) => link.includes(" crossorigin")),
        links.join("\n")
    );
});
