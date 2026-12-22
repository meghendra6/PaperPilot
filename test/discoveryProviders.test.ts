import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  classifyOfficialEvidenceURL,
  fetchOpenReviewForumNotes,
  headersFromXHR,
  inspectOfficialEvidenceURL,
  isPlausibleOfficialEvidenceURL,
  isNonPublicIPAddress,
} from "../src/modules/discovery/providers/officialEvidence";
import {
  createDiscoveryAbortController,
  withDiscoveryFetchTimeout,
} from "../src/modules/discovery/providers/types";
import {
  crossrefProvider,
  dblpProvider,
  getCrossrefRecord,
  getOpenAlexRecord,
  openAlexProvider,
  semanticScholarProvider,
} from "../src/modules/discovery/providers/scholarly";
import { deduplicateProviderCandidates } from "../src/modules/discovery/normalize";
import {
  buildStructuredSeedQueries,
  searchCandidateProviders,
} from "../src/modules/discovery/providers/search";

const fixture = (name: string) =>
  readFileSync(join(__dirname, "fixtures", "discovery", name), "utf8");

test("discovery cancellation resolves the Zotero runtime global", () => {
  const original = (globalThis as any)._globalThis;
  const originalZotero = (globalThis as any).Zotero;
  const RuntimeAbortController = class extends AbortController {};
  (globalThis as any)._globalThis = {};
  (globalThis as any).Zotero = {
    getMainWindow: () => ({ AbortController: RuntimeAbortController }),
  };
  try {
    assert.ok(
      createDiscoveryAbortController() instanceof RuntimeAbortController,
    );
  } finally {
    (globalThis as any)._globalThis = original;
    (globalThis as any).Zotero = originalZotero;
  }
});

test("official evidence shortcuts cover common AI and architecture publisher families", () => {
  assert.equal(
    classifyOfficialEvidenceURL("https://aclanthology.org/2026.acl-long.1")?.id,
    "acl-anthology",
  );
  assert.equal(
    classifyOfficialEvidenceURL(
      "https://openaccess.thecvf.com/content/CVPR2026/html/x",
    )?.id,
    "cvf",
  );
  assert.equal(
    classifyOfficialEvidenceURL("https://dl.acm.org/doi/10.1145/example")?.id,
    "acm",
  );
  assert.equal(
    classifyOfficialEvidenceURL("https://ieeexplore.ieee.org/document/123")?.id,
    "ieee",
  );
  assert.equal(
    classifyOfficialEvidenceURL("https://www.usenix.org/conference/example")
      ?.id,
    "usenix",
  );
  assert.equal(
    classifyOfficialEvidenceURL("https://iscaconf.org/isca2007/program.html")
      ?.id,
    "isca",
  );
});

test("generic official-web inspection supports unseen venues without a static allowlist", async () => {
  const inspected = await inspectOfficialEvidenceURL({
    url: "https://new-venue.example.org/program/paper-7",
    fetch: (async () =>
      new Response(fixture("official-page.html"), {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(inspected.sourceFamily, "generic-official-web");
  assert.equal(inspected.pageTitle, "Paper 7 - Main Program");
  assert.match(inspected.searchableText, /Accepted paper/);
  assert.equal(
    isPlausibleOfficialEvidenceURL("https://arxiv.org/abs/1"),
    false,
  );
  assert.equal(
    isPlausibleOfficialEvidenceURL("https://export.arxiv.org/abs/1"),
    false,
  );
  assert.equal(
    isPlausibleOfficialEvidenceURL("https://api.openalex.org/works/W1"),
    false,
  );
  assert.equal(isPlausibleOfficialEvidenceURL("http://localhost/paper"), false);
  assert.equal(
    isPlausibleOfficialEvidenceURL("https://172.20.0.1/paper"),
    false,
  );
  assert.equal(isPlausibleOfficialEvidenceURL("https://[::1]/paper"), false);
  for (const url of [
    "https://arxiv.org./abs/1",
    "https://dblp.org./rec/x",
    "https://localhost./paper",
    "https://foo.local./paper",
  ]) {
    assert.equal(isPlausibleOfficialEvidenceURL(url), false, url);
    assert.equal(classifyOfficialEvidenceURL(url), undefined, url);
  }
});

test("official evidence inspection refuses private redirects and does not consume PDFs", async () => {
  await assert.rejects(
    inspectOfficialEvidenceURL({
      url: "https://venue.example.org/paper",
      fetch: (async () =>
        ({
          ok: false,
          status: 302,
          url: "https://venue.example.org/paper",
          headers: new Headers({ location: "https://127.0.0.1/internal" }),
          body: new Response("private").body,
        }) as Response) as typeof fetch,
    }),
    /redirect left/,
  );

  let cancelled = false;
  const inspected = await inspectOfficialEvidenceURL({
    url: "https://venue.example.org/paper.pdf",
    fetch: (async () =>
      ({
        ok: true,
        status: 200,
        url: "https://venue.example.org/paper.pdf",
        headers: new Headers({ "content-type": "application/pdf" }),
        body: {
          cancel: async () => {
            cancelled = true;
          },
        } as ReadableStream,
      }) as Response) as typeof fetch,
  });
  assert.equal(inspected.bodyInspected, false);
  assert.equal(inspected.searchableText, "");
  assert.equal(cancelled, true);
});

test("Zotero transport aborts a PDF at response headers without reading its body", async () => {
  const previousZotero = (globalThis as { Zotero?: unknown }).Zotero;
  const previousComponents = (globalThis as { Components?: unknown })
    .Components;
  let aborted = false;
  let responseTextRead = false;
  const listeners = new Map<string, Array<() => void>>();
  // Gecko clears readyState, status, and response headers after abort(); the
  // mock mirrors that so header snapshots taken after abort would fail.
  const xhr = {
    readyState: 2,
    status: 200,
    statusText: "OK",
    channel: {
      loadFlags: 0,
      QueryInterface: () => ({ remoteAddress: "8.8.8.8" }),
    },
    get responseText() {
      responseTextRead = true;
      throw new Error("PDF body must not be read");
    },
    getResponseHeader: (name: string) =>
      !aborted && name.toLowerCase() === "content-type"
        ? "application/pdf"
        : null,
    getAllResponseHeaders: () =>
      aborted ? "" : "content-type: application/pdf\r\n",
    addEventListener: (name: string, listener: () => void) => {
      listeners.set(name, [...(listeners.get(name) || []), listener]);
    },
    abort: () => {
      aborted = true;
      xhr.readyState = 0;
      xhr.status = 0;
      xhr.statusText = "";
    },
  };
  (globalThis as { Components?: unknown }).Components = {
    interfaces: {
      nsIHttpChannelInternal: {},
      nsIRequest: {
        LOAD_BYPASS_CACHE: 1,
        INHIBIT_CACHING: 2,
        LOAD_FRESH_CONNECTION: 4,
      },
    },
  };
  (globalThis as { Zotero?: unknown }).Zotero = {
    HTTP: {
      request: (_method: string, _url: string, options: any) => {
        assert.equal(options.anon, true);
        options.cancellerReceiver(() => xhr.abort());
        options.requestObserver(xhr);
        for (const listener of listeners.get("readystatechange") || []) {
          listener();
        }
        return aborted
          ? Promise.reject(new Error("aborted"))
          : Promise.resolve(xhr);
      },
    },
  };
  try {
    const inspected = await inspectOfficialEvidenceURL({
      url: "https://venue.example.org/paper.pdf",
      resolveHost: async () => ["8.8.8.8"],
    });
    assert.equal(aborted, true);
    assert.equal(responseTextRead, false);
    assert.equal(inspected.bodyInspected, false);
    assert.equal(inspected.contentType, "application/pdf");
  } finally {
    (globalThis as { Zotero?: unknown }).Zotero = previousZotero;
    (globalThis as { Components?: unknown }).Components = previousComponents;
  }
});

test("official evidence names a network proxy as the cause of a rejected connection", async () => {
  const previousZotero = (globalThis as { Zotero?: unknown }).Zotero;
  const previousComponents = (globalThis as { Components?: unknown })
    .Components;
  let aborted = false;
  const listeners = new Map<string, Array<() => void>>();
  const xhr = {
    readyState: 2,
    status: 200,
    statusText: "OK",
    responseText: "<html></html>",
    channel: {
      loadFlags: 0,
      // A local proxy such as Charles or ClashX is the TCP peer.
      QueryInterface: () => ({
        remoteAddress: "127.0.0.1",
        proxyInfo: { type: "http" },
      }),
    },
    getResponseHeader: () => "text/html",
    getAllResponseHeaders: () => "content-type: text/html\r\n",
    addEventListener: (name: string, listener: () => void) => {
      listeners.set(name, [...(listeners.get(name) || []), listener]);
    },
    abort: () => {
      aborted = true;
    },
  };
  (globalThis as { Components?: unknown }).Components = {
    interfaces: {
      nsIHttpChannelInternal: {},
      nsIProxiedChannel: {},
      nsIRequest: {
        LOAD_BYPASS_CACHE: 1,
        INHIBIT_CACHING: 2,
        LOAD_FRESH_CONNECTION: 4,
      },
    },
  };
  (globalThis as { Zotero?: unknown }).Zotero = {
    HTTP: {
      request: (_method: string, _url: string, options: any) => {
        options.cancellerReceiver(() => xhr.abort());
        options.requestObserver(xhr);
        for (const listener of listeners.get("readystatechange") || []) {
          listener();
        }
        return aborted
          ? Promise.reject(new Error("aborted"))
          : Promise.resolve(xhr);
      },
    },
  };
  try {
    await assert.rejects(
      inspectOfficialEvidenceURL({
        url: "https://venue.example.org/paper",
        resolveHost: async () => ["8.8.8.8"],
      }),
      /does not run through a network proxy/,
    );
    assert.equal(aborted, true);
  } finally {
    (globalThis as { Zotero?: unknown }).Zotero = previousZotero;
    (globalThis as { Components?: unknown }).Components = previousComponents;
  }
});

test("official evidence rejects private DNS answers and mapped private IPv6", async () => {
  for (const address of [
    "::ffff:127.0.0.1",
    "::ffff:0a00:0001",
    "fec0::1",
    "64:ff9b::7f00:1",
    "100::1",
    "2001:2::1",
    "2002:7f00:1::",
  ]) {
    assert.equal(isNonPublicIPAddress(address), true, address);
  }
  assert.equal(isNonPublicIPAddress("2001:4860:4860::8888"), false);
  assert.equal(isNonPublicIPAddress("8.8.8.8"), false);
  await assert.rejects(
    inspectOfficialEvidenceURL({
      url: "https://public-name.example/paper",
      resolveHost: async () => ["169.254.169.254"],
      fetch: (async () => {
        assert.fail("private DNS targets must be rejected before fetch");
      }) as typeof fetch,
    }),
    /non-public address/,
  );
});

test("official evidence rejects malformed DNS answers fail closed", async () => {
  await assert.rejects(
    inspectOfficialEvidenceURL({
      url: "https://venue.example.org/program",
      resolveHost: async () => ["not-an-ip-address"],
      fetch: (async () => assert.fail("fetch must not start")) as typeof fetch,
    }),
    /non-public address/,
  );
});

test("official DNS lookup obeys cancellation and the absolute deadline", async () => {
  const never = async () => new Promise<string[]>(() => undefined);
  await assert.rejects(
    inspectOfficialEvidenceURL({
      url: "https://venue.example.org/program",
      resolveHost: never,
      fetch: (async () => assert.fail("fetch must not start")) as typeof fetch,
      deadline: Date.now() + 15,
    }),
    /DNS resolution timed out/i,
  );

  const controller = new AbortController();
  const cancelled = inspectOfficialEvidenceURL({
    url: "https://venue.example.org/program",
    resolveHost: never,
    signal: controller.signal,
    fetch: (async () => assert.fail("fetch must not start")) as typeof fetch,
  });
  controller.abort();
  await assert.rejects(cancelled, /cancelled/i);
});

test("Zotero-shaped fake redirect headers remain readable", () => {
  const headers = headersFromXHR({
    getResponseHeader(name: string) {
      return name.toLowerCase() === "location"
        ? "https://venue.example.org/final"
        : null;
    },
  });
  assert.equal(headers.get("location"), "https://venue.example.org/final");
});

test("malformed Gecko response-header lines are ignored", () => {
  const headers = headersFromXHR({
    getAllResponseHeaders: () =>
      "content-type: text/html\r\nmaid=secret; path=/; secure\r\n",
    getResponseHeader: () => null,
  });
  assert.equal(headers.get("content-type"), "text/html");
  assert.deepEqual([...headers.keys()], ["content-type"]);
});

test("injected official-evidence transport requires a public connected address when exposed", async () => {
  await assert.rejects(
    inspectOfficialEvidenceURL({
      url: "https://venue.example.org/paper",
      resolveHost: async () => ["8.8.8.8"],
      fetch: (async () => {
        const response = new Response(fixture("official-page.html"), {
          status: 200,
        }) as Response & { remoteAddress?: string };
        response.remoteAddress = "127.0.0.1";
        return response;
      }) as typeof fetch,
    }),
    /connection used a non-public address/,
  );
});

test("discovery timeout and outer cancellation remain active through body consumption", async () => {
  let streamController: ReadableStreamDefaultController<any> | undefined;
  const slowFetch = (async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          streamController = controller;
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;

  const timeoutResponse = await withDiscoveryFetchTimeout(
    slowFetch,
    20,
  )("https://provider.example/data");
  await assert.rejects(timeoutResponse.text(), /timed out|abort/i);
  streamController = undefined;

  const abortController = new AbortController();
  const cancelledResponse = await withDiscoveryFetchTimeout(
    slowFetch,
    5_000,
    abortController.signal,
  )("https://provider.example/data");
  abortController.abort(new Error("outer cancellation"));
  await assert.rejects(cancelledResponse.text(), /outer cancellation|abort/i);
  assert.ok(streamController, "body stream was created before cancellation");
});

test("scholarly providers work without a ReadableStream constructor, as in Zotero", async () => {
  const runtime = globalThis as any;
  const original = runtime.ReadableStream;
  const names: Record<string, string> = {
    "api.semanticscholar.org": "provider-semantic-scholar.json",
    "api.openalex.org": "provider-openalex.json",
    "dblp.org": "provider-dblp.json",
    "api.crossref.org": "provider-crossref.json",
  };
  // Node's Response needs the constructor, so build the responses first.
  const responses = new Map(
    Object.entries(names).map(([host, name]) => [
      host,
      new Response(fixture(name), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ]),
  );
  let requests = 0;
  runtime.ReadableStream = undefined;
  try {
    const result = await searchCandidateProviders({
      query: "topic",
      fetch: (async (input: string | URL | Request) => {
        requests += 1;
        return responses.get(new URL(String(input)).hostname)!;
      }) as typeof fetch,
    });
    assert.deepEqual(result.limitations, []);
    assert.equal(result.candidates.length, 4);
    assert.equal(requests, 4);
  } finally {
    runtime.ReadableStream = original;
  }
});

test("a guarded response keeps its metadata and never returns a truncated body", async () => {
  const guarded = await withDiscoveryFetchTimeout(
    (async () =>
      Object.assign(
        new Response('{"title":"é"}', {
          status: 203,
          headers: { "x-source": "fixture" },
        }),
        { remoteAddress: "8.8.8.8" },
      )) as typeof fetch,
    5_000,
  )("https://provider.example/data");
  assert.equal(guarded.status, 203);
  assert.equal(guarded.ok, true);
  assert.equal(guarded.headers.get("x-source"), "fixture");
  assert.equal((guarded as any).remoteAddress, "8.8.8.8");
  assert.deepEqual(await guarded.json(), { title: "é" });

  const abortController = new AbortController();
  const partial = await withDiscoveryFetchTimeout(
    (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"complete":true}'));
          },
        }),
      )) as typeof fetch,
    5_000,
    abortController.signal,
  )("https://provider.example/data");
  const reader = partial.body!.getReader();
  assert.equal((await reader.read()).done, false);
  const pending = reader.read();
  abortController.abort(new Error("outer cancellation"));
  await assert.rejects(pending, /outer cancellation/);
  await assert.rejects(reader.read(), /outer cancellation/);
});

test("Semantic Scholar is candidate discovery only and normalizes records", async () => {
  const candidates = await semanticScholarProvider.search("topic", {
    fetch: (async () =>
      new Response(fixture("provider-semantic-scholar.json"), {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(candidates[0].title, "Example Paper");
  assert.equal(candidates[0].provider, "semantic-scholar");
});

test("OpenAlex, DBLP, and Crossref fixtures normalize through their provider contracts", async () => {
  const fixtures = new Map([
    ["api.openalex.org", "provider-openalex.json"],
    ["dblp.org", "provider-dblp.json"],
    ["api.crossref.org", "provider-crossref.json"],
  ]);
  const fixtureFetch = (async (input: string | URL | Request) => {
    const hostname = new URL(String(input)).hostname;
    const name = fixtures.get(hostname);
    assert.ok(name, `unexpected provider host: ${hostname}`);
    return new Response(fixture(name), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const [openAlex, dblp, crossref] = await Promise.all([
    openAlexProvider.search("topic", { fetch: fixtureFetch }),
    dblpProvider.search("topic", { fetch: fixtureFetch }),
    crossrefProvider.search("topic", { fetch: fixtureFetch }),
  ]);
  assert.equal(openAlex[0].providerID, "W123");
  assert.equal(openAlex[0].authors[0], "Ada Researcher");
  assert.equal(dblp[0].title, "DBLP Example");
  assert.equal(dblp[0].authors[0], "Grace Author");
  assert.equal(crossref[0].doi, "10.1000/crossref");
  assert.equal(crossref[0].year, 2023);
});

test("Crossref and OpenAlex records report retractions, Semantic Scholar does not", async () => {
  const answer = (name: string) =>
    (async () => new Response(fixture(name), { status: 200 })) as typeof fetch;
  const [notice, retracted] = await crossrefProvider.search("topic", {
    fetch: answer("provider-crossref-retracted.json"),
  });
  assert.equal(notice.retracted, false);
  assert.equal(retracted.retracted, true);
  const [split] = await crossrefProvider.search("topic", {
    fetch: answer("provider-crossref-published.json"),
  });
  assert.equal(split.retracted, false);
  assert.equal(split.title, "XGBoost");
  assert.equal(split.subtitle, "A Scalable Tree Boosting System");
  const [record] = await getOpenAlexRecord(
    "10.1016/j.ijantimicag.2020.105949",
    answer("provider-openalex-by-doi.json"),
  );
  assert.equal(record.retracted, true);
  assert.equal(record.doi, "10.1016/j.ijantimicag.2020.105949");
  const [unknown] = await semanticScholarProvider.search("topic", {
    fetch: answer("provider-semantic-scholar.json"),
  });
  assert.equal(unknown.retracted, undefined);
});

test("only a retraction, removal or withdrawal counts as retracted in Crossref", async () => {
  const flags = await crossrefProvider.search("topic", {
    fetch: (async () =>
      new Response(
        JSON.stringify({
          message: {
            items: [
              ["erratum"],
              ["expression_of_concern"],
              ["partial_retraction"],
              ["erratum", "withdrawal"],
              ["removal"],
            ].map((types, index) => ({
              DOI: `10.1000/${index}`,
              title: [`H<sub>2</sub>O &amp; <i>Example</i> ${index}`],
              "updated-by": types.map((type) => ({ type })),
            })),
          },
        }),
        { status: 200 },
      )) as typeof fetch,
  });
  assert.deepEqual(
    flags.map((entry) => entry.retracted),
    [false, false, false, true, true],
  );
  assert.equal(flags[0].title, "H2O & Example 0");
});

test("a DOI that an index does not know is no error", async () => {
  const answer = (status: number) =>
    (async () => new Response("{}", { status })) as typeof fetch;
  assert.deepEqual(await getOpenAlexRecord("10.1000/none", answer(404)), []);
  assert.deepEqual(await getCrossrefRecord("10.1000/none", answer(404)), []);
  await assert.rejects(getOpenAlexRecord("10.1000/none", answer(429)), /429/);
});

test("merged candidates keep the retraction flag in any order", () => {
  const candidate = (provider: string, retracted?: boolean) => ({
    provider,
    providerID: provider,
    title: "Example Paper",
    authors: ["Ada Author"],
    year: 2024,
    doi: "10.1000/example",
    urls: [],
    retracted,
  });
  for (const [flags, expected] of [
    [[undefined, true], true],
    [[true, false], true],
    [[false, true], true],
    [[undefined, false], false],
    [[false, undefined], false],
    [[undefined, undefined], undefined],
  ] as const) {
    const [merged, ...rest] = deduplicateProviderCandidates(
      flags.map((flag, index) => candidate(`index-${index}`, flag)),
    );
    assert.deepEqual(rest, []);
    assert.equal(merged.retracted, expected, String(flags));
  }
});

test("a broken IJCAI page does not block the track check", async () => {
  const started = Date.now();
  const inspected = await inspectOfficialEvidenceURL({
    url: "https://www.ijcai.org/proceedings/2023/1",
    fetch: (async () =>
      new Response(
        `${'<p class="article__venue">'.repeat(50)}</a>.${" ".repeat(20_000)}<b>`,
        { headers: { "content-type": "text/html" } },
      )) as typeof fetch,
  });
  assert.equal(inspected.trackField, undefined);
  // It took more than 5 seconds when each space was a new start of the match.
  assert.ok(Date.now() - started < 1_000);
});

test("structured discovery stops before provider work when cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    searchCandidateProviders({
      query: "topic",
      signal: controller.signal,
      providers: [
        {
          id: "must-not-run",
          async search() {
            assert.fail("cancelled provider search must not start");
          },
        },
      ],
    }),
    /cancelled/i,
  );
});

test("structured discovery supplies distinct problem, method, evaluation, and recent query families", () => {
  const seeds = buildStructuredSeedQueries({
    title: "A New Architecture",
    concern: "Does this scheduling idea already exist?",
  });
  assert.deepEqual(
    seeds.map((seed) => seed.family),
    [
      "problem_setting",
      "method_mechanism",
      "evaluation",
      "alternatives_recent",
    ],
  );
  assert.equal(new Set(seeds.map((seed) => seed.query)).size, 4);
});

test("structured discovery never sends an unbounded raw PDF selection", () => {
  const trailingSecret = "UNIQUE_TRAILING_PRIVATE_FRAGMENT";
  const selection = `${"SENSITIVE_PDF_TEXT ".repeat(5_000)}${trailingSecret}`;
  const seeds = buildStructuredSeedQueries({
    title: "Bounded paper title",
    concern: selection,
    concernOrigin: "selection",
  });
  for (const seed of seeds) {
    assert.ok(seed.query.length <= 260, String(seed.query.length));
    assert.doesNotMatch(seed.query, new RegExp(trailingSecret));
    assert.doesNotMatch(seed.query, /SENSITIVE_PDF_TEXT/);
  }
});

test("external evidence URLs reject embedded credentials", () => {
  const credentialURL =
    "https://api-user:super-secret@isca-conference.org/program";
  assert.equal(isPlausibleOfficialEvidenceURL(credentialURL), false);
  assert.equal(classifyOfficialEvidenceURL(credentialURL), undefined);
});

test("OpenReview status falls back to the legacy v1 API and bare-array notes", async () => {
  const calls: string[] = [];
  const legacyNote = {
    id: "legacy-paper",
    forum: "legacy-paper",
    invitation: "ICLR.cc/2017/conference/-/submission",
    content: {},
  };
  const notes = await fetchOpenReviewForumNotes({
    forumID: "legacy-paper",
    fetch: (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      return url.startsWith("https://api2.openreview.net/")
        ? new Response(JSON.stringify({ notes: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response(JSON.stringify([legacyNote]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
    }) as typeof fetch,
  });
  assert.deepEqual(notes, [legacyNote]);
  assert.ok(calls.some((url) => url.startsWith("https://api.openreview.net/")));

  const empty = await fetchOpenReviewForumNotes({
    forumID: "empty-forum",
    fetch: (async () =>
      new Response(JSON.stringify({ notes: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch,
  });
  assert.deepEqual(empty, []);

  // One empty API plus one failing API is a partial outage, not an empty
  // forum: the legacy host might hold the notes.
  await assert.rejects(
    fetchOpenReviewForumNotes({
      forumID: "partial-outage",
      fetch: (async (input: unknown) =>
        String(input).startsWith("https://api2.openreview.net/")
          ? new Response(JSON.stringify({ notes: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          : new Response("unavailable", { status: 503 })) as typeof fetch,
    }),
    /failed \(503\)/,
  );

  await assert.rejects(
    fetchOpenReviewForumNotes({
      forumID: "../evil path",
      fetch: (async () =>
        new Response(JSON.stringify({ notes: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    }),
    /safe identifier/i,
  );
});

test("external evidence URLs reject secret-bearing query parameters", () => {
  for (const url of [
    "https://venue.example.org/program?token=supersecret",
    "https://venue.example.org/program?X-Amz-Signature=TOPSECRET",
    "https://venue.example.org/program?X-Amz-Security-Token=TOPSECRET",
    "https://venue.example.org/program?access_token=abc",
    "https://venue.example.org/program?X-Goog-Signature=abc",
    "https://venue.example.org/program?code=oauth-code",
    "https://venue.example.org/program?apiKey=abc",
    "https://venue.example.org/program?session_key=abc",
  ]) {
    assert.equal(isPlausibleOfficialEvidenceURL(url), false, url);
  }
  for (const url of [
    "https://openreview.net/forum?id=public-paper-id",
    "https://venue.example.org/program?author=smith&page=2",
    "https://venue.example.org/schedule?track=main&year=2026",
  ]) {
    assert.equal(isPlausibleOfficialEvidenceURL(url), true, url);
  }
});
