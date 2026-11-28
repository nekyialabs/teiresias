import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { aboutWords, drawerHeadings, drawerTitle, pronounForms } from "../dashboard/src/lib/views/settingsDrawer";

test("pronoun forms: the sets it knows, and nothing guessed for the rest", () => {
  assert.equal(pronounForms("she/her")?.reflexive, "herself");
  assert.equal(pronounForms("He/Him")?.object, "him");
  assert.equal(pronounForms("they/them")?.plural, true);
  assert.equal(pronounForms("xe/xem"), null);
  assert.equal(pronounForms(null), null);
  assert.equal(pronounForms(""), null);
});

test("the drawer's title is hers, or the name's when the pronouns are not known", () => {
  assert.equal(drawerTitle("Wren", "she/her"), "Her settings");
  assert.equal(drawerTitle("Orrin", "they/them"), "Their settings");
  assert.equal(drawerTitle("Pip", null), "Pip's settings");
});

test("the About line says the name and pronouns are the mind's own", () => {
  assert.equal(aboutWords("Wren", "she/her"), "Her name and pronouns are hers. She changes them herself, and you will see it here.");
  assert.equal(aboutWords("Orrin", "they/them"), "Their name and pronouns are theirs. They change them themselves, and you will see it here.");
  assert.equal(aboutWords("Pip", null), "Pip's name and pronouns are Pip's own. Pip changes them, and you will see it here.");
});

test("the section headings follow the mind's pronouns", () => {
  const her = drawerHeadings("Wren", "she/her");
  assert.deepEqual([her.about, her.sendOut, her.features, her.visibility], ["About her", "What she may send out", "What she can use", "Who can see her"]);
  const none = drawerHeadings("Pip", null);
  assert.deepEqual([none.about, none.sendOut, none.visibility], ["About Pip", "What Pip may send out", "Who can see Pip"]);
  assert.equal(her.connectors, "Connectors");
  assert.equal(her.careful, "Careful");
});

test("the drawer's files use no literal colour", () => {
  for (const file of ["Settings.tsx", "settings/About.tsx", "settings/Switches.tsx", "settings/Connectors.tsx", "settings/Careful.tsx", "settings/Section.tsx", "settings/drawer.css"]) {
    const text = readFileSync(`dashboard/src/pages/${file}`, "utf8");
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, file);
  }
});
