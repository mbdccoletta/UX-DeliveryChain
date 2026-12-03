// The page chrome is the platform's, not ours.
//
// AppHeader is mandatory for every app on this platform, and its geometry is
// part of the standard: logo far left, tabs after it, help menu far right. That
// is what makes an app feel like it belongs rather than like a page that
// happens to be hosted here — so the header, the navigation and the title bar
// are Strato components, while everything they frame stays exactly as it was.
import React, { useEffect, useState } from "react";
import { AppHeader, HelpMenu, PageLayout, TitleBar } from "@dynatrace/strato-components/layouts";
import { Select } from "@dynatrace/strato-components/forms";
import { TimeframeSelector } from "@dynatrace/strato-components/filters";
import "./styles/theme.css";
import { useOrigins } from "./hooks/useOrigins";
import { useDomains } from "./hooks/useDomains";
import { useAppActivity } from "./hooks/useAppActivity";
import { scanRatio } from "./utils/cost";
import { rememberApp } from "./utils/prefs";
import { useChainData } from "./hooks/useChainData";
import { fmtK, tfFrom } from "./utils/dql";
import { hasTruncation, subscribeScan, scanTotals, scanByLabel,
  fmtBytes, fmtMoney } from "./utils/cost";
/* THE FOUR PAGES ARRIVE WHEN THEY ARE OPENED.
 *
 * They used to arrive together: one bundle, 4.0 MB, every route's code loaded
 * before the first pixel. The map alone accounts for most of it — maplibre is
 * the heaviest dependency here and it was being downloaded by readers who open
 * Business Control and never see geography.
 *
 * Split per route, each page's code is fetched the first time someone asks for
 * it and cached after. The platform's own guidance puts the ceiling at 1 MB
 * for exactly this reason: an app is judged on the wait before it draws, and
 * that wait was paying for three screens nobody had asked to see. */
const FlowSankey = React.lazy(() =>
  import("./components/FlowSankey").then((m) => ({ default: m.FlowSankey })));
const DeliveryChain = React.lazy(() =>
  import("./components/DeliveryChain").then((m) => ({ default: m.DeliveryChain })));
const Pulse = React.lazy(() =>
  import("./components/Pulse").then((m) => ({ default: m.Pulse })));
import { NoRumState } from "./components/NoRumState";
const ReportView = React.lazy(() =>
  import("./components/ReportView").then((m) => ({ default: m.ReportView })));
import { intentsAvailable, open as openIntent, sessionsLink } from "./utils/links";
import { useUrlState } from "./hooks/useUrlState";
import { useUxOverview } from "./hooks/useUxOverview";
import { useFrontendNames } from "./hooks/useFrontendNames";
import { useJourneys } from "./hooks/useJourneys";
import { resetScan } from "./utils/cost";
import { usePageTitle } from "./hooks/usePageTitle";
import { Boundary } from "./components/Boundary";

type Tab = "home" | "flow" | "chain" | "report";
/**
 * Tab id, header label, and the sentence the title bar puts under it.
 *
 * Overview leads: the first screen answers "how are my applications and their
 * users doing" for the whole estate, and every card on it is a door into the
 * Delivery chain — the view the app is named after and the one no native app
 * reproduces: RUM stitched to Smartscape, browser through to host, with the
 * investigation routes hanging off every element.
 */
const TABS: Array<[Tab, string, string]> = [
  // no subtitle here: the card below says what the page is, and repeating it
  // in prose only pushed the numbers further down
  ["home", "Overview", ""],
  ["chain", "Delivery Chain", "Every layer a user request crosses — and what each one costs them"],
  // one page, two altitudes: Flow aggregates where users go; Journey replays
  // the steps one session class takes. A view toggle switches between them
  // without losing the application or the window.
  ["flow", "Journeys", "Where users go and how they get there"],
  ["report", "Business Control", "Two fronts, one board — numbers and trends, this window against the last"],
];
/** Everything a link has to carry for someone else to see the same screen. */
/** The window the app opens on, in the selector's own grammar. */
/* ONE HOUR BY DEFAULT — chosen, not imposed.
 *
 * Measured on a bank's production application: a two-hour window was 67
 * seconds of Grail wait on the first load, and cost scales linearly with the
 * window; thirty minutes was a quarter of both, but it hid an incident from
 * forty-five minutes ago until the reader widened the view. An hour is the
 * trade Marcelo chose: half the cost and wait of two hours, 2-minute bins (so
 * the beacons' ~3-minute lag is a bin and a half, not three), a forecast
 * twenty minutes out instead of ten, and the last hour in view. This is a
 * DEFAULT, which is the whole difference from narrowing a window the reader
 * picked: the selector says "Last 1 hour", every figure on screen says one
 * hour, and two hours is one click away in the same list.
 *
 * One thing this window does NOT change, and the card says it on screen: an
 * hour sits exactly inside the ~60 minutes the session store is written
 * behind live traffic, so the session count still comes from the event scan
 * and the sessions list will show fewer until they are written — see
 * useImpacted and withinSessionLag. The promise "the number the button
 * opens" returns above one hour. */
const TF0 = { from: "-1h", to: "now" };
const URL_DEFAULTS = {
  tab: "home", from: TF0.from, to: TF0.to,
  app: null, sel: null, session: null,
  /** Journeys page altitude: the aggregated flow, or the ordered steps. */
} as const;

export function App() {
  /* THE TRUNCATION GUARDRAIL, CONNECTED. cost.ts has always detected a
     partial scan; until now nothing read the counter, so the app rendered
     and cached incomplete figures in silence. */
  const [truncatedScan, setTruncatedScan] = React.useState(false);
  React.useEffect(() => subscribeScan(() => setTruncatedScan(hasTruncation())), []);
  /* WHAT THIS WINDOW COST, ON THE WINDOW'S OWN SCREEN.
     cost.ts has counted bytes since the beginning and nothing read the
     counter, so the one number the reader actually controls — the
     timeframe — was the one fact the app would not state. Grail reports
     scannedBytes with every result, so this is free: it is the number the
     platform already sent, kept rather than discarded, and the tooltip ranks
     it by what each query read. */
  /* THE READOUT IS BEHIND A SWITCH, NOT GONE.
     Removing it entirely cost us the only way to tell whether a saving
     worked — every claim after that was my estimate rather than a
     measurement. `?cost=1` in the url brings it back for whoever is tuning
     the app, and nobody else ever types it. The counting itself never
     stopped; this only decides who sees it. */
  const showCost = typeof window !== "undefined"
    && /[?&]cost=1(&|$)/.test(window.location.search);
  const [cost, setCost] = React.useState(() => scanTotals());
  React.useEffect(() => {
    if (!showCost) return;
    return subscribeScan(() => setCost(scanTotals()));
  }, [showCost]);

  /* The cost readout is NOT on screen by default. It was built to answer one question —
     where does the bill go — and it answered it: 1.12 TB for a two-hour
     window, 918 GB of it in four estate-wide scans. That is a number for
     whoever is tuning the app, not a number to put in front of a customer
     looking at their own experience data. cost.ts keeps counting and
     labelling, and scanByLabel() is there when it is needed again. */
  const { state, set } = useUrlState<{
    tab: string; from: string; to: string; app: string | null; sel: string | null;
    /** Validation: pin every RUM query to one session. */
    session: string | null;
    /** "anomalies" spotlights the chain's anomalous components on arrival. */
    hl: string | null;
    /** A cohort intent the Flow opens straight into an infographic:
     *  "unconverted" = the journeys that reached no goal. */
    coh: string | null;
    /** The value of one conversion + its currency — set on Business Control,
     *  read wherever money is derived (route economics included). In the URL
     *  so a shared link carries the same figures. */
    tkt: string | null;
    cur: string | null;
    /** Monitored-share (coverage %) — url state for the same reason as tkt:
     *  a shared link must carry the same figures. */
    cov: string | null;
    /** Routes picked on Journeys, handed to Business Control so its journey
     *  front recomputes for exactly them. Pick ids, tab-separated. */
    rt: string | null;
  }>({ ...URL_DEFAULTS, hl: null, coh: null, tkt: null, cur: null, cov: null, rt: null });

  // old ?tab=journey links keep working: they land on the merged page,
  // already switched to the journey view
  const tab = (state.tab === "journey" ? "flow"
    : TABS.some(([id]) => id === state.tab) ? state.tab : "home") as Tab;
  // The step-by-step JourneyMap and its toggle were removed by request; the
  // Flow (whose step mode now takes custom paths) is the Journeys page.
  // Any window the platform selector can express — presets and custom ranges
  // alike — travels in the URL as the two expressions the queries will use.
  /* THE 2-HOUR CEILING (Marcelo, 2026-10-23: "utilizar janela de 1 hora e
   * limitar o máximo para 2 horas"). Scan cost is linear in the window, and
   * measured on a production application a full scan reads ~265 GB per hour —
   * at the old 24-hour ceiling one Overview open read ~23 TB. The window's
   * LENGTH is capped at 2 h: the END the reader chose is kept and the start
   * is pulled up to 2 h before it. Recency is not constrained — yesterday's
   * hour is as valid as this one. The label says when the cap acted, because
   * a silently different window is the lie this app refuses to tell. */
  const MAX_WINDOW_MIN = 120;
  const tf = React.useMemo(() => {
    const raw = tfFrom(state.from || TF0.from, state.to || TF0.to);
    if (raw.minutes <= MAX_WINDOW_MIN) return raw;
    const capNote = "capped at 2h";
    if (/^now\(\)$/i.test(raw.to.trim())) {
      const capped = tfFrom("-2h", "now");
      return { ...capped, label: `${capped.label} — ${capNote}` };
    }
    const endIso = raw.to.replace(/"/g, "");
    const end = new Date(endIso);
    if (!Number.isFinite(end.getTime())) {
      const capped = tfFrom("-2h", "now");
      return { ...capped, label: `${capped.label} — ${capNote}` };
    }
    const start = new Date(end.getTime() - MAX_WINDOW_MIN * 60e3);
    const capped = tfFrom(start.toISOString(), end.toISOString());
    return { ...capped, label: `${capped.label} — ${capNote}` };
  }, [state.from, state.to]);
  const appId = state.app;

  // a new view or a different application is worth a history entry; changing
  // the window is an adjustment, and the guide calls that out by name
  const setTab = (t: Tab) => set({ tab: t, sel: null });
  const setAppId = (a: string | null) => set({ app: a, sel: null });
  const setTf = (from: string, to: string) => set({ from, to }, false);


  /* What this window has read stays counted even though nothing prints it any
   * more: the readout is gone, the accounting is not. It is what a ceiling
   * reads before deciding a query is too wide to run. */
  /* The page clock (and the bill) restart on a new window AND on a new
     application: to the reader an application switch is a first load, and
     the ten-second objective applies to it the same way. */
  useEffect(() => { resetScan(`${tf.from}|${tf.to}|${state.app ?? ""}`); },
    [tf.from, tf.to, state.app]);

  /** A journey handed back to the flow to be re-picked; saving replaces it. */
  /* Pressing "define a conversion journey" anywhere must START the process,
   * not deposit the reader on another page to hunt for a second button. This
   * token travels with the navigation and opens the flow already in
   * definition mode, waiting for the one click that is actually theirs. */

  /* SCOPED TO THE CHOSEN APPLICATION, once there is one.
     The two per-application RUM scans (origins, domains) used to read the
     whole estate and the screens then kept only this application's rows. On
     a production tenant that is what pushed the page past Grail's scan limit
     and turned the figures partial. Before a choice exists the scans stay
     estate-wide, which is right: the picker has to see the estate to offer
     it — and the banner's advice, "pick a single application", now actually
     changes what is scanned. */
  const d = useChainData(tf, state.session, state.app);
  /* the origin split is the Delivery Chain's alone, fetched when it opens */
  const origins = useOrigins(tf, state.session, state.app, tab === "chain");
  /* the contacted domains too: read by the chain's edge layer, fetched when
     it opens (the Overview's requests card asks for them itself) */
  // the chain's domains, inside the click budget like the Overview's (utils/cost)
  /* …and only once the census has landed: started before it, the ratio was
     sized on zero sessions, so the read ran unsampled (76 GiB, 13.9 s on
     production) and then ran again, sampled, when the count arrived. */
  const domains = useDomains(tf, state.app, tab === "chain" && !d.loading,
    scanRatio(d.apps.find((a) => a.appId === state.app)?.sessions));
  const chainData = React.useMemo(() => ({ ...d,
    ...(origins ? { origins } : {}), ...(domains ? { domains } : {}),
    originsLoading: tab === "chain" && !!state.app && origins === null }),
  [d, origins, domains, tab, state.app]);
  // memoised per timeframe; the Journeys funnel reads fragment counts from it
  /* NOBODY PAYS FOR THE ESTATE SCAN BY DEFAULT.
     The first cut had the Overview pay for it, which defeats the point: the
     Overview is the page everyone lands on. That scan was ~500 GB — Grail
     truncated it — and it bought one comparison sentence. The sentence is
     gone; every number on the card is still measured, and the card no longer
     claims a comparison it did not pay for. */
  const warmJourneys = false;
  /* and only while Journeys is the page — the one consumer of this map
     (FlowSankey); every other page was paying a full scan for a prop it
     never received. Warmed with the journeys, on the tab's hover. */
  /* NOT READ ANY MORE (0.17.28): this per-session scan of the whole window
     existed to count "window fragments" for the Journeys denominator — an
     unbounded read (≈145 GiB on a bank's hour) for a correction the "without
     a screen" figure now carries, sliced and measured, one click away. */
  const uxMap = useUxOverview(tf, state.app, false, false);
  /* Users & Sessions filters by frontend.name, not the inventory name —
   * see useFrontendNames for the measured mismatch. */
  const feNames = useFrontendNames(tf.minutes);
  /* journeys data only where journeys are read (Journeys + Business
   * Control) — four user.events scans Overview and the chain stopped paying */
  /* warmed the moment the pointer TOUCHES the Journeys/Business Control
   * tab — by the click, the four scans are usually already in flight */
  /* AN APPLICATION WITH NO SESSIONS HAS NO JOURNEYS (0.17.36). A mobile
     application can send RUM events with no session at all — the census
     names it with 0 sessions — and the four mining scans still ran, to draw
     an empty diagram reading "0 · 0 paths discovered". */
  const appSessions = d.apps.find((a) => a.appId === state.app)?.sessions ?? 0;
  const idleApp = !!state.app && !state.session && !d.loading && !(appSessions > 0);
  const jd = useJourneys(tf,
    (warmJourneys || tab === "flow" || tab === "report") && !d.loading && !idleApp,
    state.session, state.app, appSessions);
  // the customer's own conversion definitions — taught on Journeys, read by
  // every screen that speaks of conversion
  usePageTitle(TABS.find(([id]) => id === tab)?.[1]);

  /* An appId the loaded window does not know (a quiet app whose RUM id
   * vanished from qApps, a stale share link) used to render a GHOST chain:
   * empty selector, "No coverage" columns, a nameless Render card — the
   * reader's screenshot. Unknown falls back exactly like null does: to the
   * busiest application. While loading, the url's choice stands so the
   * selection does not flicker away and back. */
  /* THE CHOICE HAS TO EXIST BEFORE THE LOAD FINISHES.
     The cold load is a discovery pass now: it ranks the estate cheaply and
     stays in its loading state on purpose, because its numbers belong to a
     short window. The pass that measures properly is triggered by the url
     gaining an application — and the effect below used to wait for loading
     to END before writing it. Neither could move: the load waited for a
     choice, the choice waited for the load.
     So a resolved application counts the moment the census names one, loaded
     or not. While there are no rows at all, the url's own choice stands, so
     the selection does not flicker away and back. */
  /* A PICK IS VALID IF THE ESTATE HAS IT, NOT ONLY IF THE CENSUS ON SCREEN
     DOES (0.17.30). The census is scoped to the application on screen — one
     row, from the metric store — so the moment the reader picked another,
     the old row was still the only one, the pick "did not exist", and this
     fell back to apps[0]: the previous application, which the effect below
     then wrote back into the url. The inventory (every FRONTEND node, the
     list the picker itself shows) is what decides; the census only fills
     the numbers in once it lands. */
  const known = (id: string | null | undefined) => !!id
    && (d.apps.some((a) => a.appId === id)
      || d.inventory.some((a) => a.appId.toLowerCase() === id.toLowerCase()));
  /* …and while the pass is still partial, an explicit pick is trusted: a
     classic-only application joins d.apps only on the second landing, and
     correcting the url before then bounced the reader to the busiest app. */
  const current = known(appId) || (!!appId && !!d.partial)
    ? appId!
    : d.apps[0]?.appId ?? (d.loading ? (appId ?? "") : "");
  /* THE AUTO-PICK HAS TO REACH THE SCANS.
   *
   * Measured in production: a two-hour window cost 1.12 TB, and 918 GB of it
   * was four estate-wide scans of user.events. Two of those four are
   * qOrigins and qDomains, which were scoped in 0.9.77 — scoped to
   * `state.app`. On a first load nobody has picked anything: the app on
   * screen is the busiest one, chosen here, and the url still says null, so
   * the scans kept reading the whole estate for an application the reader
   * could already see named in the header.
   *
   * Writing the resolved choice back into the url closes that gap: the
   * selection becomes explicit, the scans scope to it, the link is
   * shareable, and the reader sees no difference at all. */
  useEffect(() => {
    if (current && state.app !== current) set({ app: current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);
  /* remembered for the next open (see main.tsx) — only an application the
     census actually named, never a url's guess */
  useEffect(() => {
    if (!current || !d.apps.some((a) => a.appId === current)) return;
    rememberApp(current);
  }, [current, d.apps]);
  // the engineer's reading of the same anatomy Business Control speaks in
  // business words — shown on the two technical pages, one scan shared
  // the flow page reads its technical vitals from the INFOGRAPHIC now, where
  // they answer the filtered question; only the chain needs this scan

  /* THE PLATFORM'S OWN CLASSIFICATION FIRST. This used to infer the kind
   * from a MOBILE_APPLICATION- entity prefix, and defaulted to "Web" when the
   * entity was absent — so on a live estate, where dt.rum.application.entity comes
   * back null, a native Android app was listed under Web (the reader caught
   * it). Smartscape's FRONTEND node states frontend.type as a fact; the
   * prefix stays as the fallback for apps that have no such node. */
  const isMobile = (a: { kind?: string; entity?: string }) =>
    a.kind ? a.kind === "mobile" : !!a.entity?.startsWith("MOBILE_APPLICATION-");
  /* THE PICKER READS THE INVENTORY, NOT THE SCAN.
     Smartscape lists every frontend for nothing — measured in production,
     five topology queries scanned zero bytes between them — while the RUM
     census that used to fill this list was most of a 1.12 TB page. The
     census now answers for the application on screen; the list of
     applications a reader may choose is free.
     An application the inventory knows and RUM has not reported on now
     appears. That is a gain, not a leak: the app has a page that measures
     what such an environment DOES send and says which half of the product it
     supports, which beats a name that silently does not exist. */
  /* THE MEASURED ROWS ALWAYS BELONG IN THE LIST.
     The inventory is the cheap source, not the authoritative one: an
     application RUM is reporting on right now but Smartscape has not
     catalogued would vanish from the picker — including, on a bad day, the
     one already on screen, which is how the select ended up on its
     placeholder. Union, keyed by the RUM id, inventory first for the name. */
  const pick = React.useMemo(() => {
    const by = new Map<string, { appId: string; name: string;
      kind?: string; entity?: string }>();
    for (const a of d.inventory) by.set(a.appId.toLowerCase(), a);
    for (const a of d.apps) {
      const k = a.appId.toLowerCase();
      if (!by.has(k)) by.set(k, { appId: a.appId, name: a.name,
        kind: a.kind, entity: a.entity });
    }
    return [...by.values()].sort((x, y) => x.name.localeCompare(y.name));
  }, [d.inventory, d.apps]);
  /* DETECTED, UNNAMED FRONTENDS GO LAST, UNDER THEIR OWN HEADING. The
     inventory lists every FRONTEND Smartscape knows, and the platform
     creates some of them on its own, named after the address they were
     seen on — "10.x.x.x". They are real nodes and may carry traffic,
     so they are not hidden; but a name that is an IP address is not a name
     a reader is looking for, and sorted alphabetically the digits led the
     whole list. They sit at the end, labelled for what they are. */
  const isDetected = (a: { name: string }) =>
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(a.name.trim())
    || /^[a-z0-9.-]+\.(com|br|net|io|org)(\.[a-z]{2})?$/i.test(a.name.trim());
  /* A SMARTER PICKER (0.17.32, Marcelo: "separar app mobile de web; separar
     aplicações que não têm dados das demais"). Sessions per application come
     from the metric store for every frontend at once (useAppActivity, ≈0
     GiB): applications with sessions lead, busiest first, each with its
     count; the ones with none in the window sit together at the end. While
     the counts are unknown the list keeps its old shape. */
  const activity = useAppActivity(tf);
  const sessOf = (a: { appId: string }) => activity?.get(a.appId.toLowerCase()) ?? 0;
  const live = (a: { appId: string }) => !activity || sessOf(a) > 0;
  const bySessions = (x: { appId: string; name: string }, y: { appId: string; name: string }) =>
    sessOf(y) - sessOf(x) || x.name.localeCompare(y.name);
  const named = pick.filter((a) => !isDetected(a));
  const detected = pick.filter((a) => isDetected(a) && live(a)).sort(bySessions);
  const mobileApps = named.filter((a) => isMobile(a) && live(a)).sort(bySessions);
  const webApps = named.filter((a) => !isMobile(a) && live(a)).sort(bySessions);
  const idleApps = activity ? pick.filter((a) => !live(a)) : [];

  const view = TABS.find(([id]) => id === tab);

  return (
    <>
      <AppHeader>
        <AppHeader.Navigation>
          {/* the standard: clicking the logo lands on the first tab */}
          {/* WHY A REGISTRY URL, NOT A DATA URI: AppIcon fetch()es its src
              and the CSP's connect-src has no data: — the data-URI attempt
              failed silently into the "?" fallback. The dev server serves
              app.config's icon.png at this same registry path for OUR app
              id (measured: 200 image/png; the component's default asks for
              "local-dev-mode" and 404s), and after a deploy the platform
              registry answers the identical URL. One src, both worlds. */}
          <AppHeader.Logo appName="UX Delivery Chain"
            appIcon="/platform/app-engine/registry/v1/app-icons/my.deliverychain.ux"
            onClick={() => setTab("home")} />
          {TABS.map(([id, label]) => (
            /* NO WARM-UP ON HOVER (0.17.11). Passing the pointer over the
               Journeys tab started its event scans — measured on production,
               ≈80 GiB for a tab nobody opened. They start on the click. */
            <AppHeader.NavigationItem key={id} isSelected={tab === id} onClick={() => setTab(id)}>
              {label}
            </AppHeader.NavigationItem>
          ))}
        </AppHeader.Navigation>
        <AppHeader.ActionItems>
          {showCost && cost.queries > 0 && (
            <AppHeader.ActionButton
              aria-label="What this window has cost to measure"
              title={`${cost.queries} queries scanned ${fmtBytes(cost.bytes)} for the `
                + `window on screen — about ${fmtMoney(cost.bytes)} at the published `
                + `DPS list rate. Grail bills by BYTES SCANNED, so the timeframe is the `
                + `biggest lever and it is linear.\n\nWhere it went:\n`
                + scanByLabel().slice(0, 8)
                  .map((r) => `  ${fmtBytes(r.bytes)}  ${r.label}  (${r.n}`
                    + `${r.cut ? `, ${r.cut} truncated` : ""})`)
                  .join("\n")}>
              {fmtBytes(cost.bytes)} scanned
            </AppHeader.ActionButton>
          )}
          {/* app-wide action: how old the numbers are, and how to refresh them */}
          <AppHeader.ActionButton
            onClick={d.refresh}
            aria-label={d.partial
              ? "Preview figures — real, measured, and still firming up as Grail finishes."
              : d.cachedAt
                ? "These numbers came from the cache. Re-query Grail."
                : "Measured just now. Re-query Grail."}>
            {d.loading ? "loading…"
              : d.partial ? "measuring…"
              : d.cachedAt ? `cached ${Math.round((Date.now() - d.cachedAt) / 1000)}s ago` : "live"}
          </AppHeader.ActionButton>
        </AppHeader.ActionItems>
        <AppHeader.Menus>
          {/* the menu has fixed, named slots — the platform decides the wording
              and the order, which is the point of a standard help menu */}
          <HelpMenu entries={{
            documentation: {
              href: "https://docs.dynatrace.com/docs/discover-dynatrace/references/dynatrace-query-language",
              target: "_blank",
            },
            feedback: { href: "https://community.dynatrace.com", target: "_blank" },
            /* THE VERSION, WHERE THE PLATFORM KEEPS IT. It was printed on the
               overview's key line, then beside the cache readout — both of
               them places this app invented. "About this app" is the slot
               Strato reserves for it: an InformationIcon in the help menu
               that opens the app's details in Hub, where the installed
               version is read from the manifest. Discreet, in the one place
               a reader of any Dynatrace app already knows to look. */
            about: "default",
          }} />
        </AppHeader.Menus>
      </AppHeader>

      <PageLayout>
      <PageLayout.Header>
        <TitleBar>
          <TitleBar.Title><span title={view?.[2] || undefined}>{view?.[1] ?? "Delivery Chain"}</span></TitleBar.Title>
          {/* labels only on screen (0.17.42): the page's one-line description
              is the title's tooltip; the subtitle carries state words only */}
          {d.loading && (
            <TitleBar.Subtitle>
              querying Grail and Smartscape…
            </TitleBar.Subtitle>
          )}
          <TitleBar.Suffix>
            <div className="ctl">
              {/* the estate line (apps · sessions · problems · env alerts)
                  was removed by request — the pages themselves carry their
                  numbers, and the bar keeps only the controls */}
              {/* THE PICKER STAYS WHILE A PICK LOADS (0.17.32): it was hidden for
                  the whole load, so choosing an application made the menu you
                  had just used vanish until the numbers came back. */}
              {pick.length > 0 && (
                <Select
                  value={current}
                  onChange={(v) => { if (v) setAppId(v as string); }}>
                  <Select.Trigger placeholder="Application" />
                  {/* A LIST OF HUNDREDS IS A SEARCH, NOT A SCROLL. The picker
                      now lists every frontend the inventory knows — on a
                      bank's estate, hundreds — and the open list ran past the
                      frame. Strato's own Select.Filter does client-side
                      filtering as the reader types; the list collapses to the
                      matches and the frame is never the problem again. */}
                  <Select.Filter />
                  {/* BOUNDED IN PIXELS, NOT IN THE IFRAME'S IDEA OF A VIEWPORT.
                      Strato sizes this overlay as max(viewportHeight/2, 320)
                      minus the trigger — and inside the app shell the
                      "viewport" is an iframe sized to the page's content, so
                      a tall page makes a tall overlay that runs past what the
                      reader can see. An absolute bound (theme.css, .app-picker)
                      is the only one that means the same thing whatever the
                      frame's height is. */}
                  {/* WIDE ENOUGH TO READ. `width` defaults to the trigger's,
                      which clipped "Abertura de Conta Híbrida A…" the moment
                      the height was bounded. A CSS width is allowed; this one
                      fits the long names and never exceeds the frame. */}
                  <Select.Content className="app-picker" style={{ maxHeight: 420 }}
                    width="min(560px, 92vw)">
                    {/* Web and mobile read differently in the rest of this app —
                        mobile carries no ingress, no third-party requests, and
                        (where RUM never reported) no measured sessions at all —
                        so the picker separates them instead of interleaving by
                        session count. `entity` is the reliable signal: RUM and
                        the classic-model fallback both key a mobile app's
                        entity as MOBILE_APPLICATION-…, web apps never do. */}
                    {([["Mobile", mobileApps], ["Web", webApps],
                      ["Detected · unnamed", detected]] as const).map(([label, list]) => (
                      list.length > 0 && (
                        <Select.Group key={label}>
                          <Select.GroupLabel>{label}</Select.GroupLabel>
                          {list.map((a) => (
                            <Select.Option key={a.appId} value={a.appId} textValue={a.name}>
                              <span className="app-picker__row">
                                <span>{a.name}</span>
                                {activity && <em className="app-picker__n">{fmtK(sessOf(a))}</em>}
                              </span>
                            </Select.Option>
                          ))}
                        </Select.Group>
                      )
                    ))}
                    {idleApps.length > 0 && (
                      <Select.Group>
                        <Select.GroupLabel>{`No sessions · ${tf.label}`}</Select.GroupLabel>
                        {idleApps.map((a) => (
                          <Select.Option key={a.appId} value={a.appId} textValue={a.name}>
                            <span className="app-picker__row app-picker__row--idle">
                              <span>{a.name}</span>
                              <em className="app-picker__n">{isMobile(a) ? "mobile" : "web"}</em>
                            </span>
                          </Select.Option>
                        ))}
                      </Select.Group>
                    )}
                  </Select.Content>
                </Select>
              )}
              {/* the platform's own selector: presets, custom range, stepper */}
              <TimeframeSelector
                value={{ from: state.from || TF0.from, to: state.to || TF0.to }}
                onChange={(v) => setTf(v?.from.value ?? TF0.from, v?.to.value ?? TF0.to)}>
                {/* only windows the 2h ceiling allows — longer presets would
                    be silently shrunk by the cap above, so they are not
                    offered; 1 hour stays the default (TF0) */}
                <TimeframeSelector.Presets>
                  <TimeframeSelector.PresetItem value={{ from: "-30m", to: "now" }}>Last 30 minutes</TimeframeSelector.PresetItem>
                  <TimeframeSelector.PresetItem value={{ from: "-1h", to: "now" }}>Last 1 hour</TimeframeSelector.PresetItem>
                  <TimeframeSelector.PresetItem value={{ from: "-2h", to: "now" }}>Last 2 hours</TimeframeSelector.PresetItem>
                </TimeframeSelector.Presets>
              </TimeframeSelector>
            </div>
          </TitleBar.Suffix>
        </TitleBar>
      </PageLayout.Header>
      <PageLayout.Content>
      <div className="wrap">

      {state.session && (
        <div className="banner banner--info">
          <b title="Every figure on this screen describes that single session, so the mined path can be read against the raw events.">
            One session only:</b> <span className="num">{state.session}</span>{" "}
          <button className="flow-sel__b" onClick={() => set({ session: null })}>
            show everything
          </button>
        </div>
      )}

      {truncatedScan && (
        <div className="banner" title={"At least one query on this screen reached the scan limit and "
          + "answered from part of the window. The figures are real but incomplete — they can only be "
          + "lower than the truth. Narrow the window to make them whole."}>
          <b>Partial data</b>
        </div>
      )}

      {d.errors.length > 0 && (() => {
        /* A FAILURE SHOULD NAME ITS OWN CAUSE. The banner blamed the app
           scopes for everything, and on a Playground estate that was simply
           wrong: the classic `dt.entity.*` objects are RETIRED there
           (UNKNOWN_DATA_OBJECT), which is an environment fact no scope can
           fix. The two kinds are separated, and the raw DQL — three
           paragraphs of syntax error — moves into the tooltip where a reader
           can still reach it. */
        const retired = d.errors.filter((e) => /UNKNOWN_DATA_OBJECT/i.test(e));
        const other = d.errors.filter((e) => !/UNKNOWN_DATA_OBJECT/i.test(e));
        const label = (e: string) => e.split(":")[0].trim();
        return (
          <div className="banner" title={d.errors.join("\n\n")}>
            {retired.length > 0 && (
              <>
                <b>Not available on this environment ({retired.length}):</b>{" "}
                {retired.map(label).slice(0, 4).join(" · ")}{other.length > 0 ? " · " : ""}
              </>
            )}
            {other.length > 0 && (() => {
              /* THE PLATFORM'S OWN WORDS, NOT A GUESS DRESSED AS A DIAGNOSIS.
                 This told every reader to check the app scopes. On a
                 production estate the query that failed had the scopes and
                 failed for another reason entirely, and the banner sent the
                 reader to audit a manifest that was already correct. The
                 message the platform returned is printed; the scopes are
                 suggested only when it actually reads like a permission
                 problem. */
              const why = other[0].slice(other[0].indexOf(":") + 1)
                .split("\n")[0].trim().slice(0, 180);
              const perm = /permission|scope|forbidden|unauthori[sz]ed|403/i
                .test(other.join(" "));
              return (
                <>
                  <b>Failed queries ({other.length}):</b>{" "}
                  {other.map(label).slice(0, 4).join(" · ")}
                  {why ? <> — {why}</> : null}
                  {perm ? <> · check the app scopes in{" "}
                    <span className="num">app.config.json</span>.</> : null}
                </>
              );
            })()}
          </div>
        );
      })()}

      {/* The page's own code may still be arriving — same wording as the data
          wait, because to a reader they are the same wait. */}
      <React.Suspense fallback={<div className="loading"><i />opening this view…</div>}>
      {d.loading ? (
        <div className="loading"><i />querying Grail and Smartscape…</div>
      ) : !d.apps.length ? (
        /* NO APPLICATION, NO BLANK PAGE. Every view below is gated on a
           selected application, so an environment without one used to render
           nothing at all and explain nothing — which reads as a broken app
           rather than as a fact about the data. This measures what the
           environment does send and says which half of the product that
           supports. Chiefly for OpenTelemetry-first customers, whose telemetry
           is backend-shaped and carries no RUM application. */
        <Boundary label="No RUM application"><NoRumState /></Boundary>
      ) : (
        <>
          {/* A PICK IN FLIGHT IS SHOWN AS ONE (0.17.31). The census is scoped
              to the application on screen, so a fresh pick has no row until
              its own census lands — and the Overview drew nothing at all in
              between, which read as broken. */}
          {tab === "home" && current && !d.apps.some((a) => a.appId === current) && (
            d.loading
              ? <div className="loading"><i />measuring this application…</div>
              : <div className="loading">no sessions for this application in {tf.label}</div>
          )}
          {tab === "home" && current && d.apps.some((a) => a.appId === current) && (
            <Boundary label="Overview">
              <Pulse data={d} appId={current}
                onOpenChain={() => { setAppId(current); setTab("chain"); }}
                onAnalyze={() => {
                  // the dedicated Gen3 sessions app, filtered to THIS
                  // application; standalone (no intent bus) falls back to the
                  // in-app Journey view
                  const a = d.apps.find((x) => x.appId === current);
                  const fe = a ? feNames?.get(a.entity ?? "") : undefined;
                  /* RESOLVED frontend name only — the inventory-name fallback
                   * filled the bar with a name the store never uses and the
                   * list read "no sessions" (documented failure) */
                  if (intentsAvailable() && a && fe) {
                    /* No count in the meta line here — not because the two
                       would disagree (the card counts this same store now),
                       but because this header button is outside the scan
                       that measures it, and a figure re-derived here would
                       be a second measurement of one fact. */
                    openIntent(sessionsLink(tf, fe, 0));
                  } else { setAppId(current); set({ tab: "flow", sel: null }); }
                }} />
            </Boundary>
          )}

          {(tab === "flow" || tab === "report") && idleApp && (
            <div className="loading">no sessions for this application in {tf.label}</div>
          )}
          {tab === "flow" && !jd && !idleApp && (
            <div className="loading"><i />mining the journeys…</div>
          )}
          {tab === "flow" && jd?.failed && (
            <div className="loading" title="The journey mining query failed — refresh to read it again.">query failed</div>
          )}
          {tab === "flow" && jd && !jd.failed && (
            <div className="stack">
              {jd.sliceMin ? (
                <div className="j-slice" title={`To stay inside the app's scan budget, the journeys were mined from `
                  + `the last ${jd.sliceMin} settled minutes of the window; counts are scaled to the whole window, `
                  + `paths, rankings and shares are those minutes'.`
                  + (jd.detailSliceMin ? ` Screen timings and friction: the last ${jd.detailSliceMin} minutes.` : "")}>
                  {`sample · last ${jd.sliceMin} min`}
                </div>
              ) : jd.detailSliceMin ? (
                <div className="j-slice" title={`The journeys were mined from the whole window. To stay inside the `
                  + `app's scan budget, screen timings, transitions and friction were read from the last `
                  + `${jd.detailSliceMin} settled minutes; their counts are scaled to the whole window.`}>
                  {`timings · last ${jd.detailSliceMin} min`}
                </div>
              ) : null}
              {/* friction/onOpen retired with the audit: the prop was never
                  read and the hand-off callback had no consumer */}
              <Boundary label="Flow"><FlowSankey apps={d.apps} seqs={jd.sequences} appId={current || null}
                sliceMin={jd.sliceMin}
                transitions={jd.transitions} views={jd.views} ux={uxMap}
                tf={tf}
                cohort={state.coh === "unconverted" ? "unconverted" : null}
                onCohortConsumed={() => set({ coh: null }, false)}
                onBizScope={(picks) => set({ tab: "report", rt: picks.join("\t") })}
                onPickApp={(id) => { setAppId(id); }} /></Boundary>
            </div>
          )}

          {tab === "chain" && current && (
            <Boundary label="Delivery chain">
              <DeliveryChain data={chainData} appId={current}
                sel={state.sel} onSel={(v) => set({ sel: v })}
                highlight={state.hl === "anomalies" ? "anomalies" : null}
                onHighlightClear={() => set({ hl: null }, false)} />
            </Boundary>
          )}
          {tab === "report" && !jd && !idleApp && (
            <div className="loading"><i />mining the journeys…</div>
          )}
          {/* MOUNTED even while journeys mine — hidden. Gating the mount on
              jd serialised the board: 2.9s of journeys THEN 3.3s of its own
              KPI scans (measured, 6.2s total). Mounted hidden, both waves
              run in parallel and the board appears in the slower one. */}
          {tab === "report" && !idleApp && (
            <div style={jd ? undefined : { display: "none" }}>
            <Boundary label="Report">
              <ReportView data={{ ...d, views: jd?.views ?? [], sequences: jd?.sequences ?? [],
                  transitions: jd?.transitions ?? [], friction: jd?.friction ?? [] }} scopeApp={current}
                journeySliceMin={jd?.sliceMin} detailSliceMin={jd?.detailSliceMin}
                routePicks={state.rt ? state.rt.split("\t").filter(Boolean) : null}
                onClearRoutes={() => set({ rt: null }, false)}
                cov={state.cov ?? ""} onCov={(v) => set({ cov: v || null }, false)}
                onGo={(t, id, hl) => set({ tab: t, app: id ?? state.app, sel: null,
                  hl: t === "chain" ? (hl ?? null) : null,
                  coh: t === "flow" ? (hl ?? null) : null })} />
            </Boundary>
            </div>
          )}
        </>
      )}
      </React.Suspense>
      </div>
      </PageLayout.Content>
      </PageLayout>
    </>
  );
}

