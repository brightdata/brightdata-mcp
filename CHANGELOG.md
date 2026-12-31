# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Added
- `search` tool: Bright Data search in one tool. `category` `web` (default)
  returns pages from the Bright Data web index, with `filters` for
  domains, excluded domains, regions, languages, page topics and
  published dates. `company` and `people` work as `business_search`.

### Deprecated
- `business_search`: use `search` with `category` `company` or `people`.
  It will be removed in the next release.

### Fixed
- `business_search` no longer lists `funding_stage` and other funding
  fields. The index has none, and a query on them was rejected.

## [5.3.0] - 2026-12-27

### Changed
- Parallel calls on the same browser session are now refused. Previously,
  they ran together. Calls on different sessions can still run in parallel.
- Browser tools return a "No page open" error until
  `scraping_browser_navigate` has opened a page. Previously, they opened a
  blank browser and returned empty content as a success.
- At most 50 browser session names are open per API key, up from 25
  (`MCP_BROWSER_MAX_PER_TOKEN`).
- Calls to Bright Data without their own timeout stop after 120 seconds.
- The server no longer advertises `tools.listChanged`. The tool list does
  not change while the server runs.
- Node.js 20.3 or later is required, up from 20.0.

### Fixed
- `run_scraper` keeps the snapshot ID when reading the result fails, and
  asks for `get_scraper_results` instead of a new collection.
- `run_scraper` stops after 45 seconds in total. Previously, one slow
  request could run past that.
- Canceling a request stops `run_scraper` and `search_engine_batch`.
  Previously, they ran to the end.
- `scrape_batch` reports a refused result read (401, 403 or 404) with its
  cause. Previously, it reported a timeout.
- A target domain that Bright Data blocks returns a "Domain blocked"
  error that says not to retry.
- Browser reset and limit errors give one instruction. Previously, the
  error text gave two that contradicted each other.
- A browser whose page failed to open is closed. Previously, it stayed
  open on Bright Data until it timed out.
- Page content with a long run of `=` characters, and snapshots with
  thousands of links, no longer block the server for seconds.

## [5.2.0] - 2026-12-21

### Removed
- Tool groups and tool selection. The `GROUPS` and `TOOLS` environment
  variables are gone, and the server always enables all tools. Remove
  these variables from your configuration.

### Changed
- Browser click and hover timeout is 30 seconds, up from 5.

## [5.1.0] - 2026-12-15

### Added
- Browser tools take an optional `session` name. Each name has its own
  browser, so parallel tasks don't navigate each other's page. Without it,
  all calls share one browser, as before. At most 25 names are open
  (`MCP_BROWSER_MAX_PER_TOKEN`).
- A browser closes after 4 minutes without use (`MCP_BROWSER_IDLE_MS`) and
  58 minutes after it opened (`MCP_BROWSER_MAX_AGE_MS`), before Browser API
  closes it, and never during a call. The next `scraping_browser_navigate`
  says the browser is new; the other browser tools return an error until
  it runs.

### Changed
- `scraping_browser_snapshot` returns a "Snapshot too large" error for a
  full snapshot that does not fit, and asks for `filtered: true` or
  `scraping_browser_get_text`, instead of returning a very large text.
- `collect_dataset` pages results over 40,000 characters with `start` and
  `next`, like `web_fetch`, instead of saving them to a file. Parts end
  between records; only a record larger than one part is split, as
  `record_part` text. A later part downloads the snapshot again, at no
  cost, and skips the status check.
- Every reply that isn't the last carries `next`, the arguments of the next
  call, fields included. The server no longer remembers the fields of a
  query; `collect_dataset` uses only the `fields` it is given.
- Each `query_dataset` and `collect_dataset` call stops within 55 seconds,
  and a client's cancel stops it too. A `collect_dataset` call that runs
  out of time returns `next`. The 30-second timeout per request is gone.
- The 3 LinkedIn datasets return 1 profile per `query_dataset` call, or up
  to 10 when every chosen field is a simple value (text, number, boolean,
  URL or price), and continue with `search_after` from `next` instead of
  repeating the search, so profiles already returned are not requested
  again.
- `query_dataset` checks the names in `fields` and in the filter against
  the dataset's field list (the one `list_dataset_fields` shows) before
  any billed request, and refuses unknown names at no cost. The list is
  kept for a day; a refusal is always checked against a fresh copy. If
  the list can't be read, the query runs unchecked, as before.
- `query_dataset` and `search_dataset` say more firmly to call
  `list_dataset_fields` first instead of guessing field names.
- `list_marketplace_datasets` requires search words and ranks matches
  like `search_scrapers`: more matching words first, 10 by default
  (`limit` up to 50), and `total` still counts all matches.
  `refresh: true` reloads the dataset list in the same call.
- `collect_dataset` treats only the job statuses Bright Data documents
  (`scheduled`, `building`) as running; any other status is reported as
  unexpected. A 422 counts as "no match" only with the documented text.

### Fixed
- A finished job whose file was still being prepared after 5 minutes was
  handed to the user as still running.
- A running job whose status has no start time is handed to the user
  instead of being polled without end.
- `scraping_browser_navigate` with a new `country` left the old browser
  open.

### Removed
- The temporary records file (`records_file`) for large results.

## [5.0.0] - 2026-12-08

### Breaking
- The server runs on the official MCP TypeScript SDK v2
  (`@modelcontextprotocol/server` 2.4.0), not fastmcp. It serves the new
  MCP protocol (2026-07-28) and the current one (2025-11-25) over stdio.
  Client configs do not change.
- Node.js 20 or newer is required.
- zod 4. Tool input schemas are JSON Schema 2020-12. Tool names and
  arguments do not change.
- `session_stats` is removed.
- The `scrape_as_markdown` alias is removed. Use `web_fetch`.
  `TOOLS=scrape_as_markdown` now enables no tool and logs
  `matches no tool`.

### Changed
- The client name sent to Bright Data (`x-mcp-client-name`) is read from
  each request, not once per process.
- A client on the 2026-07-28 protocol cannot be asked by the content gate
  yet. Page content that matches is withheld, as for clients without
  elicitation.

### Removed
- Dockerfile (it could not start), smithery.yaml, mcp-evals/,
  assets/Tools.md and the demo GIFs. examples/README.md is now
  examples.md.

### Added
- `list_marketplace_datasets`, `query_dataset` and `collect_dataset` filter
  any Bright Data Marketplace dataset by exact field values. The dataset
  list comes from the API and is cached for 24 hours. `query_dataset`
  starts a job and `collect_dataset` waits for it, up to 45 seconds per
  call; after 5 minutes it hands the `snapshot_id` to the user. A filter
  that matches nothing returns 0 records. Results over 40,000 characters
  are saved to a private temporary file with the same untrusted-data
  notice as a reply. `collect_dataset` uses the fields given to
  `query_dataset` unless it gets its own. The 3 LinkedIn datasets answer
  at once, with `total_hits`.
- `list_dataset_fields` takes any Marketplace dataset ID.

## [4.12.0] - 2026-12-02

### Added
- `web_fetch` and `scrape_batch` take an optional `country` (2-letter
  code, e.g. `us`, `de`) to fetch pages as seen from that country. To
  compare a page across countries, call `web_fetch` once per country
  (#156, thanks @Yashash4).
- A country that Bright Data does not accept or has no IPs in gets
  `Country not supported` or `Country not available`, not `URL not
  allowed` or advice that the site blocked the request.

### Fixed
- `scraping_browser_snapshot` with `filtered` returns an error when the
  snapshot cannot be filtered, not the error text as the element list
  (#174, thanks @karaposu).

## [4.11.0] - 2026-12-01

### Added
- `scraping_browser_hover_ref` moves the mouse over an element by ref, to
  open menus, tooltips and other content shown on hover (#206, thanks
  @Rutvij97).
- `scraping_browser_click_ref` takes an optional `force` that skips the
  checks that the element is stable, enabled and not covered.
  The click is still sent at the element's position, so an element
  covering it receives the click.

### Fixed
- A `TOOLS` name that matches no tool is logged at startup, for example a
  typo or wrong case (#171, thanks @karaposu).
- Browser tools count toward `RATE_LIMIT` and `session_stats`, and log
  their start and duration like the other tools. The log hides the text of
  `scraping_browser_type_ref` and the values of `scraping_browser_fill_form`
  (#169, thanks @karaposu).
- `business_search` and `search_dataset` output is marked as untrusted web
  content. Company and people records can hold prompt-injection text.
- `business_search` with a 500 `backend_search_failed` says `Search failed`
  and tells the agent to rephrase the query, not to retry in 30 seconds.
- `business_search` with `view: "full"` and no `limit` uses limit 5
  instead of failing.
- `business_search` in mode `ludicrous` accepts the query as a JSON string.
- Every tool sets `idempotentHint`. `get_scraper_results` has
  `openWorldHint: true`, because it returns scraped web content (#201,
  thanks @CloudCorpRecords).
- A Bright Data account that is not active gets `Account not active` and
  a billing link, not `URL rejected` with a request to check the URL.

### Changed
- `web_fetch` and `scrape_batch` download only the requested format and
  its fallbacks, not every format of the page. Responses are smaller
  (about 76% for a large markdown page). A `snapshot_id` now reads the
  rest of a page only in the format of the first call.
- `web_fetch` refuses a page over 20 MB; `scrape_batch` refuses pages over
  30 MB together. The error tells the client to use markdown or text, or
  to fetch the pages one at a time.
- Scraper results remove `null` fields without copying the records.
- `business_search` description lists the `funding_stage` values and the
  text modes.

## [4.10.0] - 2026-11-26

### Changed
- `scrape_as_markdown` is renamed to `web_fetch`. `TOOLS` still accepts
  `scrape_as_markdown` and enables `web_fetch`.

### Removed
- `perplexity_ai_insights` tool. The Perplexity scraper does not return
  results. The `geo` group now has only `chatgpt_ai_insights`.

## [4.9.0] - 2026-11-23

### Added
- `business_search` tool: find companies or people (LinkedIn data) by
  description or criteria, with ranked results in one call. `category`
  is `company` or `people`. Modes: `instant` (default, plain text up to
  200 characters), `smart` (plain text with AI reranking) and
  `ludicrous` (exact JSON filters). Views: `summary` (default), `full`
  (`limit` 5 or less) or a field list. Up to 10 records per call;
  `instant` and `smart` reach the first 100 matches, `ludicrous` pages
  to offset 1000. Returns the API JSON unchanged. No automatic retry.
- Accounts without Business Search access get `Business Search not
  enabled`, which names `search_dataset` and `run_scraper` instead.

### Fixed
- An API key that only allows certain IPs, used from another IP, now
  gets `IP not allowed` with what to do, instead of `Sign-in failed`.

### Removed
- The `web_scraping_strategy` and `diagnose_scraping_approach` prompts.
  The server instructions give the same tool order to every client.

## [4.8.0] - 2026-11-10

### Added
- `scrape_as_markdown` can read a long page in parts. A cut result has a
  `next` field with `snapshot_id` and `start`; calling
  `scrape_as_markdown` again with them returns the following part from
  the saved snapshot, without fetching the page again and at no extra
  cost.
- The note on a cut page says how much was returned and how big the
  whole page is, e.g. `Cut at 39,996 of 472,270 characters (8%)`.

### Changed
- `scrape_batch` caps the whole result at 40,000 characters (was
  40,000 per page), shared between pages: short pages are returned
  whole, longer ones split what is left. Each cut page has its own
  `next` for `scrape_as_markdown`.
- Pages are cut at the last line break before the limit, so a link or
  table row is not split.

## [4.7.0] - 2026-11-09

### Changed
- `search_engine` returns a timeout error after 55 s, like
  `search_engine_batch`.
- `search_engine` and `search_engine_batch` reject an empty `query`.
- Bing searches no longer send the `cc` URL parameter; `country` is
  passed only as the request country.
- `scrape_as_markdown` and `scrape_batch` cut page content at 40,000
  characters (was 200,000 and 100,000).
- `scrape_as_markdown` and `scrape_batch` no longer return `final_url`.
- `Search failed` errors no longer end with a misleading
  `Details: the search engine answer was not JSON`.
- Clearer `search_engine`, `scrape_as_markdown` and `scrape_batch`
  descriptions.

## [4.6.0] - 2026-11-05

### Removed
- `scrape_as_html`. Use `scrape_as_markdown` with `format: 'html'`.
- `extract`.
- `WEB_UNLOCKER_ZONE`. The server no longer uses or creates a Web
  Unlocker zone. The variable is ignored if set.

### Changed
- A usage limit (`client_10100`) always returns `Usage limit reached`,
  naming both causes: free credits or funds used up, or a zone limit.
  It no longer guesses `Free credits used up` from the zone name.

## [4.5.0] - 2026-11-05

### Changed
- `search_engine_batch` waits up to 55 s (was 45 s) before returning a
  timeout for the searches that haven't finished.
- Scraper tools have their own errors: `Scraper not found` (call
  `search_scrapers`), `Method not found`, `Scraper input rejected` (call
  `get_scraper_details`), `Snapshot not found`, `Collection failed`.
- `chatgpt_ai_insights` and `perplexity_ai_insights` report
  `Collection timed out` with the snapshot_id after 10 minutes without
  data, and `Collection failed` when the run fails, instead of
  `Tool error`.
- Browser tools use the common error format: `Element not found` /
  `Element ambiguous` (take a new snapshot), `Browser timed out`,
  `Site not found`, `Zone not found`, `Browser action failed`.
- `ask_brightdata_assistant` reports `Assistant timed out` with the
  dialog_id to retry with.
- Reaching the `RATE_LIMIT` cap returns `Call limit reached` instead of
  `Tool '...' execution failed: Rate limit exceeded`.

### Fixed
- `scraping_browser_navigate` accepts only http and https URLs.

## [4.4.0] - 2026-11-04

### Changed
- One error format for every tool: `<Title>: <what happened>. <what to
  do> Details: <details>`, e.g. `Zone not found: ...` or `Rate limited:
  ...`. Titles replace the old codes (`invalid_input`, `rate_limited`,
  ...). Details carry the API's message, the HTTP status, or the error
  text, on every error.
- Search errors name the query, fetch errors name the URL.
- A missing zone, a usage limit and a failed sign-in are reported as
  such, never as a bad input.
- `scrape_batch` returns one error per URL even when every URL fails. A
  batch that fails as a whole (job failed, timed out, rejected) is one
  error.
- `search_engine_batch` returns one error when every query fails the same
  way (e.g. a bad token), instead of a copy per query.

### Fixed
- `scrape_as_html` and `extract` report a failed page (unknown domain,
  site error, empty page) as an error instead of empty content.
- An unknown domain is reported as `Site not found` on fetch tools too.
- `search_dataset` with an unsupported filter says `Filter rejected`
  instead of reporting a service outage.
- Browser tools with a bad token report `Sign-in failed`.
- Bright Data's own error messages are no longer marked as untrusted web
  content; only site error pages from `scrape_as_html` and `extract` are.
- A page in a misread character encoding (e.g. Shift_JIS) is returned
  with a note instead of being called a PDF or binary file.
- URLs with a Unicode domain (e.g. `https://münchen.de/`) work: the host
  is sent as punycode, results keep the URL as given.

## [4.3.0] - 2026-11-02

### Changed
- `search_engine` and `search_engine_batch` use a SERP API zone instead
  of Web Unlocker. New `SERP_ZONE` env var (default `mcp_serp`); the
  zone is created on startup if missing.
- Bing is the default engine. Both engines return JSON:
  `{organic: [{link, title, description}]}`.
- `geo_location` is renamed to `country`, and `cursor` to `page` (a
  number from 0, 10 results per page). The old names return an
  `invalid_input` error.
- New `time_range`: `hour`, `day`, `week`, `month`, `year`, `any`
  (default). Bing supports only `day`, `week` and `year`.
- A search that returns no data gives a `service_unavailable` error.
- `search_engine_batch` stops at 45 s and returns the searches that
  finished; the rest get a `timeout` error.
- Each zone is created on its own, so one failed zone no longer skips
  the others.
- Fetch API (`scrape_as_markdown`, `scrape_batch`) request errors use
  the same codes and texts as the hosted server: `rate_limited` (was
  `busy`), `service_unavailable` (was `service_error`), `invalid_input`
  (was `invalid_url`), `quota_exceeded` (new, usage limit reached) and a
  generic `auth_failed` (also on 407). A site limiting requests is now
  `site_rate_limited`.

### Removed
- Yandex.

## [4.2.0] - 2026-11-01

### Changed
- `scrape_as_markdown` and `scrape_batch` use Bright Data's Fetch API
  instead of Web Unlocker. There is no JavaScript rendering.
- Both tools return JSON: `url`, `title`, `format`, `content`, plus
  `final_url` after a redirect and a `note` when relevant.
  `scrape_batch` returns an array in input order; a failed URL is
  `{url, error}`.
- New `format` param: `markdown` (default), `text`, `html` or
  `ld_json`. If the page has no data in that format, markdown is
  returned with a note.
- `scrape_as_markdown` stops at 45 s with a `timeout` error.
  `scrape_batch` sends all URLs in one request, cancels at 35 s and
  returns the pages that finished; the rest get a `timeout` error.
- Clear one-line errors: `page_not_found`, `fetch_failed`,
  `invalid_url`, `rate_limited`, `empty_page`, `unsupported_content`
  (PDF/binary), `no_data`, `timeout`, `auth_failed`, `busy` (429, never
  retried), `service_error` (one retry on 5xx), `network_error`.
- Page content is cut at 200,000 characters (`scrape_as_markdown`) or
  100,000 per page (`scrape_batch`), with a note.
- Markdown is no longer stripped of headings.

### Removed
- `remark` and `strip-markdown` dependencies.

## [4.1.1] - 2026-10-29

### Fixed
- Browser element refs stay unique across repeated snapshots, so a
  click or type can no longer act on a different element than the one
  it names. Ambiguous matches are rejected instead of picking the first.

### Changed
- Free-tier message, `fill_form` hint and tool descriptions updated
  for OpenAI store compliance.
- `ask_brightdata_assistant` polls every 2s and waits up to 60s for a
  reply (was 30s).
- CI installs the packed npm package and runs tests before publishing.

## [4.1.0] - 2026-10-20

### Added
- The server sends MCP `instructions` telling the model which tool to
  use when: a pre-built scraper first for known sites, then
  `scrape_as_markdown` / `scrape_batch`, and the browser tools only for
  clicks, typing or screenshots.

### Changed
- Every tool sets `readOnlyHint`, `destructiveHint` and `openWorldHint`
  explicitly, following OpenAI's plugin rules. `run_scraper` and the AI
  insights tools are no longer read-only (they start a collection job),
  browser navigation and scrolling are no longer destructive, and
  `scraping_browser_click_ref` / `scraping_browser_type_ref` are
  destructive. Clients may ask for confirmation before those tools.
- Tool errors are token-redacted, stripped of stack traces and capped
  at 500 characters, including browser tool errors and upstream error
  pages.
- Tool descriptions no longer claim to unlock any page "even if it uses
  bot detection or CAPTCHA".
- `scraping_browser_screenshot` describes the `full_page` option.

### Fixed
- sophie_assistant.js file was missing from the npm package.
- Passwords in URLs (`user:pass@`), such as the browser zone password,
  are redacted from every tool error and from the server's error logs,
  not only when the browser fails to connect.
- `search_dataset` accepts `is_null` and `is_not_null` filters without
  a `value`. They were listed as operators but rejected by the schema.
- The startup zone check times out (`BASE_TIMEOUT`, default 10s)
  instead of hanging the server when the API does not answer.

## [4.0.0] - 2026-10-18

### Added
- `ask_brightdata_assistant`: ask Sophie, Bright Data's support
  assistant, about products, zones, errors or setup. Pass the returned
  `dialog_id` to ask a follow-up. On by default and in every group, as
  on the hosted server.

### Changed
- Playwright is pinned to 1.64.1, the same version as the hosted server.

### Removed
- **BREAKING**: The `discover` tool and its Discover API integration.
  It was in every tool group and on by default, so it is no longer
  served in any config. Use `search_engine` or `search_engine_batch` to
  find sources and `scrape_as_markdown` or `scrape_batch` to read them.
- `POLLING_TIMEOUT`. The AI insights tools wait up to 600 seconds, as
  before. Configs that set it keep working; it is ignored.

## [3.1.0] - 2026-10-15

### Changed
- All tools are on by default, including the browser tools,
  `scrape_as_html`, `search_dataset` and `session_stats`. Set `GROUPS`
  or `TOOLS` to limit the server to those tools only.
- Results from search, scrape, scraper, dataset and browser tools are
  marked as untrusted web content, so the model treats text inside them
  as data, not instructions. Error bodies from scraped sites are marked
  too.
- The `web_scraping_strategy` and `diagnose_scraping_approach` prompts
  are reformatted, and no longer describe tools by cost.
- The Docker image runs on Node.js 24.

### Removed
- `PRO_MODE`. Existing configs that set it keep working; it is ignored.

## [3.0.0] - 2026-10-11

### Removed
- 46 `web_data_*` tools (Amazon, LinkedIn, Instagram, TikTok, YouTube,
  npm, PyPI and others). The scraper tools cover the same scrapers and
  1,200+ more: `search_scrapers` → `get_scraper_details` →
  `run_scraper`.
- `web_data_grok_ai_insights` and `web_data_reuter_news`. Their
  scrapers no longer exist, so these tools always failed.

### Changed
- `web_data_chatgpt_ai_insights` and `web_data_perplexity_ai_insights`
  are renamed to `chatgpt_ai_insights` and `perplexity_ai_insights`.
- Existing configs keep working. Old group IDs (`ecommerce`, `social`,
  `business`, `finance`, `research`, `app_stores`, `travel`, `code`)
  now enable the scraper tools, and old `web_data_*` names in `TOOLS`
  enable the scraper tools or the renamed AI tools.
- Scraper tool requests send the scraper's dataset ID and method in
  `x-mcp-dataset-id` and `x-mcp-method` headers, so failed runs can be
  traced to a scraper.
- If you installed the `bright-data-mcp`, `competitive-intel` or
  `price-comparison` skills, update them: older versions tell the agent
  to use the removed tools.

## [2.12.0] - 2026-10-08

### Added
- Web Scraper API tools: `search_scrapers`, `get_scraper_details`,
  `run_scraper`, `get_scraper_progress`, `get_scraper_results` and
  `refresh_scrapers`. They give access to all 1,200+ pre-built scrapers
  from a catalog that updates itself, with no hardcoded list. On by
  default, or select them with the new `scrapers` group.
- `run_scraper` waits up to 45 seconds. If the data is not ready by
  then, it returns a snapshot ID for `get_scraper_progress` and
  `get_scraper_results`.
- Content gate: when page content from `scrape_as_markdown`,
  `search_engine`, `extract` or their batch variants looks like
  instructions to change the MCP configuration, the server asks the
  user (via MCP elicitation) before returning it. Configure it with
  `CONTENT_GATE` and `CONTENT_GATE_TIMEOUT` (PR #190).

## [2.11.3] - 2026-09-15

### Security
- Credentials embedded in URLs (`scheme://user:pass@host`) are now
  redacted from error output.

## [2.11.2] - 2026-09-10

### Security
- Hardened `scrape_batch` error handling to always report failed requests
  as sanitized error strings instead of raw error objects.

### Changed
- Errors thrown from tools are now re-thrown as sanitized `Error`
  instances. Messages for HTTP and network failures are unchanged;
  non-`Error` throws are now reported as `Tool execution failed`.

### Fixed
- Fixed a broken string concatenation in the usage-limit error message
  that caused a `TypeError` instead of the intended error.

## [2.11.1] - 2026-07-27

### Fixed
- Fixed compatibility with updated Playwright API: replaced deprecated `page._snapshotForAI()` with `page.ariaSnapshot({ mode: 'ai' })`, restoring correct functionality of `scraping_browser_snapshot` and all ref-based browser automation tools

## [2.11.0] - 2026-07-26

### Added
- Added `reddit_comments` tool to collect Reddit post comments

## [2.10.0] - 2026-06-04

### Added
- `search_dataset` tool to search supported datasets by a filter and get matching records back directly via the fast search API (PR #142)
- `list_dataset_fields` tool to discover a dataset's filterable fields (name, type, description) before building a filter (PR #142)

## [2.6.0] - 2025-10-27

### Added
- Client name logging and header passthrough for improved observability (PR #75)
- ARIA ref-based browser automation for more reliable element interactions (PR #65)
- ARIA snapshot filtering for better element targeting
- Network request tracking in browser sessions
- MCP Registry support (PR #71)
- `scraping_browser_snapshot` tool to capture ARIA snapshots
- `scraping_browser_click_ref`, `scraping_browser_type_ref`, `scraping_browser_wait_for_ref` tools using ref-based selectors
- `scraping_browser_network_requests` tool to track HTTP requests

### Changed
- Enhanced search engine tool to return JSON with only relevant fields (PR #57)
- Added `fixed_values` parameter to reduce token usage (PR #60)
- Browser tools now use ARIA refs instead of CSS selectors for better reliability

### Fixed
- Stop polling on HTTP 400 errors in web data tools (PR #64)

### Deprecated
- Legacy selector-based tools (`scraping_browser_click`, `scraping_browser_type`, `scraping_browser_wait_for`) replaced by ref-based equivalents
- `scraping_browser_links` tool deprecated in favor of snapshot-based approach


## [2.0.0] - 2025-05-26

### Changed
- Updated browser authentication to use API_TOKEN instead of previous authentication method
- BROWSER_ZONE is now an optional parameter, the deafult zone is `mcp_browser`
- Removed duplicate web_data_ tools

## [1.9.2] - 2025-05-23

### Fixed
- Fixed GitHub references and repository settings

## [1.9.1] - 2025-05-21

### Fixed
- Fixed spelling errors and improved coding conventions
- Converted files back to Unix line endings for consistency

## [1.9.0] - 2025-05-21

### Added
- Added 23 new web data tools for enhanced data collection capabilities
- Added progress reporting functionality for better user feedback
- Added default parameter handling for improved tool usability

### Changed
- Improved coding conventions and file formatting
- Enhanced web data API endpoints integration

## [1.8.3] - 2025-05-21

### Added
- Added Bright Data MCP with Claude demo video to README.md

### Changed
- Updated documentation with video demonstrations

## [1.8.2] - 2025-05-13

### Changed
- Bumped FastMCP version for improved performance
- Updated README.md with additional documentation

## [1.8.1] - 2025-05-05

### Added
- Added 12 new WSAPI endpoints for enhanced functionality
- Changed to polling mechanism for better reliability

### Changed
- Applied dos2unix formatting for consistency
- Updated Docker configuration
- Updated smithery.yaml configuration

## [1.8.0] - 2025-05-03

### Added
- Added domain-based browser sessions to avoid navigation limit issues
- Added automatic creation of required unlocker zone when not present

### Fixed
- Fixed browser context maintenance across tool calls with current domain tracking
- Minor lint fixes

## [1.0.0] - 2025-04-29

### Added
- Initial release of Bright Data MCP server
- Browser automation capabilities with Bright Data integration
- Core web scraping and data collection tools
- Smithery.yaml configuration for deployment in Smithery.ai
- MIT License
- Demo materials and documentation

### Documentation
- Created comprehensive README.md
- Added demo.md with usage examples
- Created examples/README.md for sample implementations
- Added Tools.md documentation for available tools

---

## Release Notes

### Version 1.9.x Series
The 1.9.x series focuses on expanding web data collection capabilities and improving authentication mechanisms. Key highlights include the addition of 23 new web data tools.

### Version 1.8.x Series  
The 1.8.x series introduced significant improvements to browser session management, WSAPI endpoints, and overall system reliability. Notable features include domain-based sessions and automatic zone creation.

### Version 1.0.0
Initial stable release providing core MCP server functionality for Bright Data integration with comprehensive browser automation and web scraping capabilities.

