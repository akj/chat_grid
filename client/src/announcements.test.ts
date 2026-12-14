// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAnnouncements } from "./announcements";
import { SettingsStore } from "./settings/settingsStore";
import { installFakeSpeechSynthesis, VOICES } from "./speechSynthesis.fixture";

describe("player announcements", () => {
  beforeEach(() => { vi.useFakeTimers(); document.body.replaceChildren(); localStorage.clear(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  function openHistory(history: HTMLElement) {
    const dialog = history.querySelector("dialog")!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event("close")); };
    history.querySelector<HTMLButtonElement>("button")!.click();
    expect(dialog.open).toBe(true);
    return dialog;
  }

  function findButton(root: HTMLElement, label: string) {
    return Array.from(root.querySelectorAll("button")).find(button => button.textContent === label)!;
  }

  it("shows only recent message text and a History button until the full view is opened", () => {
    const app = setup();
    const speak = vi.spyOn(app.manager.speech!, "speak");
    app.announce("A recent message");
    const recentRow = app.history.querySelector("li")!;
    expect(recentRow.textContent).toBe("A recent message");
    expect(app.history.querySelectorAll(".message-history-summary button")).toHaveLength(1);
    expect(app.history.querySelector("li time")).toBeNull();
    expect(app.history.querySelector("dialog")?.open).toBe(false);
    const dialog = openHistory(app.history);
    expect(dialog.querySelector("li")).toBe(recentRow);
    expect(dialog.querySelector("time")?.dateTime).toBeTruthy();
    expect(dialog.querySelector("select")?.value).toBe("All");
    expect(speak).toHaveBeenCalledExactlyOnceWith("A recent message", false);
  });

  function setup() {
    const status = document.createElement("div");
    const history = document.createElement("section");
    status.setAttribute("role", "status");
    document.body.append(status, history);
    return { ...createAnnouncements({ status, history, storage: new SettingsStore().speech }), status, history };
  }

  it("records messages in All and their category and speaks feedback without recording it", () => {
    const app = setup();
    const speak = vi.spyOn(app.manager.speech!, "speak");
    app.announce("Mira: Hello", "public");
    app.announce("Private message", "private");
    app.announce("You received a clock.");
    app.feedback("Volume 50 percent");
    expect(app.manager.getBuffer("All")!.items.map(item => item.text)).toEqual(["Mira: Hello", "Private message", "You received a clock."]);
    expect(app.manager.getBuffer("Public")!.items.map(item => item.text)).toEqual(["Mira: Hello"]);
    expect(app.manager.getBuffer("Private")!.items.map(item => item.text)).toEqual(["Private message"]);
    expect(app.manager.getBuffer("System")!.items.map(item => item.text)).toEqual(["You received a clock."]);
    expect(speak.mock.calls).toEqual([["Mira: Hello", false], ["Private message", false], ["You received a clock.", false], ["Volume 50 percent", true]]);
    expect(app.status.textContent).toBe("Volume 50 percent");
    expect(app.status.hasAttribute("role")).toBe(false);
    expect(app.history.textContent).toContain("Mira: Hello");
    expect(app.history.textContent).not.toContain("Volume 50 percent");
    expect(app.history.getAttribute("aria-live")).toBe("off");
  });

  it("groups a burst for speech on a fixed deadline while recording each message immediately", () => {
    const app = setup();
    const polite = () => document.querySelector("#chgrid-speech-polite")?.textContent ?? "";

    app.announce("Fine, you win.");
    vi.advanceTimersByTime(10);
    app.announce("You received Ticket.");
    expect(app.status.textContent).toBe("You received Ticket.");
    expect(app.manager.getBuffer("System")!.items.map(item => item.text))
      .toEqual(["Fine, you win.", "You received Ticket."]);
    vi.advanceTimersByTime(5);
    expect(polite()).toBe("");
    vi.advanceTimersByTime(1);
    expect(polite()).toBe("Fine, you win. You received Ticket.");

    app.announce("A later line.");
    vi.advanceTimersByTime(16);
    expect(polite()).toBe("A later line.");
  });

  it("holds spoken text in its live region long enough for a screen reader to read it", () => {
    const app = setup();
    const region = (kind: string) => document.querySelector(`#chgrid-speech-${kind}`)?.textContent ?? "";

    app.feedback("Rules, 2 of 9");
    vi.advanceTimersByTime(1_000);
    // Two frames later the text must still be there; screen readers read it after the key echo.
    expect(region("assertive")).toBe("Rules, 2 of 9");
    app.feedback("Delete, 3 of 9");
    expect(region("assertive")).toBe("Delete, 3 of 9");

    app.announce("You turn on PA microphone.");
    vi.advanceTimersByTime(1_000);
    expect(region("polite")).toBe("You turn on PA microphone.");
    vi.advanceTimersByTime(4_000);
    expect(region("polite")).toBe("");
  });

  it("rewrites a repeated line so it is spoken again", () => {
    const app = setup();
    const region = () => document.querySelector("#chgrid-speech-assertive")!;
    app.feedback("10, 20");
    const observer = new MutationObserver(() => {});
    observer.observe(region(), { childList: true, characterData: true, subtree: true });

    app.feedback("10, 20");
    vi.advanceTimersByTime(50);

    const writes = observer.takeRecords().flatMap(record => Array.from(record.addedNodes, node => node.textContent));
    observer.disconnect();
    expect(writes).toEqual(["10, 20"]);
    expect(region().textContent).toBe("10, 20");
  });

  it("puts a polite question in speech order without adding it to history", () => {
    const app = setup();
    app.announce("Welcome to Rock, Paper, Scissors.");
    app.feedback("OK, Shoot. Rock.", false);

    expect(app.status.textContent).toBe("OK, Shoot. Rock.");
    expect(app.manager.getBuffer("System")!.items.map(item => item.text)).toEqual(["Welcome to Rock, Paper, Scissors."]);
    vi.advanceTimersByTime(16);
    expect(document.querySelector("#chgrid-speech-polite")?.textContent)
      .toBe("Welcome to Rock, Paper, Scissors. OK, Shoot. Rock.");
    expect(document.querySelector("#chgrid-speech-assertive")?.textContent).toBe("");
  });

  it("speaks pending text before immediate feedback without delaying the prompt", () => {
    const app = setup();
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { childList: true, subtree: true });

    app.announce("Welcome to Rock, Paper, Scissors.");
    app.feedback("OK, Shoot. Rock.");
    const writes = observer.takeRecords().flatMap(record => {
      const id = (record.target as HTMLElement).id;
      if (!id?.startsWith("chgrid-speech-")) return [];
      return Array.from(record.addedNodes, node => [id, node.textContent]);
    });
    observer.disconnect();

    expect(writes).toEqual([
      ["chgrid-speech-polite", "Welcome to Rock, Paper, Scissors."],
      ["chgrid-speech-assertive", "OK, Shoot. Rock."],
    ]);
    expect(app.status.textContent).toBe("OK, Shoot. Rock.");
  });

  it("discards pending speech when the session resets", () => {
    const app = setup();
    app.announce("An old receipt.");
    app.reset();
    app.announce("Welcome back.");
    vi.advanceTimersByTime(16);
    expect(document.querySelector("#chgrid-speech-polite")?.textContent).toBe("Welcome back.");
    expect(app.manager.getBuffer("System")!.items.map(item => item.text)).toEqual(["Welcome back."]);
  });

  it("uses library review without recording it, preserving a cursor as new messages arrive", () => {
    const app = setup();
    app.announce("first");
    app.announce("second");
    app.review("first");
    app.announce("third");
    expect(app.manager.current!.current!.text).toBe("first");
    expect(app.history.querySelector("ol")!.textContent).not.toContain("third");
    app.review("next");
    expect(app.manager.current!.current!.text).toBe("second");
    expect(app.status.textContent).toBe("second");
    app.selectBuffer("next");
    expect(document.querySelector("#chgrid-speech-assertive")!.textContent).toBe("Public: 0 items");
    app.review("next");
    expect(document.querySelector("#chgrid-speech-assertive")!.textContent).toBe("Public: no items");
    expect(app.manager.getBuffer("All")!.length).toBe(3);
  });

  it("sets the retention limit on every buffer and retains the reviewed item during eviction", () => {
    const app = setup();
    expect(app.manager.buffers.map(buffer => buffer.maxItems)).toEqual([10_000, 10_000, 10_000, 10_000]);
    for (let index = 0; index < 10_000; index++) {
      app.manager.addItem("All", `retained ${index}`, { silent: true });
      app.manager.addItem("System", `retained ${index}`, { silent: true });
    }
    app.announce("overflow");
    expect(app.manager.getBuffer("All")!.length).toBe(10_000);
    expect(app.manager.getBuffer("System")!.length).toBe(10_000);
    expect(app.manager.getBuffer("All")!.items[0].text).toBe("retained 1");
    app.review("first");
    const dialog = openHistory(app.history);
    expect(dialog.querySelector("li[aria-current='true'] span")?.textContent).toBe("retained 1");
    expect(findButton(dialog, "Older messages").disabled).toBe(true);
    expect(findButton(dialog, "Newer messages").disabled).toBe(false);
    app.reset();
    expect(dialog.open).toBe(false);
    for (const buffer of app.manager.buffers) buffer.maxItems = 2;
    app.announce("first");
    app.announce("second");
    app.review("last");
    app.announce("third");
    expect(app.manager.current!.items.map(item => item.text)).toEqual(["second", "third"]);
    expect(app.manager.current!.current!.text).toBe("second");
    app.reset();
    expect(app.manager.buffers.every(buffer => buffer.length === 0 && buffer.position === -1)).toBe(true);
    expect(app.manager.current!.name).toBe("All");
    expect(app.status.textContent).toBe("");
    expect(app.history.querySelectorAll("li")).toHaveLength(0);
  });

  it("windows visible history and allows older retained messages to be viewed", () => {
    const app = setup();
    for (let index = 0; index < 205; index++) app.announce(`message ${index}`);
    expect(app.history.querySelectorAll("li")).toHaveLength(100);
    expect(app.history.querySelector("ol")!.textContent).not.toContain("message 0");
    const dialog = openHistory(app.history);
    findButton(dialog, "Older messages").click();
    expect(app.history.querySelector("ol")!.textContent).toContain("message 5");
    app.review("first");
    expect(app.history.querySelector("ol")!.textContent).toContain("message 0");
    expect(app.manager.current!.length).toBe(205);
  });

  it("normalizes message whitespace and ignores empty announcements", () => {
    const app = setup();
    const speak = vi.spyOn(app.manager.speech!, "speak");
    app.announce("  Hello\n  world\t ");
    app.announce(" \n\t ");
    expect(app.manager.current!.items.map(item => item.text)).toEqual(["Hello world"]);
    expect(app.status.textContent).toBe("Hello world");
    expect(speak.mock.calls).toEqual([["Hello world", false]]);
  });

  it("reuses visible rows and reveals incoming and reviewed messages without moving focus", () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      const app = setup();
      const grid = document.createElement("button");
      document.body.append(grid);
      grid.focus();
      app.announce("first");
      const first = app.history.querySelector("li")!;
      app.announce("second");
      expect(app.history.querySelector("li")).toBe(first);
      expect(scroll.mock.instances.at(-1)).toBe(app.history.querySelector("li:last-child"));
      for (let index = 0; index < 105; index++) app.announce(`extra ${index}`);
      app.review("first");
      const reviewed = app.history.querySelector('[aria-current="true"]');
      expect(reviewed?.textContent).toContain("first");
      expect(scroll.mock.instances.at(-1)).toBe(reviewed);
      app.announce("latest");
      expect(app.history.querySelector('[aria-current="true"]')).toBe(reviewed);
      expect(scroll.mock.instances.at(-1)).toBe(reviewed);
      app.review("last");
      expect(app.history.querySelector("li:last-child")?.textContent).toContain("latest");
      expect(scroll.mock.instances.at(-1)).toBe(app.history.querySelector("li:last-child"));
      expect(document.activeElement).toBe(grid);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("keeps an older page through incoming messages and eviction, then resumes following latest", () => {
    const app = setup();
    for (const buffer of app.manager.buffers) buffer.maxItems = 205;
    for (let index = 0; index < 205; index++) app.announce(`message ${index}`);
    const dialog = openHistory(app.history);
    const older = findButton(dialog, "Older messages");
    const newer = findButton(dialog, "Newer messages");
    older.click();
    const last = app.history.querySelector("li:last-child");
    app.announce("message 205");
    expect(app.history.querySelector("li:last-child")).toBe(last);
    expect(last?.textContent).toContain("message 104");
    expect(app.history.querySelector('[aria-label="History position"]')?.textContent).toContain("Messages 5–104 of 205");
    newer.click();
    newer.click();
    app.announce("message 206");
    expect(app.history.querySelector("li:last-child")?.textContent).toContain("message 206");
  });

  it("preserves the reviewed item across an eviction and offers an explicit return to latest", () => {
    const app = setup();
    for (const buffer of app.manager.buffers) buffer.maxItems = 105;
    for (let index = 0; index < 105; index++) app.announce(`message ${index}`);
    app.review("first");
    app.review("next");
    const reviewed = app.history.querySelector('[aria-current="true"]');
    app.announce("message 105");
    expect(app.history.querySelector('[aria-current="true"]')).toBe(reviewed);
    expect(reviewed?.textContent).toContain("message 1");
    expect(app.history.querySelector("li:last-child")?.textContent).toContain("message 99");
    findButton(openHistory(app.history), "Newer messages").click();
    app.announce("message 106");
    expect(app.history.querySelector("li:last-child")?.textContent).toContain("message 106");
    app.reset();
    expect(app.history.querySelector('[aria-label="History position"]')?.textContent).toBe("All. No messages.");
  });

  it("pauses following while the visible list is scrolled up and resumes at the bottom", () => {
    const app = setup();
    app.announce("first");
    app.announce("second");
    const list = app.history.querySelector("ol")!;
    Object.defineProperties(list, { scrollHeight: { value: 200 }, clientHeight: { value: 100 } });
    list.scrollTop = 50;
    list.dispatchEvent(new Event("scroll"));
    app.announce("third");
    expect(list.textContent).not.toContain("third");
    expect(list.scrollTop).toBe(50);
    list.scrollTop = 100;
    list.dispatchEvent(new Event("scroll"));
    expect(list.textContent).toContain("third");
    app.announce("fourth");
    expect(list.textContent).toContain("fourth");
  });

  it("keeps a deliberately older page when scrolling to its bottom", () => {
    const app = setup();
    for (let index = 0; index < 305; index++) app.announce(`message ${index}`);
    findButton(openHistory(app.history), "Older messages").click();
    const list = app.history.querySelector("ol")!;
    Object.defineProperties(list, { scrollHeight: { value: 200 }, clientHeight: { value: 100 } });
    list.scrollTop = 100;
    list.dispatchEvent(new Event("scroll"));
    app.announce("newest");
    expect(list.querySelector("li:last-child")?.textContent).toContain("message 204");
  });

  it("preserves the visible row's position when eviction removes a row above it", () => {
    const app = setup();
    for (const buffer of app.manager.buffers) buffer.maxItems = 105;
    for (let index = 0; index < 105; index++) app.announce(`message ${index}`);
    app.review("first");
    const list = app.history.querySelector("ol")!;
    Object.defineProperties(list, { clientHeight: { value: 100 }, scrollHeight: { value: 2000 } });
    for (const row of list.children) {
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
        const top = Array.from(list.children).indexOf(row) * 20 - list.scrollTop;
        return { top, bottom: top + 20 } as DOMRect;
      });
    }
    list.scrollTop = 50;
    list.dispatchEvent(new Event("scroll"));
    const visible = list.children[2];
    const before = visible.getBoundingClientRect().top;
    app.announce("message 105");
    expect(visible.getBoundingClientRect().top).toBe(before);
  });

  it("leaves the selected category's view alone when another category receives a message", () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      const app = setup();
      app.announce("public message", "public");
      app.selectBuffer("next");
      const before = scroll.mock.calls.length;
      app.announce("private message", "private");
      expect(scroll).toHaveBeenCalledTimes(before);
      expect(app.history.querySelector("ol")!.textContent).toContain("public message");
      expect(app.history.querySelector("ol")!.textContent).not.toContain("private message");
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  describe("built-in speech", () => {
    const polite = () => document.querySelector("#chgrid-speech-polite")?.textContent ?? "";
    const assertive = () => document.querySelector("#chgrid-speech-assertive")?.textContent ?? "";

    it("defaults to screen reader output and restores a saved built-in speech choice on reload", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
      const first = setup();
      expect(first.speechSettings.getOutput()).toBe("aria");
      first.announce("Mira: Hello", "public");
      vi.advanceTimersByTime(16);
      expect(polite()).toBe("Mira: Hello");
      expect(tts.texts()).toEqual([]);

      first.speechSettings.setOutput("tts");
      document.body.replaceChildren();
      const reloaded = setup();
      expect(reloaded.speechSettings.getOutput()).toBe("tts");
      reloaded.announce("Welcome back.");
      vi.advanceTimersByTime(16);
      expect(tts.texts()).toEqual(["Welcome back."]);
      expect(polite()).toBe("");
    });

    it("stops the old output before switching without speaking pending lines twice or losing history", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const app = setup();
      app.feedback("Old prompt");
      app.announce("Pending line");
      app.speechSettings.setOutput("tts");
      expect(assertive()).toBe("");
      vi.advanceTimersByTime(16);
      expect(polite()).toBe("");
      expect(tts.texts()).toEqual([]);
      expect(app.manager.getBuffer("All")!.items.map(item => item.text)).toEqual(["Pending line"]);

      app.feedback("Spoken aloud");
      app.speechSettings.setOutput("aria");
      expect(tts.synthesis.cancel).toHaveBeenCalledTimes(2);
      app.feedback("Back on the screen reader");
      expect(assertive()).toBe("Back on the screen reader");
      expect(tts.texts()).toEqual(["Spoken aloud"]);
    });

    it("queues incoming lines without interrupting and interrupts for deliberate review", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const app = setup();
      app.speechSettings.setOutput("tts");
      tts.synthesis.cancel.mockClear();
      app.announce("first");
      app.announce("second");
      vi.advanceTimersByTime(16);
      app.announce("third");
      vi.advanceTimersByTime(16);
      expect(tts.texts()).toEqual(["first second", "third"]);
      expect(tts.synthesis.cancel).not.toHaveBeenCalled();

      app.review("first");
      expect(tts.synthesis.cancel).toHaveBeenCalledTimes(1);
      expect(tts.texts().at(-1)).toBe("first");
      app.announce("fourth");
      app.review("next");
      expect(tts.texts()).toEqual(["first second", "third", "first", "second"]);
      expect(app.manager.current!.items.at(-1)?.text).toBe("fourth");
    });

    it("cancels built-in speech on session reset and keeps the player's preferences", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const app = setup();
      app.speechSettings.setOutput("tts");
      app.speechSettings.setLevel("rate", 0.75);
      app.announce("An old receipt.");
      tts.synthesis.cancel.mockClear();
      app.reset();
      vi.advanceTimersByTime(16);
      expect(tts.synthesis.cancel).toHaveBeenCalledTimes(1);
      expect(tts.texts()).toEqual([]);
      expect(app.speechSettings.getOutput()).toBe("tts");
      expect(app.speechSettings.getLevel("rate")).toBe(0.75);
    });

    it("stops this tab's private speech on reset even if another tab saved Screen reader", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const firstTab = setup();
      firstTab.speechSettings.setOutput("tts");
      firstTab.announce("Private line for the old account", "private");
      vi.advanceTimersByTime(16);
      expect(tts.texts()).toEqual(["Private line for the old account"]);
      setup().speechSettings.setOutput("aria");
      tts.synthesis.cancel.mockClear();
      firstTab.reset();
      expect(tts.synthesis.cancel).toHaveBeenCalledOnce();
      expect(setup().speechSettings.getOutput()).toBe("aria");
    });

    it("still clears private history and permits opting out if the browser refuses to cancel", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const app = setup();
      app.speechSettings.setOutput("tts");
      tts.synthesis.cancel.mockImplementation(() => { throw new Error("blocked"); });
      app.announce("For the old account", "private");
      app.reset();
      expect(app.manager.getBuffer("Private")!.items).toEqual([]);
      app.speechSettings.setOutput("aria");
      app.feedback("Back");
      expect(assertive()).toBe("Back");
    });

    it("applies the chosen voice and levels and can return to the browser's default voice", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const app = setup();
      app.speechSettings.setOutput("tts");
      app.speechSettings.setVoiceId("urn:amelie");
      app.speechSettings.setLevel("rate", 0.75);
      app.speechSettings.setLevel("pitch", 0.25);
      app.speechSettings.setLevel("volume", 0.5);
      app.feedback("Bonjour");
      expect(tts.spoken.at(-1)).toEqual({ text: "Bonjour", voice: VOICES[1], rate: 1.5, pitch: 0.5, volume: 0.5 });

      app.speechSettings.setVoiceId("");
      app.feedback("Default");
      expect(tts.spoken.at(-1)?.voice).toBeNull();
      expect(setup().speechSettings.getVoiceId()).toBe("");
    });

    it("uses the screen reader until voices load, then the browser default until the saved voice returns", () => {
      installFakeSpeechSynthesis(VOICES);
      const saved = setup().speechSettings;
      saved.setOutput("tts");
      saved.setVoiceId("urn:amelie");
      const tts = installFakeSpeechSynthesis([]);
      const app = setup();
      app.feedback("Waiting");
      expect(assertive()).toBe("Waiting");
      expect(tts.texts()).toEqual([]);
      tts.loadVoices([VOICES[0]]);
      app.feedback("Default");
      expect(tts.spoken.at(-1)).toMatchObject({ text: "Default", voice: null });
      tts.loadVoices(VOICES);
      app.feedback("Restored");
      expect(tts.spoken.at(-1)).toMatchObject({ text: "Restored", voice: VOICES[1] });
      tts.loadVoices([]);
      app.feedback("No voices again");
      expect(assertive()).toBe("No voices again");
    });

    it("uses screen reader output when the browser lacks speech synthesis or its utterance constructor", () => {
      installFakeSpeechSynthesis(VOICES);
      setup().speechSettings.setOutput("tts");
      vi.unstubAllGlobals();
      const app = setup();
      expect(app.speechSettings.supported).toBe(false);
      expect(app.speechSettings.getOutput()).toBe("aria");
      app.speechSettings.setOutput("tts");
      expect(app.speechSettings.getOutput()).toBe("aria");
      app.feedback("Still heard");
      expect(assertive()).toBe("Still heard");

      vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] });
      expect(setup().speechSettings.supported).toBe(false);
    });

    it("falls back to the screen reader when the browser refuses to speak", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const app = setup();
      app.speechSettings.setOutput("tts");
      app.announce("Earlier");
      tts.synthesis.speak.mockImplementation(() => { throw new Error("not allowed"); });
      app.feedback("Can you hear me?");
      expect(polite()).toBe("Earlier");
      expect(assertive()).toBe("Can you hear me?");
      expect(app.status.textContent).toBe("Can you hear me?");
      expect(app.speechSettings.getOutput()).toBe("aria");
      tts.loadVoices([]);
      expect(assertive()).toBe("Can you hear me?");
      installFakeSpeechSynthesis(VOICES);
      expect(setup().speechSettings.getOutput()).toBe("tts");
    });

    it("primes built-in speech from a gesture only when it is selected", () => {
      const tts = installFakeSpeechSynthesis(VOICES);
      const app = setup();
      app.speechSettings.prime();
      expect(tts.synthesis.speak).not.toHaveBeenCalled();
      app.speechSettings.setOutput("tts");
      app.speechSettings.prime();
      expect(tts.spoken).toEqual([expect.objectContaining({ text: " ", volume: 0 })]);
      tts.synthesis.speak.mockImplementation(() => { throw new Error("blocked"); });
      app.speechSettings.prime();
      app.feedback("Connecting");
      expect(assertive()).toBe("Connecting");
      expect(setup().speechSettings.getOutput()).toBe("tts");
    });

    it("checks for newly available voices at Connect even if voiceschanged never fired", () => {
      installFakeSpeechSynthesis(VOICES);
      setup().speechSettings.setOutput("tts");
      const tts = installFakeSpeechSynthesis([]);
      const app = setup();
      tts.synthesis.getVoices = () => VOICES;
      app.speechSettings.prime();
      app.feedback("Ready");
      expect(tts.texts()).toEqual(["Ready"]);
    });
  });
});
