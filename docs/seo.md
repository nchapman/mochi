# Search positioning

Mochi's homepage should stay a useful file-transfer tool, not become a wall of search terms. Keep the pairing workspace first and put supporting explanations below the existing instructions.

## Keyword focus

This is a qualitative search-intent review (November 2026), **not** a search-volume or keyword-difficulty report. Search results and product documentation support these phrase groups; actual demand and performance still need Search Console data.

| Priority        | Search intent / phrases                                      | Placement                                        |
| --------------- | ------------------------------------------------------------ | ------------------------------------------------ |
| Primary         | share/send files between devices; browser-based file sharing | Title, existing compact header, explanatory text |
| Differentiator  | no app; no installation; no account / no signup              | Title, description, header, instructions         |
| Device-specific | iPhone to Windows PC; Android to Mac; phone to computer      | Useful examples below the workspace              |
| Alternatives    | AirDrop alternative; LocalSend alternative                   | Description and a secondary About note           |
| Supporting      | encrypted file transfer; QR code file sharing                | Instructions and factual answers                 |

Do not target “unlimited file transfer,” “offline file sharing,” “serverless,” or “never passes through a server.” Mochi has drop limits, needs online signaling, and may forward encrypted packets through TURN. Never promise a search ranking or claim measured keyword demand without data.

## Copy and technical choices

- Title: **Mochi — Share files between devices, no app needed**.
- Description: **Share files between iPhone, Android, Windows and Mac. A browser-based AirDrop alternative: no app, no account, encrypted transfers, no server storage.**
- The existing compact header is the page's visible H1; it does not introduce a new hero or push the tool down.
- A quiet footer has a subtle, regular-weight “Stats for nerds” button on the left and the native “About Mochi” disclosure on the right, closed by default. Opening About reveals short device, privacy, network, and limit notes in two columns on desktop and one on mobile; the competitor comparison is a secondary note. Contents are the same for people and crawlers, with normal keyboard access. No hidden keyword text or mass-generated comparison pages.
- The branded link-preview image is `web/public/social-card.jpg` (1200 × 630 JPEG): the Mochi wordmark, “Send files between devices. No app required.”, and two mochi mascots. Open Graph and Twitter large-image metadata point to the same public asset, with dimensions and descriptive alt text. Sharing platforms may cache old previews after an update.
- Title, description, canonical URL, Open Graph, and Twitter metadata are in the initial HTML. The interactive page and explanatory text render in React; this change does not add server rendering.
- `/robots.txt` and a single-homepage `/sitemap.xml` provide discovery. Neither is a ranking guarantee. The sitemap contains no pairing invitations, query parameters, or fabricated modification dates.
- There is no `meta keywords` tag, invented review/rating markup, or promise of FAQ rich results. Social metadata is for sharing previews, not a direct ranking boost.

**Self-hosting:** the canonical URL, social URL, robots sitemap URL, and sitemap location identify `https://hellomochi.org/`. If publishing an independently indexed deployment on another domain, update `web/index.html`, `web/public/robots.txt`, and `web/public/sitemap.xml` before building. Do not put temporary pairing codes into metadata or the sitemap.

## Sources and caveats

- [LocalSend official site](https://localsend.org/): emphasizes nearby/local-network sharing, offline operation, and cross-platform support. It also links a web app, so do not claim LocalSend always requires installing native apps.
- [Apple's AirDrop documentation](https://support.apple.com/guide/mac-help/use-airdrop-to-send-items-to-nearby-devices-mh35868/mac): describes sharing between nearby Apple devices. Mochi is an alternative workflow, not an AirDrop-compatible client.
- [User discussion about LocalSend across different Wi-Fi networks](https://www.reddit.com/r/iosapps/comments/1u903j5/is_there_any_app_like_localsend_that_can_transfer/): qualitative evidence for network-related questions, not volume measurement.
- [Google: title links](https://developers.google.com/search/docs/appearance/title-link): concise, descriptive titles; avoid keyword stuffing. Google may choose a different displayed title.
- [Google: snippets](https://developers.google.com/search/docs/appearance/snippet): descriptions should summarize the page; Google often constructs snippets from visible text instead.
- [Google: supported meta tags](https://developers.google.com/search/docs/crawling-indexing/special-tags): the keywords meta tag does not affect Google indexing or ranking.

## Next measurement step

Verify `hellomochi.org` in Google Search Console, submit the sitemap, and inspect the homepage's rendered/indexed result. This requires the site owner's Search Console access and has not been done by this change. After impressions accumulate, compare query groups, clicks, and click-through rates before expanding content. Don't interpret a title change as an immediate ranking improvement; recrawling and indexing take time.
