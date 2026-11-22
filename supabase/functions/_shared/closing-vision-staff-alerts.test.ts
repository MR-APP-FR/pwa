/**
 * Deno test : variantes + prénom.
 * Run: deno test --allow-read supabase/functions/_shared/closing-vision-staff-alerts.test.ts
 */
import { assertEquals, assertMatch } from "jsr:@std/assert@1";
import { __test, firstNameFromStaff } from "./closing-vision-staff-alerts.ts";

Deno.test("seau catalog has 21 bodies (incl. wording Kevin)", () => {
  assertEquals(__test.SEAU.bodies.length, 21);
  assertEquals(__test.SEAU.pushBodies.length, 6);
  assertEquals(
    __test.SEAU.bodies[0]!.includes("seau d’eau sale"),
    true,
  );
});

Deno.test("parking catalogs have 10 bodies each", () => {
  assertEquals(__test.PARKING_PRESENT.bodies.length, 10);
  assertEquals(__test.PARKING_ABSENT.bodies.length, 10);
});

Deno.test("seau bodies are global (no framing advice)", () => {
  for (const body of __test.SEAU.bodies) {
    const lower = body.toLowerCase();
    assertEquals(lower.includes("viser"), false);
    assertEquals(lower.includes("éclair"), false);
    assertEquals(lower.includes("flou"), false);
    assertEquals(lower.includes("cadr"), false);
    assertMatch(body, /\{\{prenom\}\}/);
  }
});

Deno.test("pick is deterministic per seed", () => {
  const a = __test.pick(__test.SEAU.bodies, "2026-11-19|42|7|seau");
  const b = __test.pick(__test.SEAU.bodies, "2026-11-19|42|7|seau");
  const c = __test.pick(__test.SEAU.bodies, "2026-11-20|42|7|seau");
  assertEquals(a, b);
  // Different day should usually differ; if collision, still a valid body
  assertEquals(typeof c, "string");
});

Deno.test("fillPrenom replaces placeholder", () => {
  assertEquals(
    __test.fillPrenom("Bonsoir {{prenom}}, merci.", "Brooklin"),
    "Bonsoir Brooklin, merci.",
  );
});

Deno.test("firstNameFromStaff prefers user_info", () => {
  assertEquals(firstNameFromStaff("Brooklin", "BROOKLIN FALCK"), "Brooklin");
  assertEquals(firstNameFromStaff(null, "Sharon FALCK"), "Sharon");
  assertEquals(firstNameFromStaff(null, null), "toi");
});
