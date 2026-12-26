// Tests that scrolling or pinching on a control reaches the map behind it, also on the icon of a button.
//
// The function is cut out of map.js, because that file is a classic browser script that
// cannot be imported (see bezwaartermijn.test.mjs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import { parse } from "espree";

const source = readFileSync(new URL("../map.js", import.meta.url), "utf8");

/**
 * Get the source of a function in map.js.
 * @param {string} name Function name.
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
    throw new Error(`${name} not found in map.js`);
}

/**
 * Make a stand-in for an element.
 * @param {string} name Name, to recognise the element.
 * @param {!Array<object>} children Elements inside it.
 * @returns {object} Element.
 */
function createElement(name, children = []) {
    const element = {
        name,
        "events": 0,
        "contains": (other) => other === element || children.some((child) => child.contains(other)),
        "dispatchEvent": () => (element.events += 1)
    };
    return element;
}

test("scrollen op het pictogram van een knop komt bij de kaart aan", () => {
    const circle = createElement("circle");
    const svg = createElement("svg", [circle]);
    const button = createElement("button", [svg]);
    const container = createElement("div", [button]);
    const map = createElement("map");
    const stack = [circle, svg, button, container, map];
    const forwardWheelToMap = runInThisContext(`(function (document, WheelEvent) { return ${extractFunction("forwardWheelToMap")}; })`)(
        { "elementsFromPoint": () => stack },
        class {}
    );
    forwardWheelToMap({ "currentTarget": button, "clientX": 1, "clientY": 1, "preventDefault": () => {}, "stopPropagation": () => {} });
    assert.deepEqual(
        stack.filter((element) => element.events > 0).map((element) => element.name),
        ["map"]
    );
});
