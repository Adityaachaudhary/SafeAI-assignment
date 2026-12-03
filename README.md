# Service health — morning brief

The first page an operations lead opens each morning: 30 days of usage for eight
services, boiled down to what changed, what needs attention, and what it costs.

**Live:** https://ops-morning-dashboard.vercel.app

```
npm start        # http://localhost:3000
npm test         # 26 tests
```

Needs Node 20 or newer. There are **no dependencies**, so there is nothing to install.
`PORT` and `DATA_FILE` environment variables are optional.

## What's on the page

Top to bottom, in the order someone with ten minutes needs it:

1. **Needs attention.** The page finds this on its own. Each service's latest 7 days are
   compared with the 7 days before. Both windows hold the same weekdays, so the weekly
   traffic dip cancels out. With this data it flags **search**: error rate 2.70%, up from 0.84%,
   and typical p95 1,102 ms, up from 264 ms. Click it to focus on that service.
2. **Three numbers**, each answering a question someone can act on:
   - *Services needing attention (1 of 8)*: is anything on fire, and which one?
   - *Error rate for the last 7 days, with its change*: is the platform as a whole getting worse?
   - *Spend for the last 7 days, with its change, the 30-day run-rate and the biggest mover*: is cost
     drifting, and who is driving it?
3. **Services table.** Status, requests, error rate, typical p95 and spend, each with its
   change from the previous period, plus a 30-day error-rate sparkline. Click a row to filter to it.
4. **Daily trend.** Error rate, p95 and spend per day, with a hover tooltip. The comparison
   window is shaded and missing days are marked ×. The p95 chart appears only for a single
   service, because p95 values from different services can't be averaged.
5. **Data notes.** Every row we dropped or changed, and why.

Filters: service, from/to date, and a search box that matches service or region. Filters
are kept in the URL, so a view can be bookmarked.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/services` | the services and the data's date range |
| `GET /api/summary?service&from&to&q` | KPIs, alerts, per-service stats and daily series |
| `GET /api/records?service&from&to&q` | the cleaned daily rows |
| `GET /api/quality` | every data issue found and what was done about it |
| `GET /api/health` | liveness |

Bad input returns a 400 with a reason: an unknown service, a malformed date, an impossible date
such as `2026-02-30`, or `from` after `to`. Service names are case-insensitive.

## Edge cases on the page

| Situation | What the page does |
|---|---|
| Search or date range matches nothing | Says "No data matches these filters" everywhere instead of showing zeros that look real |
| A single day selected | Shows the figures, and says there is no earlier period to compare with |
| From date picked after To date | Swaps them and says so; each date picker also limits the other |
| Link with an unknown service, or a malformed or impossible date | Ignores that filter, shows a short note, and loads the rest |
| A day with no usable data | Marked × on the charts and never interpolated; the tooltip says how many services are missing that day |
| p95 across several services | Not drawn, because percentiles can't be averaged; pick one service to see it |

## Rough edges in the data, and what I did

| Found | Where | What I did | Why |
|---|---|---|---|
| Exact duplicate row | payments-api, 12 Oct | Dropped the copy | It would double-count that day |
| `"Payments-API"` row whose numbers are web-gateway's (588k requests, 46 ms p95, $147) on a day that already has a payments-api row and has **no** web-gateway row | 19 Oct | **Quarantined** it (excluded and listed) and kept the correctly named payments-api row. web-gateway's 19 Oct is shown as a gap | Just lowercasing the name would have silently doubled payments-api's traffic that day. It is almost certainly web-gateway, but relabelling it would be a guess, so I flag it for a human instead |
| Negative cost (−$130.28) | search, 9 Oct | Cost set to unknown. Requests and errors are still counted | A daily cost can't be negative. Flipping the sign is plausible but still a guess |
| Missing p95 (`null`) | media-resize 5 Oct, auth-api 15 Oct | Left out of latency figures only | The rest of the row is fine |
| Row out of date order | ledger, 25 Oct | Rows are sorted by date | Order shouldn't matter, and now it doesn't |
| Gaps created by the above | web-gateway 19 Oct | Shown as a gap and never interpolated. Cost comparisons use each service's **average daily cost** for the window | Otherwise a missing day looks like a ~$150 saving (web-gateway would have shown +23% spend instead of +5%) |

The cleaner also guards against things this file doesn't contain: invalid dates, negative
or non-integer counts, more errors than requests, missing service names, and stray
whitespace or capital letters in names.

Comparison windows are built from **calendar days**, not from the days that happen to have
data. My first version used the days present in the data, which made the web-gateway view
compare a different week. A test now covers this.

**Not a data error:** `reports` always has a p95 of about 1 s. It is slow but steady, so
it isn't flagged. A test covers that too: slow is not the same as getting worse.

## How "getting worse" is decided

Thresholds live in `RULES` in `src/analyze.js`:

- error rate ≥ 1.5× **and** ≥ +0.2 percentage points
- typical (median daily) p95 ≥ +25% **and** ≥ +20 ms
- spend per day ≥ +20%

A 2.5× rise in errors or a 2× rise in latency makes it *critical*. Every rule needs both a
relative and an absolute rise, so tiny bases don't set off alerts. When fewer than 14 days are
selected, the range is split in half for the comparison.

## Deploying (Vercel)

`vercel.json` serves `public/` as static files and rewrites `/api/*` to one serverless
function, `api/index.js`. That function wraps the same request handler `npm start` uses, so
the live site and the local server behave identically. Deploy with `npx vercel --prod`.
No environment variables or secrets are needed.

## Layout

```
src/clean.js     validate + normalise + dedupe; returns { records, issues }
src/analyze.js   filters, windows, KPIs, alert rules
src/server.js    request handler (shared) + node:http server for `npm start`
api/index.js     Vercel serverless entry point (reuses the handler)
public/          index.html, app.js, styles.css (no build step, no libraries)
test/            node:test: cleaning rules, analysis on the real file, API end to end
```

## Checking my own work

- Tests pin the exact set of issues found in the real file and the 241 → 239 row count.
  They check that the KPIs match a hand calculation, that only search is flagged,
  that a missing day doesn't shift windows or fake a saving, the filters, 400s, and that
  static serving can't escape `public/`.
- I clicked through the page in a browser: the default view, a single service, combined
  date range and search filters, and the hover tooltips. That pass caught three bugs:
  "null" text appearing in the spend card and tooltip, colliding axis labels, and
  web-gateway's false +23% spend in the table.
- A second pass loaded 13 different views, including every edge case above. It checked each
  one for stray `null`/`NaN`/`-0.00` text, overlapping chart labels and wrong wording.
  That turned up five more problems, all now fixed: zeros shown for empty results, "1 days",
  crossed date pickers, impossible dates reaching the API, and a bad link leaving the page blank.

## One thing I'd change

**Alerting compares two fixed 7-day windows.** That is simple and easy to explain, but it
is slow to react. search's errors started climbing around 21 Oct, and a 7-vs-7 comparison
only becomes decisive days later. With more history I would compare each service against
its own baseline: the same weekday over the last 4 weeks, with a band based on how much
that service normally varies. That would catch a turn within a day or two, and noisy
services like media-resize would get a wider band than steady ones. I would also have the
quarantined row raise a ticket with the data owner, rather than only being listed on the page.

## Where I stopped

Everything in the brief, core and stretch goals, is done. Not done: authentication, and
live reloading of the data file. The data is read once at startup, so restart the server
after changing it.
