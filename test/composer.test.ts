import { describe, expect, test } from "bun:test";
import { drawComposer } from "../web/composer.js";
import { asPageElement } from "./support/fake-dom";
import { keyBarScreen } from "./support/key-bar";

function composer(state: { target?: string; sending?: boolean; blocked?: boolean; answering?: boolean } = {}) {
  const screen = keyBarScreen();
  const draw = (next: typeof state = {}) => drawComposer(asPageElement(screen.root), { target: "weather-app", sending: false, blocked: false, ...state, ...next });
  draw();
  return { screen, draw };
}

describe("the message box names its target", () => {
  test("the placeholder, the field's label, the send arrow and the saved commands all name the Terminal", () => {
    const { screen } = composer();
    expect(screen.field("Message weather-app").placeholder).toBe("Message weather-app");
    expect(screen.field("Message weather-app").getAttribute("name")).toBe("message");
    expect(screen.button("Send to weather-app").getAttribute("type")).toBe("submit");
    expect(screen.dialog("Send a saved command to weather-app").shown).toBe(false);
  });

  test("a different Terminal renames all of them, and the arrow sends nothing by itself", () => {
    const { screen, draw } = composer();
    draw({ target: "usage-dashboard" });
    expect(screen.field("Message usage-dashboard").placeholder).toBe("Message usage-dashboard");
    screen.button("Send to usage-dashboard");
    expect(screen.root.querySelectorAll("button").filter((button) => button.getAttribute("aria-label")?.includes("weather-app"))).toEqual([]);
    expect(screen.sentTexts).toEqual([]);
  });

  test("the send arrow is only an arrow: no visible text, and the old separate Send button and commands row are gone", () => {
    const { screen } = composer();
    expect(screen.root.querySelector(".send")?.textContent).toBe("");
    expect(screen.root.querySelectorAll(".send-label, .replies, .reply")).toEqual([]);
    expect(screen.root.querySelectorAll(".composer-box .slash, .composer-box .send")).toHaveLength(2);
    expect(screen.root.querySelectorAll('.composer [type="submit"]')).toEqual([screen.root.querySelector(".send")!]);
  });
});

describe("while a send is in flight", () => {
  test("the arrow is busy and disabled, still naming its target, and works again when the send ends", () => {
    const { screen, draw } = composer();
    const arrow = () => screen.root.querySelector(".send")!;
    expect([arrow().disabled, arrow().getAttribute("aria-busy")]).toEqual([false, "false"]);
    draw({ sending: true });
    expect([arrow().disabled, arrow().getAttribute("aria-busy"), arrow().getAttribute("aria-label")]).toEqual([true, "true", "Sending to weather-app"]);
    // A disabled arrow does not submit.
    let submitted = 0;
    screen.root.querySelector(".composer")!.addEventListener("submit", () => void submitted++);
    screen.click(arrow());
    expect(submitted).toBe(0);
    draw({ sending: false });
    expect([arrow().disabled, arrow().getAttribute("aria-busy"), arrow().getAttribute("aria-label")]).toEqual([false, "false", "Send to weather-app"]);
    screen.click(arrow());
    expect(submitted).toBe(1);
  });
});

describe("a blocked Agent", () => {
  test("hides the message box and shows the blocked note, and the box comes back when it isn't blocked", () => {
    const { screen, draw } = composer();
    const note = () => screen.root.querySelector(".blocked-note")!;
    expect([screen.root.querySelector(".composer")!.shown, note().shown]).toEqual([true, false]);
    draw({ blocked: true });
    expect([screen.root.querySelector(".composer")!.shown, note().shown]).toEqual([false, true]);
    expect(note().textContent).toContain("Waiting for your answer. Read the question above, then pick with the keys.");
    expect(screen.root.querySelector("#message")!.shown).toBe(false);
    draw({ blocked: false });
    expect([screen.root.querySelector(".composer")!.shown, note().shown]).toEqual([true, false]);
  });
});

describe("a blocked Agent whose question's own typing field is open", () => {
  test("shows the message box, named for the answer, and no blocked note; it goes again when the field closes", () => {
    const { screen, draw } = composer();
    const note = () => screen.root.querySelector(".blocked-note")!;
    draw({ blocked: true, answering: true });
    expect([screen.root.querySelector(".composer")!.shown, note().shown]).toEqual([true, false]);
    expect(screen.field("Your answer for weather-app").placeholder).toBe("Your answer");
    expect(screen.button("Send your answer to weather-app").getAttribute("type")).toBe("submit");
    draw({ blocked: true, answering: false });
    expect([screen.root.querySelector(".composer")!.shown, note().shown]).toEqual([false, true]);
    expect(screen.root.querySelector('label[for="message"]')!.textContent).toBe("Message weather-app");
  });

  test("shows attach but not /, and says only the box itself is not hidden; / comes back after", () => {
    const { screen, draw } = composer();
    const shown = () => [".attach", ".slash", ".send"].map((selector) => screen.root.querySelector(selector)!.shown);
    expect(draw({ blocked: true, answering: true })).toEqual({ hidden: false, typing: true });
    expect(shown()).toEqual([true, false, true]);
    expect(draw({ blocked: true })).toEqual({ hidden: true, typing: false });
    expect(shown()).toEqual([false, false, false]);
    expect(draw({ blocked: false })).toEqual({ hidden: false, typing: false });
    expect(shown()).toEqual([true, true, true]);
  });
});

describe("leaving the screen with the saved commands open", () => {
  test("a later tap on whatever the page shows next is ignored, not an error", () => {
    const { screen } = composer();
    screen.tap(screen.button("Saved commands"));
    expect(screen.dialog("Send a saved command to weather-app").shown).toBe(true);
    const focused = screen.focused();
    screen.root.innerHTML = '<button type="button">A home row</button>';
    const homeRow = screen.root.querySelectorAll("button")[0];
    const prevented: boolean[] = [];
    screen.root.addEventListener("click", (event) => void prevented.push(event.defaultPrevented));
    expect(() => screen.tap(homeRow)).not.toThrow();
    expect(() => screen.tap(homeRow)).not.toThrow();
    expect(prevented).toEqual([false, false]);
    expect([screen.focused(), screen.root.querySelectorAll("button"), homeRow.shown]).toEqual([focused, [homeRow], true]);
    expect([screen.sentKeys, screen.sentTexts]).toEqual([[], []]);
  });
});
