// Browser runtime: the only module that knows about Playwright. Swap for CDP behind the same surface.
import { settings } from "./options.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  chromium,
  firefox,
  type Browser as PwBrowser,
  type BrowserContext,
  type BrowserContextOptions,
  type Dialog as PwDialog,
  type Frame,
  type Locator,
  type Page,
  type Request,
} from "playwright";
import { recordNetwork, replayNetwork, type NetworkReplay } from "./network.ts";
import type { FailedRequest } from "./runner.ts";
import {
  ACTIONABLE,
  parseSnapshot,
  renderSnapshot,
  withDialog,
  withClipboard,
  withDownload,
  withPage,
  type AriaNode,
  type Dialog,
  type Download,
  type Observation,
  type Verb,
} from "./observation.ts";

export interface Action {
  verb:
    | Verb
    | "SCROLL"
    | "SCROLL_UP"
    | "WAIT"
    | "ENTER"
    | "PRESS"
    | "ACCEPT"
    | "DISMISS" // ACCEPT/DISMISS: the open browser dialog
    | "GOTO"
    | "BACK"
    | "FORWARD"
    | "RELOAD"
    | "CLOSE_TAB"
    | "SWITCH_TAB" // task 0041
    | "HOVER" // task 0042
    | "UPLOAD" // task 0044: click `ref`, give the file chooser the file `value`
    | "DBLCLICK"
    | "RIGHTCLICK"
    | "DRAG" // task 0045
    | "PASTE"; // task 0062: click `ref`, press Ctrl/Cmd+V
  ref?: string; // element actions only
  to?: string; // DRAG: ref of the element to drop onto
  value?: string; // UPLOAD: a path relative to the feature file; PRESS: the key, as Playwright names it; ACCEPT: a prompt's text; GOTO: URL or path, resolved against the start URL
}

/** Chrome shows this for beforeunload; the page cannot set its own text. */
const LEAVE = "Leave site? Changes you made may not be saved.";

/** Request types that can change what the page shows: only these hold up settle(). */
const RENDERS = new Set(["document", "script", "stylesheet", "xhr", "fetch"]);
/** Resource types whose failure leaves the page incomplete. */
const FAILS = new Set(["document", "xhr", "fetch"]);
/** Cassette replay: a request pending longer than this stops holding settle() (page load, waitForChange). A hung telemetry POST otherwise costs the full `actionTimeout`. */
const REPLAY_REQUEST_MS = 1500;
const QUIET_MS = 100; // no requests in flight and no DOM mutations for this long = settled
const REPLAY_QUIET_MS = 0; // replay: what reads the page next is code that retries (a check, a recorded target), so requests and due timers are enough
const REPLAY_POLL_MS = 10; // replay: how often settle looks again
const POLL_MS = 20; // waitForChange looks for a DOM change this often
const IDLE_GAP_MS = 100; // two idle probes this far apart: promise chains (e.g. reading a fetch body) finish in between
// shortcut: long-lived requests (SSE, long polling), endless chains of short timers and endless animations never go
// quiet, so actions wait up to the full cap (github.com home: open ~5.5 s, some clicks 5 s) and failing checks wait
// `checkTimeout`; ignore such work by URL/type when the waiting costs too much.
// Not tracked: Web Workers. Frames are read one by one (frameSignals); a frame that does not answer within FRAME_MS
// (busy, mid-navigation) is left out of that read.
const FRAME_MS = 500;

/** What one frame says about its own changes (the init script's counters); undefined: no init script there. */
const signalsIn = () => {
  const w = window as unknown as { __lastMutation?: number; __soon?: () => number; __pending?: () => number };
  if (w.__lastMutation === undefined) return undefined;
  // "since" is computed here: performance.now() has another time origin in each frame.
  return [performance.now() - w.__lastMutation, w.__soon?.() ?? 0, w.__pending?.() ?? 0, w.__lastMutation] as const;
};

/**
 * Labels standing in for a native checkbox or radio that is not rendered (display:none behind a styled label, issue
 * #123): the snapshot drops the control and shows the label as plain text. Runs in the page over `label` elements.
 */
const hiddenBoxesIn = (labels: Element[]) =>
  labels.flatMap((l, i) => {
    const c = (l as HTMLLabelElement).control;
    if (
      !(c instanceof HTMLInputElement) ||
      !/^(checkbox|radio)$/.test(c.type) ||
      c.checkVisibility({ opacityProperty: true }) ||
      (window as unknown as UnseenWindow).__drawn?.(c)
    )
      return [];
    const text = (l.textContent ?? "").replace(/\s+/g, " ").trim();
    return text && l.checkVisibility({ opacityProperty: true }) ? [[i, c.type, c.checked, text] as const] : [];
  });

/** The page state hideUnseen() keeps: each hidden element, its style attribute, and its own visibility and priority. */
type UnseenWindow = {
  __unseen?: [HTMLElement, string | null, string, string][];
  __drawn?: (e: Element) => boolean;
  __marked?: (changed: boolean) => void;
};

/** Adds `[current]` to the given refs' lines (Playwright's snapshot drops aria-current). */
const markCurrent = (snapshot: string, refs: ReadonlySet<string>) =>
  refs.size ? snapshot.replace(/ \[ref=(\w+)\]/g, (m, ref) => (refs.has(ref) ? ` [current]${m}` : m)) : snapshot;

/**
 * Adds `[collapsed; hidden entries: "A", "B"]` to collapsed controls' lines: the snapshot drops hidden content, so a
 * Step naming an entry inside a collapsed ToC section or accordion had nothing to pick (task 0024). Links only: hidden
 * headings and buttons were mostly error templates of menus ("Uh oh!", "Please reload this page" on GitHub). Only `ui` gets it;
 * names, values and pageText do not, so a check cannot pass on text that is not shown.
 */
const markCollapsed = (snapshot: string, hidden: ReadonlyMap<string, string[]>) =>
  hidden.size
    ? snapshot
        .split("\n")
        .map((line) => {
          const m = /^\s*- \w+ "((?:[^"\\]|\\.)*)"[^\n]*?( \[ref=\w+\])/.exec(line);
          const entries = m && !/\[expanded\]/.test(line) ? hidden.get(m[1].replace(/\\(.)/g, "$1")) : undefined;
          return entries
            ? line.replace(m![2], ` [collapsed; hidden entries: ${entries.map((e) => `"${e}"`).join(", ")}]${m![2]}`)
            : line;
        })
        .join("\n")
    : snapshot;

/**
 * Adds `[description="..."]` to the lines of elements whose `title` differs from their name: the snapshot drops `title`
 * (task 0042). Matched by name, like markCollapsed.
 */
const markTitles = (snapshot: string, titles: ReadonlyMap<string, string>) =>
  titles.size
    ? snapshot
        .split("\n")
        .map((line) => {
          const m = /^\s*- \w+ "((?:[^"\\]|\\.)*)"[^\n]*?( \[ref=\w+\])/.exec(line);
          const title = m && titles.get(m[1].replace(/\\(.)/g, "$1"));
          return title ? line.replace(m![2], ` [description="${title}"]${m![2]}`) : line;
        })
        .join("\n")
    : snapshot;

/** Adds `[flag]` after the ref of each element in `refs`: parseSnapshot offers it as a target (tasks 0045, 0061). */
const markRefs = (snapshot: string, refs: ReadonlySet<string>, flag: string) =>
  refs.size ? snapshot.replace(/\[ref=(\w+)\]/g, (m, ref) => (refs.has(ref) ? `${m} [${flag}]` : m)) : snapshot;

/** Facts the snapshot lacks, per element (tasks 0045, 0061, 0064); each stays separate for track B. */
type Fact = "draggable" | "scrollable" | "secret" | "editable" | "current" | "busy";

/**
 * `factsIn`: indexes of `els` with a fact, and which. Runs in the page.
 */
const factsIn = (els: Element[]) =>
  els.flatMap((e, i) => {
    const out: string[] = [];
    const style = getComputedStyle(e);
    if (e.getAttribute("draggable") === "true") out.push("draggable");
    // What the snapshot cannot tell: a password field, a field typed into (an editable combobox is a search box with
    // suggestions, not a button-like one), a link marked aria-current. Read here, in the same pass, not per field.
    if (e.matches('input[type="password"]')) out.push("secret");
    // Only what can be a combobox (the one place it is used): every checkbox or hidden input would cost one more call.
    else if (
      e.matches('input[list], [role="combobox"]:is(input, textarea, [contenteditable]:not([contenteditable="false"]))')
    )
      out.push("editable");
    if (e.matches('a[aria-current]:not([aria-current="false"])')) out.push("current");
    // Still loading, as the app says (issue #81): the snapshot shows neither aria-busy nor whether a progress bar has a value.
    if (e.matches('[aria-busy="true"], progress:not([value]), [role="progressbar"]:not([aria-valuenow])'))
      out.push("busy");
    if (/auto|scroll/.test(style.overflowY) && e.scrollHeight > e.clientHeight && e !== document.scrollingElement)
      out.push("scrollable");
    return out.length ? [[i, out] as [number, string[]]] : [];
  });

/**
 * After TYPE's blur, in one call: refocuses the field when asked, then whether it holds `typed`; undefined when the blur
 * removed it (re-rendered: read the current one). Runs in the page.
 */
const afterType = (el: Element, [typed, refocus]: [string, boolean]) => {
  if (!el.isConnected) return undefined;
  // Keep TYPE → Enter working unless on-leave validation took focus, or hid or disabled the field.
  if (refocus && document.activeElement === document.body && el.checkVisibility() && !el.matches(":disabled"))
    (el as HTMLElement).focus();
  if (!(el as HTMLElement).isContentEditable) return (el as HTMLInputElement).value === typed;
  // A contenteditable holds markup, not a string: it keeps typed spaces as NBSPs and counts line breaks by its blocks
  // (#167). Not rendered (an editor hidden on blur), innerText is textContent: no line breaks.
  const shown = el.checkVisibility();
  const lines = (s: string) =>
    s
      .replaceAll("\u00a0", " ")
      .replace(/\n+/g, shown ? "\n" : "")
      .replace(/^\n|\n$/g, "");
  // biome-ignore lint/performance/useDomNodeTextContent: textContent drops the line breaks between blocks.
  return lines((el as HTMLElement).innerText) === lines(typed);
};

/** Hover moves the mouse only; an element that never stops moving (a tooltip shifting the layout) fails fast (task 0042). */
const HOVER_TIMEOUT_MS = 2000;

/** The engine DECISIUM_BROWSER names (issue #129): chromium (default) or firefox. Throws on anything else. */
export function engine(env = process.env.DECISIUM_BROWSER) {
  const name = env || "chromium";
  if (name !== "chromium" && name !== "firefox")
    throw new Error(`DECISIUM_BROWSER must be chromium or firefox, got ${JSON.stringify(env)}`);
  return { name, type: name === "firefox" ? firefox : chromium };
}

export class Browser {
  private browser: PwBrowser;
  /** Public for client step definitions (`this.context` on the World, task 0048). */
  readonly context: BrowserContext;
  /** The tab Steps act on. A tab the page opens (a popup, a target=_blank link) becomes it at once (task 0041). Public as `this.page`. */
  page: Page;
  /** `@replay-network` requests missing from the recording, until the Step that made them fails on them (task 0048). */
  readonly networkMisses: string[] = [];
  private start: string; // GOTO paths resolve against it
  /** Cassette replay (--record none): the page settles by the shorter replay rules. */
  replay = false;
  /** Milliseconds spent per phase this scenario (settle split by what held it: requests, due timers, DOM quiet window). */
  readonly perf: Record<string, number> = {};
  private inflight = 0;
  private pending = new Map<Request, number>(); // the counted requests, by identity: finished or failed ones leave exactly once
  private last?: Observation; // refs are valid for the latest Observation only
  /**
   * Browser dialogs (task 0040). While one is open the page is blocked (snapshots, evaluate, screenshots and clicks
   * hang), so the Observation is the page as it was under it; `opened` resolves when one opens.
   */
  private open?: PwDialog;
  private dialog?: Dialog; // open, or the last one shown until the next action Step
  private under?: Observation; // the page under the dialog
  private opened!: Promise<undefined>;
  private signal!: () => void;
  readonly consoleErrors: string[] = [];
  /** Requests of the Steps' tab that failed since its page started loading (Runtime.failedRequests). */
  private failed: FailedRequest[] = [];
  /** `@replay-network` requests the replay refused: reported as misses, not as the page's failures. */
  private refused = new WeakSet<Request>();
  /** Secret placeholders (`$NAME` -> value): typed for the token, masked back to it in every Observation (task 0030). */
  private secrets: Record<string, string> = {};
  /** A secret was typed: the Playwright trace stores typed text unmasked, so close() keeps none. */
  typedSecret = false;
  /** Task 0044: UPLOAD paths resolve against `files` (the feature's folder); downloads are saved to `downloads`. */
  private files = ".";
  private downloads?: string;
  private download?: Download; // the last finished download, readable for checks
  /** Task 0062: a headed browser may share the OS clipboard; only text copied since the open is shown. */
  private clipboardAtOpen?: string;
  private async readClipboard() {
    return this.page.evaluate(() => navigator.clipboard?.readText()).catch(() => undefined);
  } // undefined: insecure origin (data:)
  private mask(s: string) {
    return Object.entries(this.secrets).reduce((text, [token, value]) => text.replaceAll(value, token), s);
  }
  /** The text to type for a chosen value, resolving secret placeholders. */
  private typed(value: string) {
    if (value in this.secrets) this.typedSecret = true;
    return this.secrets[value] ?? value;
  }

  private constructor(browser: PwBrowser, page: Page, start: string) {
    this.browser = browser;
    this.page = page;
    this.start = start;
    // On the context, not the page: they must follow into tabs the page opens.
    const context = (this.context = page.context());
    context.on("console", (m) => {
      if (m.type() === "error") this.consoleErrors.push(m.text());
    });
    context.on("weberror", (e) => this.consoleErrors.push(`uncaught: ${e.error().message}`));
    const done = (r: Request) => {
      if (this.pending.delete(r)) this.inflight--;
    };
    context.on("request", (r) => {
      if (!RENDERS.has(r.resourceType())) return; // images, fonts, media, beacons, sockets: Playwright does not wait, nor does the DOM depend on them
      this.pending.set(r, Date.now());
      this.inflight++;
    });
    context.on("requestfinished", done);
    context.on("requestfailed", done);
    // Failed requests the page's content depends on: its document and its data. An aborted request was cancelled
    // (a navigation, a superseded search), not failed.
    // A navigation request in a tab still opening has no frame yet (Playwright throws): not the Steps' tab.
    const frame = (r: Request) => {
      try {
        return r.frame();
      } catch {
        return undefined;
      }
    };
    const ours = (r: Request) => FAILS.has(r.resourceType()) && frame(r)?.page() === this.page;
    context.on("request", (r) => {
      if (r.isNavigationRequest() && frame(r) === this.page.mainFrame()) this.failed = []; // a new page
    });
    const fail = (f: FailedRequest) => {
      this.failed.push(f);
      if (this.failed.length > 200) this.failed.shift(); // a page polling a failing endpoint for hours
    };
    context.on("response", (res) => {
      if (res.status() >= 400 && ours(res.request()))
        fail({ request: `${res.request().method()} ${res.url()}`, status: res.status() });
    });
    context.on("requestfailed", (r) => {
      const error = r.failure()?.errorText ?? "failed";
      if (error !== "net::ERR_ABORTED" && ours(r) && !this.refused.has(r))
        fail({ request: `${r.method()} ${r.url()}`, error });
    });
    context.on("page", (p) => {
      this.page = p;
      this.failed = [];
      this.touched = true;
      this.watchDownloads(p);
      this.watchClose(p);
    });
    this.watchDownloads(page);
    this.watchClose(page);
    this.rearm();
    context.on("dialog", (d) => {
      this.open = d;
      this.dialog = {
        type: d.type() as Dialog["type"],
        message: this.mask(d.message()) || (d.type() === "beforeunload" ? LEAVE : ""),
        state: "open",
      };
      this.signal();
    });
  }

  /** Saves each download; counted in flight until saved, so the action that started it settles after it. */
  private watchDownloads(page: Page) {
    page.on("download", (d) => {
      if (!this.downloads) return;
      this.inflight++;
      const path = join(this.downloads, d.suggestedFilename());
      d.saveAs(path)
        .then(() => {
          const bytes = readFileSync(path);
          // Text: no NUL byte. Binary contents are not compared.
          this.download = {
            name: d.suggestedFilename(),
            size: bytes.length,
            text: bytes.includes(0) ? undefined : this.mask(bytes.toString("utf8")),
          };
        })
        .catch(() => {})
        .finally(() => this.inflight--);
    });
  }

  /** The Steps' tab closing itself (a popup calling window.close(), issue #122): Steps go on in its opener, else the last tab. */
  private watchClose(page: Page) {
    page.on("close", async () => {
      if (this.page !== page) return; // CLOSE_TAB switched first
      const opener = await page.opener().catch(() => null);
      const next = opener && !opener.isClosed() ? opener : this.context.pages().at(-1);
      if (!next || this.page !== page) return;
      this.page = next;
      this.failed = [];
      this.touched = true;
    });
  }

  private rearm() {
    this.opened = new Promise((r) => {
      this.signal = () => r(undefined);
    });
  }

  /** `p`, or undefined once a dialog is open: the page is blocked until it is answered. */
  private unblocked<T>(p: Promise<T>): Promise<T | undefined> {
    p.catch(() => {}); // finishes once the dialog is answered; nobody waits for it then
    return Promise.race([p, this.opened]);
  }

  failedRequests(): FailedRequest[] {
    return [...this.failed];
  }

  /** Owns per-Action-step cleanup, including thrown errors. `execute` keeps cleanup actions in the runtime's trace. */
  async actionStep<T>(run: () => Promise<T>, log = console.log, execute = (a: Action) => this.execute(a)): Promise<T> {
    if (!this.open) this.dialog = undefined;
    try {
      return await run();
    } finally {
      // A dialog the last action opens is part of its effect: read once the page settled, like any read.
      while ((await this.catchUp(), this.open)) {
        const d = this.dialog!;
        await execute({ verb: "DISMISS" });
        log(`  Dialog: ${d.type} "${d.message}" was still open when the Step ended: dismissed`);
      }
    }
  }

  /**
   * `trace`: record a Playwright trace, saved by close(tracePath). `secrets`: placeholder token -> value. `files`: the
   * folder UPLOAD paths are relative to; `downloads`: where downloads are saved (none: not saved, not readable).
   * `context`: options that must exist before the page opens (tags, task 0048); `network`: `@replay-network`;
   * `replay`: cassette replay without Jev (see `replay`).
   */
  static async open(
    url: string,
    headed = false,
    trace = false,
    secrets: Record<string, string> = {},
    files = ".",
    downloads?: string,
    context: BrowserContextOptions = {},
    network?: NetworkReplay,
    replay = false,
  ): Promise<Browser> {
    const ff = engine().name === "firefox";
    const browser = await engine().type.launch({
      headless: !headed,
      slowMo: Number(process.env.SLOWMO ?? 0), // SLOWMO=ms: pause per browser action for demos
      // Firefox's clipboard.readText() waits for the user to pick "Paste" from a menu: never, in a test.
      ...(ff && { firefoxUserPrefs: { "dom.events.testing.asyncClipboard": true } }),
    });
    // Task 0062: copy buttons and paste need the clipboard; granted for every origin (file:// and localhost measured).
    // Firefox rejects these permission names; its pref above grants the same.
    const permissions = [...(context.permissions ?? []), ...(ff ? [] : ["clipboard-read", "clipboard-write"])];
    const page = await (await browser.newContext({ ...context, permissions })).newPage();
    if (trace) await page.context().tracing.start({ screenshots: true, snapshots: true });
    // In every document, new tabs included: the time of the last DOM mutation, and a count of work that can still change
    // the page on its own (timers, intervals, animation frames, open sockets). Requests are counted from Node.
    await page.context().addInitScript(() => {
      const w = window as unknown as Window &
        UnseenWindow & { __lastMutation: number; __pending: () => number; __soon: () => number };
      w.__lastMutation = performance.now();
      const observer = new MutationObserver(() => {
        w.__lastMutation = performance.now();
      });
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      // Called by hideUnseen/showUnseen right after their marks, in the same task: drops the observer's records of the
      // marks, which are no page change. One by the page meanwhile, or a change the step saw (changed), still counts.
      w.__marked = (changed) => {
        const ours = new Set(w.__unseen?.map(([e]) => e));
        const records = observer.takeRecords();
        if (changed || records.some((r) => r.attributeName !== "style" || !ours.has(r.target as HTMLElement)))
          w.__lastMutation = performance.now();
      };
      // A native control laid transparent over what draws it (a styled checkbox, a file input on a button): the user
      // sees that drawing and works the control, so it counts as shown (hideUnseen, hiddenBoxesIn).
      const box = (e: Element) => e.getBoundingClientRect();
      w.__drawn = (e) =>
        e.matches("input, select, textarea") &&
        [...(e.parentElement?.children ?? [])].some((s) => {
          const [a, b] = [box(s), box(e)];
          return (
            s !== e &&
            s.checkVisibility({ opacityProperty: true }) &&
            a.left < b.right &&
            b.left < a.right &&
            a.top < b.bottom &&
            b.top < a.bottom
          );
        });

      // Pending work, by id -> due time (ms since page start; Infinity for intervals, which never finish).
      const timers = new Map<unknown, number>(),
        frames = new Set<number>(),
        idles = new Set<number>();
      let sockets = 0;
      const {
        setTimeout: st,
        clearTimeout: ct,
        setInterval: si,
        clearInterval: ci,
        requestAnimationFrame: raf,
        cancelAnimationFrame: caf,
        requestIdleCallback: ric,
        cancelIdleCallback: cic,
      } = w;
      w.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        const id = st(
          (...a: unknown[]) => {
            timers.delete(id);
            if (typeof fn === "function") fn(...a);
          },
          ms,
          ...args,
        );
        timers.set(id, performance.now() + (ms ?? 0));
        return id;
      }) as typeof setTimeout;
      w.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        const id = si(fn, ms, ...args);
        timers.set(id, Infinity);
        return id;
      }) as typeof setInterval;
      // Browsers let either clear function cancel either kind of timer.
      w.clearTimeout = w.clearInterval = (id?: number) => {
        timers.delete(id);
        ct(id);
        ci(id);
      };
      w.requestAnimationFrame = (cb) => {
        const id = raf((t) => {
          frames.delete(id);
          cb(t);
        });
        frames.add(id);
        return id;
      };
      w.cancelAnimationFrame = (id) => {
        frames.delete(id);
        caf(id);
      };
      // A deadline makes the browser run it even if never idle (a busy page, a loaded CI machine): settle waits for it.
      w.requestIdleCallback = (cb, opts) => {
        const id = ric(
          (d) => {
            idles.delete(id);
            cb(d);
          },
          { timeout: 500, ...opts },
        );
        idles.add(id);
        return id;
      };
      w.cancelIdleCallback = (id) => {
        idles.delete(id);
        cic(id);
      };
      // any: constructor args are forwarded untouched
      type Socket = new (...a: any[]) => EventTarget & { readyState: number; close(): void };
      const g = w as unknown as { WebSocket: Socket; EventSource: Socket };
      const Ws = g.WebSocket,
        Es = g.EventSource;
      g.WebSocket = class extends Ws {
        constructor(...a: unknown[]) {
          super(...a);
          sockets++;
          this.addEventListener("close", () => sockets--);
        }
      };
      g.EventSource = class extends Es {
        constructor(...a: unknown[]) {
          super(...a);
          sockets++;
        }
        close() {
          if (this.readyState !== 2 /* CLOSED */) sockets--;
          super.close();
        }
      };
      w.__pending = () => timers.size + frames.size + idles.size + sockets;
      // Work about to change the page: timeouts due within 1 s and idle callbacks. Not intervals, long timers (polling,
      // session refresh) or animation frames (endless animations), which would make every action wait the full cap.
      w.__soon = () => idles.size + [...timers.values()].filter((due) => due - performance.now() <= 1000).length;
    });
    const b = new Browser(browser, page, url);
    b.secrets = secrets;
    b.files = files;
    b.downloads = downloads;
    b.replay = replay; // the load below settles by the replay rules too
    b.clipboardAtOpen = await b.readClipboard();
    try {
      if (network?.mode === "record") await recordNetwork(b.context, network);
      if (network?.mode === "replay")
        await replayNetwork(b.context, network, (r, req) => {
          b.networkMisses.push(r);
          b.refused.add(req);
        });
    } catch (err) {
      await browser.close();
      throw err;
    }
    try {
      const loading = page.goto(url);
      while ((await b.unblocked(loading)) === undefined) await b.execute({ verb: "DISMISS" }); // no Step answers it
    } catch (err) {
      await browser.close();
      const why = (err as Error).message.split("\n")[0].replace(/^page\.goto:\s*/, "");
      throw new Error(`Cannot open ${url}: ${why}. Is the app running and the URL right?`);
    }
    await b.settle();
    while (b.open) await b.execute({ verb: "DISMISS" }); // opened by a timer after the load: no Step answers it either
    return b;
  }

  /**
   * Waits until no request is in flight, no work is due soon (see __soon: lazily loaded code runs idle callbacks and
   * short timers after its scripts arrive, before it renders) and the DOM has not changed for QUIET_MS (capped).
   * `replay`: the shorter replay rules; a page Jev reads live settles by the live ones.
   */
  async settle(sinceAction = true, replay = this.replay): Promise<void> {
    const start = Date.now();
    try {
      await this.settleLoop(start, sinceAction ? this.actedAt : undefined, replay);
      this.unsettled = false;
    } finally {
      this.tally("settle", start);
    }
  }

  /** Requests that hold the page busy: all in flight, or on replay those pending under REPLAY_REQUEST_MS. */
  private waiting(replay = this.replay): Request[] {
    const now = Date.now();
    return [...this.pending].filter(([, t]) => !replay || now - t < REPLAY_REQUEST_MS).map(([r]) => r);
  }

  private tally(key: string, since: number) {
    this.perf[key] = (this.perf[key] ?? 0) + Date.now() - since;
  }

  /** `acted`: the quiet window starts no earlier than the last action (its effect may still be coming), however much later the page is read. */
  private async settleLoop(start: number, acted: number | undefined, replay: boolean): Promise<void> {
    while (Date.now() < start + settings().actionTimeout) {
      // pages that never go quiet continue after `actionTimeout`
      if (this.open) return; // nothing changes until it is answered
      const poll = Date.now();
      const s = await this.unblocked(this.frameSignals());
      const [sinceMutation, soon] = s ? [s.since, s.soon] : [0, 1]; // mid-navigation: not settled yet
      // After an action the window starts no earlier than the action: effects may begin a task later (e.g. hashchange).
      const quiet = acted === undefined ? sinceMutation : Math.min(sinceMutation, Date.now() - acted);
      const waiting = this.waiting(replay);
      const held = this.inflight - this.pending.size + waiting.length; // downloads are in `inflight`, not `pending`
      if (held === 0 && soon === 0 && quiet >= (replay ? REPLAY_QUIET_MS : QUIET_MS)) return;
      const why =
        held > 0
          ? `settle:requests:${waiting[0]?.resourceType() ?? "download"}`
          : soon > 0
            ? "settle:timers"
            : "settle:quiet";
      await sleep(replay ? REPLAY_POLL_MS : 25); // not the page's timer: the page may have just closed (issue #122)
      this.tally(why, poll);
    }
  }

  /**
   * The page's own-change signals over all its frames (issue #121): the least time since a DOM mutation, the sums of
   * soon-due and pending work, and the mutation stamps joined. undefined: the main frame cannot be read (mid-navigation).
   */
  private async frameSignals(): Promise<{ since: number; soon: number; pending: number; stamp: string } | undefined> {
    const main = this.page.mainFrame();
    // The main frame is waited for, as before; a child frame busy or mid-navigation is left out of this read.
    const read = (f: Frame) =>
      f === main
        ? f.evaluate(signalsIn)
        : Promise.race([f.evaluate(signalsIn), sleep(FRAME_MS).then(() => undefined)]).catch(() => undefined);
    const all = await Promise.all(this.page.frames().map(read)).catch(() => undefined);
    if (!all) return undefined;
    const got = all.filter((s) => s !== undefined);
    return {
      since: Math.min(...got.map((s) => s[0])),
      soon: got.reduce((n, s) => n + s[1], 0),
      pending: got.reduce((n, s) => n + s[2], 0),
      stamp: got.map((s) => s[3]).join(","),
    };
  }

  async observe(): Promise<Observation> {
    await this.catchUp();
    const t0 = Date.now();
    try {
      return await this.observeNow();
    } finally {
      this.tally("observe", t0);
    }
  }

  private async observeNow(): Promise<Observation> {
    // The clipboard read goes out with the page read: each round trip to the browser is a wait.
    const [page, read] = this.open
      ? [undefined, undefined]
      : await Promise.all([this.unblocked(this.read()), this.unblocked(this.readClipboard())]);
    if (page) this.under = page;
    const clip = page ? read : undefined;
    const copied = clip && clip !== this.clipboardAtOpen ? this.mask(clip) : undefined;
    const obs = withDialog(
      withClipboard(
        withDownload(this.under ?? withPage(parseSnapshot(""), this.page.url(), ""), this.download),
        copied,
      ),
      this.dialog,
    );
    const loading = this.loading();
    return (this.last = { ...obs, ...(loading ? { loading } : {}) });
  }

  /**
   * A check's evidence that the page may still be filling in content (issue #81): a request it made in flight, live
   * and on replay alike. A request the last action started is its load, however long it takes (the check's deadline
   * bounds the wait). An older one counts only while younger than `actionTimeout`, as for settle(): past that it is
   * long-lived (polling, streams). A quiet network still proves nothing.
   * shortcut: a request the last action started that never ends (a long poll, a hung script) counts until the next
   * action, so absence checks until then end UNVERIFIABLE; any age cap short enough to help would let a slow load
   * pass an absence check while its list is still empty.
   */
  private loading(): string | undefined {
    const now = Date.now();
    const n = [...this.pending.values()].filter((t) => t >= this.actedAt || now - t < settings().actionTimeout).length;
    if (n) return `the page is still loading (${n === 1 ? "a request is" : `${n} requests are`} in flight)`;
  }

  private unsettled = false; // acted on without settle() since

  /**
   * Whoever reads the page waits for the last action's effect, live and on replay alike (ADR 0002). A replay
   * (`--record none`) waits by the shorter replay rules, also where it heals a Step with Jev: the live rules there cost
   * a keyed CI run 2.5x the Playwright spec's time (scripts/replay-bench.ts), for the rare Step that heals.
   */
  private async catchUp(): Promise<void> {
    if (this.unsettled) await this.settle();
  }
  private stamp?: string; // frameSignals' stamp when the latest Observation was read

  /** The DOM changed since the latest Observation (task 0066): the page moved on its own before an action. */
  async stale(): Promise<boolean> {
    const now = (await this.unblocked(this.frameSignals()))?.stamp;
    return now === undefined || now !== this.stamp;
  }

  /**
   * The page's read, reused while nothing can have changed it: no action of ours or of a client step, and the same
   * print (DOM mutation time, field values, checked boxes, focus, URL). Steps observe twice in a row at their boundary
   * (the last Turn of one, the first of the next); the second read is skipped. Main frame only: a page with frames is
   * always read. After an action the print is not asked first, it comes with the read (one round trip less).
   * shortcut: values of fields inside shadow roots are not part of the print; a script that changes one between two
   * Steps without touching the DOM is read only at the next change.
   */
  private async read(): Promise<Observation> {
    if (!this.touched && this.cached && this.page.frames().length === 1) {
      const print = await this.pagePrint();
      if (print !== undefined && print === this.print) return this.cached;
    }
    return this.readNow();
  }

  private cached?: Observation; // the latest page read
  private print?: string; // the page's print when `cached` was read
  /** Set by execute() and by client steps (forget()): the page may have changed in ways no DOM mutation shows. */
  private touched = true;

  /** Drops the latest read: a client step drove the page through `this.page`, not through execute(). */
  forget() {
    this.touched = true;
    this.actedAt = Date.now();
  }
  /** When the page was last acted on (opened, execute(), a client step): requests since are its loads. */
  private actedAt = Date.now();

  /** What the page holds that its snapshot shows, as one string. */
  private async pagePrint(): Promise<string | undefined> {
    return this.page
      .evaluate(() => {
        const w = window as unknown as { __lastMutation?: number; __ids?: WeakMap<Element, number> };
        let h = 2166136261; // FNV-1a, so field values (passwords too) never leave the page
        const mix = (s: string) => {
          for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
        };
        for (const e of document.querySelectorAll("input, textarea, select")) {
          const f = e as HTMLInputElement;
          mix(f.type === "checkbox" || f.type === "radio" ? `${f.checked}` : f.value);
          mix("\u0001");
        }
        const ids = (w.__ids ??= new WeakMap()); // an id per focused element, so focus moving shows in the print
        const active = document.activeElement;
        if (active && !ids.has(active)) ids.set(active, performance.now());
        return `${w.__lastMutation}|${location.href}|${active ? ids.get(active) : "-"}|${h >>> 0}`;
      })
      .catch(() => undefined);
  }

  private async readNow(): Promise<Observation> {
    // The DOM reads that do not depend on the snapshot's refs go out together (each round trip is a wait); the
    // facts come before the page snapshot, whose refs they give.
    this.touched = false; // an action from here on sets it again
    const [signals, print, found, collapsed, titles, title, boxes] = await Promise.all([
      this.frameSignals(), // before the snapshot below: a change after it shows as another stamp
      this.pagePrint(), // likewise
      this.facts(),
      this.collapsed(),
      this.titles(),
      this.page.title().catch(() => ""), // mid-navigation
      this.hiddenBoxes(),
    ]);
    this.stamp = signals?.stamp;
    this.print = print;
    const refs = (fact: Fact) => new Set([...found].filter(([, f]) => f.includes(fact)).map(([ref]) => ref));
    const snapshot = this.markBoxes(renderSnapshot(await this.named()), boxes);
    const combobox = new Set([...snapshot.matchAll(/- combobox\b[^\n]*\[ref=(\w+)\]/g)].map((m) => m[1]));
    const secret = refs("secret");
    const editable = new Set([...refs("editable")].filter((ref) => combobox.has(ref)));
    const current = refs("current");
    // shortcut: masks the value as the snapshot spells it; a value with quotes or backslashes (escaped there) or shown
    // reformatted would slip through, and screenshots show a secret typed into a non-password field; mask those if needed.
    const marked = this.mask(
      markRefs(
        markRefs(
          markRefs(
            markTitles(markCollapsed(markCurrent(snapshot, current), collapsed), titles),
            refs("draggable"),
            "draggable",
          ),
          refs("scrollable"),
          "scrollable",
        ),
        refs("busy"),
        "busy",
      ),
    );
    const pageTitle = this.mask(title);
    const tabs = this.context.pages();
    const where = tabs.length > 1 ? `${tabs.length} open, this is tab ${tabs.indexOf(this.page) + 1}` : undefined;
    return (this.cached = withPage(
      parseSnapshot(marked, secret, editable),
      this.mask(this.page.url()),
      pageTitle,
      where,
    ));
  }

  /**
   * The page snapshot, with the accessible names the "ai" mode dropped given back to controls. Playwright's
   * `removeRedundantNames` removes a name computed from content whenever that content shows among the children, so a
   * react-admin menu item came out as a nameless `menuitem` over a `paragraph: Customers`: Jev could pick it, but no
   * Step could name it. Exact names, read per ref in "default" mode (which keeps them, but has no refs). Controls
   * only: rows and cells would repeat their whole text, which is why Playwright drops it. An element snapshot makes
   * the refs of the page snapshot stop resolving, so the page is snapshotted again after the reads: it reuses the refs.
   */
  private async named(): Promise<AriaNode[]> {
    const marked = await this.hideUnseen();
    try {
      return await this.namedNow();
    } finally {
      if (marked.length) await this.showUnseen(marked);
    }
  }

  /**
   * Hides what a user cannot see in every frame with `visibility:hidden`, which looks the same and which the snapshot
   * drops: Playwright's snapshot keeps it (issue #151; aria-hidden would not do, the "ai" snapshot keeps those).
   * Unseen: an opacity:0 element and all under it, and a subtree that paints nothing (its text transparent or of size
   * 0, no background, border, shadow, outline, pseudo-element content or replaced element). The focused element and its
   * ancestors stay: hiding it would blur it. showUnseen() takes the marks off; neither shows as a page change.
   * shortcut: open shadow roots are not searched, walk them if a page needs it.
   */
  private async hideUnseen() {
    return this.inFrames(() => {
      const w = window as unknown as UnseenWindow;
      const clear = (c: string) => /^transparent$|rgba\(.*,\s*0\)$|\/\s*0\)$/.test(c);
      const paints = (e: Element, s: CSSStyleDeclaration) => {
        if (e.matches("img, svg, canvas, video, iframe, object, embed, picture, input, select, textarea, hr"))
          return true;
        const fill = s.getPropertyValue("-webkit-text-fill-color") || s.color;
        const clipped = /text/.test(s.backgroundClip + s.getPropertyValue("-webkit-background-clip"));
        const text = s.fontSize !== "0px" && (!clear(fill) || clipped || s.textShadow !== "none");
        const box =
          s.backgroundImage !== "none" ||
          !clear(s.backgroundColor) ||
          s.boxShadow !== "none" ||
          (s.outlineStyle !== "none" && s.outlineWidth !== "0px") ||
          ["Top", "Right", "Bottom", "Left"].some(
            (side) =>
              s.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none" &&
              s.getPropertyValue(`border-${side.toLowerCase()}-width`) !== "0px" &&
              !clear(s.getPropertyValue(`border-${side.toLowerCase()}-color`)),
          ) ||
          ["::before", "::after", "::marker"].some((p) => !/^(none|normal)$/.test(getComputedStyle(e, p).content));
        return text || box;
      };
      const kept = new Set<Element>();
      for (let e = document.activeElement; e; e = e.parentElement) kept.add(e);
      const unseen = new Set<Element>();
      const roots: Element[] = [];
      // Whether e paints nothing; children before their parent. Not into what the snapshot drops anyway (display:none,
      // content-visibility:hidden): that costs a style read per element, and is all of the time this takes.
      const blank = (e: Element): boolean => {
        const s = getComputedStyle(e);
        if (s.display === "none" || s.contentVisibility === "hidden") return true;
        if (s.opacity === "0" && !w.__drawn?.(e)) {
          roots.push(e);
          for (const d of [e, ...e.querySelectorAll("*")]) unseen.add(d);
          return true;
        }
        const children = [...e.children].map(blank); // every child: each may hold an unseen part of its own
        if (children.every(Boolean) && !paints(e, s)) return (unseen.add(e), true);
        return false;
      };
      if (document.body) blank(document.body);
      unseen.delete(document.body!);
      w.__unseen = [...unseen]
        .filter((e): e is HTMLElement => "style" in e && !kept.has(e))
        .map((e) => [
          e,
          e.hasAttribute("style") ? e.style.cssText : null,
          e.style.getPropertyValue("visibility"),
          e.style.getPropertyPriority("visibility"),
        ]);
      if (!w.__unseen.length) return false;
      for (const [e] of w.__unseen) e.style.setProperty("visibility", "hidden", "important");
      // A visibility transition (transition: all) would keep it shown until its end: ours end now.
      for (const [e] of w.__unseen)
        for (const a of e.getAnimations()) if ((a as CSSTransition).transitionProperty === "visibility") a.finish();
      // A fade still running shows its end with no mutation; finite ones only, a hidden spinner never ends.
      w.__marked?.(
        roots.some((r) => r.getAnimations().some((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))),
      );
      return true;
    });
  }

  /** Takes hideUnseen()'s marks off; a change the page made meanwhile still counts as one. */
  private async showUnseen(frames: Frame[]) {
    await this.inFrames(() => {
      const w = window as unknown as UnseenWindow;
      let changed = false;
      // shortcut: a visibility the page set on a hidden element during the read is overwritten by the saved one; keep
      // the page's if a page is seen doing that.
      for (const [e, attr, value, priority] of w.__unseen ?? []) {
        if (value) e.style.setProperty("visibility", value, priority);
        else e.style.removeProperty("visibility");
        if (attr === null && e.getAttribute("style") === "") e.removeAttribute("style");
        for (const a of e.getAnimations()) if ((a as CSSTransition).transitionProperty === "visibility") a.finish();
        changed ||= (e.hasAttribute("style") ? e.style.cssText : null) !== attr;
      }
      w.__marked?.(changed);
      w.__unseen = undefined;
      return false;
    }, frames);
  }

  /** Runs a hideUnseen/showUnseen step in every frame. */
  /** Runs a hideUnseen/showUnseen step in the given frames; returns those where it hid something. */
  private async inFrames(step: () => boolean, frames = this.page.frames()) {
    // A frame mid-navigation or gone: its next read is fresh.
    const hid = await Promise.all(frames.map((f) => f.evaluate(step).catch(() => false)));
    return frames.filter((_, i) => hid[i]);
  }

  private async namedNow(): Promise<AriaNode[]> {
    const snap = async () => (await this.page.ariaSnapshotJSON({ mode: "ai" })) as AriaNode[];
    const nameless = (nodes: AriaNode[]): Exclude<AriaNode, string>[] =>
      nodes.flatMap((n) =>
        typeof n === "string"
          ? []
          : [
              ...(n.ref && !n.name && n.children?.length && ACTIONABLE.has(n.role) ? [n] : []),
              ...nameless(n.children ?? []),
            ],
      );
    const page = await snap();
    const first = nameless(page);
    if (!first.length) return page;
    const names = new Map<string, string>();
    await Promise.all(
      first.map(async ({ ref }) => {
        const line = await this.page
          .locator(`aria-ref=${ref}`)
          .ariaSnapshot({ mode: "default", depth: 0, timeout: 1000 })
          .catch(() => ""); // gone mid-read: stays nameless this time
        const name = /^- \S+ "((?:[^"\\]|\\.)*)"/.exec(line)?.[1];
        if (name) names.set(ref!, name.replace(/\\(.)/g, "$1"));
      }),
    );
    const nodes = await snap();
    for (const n of nameless(nodes)) n.name = names.get(n.ref!) ?? n.name;
    return nodes;
  }

  /** Collapsed controls (`aria-expanded=false` + `aria-controls`, closed `<details>`) by name -> hidden entries they hold. */
  private async collapsed(): Promise<Map<string, string[]>> {
    // Every frame (iframes are in the snapshot); shortcut: open shadow roots are not searched, walk them if a page needs it.
    const found = (
      await Promise.all(
        this.page.frames().map((f) =>
          f
            .evaluate(() => {
              // Accessible-name approximation: aria-label, else text without aria-hidden parts (Wikipedia's "1.1" numbers).
              const text = (n: Node): string =>
                n.nodeType === Node.TEXT_NODE
                  ? (n.textContent ?? "")
                  : (n as Element).getAttribute?.("aria-hidden") === "true"
                    ? ""
                    : [...n.childNodes].map(text).join(" ");
              const name = (e: Element) => (e.getAttribute("aria-label") || text(e)).replace(/\s+/g, " ").trim();
              const controls = [
                ...document.querySelectorAll('[aria-expanded="false"][aria-controls], details:not([open]) > summary'),
              ];
              return controls
                .map((c) => {
                  const scope =
                    c.tagName === "SUMMARY"
                      ? [c.parentElement!]
                      : c
                          .getAttribute("aria-controls")!
                          .split(/\s+/)
                          .map((id) => document.getElementById(id))
                          .filter((e) => e !== null);
                  const entries = [
                    ...new Set(
                      scope
                        .flatMap((s) => [...s.querySelectorAll("a[href]")])
                        .filter((e) => !e.checkVisibility({ opacityProperty: true }))
                        .map(name)
                        .filter(Boolean),
                    ),
                  ];
                  return [
                    name(c),
                    entries.slice(0, 10).map((e) => (e.length > 60 ? e.slice(0, 60) + "…" : e).replace(/["\]]/g, "'")),
                  ] as const;
                })
                .filter(([n, entries]) => n && entries.length);
            })
            .catch(() => [] as (readonly [string, string[]])[]),
        ),
      )
    ).flat(); // mid-navigation: no hints this time
    // shortcut: matched by name, so two collapsed controls with the same name and different entries get the first
    // one's; resolve by ref (one locator call per candidate) if a page shows that.
    const out = new Map<string, string[]>();
    for (const [n, entries] of found) if (!out.has(n)) out.set(n, entries);
    return out;
  }

  /** `title` attributes of visible elements by name, where the title says more than the name. */
  private async titles(): Promise<Map<string, string>> {
    const found = (
      await Promise.all(
        this.page.frames().map((f) =>
          f
            .locator("[title]")
            .evaluateAll((els) =>
              els
                .filter((e) => e.checkVisibility({ opacityProperty: true }))
                .map((e) => {
                  const name = (e.getAttribute("aria-label") || (e as HTMLElement).textContent || "")
                    .replace(/\s+/g, " ")
                    .trim();
                  const title = e.getAttribute("title")!.replace(/\s+/g, " ").trim();
                  return [name, (title.length > 60 ? title.slice(0, 60) + "…" : title).replace(/["\]]/g, "'")] as const;
                })
                .filter(([n, t]) => n && t && n !== t),
            )
            .catch(() => [] as (readonly [string, string])[]),
        ),
      )
    ).flat(); // mid-navigation
    // shortcut: matched by name, so two same-named elements with different titles get the first one's.
    const out = new Map<string, string>();
    for (const [n, t] of found) if (!out.has(n)) out.set(n, t);
    return out;
  }

  /**
   * Facts by ref, for elements `factsIn` picks in any frame (open shadow roots included): one DOM read per frame, then
   * one element snapshot per match. Run before the page snapshot: an element snapshot invalidates older refs, and the
   * page snapshot after it reuses the refs it gave. Reading per ref instead took ~2 s per Observation on Wikipedia.
   */
  private async facts(): Promise<Map<string, Fact[]>> {
    const out = new Map<string, Fact[]>();
    for (const f of this.page.frames()) {
      const all = f.locator("body *");
      const hits = await all.evaluateAll(factsIn).catch(() => [] as [number, string[]][]);
      // All at once: the element snapshots only read, and each round trip is a wait.
      const lines = await Promise.all(
        hits.map(([i]) =>
          all
            .nth(i)
            .ariaSnapshot({ mode: "ai", depth: 0, timeout: 1000 })
            .catch(() => ""),
        ),
      );
      hits.forEach(([, found], k) => {
        const ref = /\[ref=(\w+)\]/.exec(lines[k])?.[1];
        if (ref) out.set(ref, found as Fact[]);
      });
    }
    return out;
  }

  /** Labels of hidden checkboxes and radios (see hiddenBoxesIn) in every frame, in document order, with their locators. */
  private async hiddenBoxes() {
    const out: { type: string; checked: boolean; text: string; at: Locator }[] = [];
    for (const f of this.page.frames()) {
      const labels = f.locator("label");
      const hits = await labels.evaluateAll(hiddenBoxesIn).catch(() => []);
      for (const [i, type, checked, text] of hits) out.push({ type, checked, text, at: labels.nth(i) });
    }
    return out;
  }

  /** Refs given to hidden-box labels (markBoxes), valid for the latest read like the snapshot's. */
  private boxes = new Map<string, Locator>();
  private at(ref: string): Locator {
    return this.boxes.get(ref) ?? this.page.locator(`aria-ref=${ref}`);
  }

  /**
   * Shows each hidden-box label as the control it stands for, with its own ref: its text line becomes a `checkbox` or
   * `radio` line (a wrapper holding only that text keeps its line and gets it as a child).
   * shortcut: labels are paired with snapshot lines by text in document order; a label whose text the snapshot splits
   * or reformats stays plain text. Pair by DOM position if a page shows that.
   */
  private markBoxes(snapshot: string, boxes: Awaited<ReturnType<Browser["hiddenBoxes"]>>): string {
    this.boxes = new Map();
    if (!boxes.length) return snapshot;
    const lines = snapshot.split("\n");
    const used = new Set<number>(); // frames are read one by one, but the snapshot shows an iframe where it sits
    const unquote = (s: string) => {
      try {
        return s.startsWith('"') ? (JSON.parse(s) as string) : s;
      } catch {
        return s;
      }
    };
    boxes.forEach((box, n) => {
      const ref = `h${n + 1}`;
      const control = `- ${box.type} ${JSON.stringify(box.text)}${box.checked ? " [checked]" : ""} [ref=${ref}]`;
      for (let k = 0; k < lines.length; k++) {
        const m = !used.has(k) && /^(\s*)- (text|\w+(?: \[[^\]]+\])*): (.*)$/.exec(lines[k]);
        if (!m || unquote(m[3]) !== box.text) continue;
        lines[k] = m[2] === "text" ? `${m[1]}${control}` : `${m[1]}- ${m[2]}:\n${m[1]}  ${control}`;
        this.boxes.set(ref, box.at);
        used.add(k);
        return;
      }
    });
    return lines.join("\n");
  }

  /**
   * Executes one action and checks its effect where the effect is deterministic (TYPE/SELECT). An action that opens a
   * dialog returns once it is open (its effect check is skipped); ACCEPT/DISMISS answer it.
   */
  async execute(action: Action): Promise<void> {
    const { verb, value = "" } = action;
    this.touched = true;
    this.actedAt = Date.now();
    if (verb === "ACCEPT" || verb === "DISMISS") {
      const d = this.open;
      if (!d) throw new Error("no browser dialog is open");
      this.open = undefined;
      this.dialog = { ...this.dialog!, state: verb === "ACCEPT" ? "accepted" : "dismissed" };
      this.rearm(); // before answering: the next dialog may open at once
      await (verb === "ACCEPT" ? d.accept(this.typed(value)) : d.dismiss());
    } else {
      const t = Date.now();
      const on = this.page;
      await this.unblocked(this.perform(action)).catch((err) => {
        // The action closed its own tab (window.close() in a click handler): Playwright rejects the action it already
        // performed whenever the close lands before the action returns. That close is its effect (issue #122).
        if (!on.isClosed()) throw err;
      });
      this.tally(`perform:${verb}`, t);
    }
    // No wait after an action, live or replayed: the next read of the page waits for its effect (observe, ADR 0002).
    this.unsettled = true;
  }

  /**
   * Moves the mouse to the middle of `t`, scrolled into view, and returns that point; undefined when `t` has no box.
   * A plain move, not Playwright's hover: that fails when the move itself replaces the element (issue #152).
   */
  private async reach(t: Locator, timeout: number): Promise<{ x: number; y: number } | undefined> {
    // Not scrollIntoViewIfNeeded: it times out in a cross-origin frame. Waits, like Playwright, until the box stays put
    // for two animation frames: a moving element is not reached.
    await t.evaluate(
      async (e, until) => {
        e.scrollIntoView({ block: "nearest", inline: "nearest" });
        const at = () => JSON.stringify(e.getBoundingClientRect());
        for (let was = at(), still = 0; still < 2; ) {
          await new Promise(requestAnimationFrame);
          const now = at();
          still = now === was ? still + 1 : 0;
          if (!still && Date.now() > until) throw new Error("element is not stable");
          was = now;
        }
      },
      Date.now() + timeout,
      { timeout },
    );
    const box = await t.boundingBox({ timeout });
    if (!box) return undefined;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await this.page.mouse.move(at.x, at.y);
    return at;
  }

  /** Whether `t` is what its middle point shows and can take a press; undefined when it went away while read. */
  private async hit(t: Locator): Promise<boolean | undefined> {
    return t
      .evaluate(
        (e) => {
          const r = e.getBoundingClientRect();
          // Replaced since it was found (a ticking widget): its box is empty, so the point says nothing about it.
          if (!e.isConnected) return undefined;
          const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return !!at && e.contains(at) && !e.matches(":disabled");
        },
        undefined,
        { timeout: 1000 },
      )
      .catch(() => undefined);
  }

  private async perform({ verb, ref, to, value = "" }: Action): Promise<void> {
    const opts = { timeout: settings().interactionTimeout }; // includes the navigation a click starts
    if ((verb === "SCROLL" || verb === "SCROLL_UP") && ref) await this.reach(this.at(ref), opts.timeout); // the wheel scrolls what is under the mouse
    if (verb === "SCROLL" || verb === "SCROLL_UP") await this.page.mouse.wheel(0, verb === "SCROLL" ? 600 : -600);
    else if (verb === "ENTER") await this.page.keyboard.press("Enter");
    else if (verb === "PRESS")
      await this.page.keyboard.press(value); // to whatever has focus
    else if (verb === "WAIT") await this.waitForChange((await this.observe()).text, settings().actionTimeout);
    else if (verb === "GOTO") await this.page.goto(new URL(value, this.start).href);
    else if (verb === "BACK") await this.page.goBack();
    else if (verb === "FORWARD") await this.page.goForward();
    else if (verb === "RELOAD") await this.page.reload();
    else if (verb === "CLOSE_TAB" || verb === "SWITCH_TAB") {
      const tabs = this.context.pages();
      if (tabs.length < 2) throw new Error("only one tab is open");
      const from = this.page;
      this.page = tabs[(tabs.indexOf(from) + tabs.length - 1) % tabs.length]; // the previous tab
      await this.page.bringToFront();
      if (verb === "CLOSE_TAB") await from.close();
    } else {
      const target = this.at(ref!);
      // The app may replace the control while re-rendering (a sorted list redrawn on change, a ticking widget, a row
      // keyed by the value typed into it): a locator by role and name inside its container finds the current one on every
      // call, while the ref finds only the element read. The container is the nearest one read around the control that
      // is still on the page (a re-render may replace the nearest ones with it), and it must hold exactly one control of
      // that role and name: several, or none, and no control is known to be this one, so the ref decides. The runner
      // finds a redrawn control the same way (runner.ts redrawnAs).
      const el = this.last?.elements.find((e) => e.ref === ref);
      const now = async () => {
        if (!el) return target;
        for (let p = el.parent; ; p = p?.parent) {
          const scope = !p ? this.page : p.role === "iframe" ? this.at(p.ref).contentFrame() : this.at(p.ref);
          const same = scope.getByRole(el.role as Parameters<Page["getByRole"]>[0], { name: el.name, exact: true });
          const n = await same.count();
          if (n === 1) return same;
          if (n > 1 || !p || (await this.at(p.ref).count())) return target;
        }
      };
      // A user's pointer reaches the control, then presses whatever is under it (issue #152): when the move itself
      // replaced the control (a link swapped on mouseenter), the press goes to the point, not to the detached element.
      const press = async (how: { button?: "left" | "right"; clickCount?: number } = {}) => {
        let until: number | undefined;
        const remaining = () => (until === undefined ? opts.timeout : Math.max(1, until - Date.now()));
        for (;;) {
          const t = await now();
          const at = await this.reach(t, remaining());
          // Gone after the move: the move replaced it, and what is under the pointer gets the press.
          if (at && !(await t.count())) return this.page.mouse.click(at.x, at.y, how);
          // Force keeps Playwright's navigation wait without requiring a ticking control to stop moving.
          let there: boolean | undefined = false;
          const hitDeadline = until ?? Date.now() + opts.timeout;
          while (at && (there = await this.hit(t)) === undefined && Date.now() < hitDeadline);
          const timeout = remaining();
          until ??= Date.now() + timeout;
          try {
            await t.click({ ...how, timeout, force: !!there });
            return;
          } catch (err) {
            // These forced-click errors occur before dispatch. Never retry a click that may already have landed.
            if (
              !there ||
              Date.now() >= until ||
              !/^locator\.click: Element is (?:not visible|outside of the viewport)(?:\r?\n|$)/.test(
                (err as Error).message,
              )
            )
              throw err;
          }
        }
      };
      if (verb === "CLICK") await press();
      else if (verb === "HOVER") {
        const t = await now();
        if (!(await this.reach(t, HOVER_TIMEOUT_MS))) await t.hover({ timeout: HOVER_TIMEOUT_MS }); // not laid out yet
      } else if (verb === "DBLCLICK") await press({ clickCount: 2 });
      else if (verb === "RIGHTCLICK") await press({ button: "right" });
      else if (verb === "DRAG") {
        const from = await now();
        if (!(await this.reach(from, opts.timeout))) return from.dragTo(this.at(to!), opts);
        await this.page.mouse.down();
        if (!(await this.reach(this.at(to!), opts.timeout))) throw new Error("the drop target is not shown");
        await this.page.mouse.up();
      } else if (verb === "PASTE") {
        await press();
        await this.page.keyboard.press("ControlOrMeta+V");
      } else if (verb === "UPLOAD") {
        const path = resolve(this.files, value);
        if (!existsSync(path) || !statSync(path).isFile())
          throw new Error(`no file "${value}" next to the feature file`);
        // File inputs are often hidden behind a button: the click opens the chooser, which gets the file.
        const [chooser] = await Promise.all([this.page.waitForEvent("filechooser", opts), press()]);
        await chooser.setFiles(path, opts);
      } else {
        if (verb === "TYPE") {
          const typed = this.typed(value);
          await (await now()).fill(typed, opts);
          const field = await (await now()).elementHandle(opts);
          let held: boolean | undefined; // undefined: not read yet
          if (field) {
            try {
              const left = await this.unblocked(
                field.evaluate((el) => {
                  (el as HTMLElement).blur();
                  return true;
                }),
              );
              if (!left || this.open) return; // A blur dialog is answered in a later Turn; never refocus behind it.
              held = await field.evaluate(afterType, [typed, true] as [string, boolean]);
            } finally {
              await field.dispose();
            }
          }
          // Message omits the values: the field may be a password.
          held ??= await (await now()).evaluate(afterType, [typed, false] as [string, boolean], opts);
          if (!held) throw new Error("field does not hold the typed value after TYPE");
        } else {
          const label = this.typed(value);
          await (await now()).selectOption({ label }, opts);
          const shown = await (await now()).evaluate(
            (el) => (el as HTMLSelectElement).selectedOptions[0]?.label,
            undefined,
            opts,
          );
          if (shown !== label) throw new Error(`select shows "${this.mask(shown ?? "")}" after SELECT "${value}"`);
        }
      }
    }
  }

  /**
   * Waits until the Observation differs from `since` (true), the timeout passes, or the page cannot change on its
   * own any more (false): no request, timer, animation frame or socket pending on two polls in a row.
   */
  async waitForChange(since: string, timeoutMs = settings().actionTimeout): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    let idleBefore = false;
    let idleAt = Date.now(); // first idle probe one gap after the call, as before
    let seen: string | undefined; // the stamp at the last snapshot: no DOM mutation since means no new snapshot
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const stamp = (await this.unblocked(this.frameSignals()))?.stamp;
      const moved = stamp === undefined || stamp !== seen;
      seen = stamp;
      if (moved && (await this.observe()).text !== since) {
        // The change is already here. Live, let it finish before Jev reads the page; on replay what comes next waits for
        // what it needs (a recorded target, a check's expected state), as a Playwright spec does.
        if (!this.replay) await this.settle(false);
        return true;
      }
      if (Date.now() - idleAt < IDLE_GAP_MS) continue;
      const idle = await this.idle();
      idleAt = Date.now();
      if (idle && idleBefore) return false;
      idleBefore = idle;
    }
    return false;
  }

  /** True when nothing pending in the page can change it without user input. */
  private async idle(): Promise<boolean> {
    if (this.open) return true; // blocked until answered
    if (this.inflight - this.pending.size + this.waiting().length > 0) return false;
    const s = await this.unblocked(this.frameSignals());
    return s?.pending === 0; // undefined: mid-navigation, or a dialog opened: not idle
  }

  screenshot(path: string): Promise<unknown> {
    return this.unblocked(this.page.screenshot({ path }).catch(() => undefined)); // a missing screenshot must not fail the test
  }

  /** `tracePath`: where to save the Playwright trace started by open(..., trace); omitted, or a secret typed = discard it. */
  async close(tracePath?: string): Promise<void> {
    if (tracePath && !this.typedSecret) await this.context.tracing.stop({ path: tracePath }).catch(() => undefined);
    await this.context.close(); // writes a @replay-network recording
    await this.browser.close();
  }
}
