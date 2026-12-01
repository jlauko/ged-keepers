const test = require("node:test");
const assert = require("node:assert");
const { importGedcom } = require("../gedcomImport");

// An invented person with the given residence records, [date, place, address] each.
const residencesOf = (records) => {
    const lines = ["0 HEAD", "1 CHAR UTF-8", "0 @I1@ INDI", "1 NAME Al /Stone/", "1 SEX M"];
    records.forEach(([date, place, address]) => {
        lines.push("1 RESI");
        if (date) lines.push("2 DATE " + date);
        if (place) lines.push("2 PLAC " + place);
        if (address) lines.push("2 ADDR " + address);
    });
    lines.push("0 TRLR");
    return importGedcom(lines.join("\n") + "\n").individuals["@I1@"].residences;
};

test("a later record in the same town is kept", () => {
    const got = residencesOf([["1950", "Erie, Pennsylvania"], ["1957", "Erie, Pennsylvania"], ["2026", "Erie, Pennsylvania"]]);
    assert.deepEqual(got.map((r) => r.date), ["1950", "1957", "2026"]);
});

test("so are two addresses in one town in one year, and an undated record", () => {
    const got = residencesOf([["1940", "Erie, Pennsylvania", "1 Elm St"], ["1940", "Erie, Pennsylvania", "9 Oak St"], [null, "Erie, Pennsylvania"]]);
    assert.deepEqual(got.map((r) => r.address), ["1 Elm St", "9 Oak St", null]);
});

test("an exact repeat is left out, wherever it comes", () => {
    const got = residencesOf([["1950", "Erie, Pennsylvania"], ["1960", "Utica, New York"], ["1950", "erie, pennsylvania "], ["1960", "Utica, New York"]]);
    assert.deepEqual(got.map((r) => r.date), ["1950", "1960"]);
});
