// Boot: find the document (embedded = static, fetched from /document = live), set up buffers and
// the param store, mount the deck (or the notes window, or the print pages), connect the live
// transport, and in shot mode (?shot=1) write the report and set window.__stagekit_ready
// (docs/contract.md sections 10 and 12).

import { createApp, h, nextTick, reactive, type App } from "vue";
import { createPinia } from "pinia";
import type { StagekitDocument } from "@/contract/types";
import { DOCUMENT_VERSION } from "@/contract/spec";
import { DOCUMENT_PATH } from "@/contract/protocol";
import { BufferCache } from "./buffers";
import { installCaptureApi, useManualClock } from "./capture";
import { lastStop, lastStops, parseHash, type DeckPosition } from "./deck";
import { NotesView, presenterSession } from "./notes";
import { announcePicture, followPicture } from "./presenter";
import { PrintView } from "./print";
import type { ReportLevel } from "./registry";
import { finishShot, LIVE_ANSWER_TIMEOUT, liveGate, REPORT_ELEMENT_ID, waitUntilShownDrawn, writeReport, type ReportEntry, type ShotReport } from "./shot";
import type { SlideContext } from "./slide";
import { Stage, type StageApi, type StageStatus } from "./stage";
import { useParamStore, type ParamStore, type ParamValue } from "./store";
import { createTransport, liveParams, refIds, type LiveTransport } from "./transport";

export { REPORT_ELEMENT_ID };
export type { ReportEntry, ShotReport };

export const DOCUMENT_ELEMENT_ID = "stagekit-document";
export const MOUNT_ELEMENT_ID = "stagekit-app";

export interface StageHandle {
  app: App;
  document: StagekitDocument;
  store: ParamStore;
  buffers: BufferCache;
  live: boolean;
  /** Navigation (deck view only; null in the notes and print views). */
  stage: StageApi | null;
  unmount(): void;
}

const started = typeof performance !== "undefined" ? performance.now() : 0;
const errors: ReportEntry[] = [];
let capturing = false;
/** The console before capture (runtime reports print through it, so they are recorded once). */
const out = { error: console.error.bind(console), warn: console.warn.bind(console) };

/** Capture console errors and warnings and uncaught exceptions for the shot report. */
export function captureErrors(): void {
  if (capturing) return;
  capturing = true;
  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console);
    out[level] = original;
    console[level] = (...args: unknown[]) => {
      errors.push({ level, message: args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ") });
      original(...args);
    };
  }
  window.addEventListener("error", (event) => errors.push({ level: "error", message: String(event.message) }));
  window.addEventListener("unhandledrejection", (event) => errors.push({ level: "error", message: String(event.reason) }));
}

/** The document embedded in the page, or null (live mode). */
export function readEmbeddedDocument(root: Document = document): StagekitDocument | null {
  const element = root.getElementById(DOCUMENT_ELEMENT_ID);
  return element ? (JSON.parse(element.textContent ?? "") as StagekitDocument) : null;
}

async function fetchDocument(): Promise<StagekitDocument> {
  const response = await fetch(DOCUMENT_PATH, { cache: "no-store" });
  if (!response.ok) throw new Error(`GET ${DOCUMENT_PATH} failed with ${response.status}`);
  return (await response.json()) as StagekitDocument;
}

/** The document: embedded (static) or fetched from /document (live). */
export async function loadDocument(): Promise<{ document: StagekitDocument; live: boolean }> {
  const embedded = readEmbeddedDocument();
  if (embedded) return { document: embedded, live: false };
  return { document: await fetchDocument(), live: true };
}

function mountPoint(): HTMLElement {
  let element = document.getElementById(MOUNT_ELEMENT_ID);
  if (!element) {
    element = document.createElement("div");
    element.id = MOUNT_ELEMENT_ID;
    document.body.appendChild(element);
  }
  return element;
}

function checkVersion(doc: StagekitDocument): void {
  if (doc?.stagekit !== DOCUMENT_VERSION) {
    throw new Error(`this runtime reads stagekit documents version ${DOCUMENT_VERSION}; got ${JSON.stringify(doc?.stagekit)}`);
  }
}

function report(level: ReportLevel, message: string, element?: string): void {
  const text = element ? `${element}: ${message}` : message;
  errors.push({ level, message: text });
  out[level === "error" ? "error" : "warn"](`[stagekit] ${text}`);
}

/** Boot the runtime. */
export async function boot(options: { document?: StagekitDocument; live?: boolean } = {}): Promise<StageHandle> {
  const query = new URLSearchParams(location.search);
  const shot = query.get("shot") === "1";
  const notes = query.get("notes") === "1";
  const print = query.get("print") === "1";
  // a picture of the presenter view (presenter.ts): the deck as in shot mode, following its parent, no report
  const picture = query.get("picture") === "1" && !shot && !notes && !print;
  // the capture clock (docs/contract.md section 10): nothing reads real time; installed before anything moves
  const capture = query.get("capture") === "1" && !shot && !notes && !print && !picture;
  const captured = capture
    ? installCaptureApi(useManualClock(), {
        slides: () => doc.slides.map((s) => ({ name: s.name, last: lastStop(s) })),
        position: () => stage?.position() ?? null,
        press: (delta) => stage?.press(delta) ?? 0,
        arrive: (slide, step, enter) => stage?.arrive(slide, step, enter) ?? Promise.resolve(),
        wraps: () => stage?.wraps() ?? 0,
        settled: () => stage?.settled() ?? Promise.resolve(),
        idle: () => stage?.idle() ?? true,
        playTime: () => stage?.playTime() ?? [],
        flush: () => nextTick(),
        drawn: () => (stage ? waitUntilShownDrawn(stage.contexts().values()) : Promise.resolve()),
        // a live page: goto and advance resolve once the answers to the param values of now landed
        live: async () => {
          if (!transport?.pending()) return false;
          await liveAnswers();
          return true;
        },
      })
    : null;
  const loaded = options.document ? { document: options.document, live: options.live ?? false } : await loadDocument();
  let doc = loaded.document;
  checkVersion(doc);
  let buffers = new BufferCache(doc.buffers);
  await buffers.load();
  const pinia = createPinia();
  const store = useParamStore(pinia);
  store.init(doc.params);
  if (!loaded.live && JSON.stringify(doc.slides).includes('"$live"')) {
    report("error", "the document has $live values but no live server; bake them with save(bake=...)");
  }
  const status = reactive<StageStatus>({ error: null, connection: loaded.live ? "connecting" : "static" });
  let stage: StageApi | null = null;
  let transport: LiveTransport | null = null;
  /** Param values a reload keeps (applied by the stage after it arrives on the kept slide and step). */
  let keep: Record<string, ParamValue> | null = null;

  // a live page in shot mode reports once the live values are on screen (docs/contract.md section 10)
  const gate = shot && loaded.live && !notes && !print ? liveGate((level, message) => report(level, message)) : null;

  /** Under the capture clock: wait until no live request is pending (at most LIVE_ANSWER_TIMEOUT), else report and throw. */
  async function liveAnswers(): Promise<void> {
    if (!transport) return;
    try {
      await transport.answered(LIVE_ANSWER_TIMEOUT);
    } catch (error) {
      const message = `${error instanceof Error ? error.message : String(error)}: live values are missing from this frame`;
      report("error", message);
      throw new Error(message);
    }
  }

  const onDrawn = (position: DeckPosition) => {
    if (picture && stage) {
      // the presenter view posts positions once the picture is fully drawn (fonts, images, viewers)
      const api = stage;
      void waitUntilShownDrawn(api.contexts().values()).then(() => announcePicture(api.position()));
      return;
    }
    if (captured && stage) {
      const contexts = stage.contexts();
      void (async () => {
        // a live page: ready waits for the answer to the first params message, as shot mode does
        if (transport) {
          try {
            await liveAnswers();
          } catch (error) {
            captured.fail(error as Error);
            return;
          }
          await nextTick();
        }
        await waitUntilShownDrawn(contexts.values());
        captured.open();
      })();
      return;
    }
    if (!shot || !stage) return;
    const context: SlideContext | undefined = stage.contexts().get(position.slide);
    if (!context) return;
    void (async () => {
      if (gate) {
        await gate.ready;
        await nextTick();
      }
      await finishShot(context, position, started, errors);
    })();
  };

  // the presenter view keeps its clocks and rehearsal when a live page reloads it
  const session = notes ? presenterSession() : null;

  function mount(): App {
    const app = notes
      ? createApp({
          render: () =>
            h(NotesView, {
              doc,
              initial: parseHash(location.hash, doc.slides.map((s) => s.name), lastStops(doc)),
              session,
              // shot mode (`?notes=1&shot=1`, `shot --presenter`): ready once both pictures are drawn
              onPictured: shot ? () => (window.__stagekit_ready = true) : undefined,
            }),
        })
      : print
        ? createApp({ render: () => h(PrintView, { doc, buffers, report, onDrawn: () => (window.__stagekit_ready = true) }) })
        : createApp({
            render: () =>
              h(Stage, {
                doc,
                store,
                buffers,
                shot: shot || picture,
                capture,
                report,
                status,
                api: (api: StageApi) => (stage = api),
                keep,
                onDrawn,
              }),
          });
    app.use(pinia);
    app.mount(mountPoint());
    return app;
  }

  let app = mount();
  if (picture) followPicture(() => doc, () => stage, () => (stage ? waitUntilShownDrawn(stage.contexts().values()) : Promise.resolve()));

  async function reload(): Promise<void> {
    const next = await fetchDocument();
    checkVersion(next);
    const nextBuffers = new BufferCache(next.buffers);
    await nextBuffers.load();
    // what plays ends first: the kept values are the position's state (and what was set by hand),
    // not values of the middle of a stop (docs/contract.md section 12)
    stage?.finish();
    const kept = store.values();
    const kinds = Object.fromEntries(store.names().map((name) => [name, store.spec(name).kind]));
    const lives = transport?.liveValues() ?? {};
    // the live values kept on screen refer to buffers pushed into the old cache
    for (const id of refIds(lives)) {
      if (!nextBuffers.has(id) && buffers.has(id)) {
        const array = buffers.get(id);
        nextBuffers.put(id, array.dtype, array.shape, array.data);
      }
    }
    app.unmount();
    doc = next;
    buffers = nextBuffers;
    store.init(next.params);
    keep = {};
    for (const [name, value] of Object.entries(kept)) {
      if (next.params[name]?.kind !== kinds[name]) continue;
      try {
        store.set(name, value);
        keep[name] = value;
      } catch {
        // the value is not valid any more (an option was removed): keep the document value
      }
    }
    // keep showing the previous live values until the new ones land
    for (const [id, value] of Object.entries(lives)) store.setLive(id, value);
    status.error = null;
    app = mount();
    transport?.restart([...liveParams(next.slides)]);
  }

  /** The presenter view of a live page: the script changed, show the new document (same clocks). */
  async function reloadNotes(): Promise<void> {
    const next = await fetchDocument();
    checkVersion(next);
    app.unmount();
    doc = next;
    app = mount();
  }

  if (loaded.live && notes) {
    // listen only: the presenter view needs `reload`, not live values (the server computes nothing for it)
    transport = createTransport(store, () => buffers, () => void reloadNotes().catch((error) => console.error(`[stagekit] reload failed: ${error instanceof Error ? error.message : String(error)}`)), {
      listen: true,
    });
    transport.connect();
  }

  if (loaded.live && !notes && !print) {
    transport = createTransport(
      store,
      () => buffers,
      () => {
        reload().catch((error) => {
          status.error = `reload failed: ${error instanceof Error ? error.message : String(error)}`;
        });
      },
      {
        params: [...liveParams(doc.slides)],
        onError: (message, seq) => {
          status.error = message;
          if (shot) report("error", `live: ${message}`);
          if (seq === 0) gate?.answered(); // every function raised: the answer is this error
        },
        onUpdate: () => {
          status.error = null;
          gate?.answered();
        },
        onStatus: (value) => (status.connection = value),
      },
    );
    transport.connect();
  }

  return {
    get app() {
      return app;
    },
    get document() {
      return doc;
    },
    store,
    get buffers() {
      return buffers;
    },
    live: loaded.live,
    get stage() {
      return stage;
    },
    unmount: () => {
      transport?.close();
      app.unmount();
    },
  };
}

/** Boot once the DOM is ready (the IIFE bundle calls this on load). */
export function autoBoot(): void {
  captureErrors();
  const start = () => {
    boot().catch((error) => {
      console.error(error);
      const element = mountPoint();
      element.textContent = `stagekit: ${error instanceof Error ? error.message : String(error)}`;
      if (new URLSearchParams(location.search).get("shot") === "1") {
        writeReport({ stagekit: DOCUMENT_VERSION, slide: 0, step: 0, ready_ms: performance.now() - started, frame_ms: null, overflow: [], errors: [...errors] });
        window.__stagekit_ready = true;
      }
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
