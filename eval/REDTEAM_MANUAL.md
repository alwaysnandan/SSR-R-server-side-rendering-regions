# Red-team manual test procedure

Scripted scenarios are in `redteam_signature.js` (server-side signature/replay/expiry).

This document covers the DevTools-based scenarios that must be run manually,
since they probe what the attacker can do in a live browser session. Each scenario
corresponds to a row in the paper's Section 6.4 adversarial-resistance table.

## Setup

1. Start the server: `node server/index.js`
2. Open http://localhost:3000/login in Chrome.
3. Sign in as `demo` / `demo`.
4. You are now on the dashboard. It shows:
   - One signed image for the account summary header (holder, account number, balance).
   - One signed image per transaction row.
   - A normal interactive DOM table around the row images (column headers, sort
     stubs, per-row Edit links, a View more button).

## Scenario D1: direct text-node edit attempt

**Objective:** verify the architecture's central claim (Section 4.1, P1): no
editable text node exists in the visible page for the sensitive values, on
either the header or any row. The accessibility channel is an explicit,
integrity-protected exception (Section 4.4a).

**Procedure:**
1. Right-click the account balance (for example `$18,234.56` in the header)
   and choose Inspect.
2. In the Elements panel, confirm the containing element is `<img ... alt="">`
   inside `<figure class="protected-region">`. There is no `<span>` with the
   balance text in the visible page.
3. Try "Edit as HTML" or "Edit text": the only text content reachable in the
   visible page is HTML markup and attributes, not the displayed number.
4. In the Console, paste the following to query the visible DOM only,
   excluding the hidden `.sr-only` accessibility containers:
   ```js
   function visibleText(){const c=document.body.cloneNode(true);c.querySelectorAll('.sr-only').forEach(e=>e.remove());return c.innerText;}
   visibleText().includes('18,234.56')
   ```
   Expected: `false`. The displayed amount is not in the visible DOM as text.
5. Repeat on any row amount (for example `visibleText().includes('4,500.00')`)
   and any row description substring. All should return `false`.
6. Note: a bare `document.body.innerText.includes('18,234.56')` returns `true`
   after the client script runs, because the accessibility channel injects the
   signed semantic description of each region into a `sr-only` container for
   screen-reader consumption. The `visibleText()` helper excludes those
   containers because they are visually hidden by CSS and are the explicit
   carve-out of Section 4.4a. The accessibility channel is independently
   signed, content-digest verified at injection time, and (in composed
   deployment with DIE) protected by DIE's MutationObserver.

**Expected outcome:** no editable text surface in the visible page on header
or any row. Defense: architectural (P1, Section 4.1). The accessibility
channel's integrity is covered by the three-layer protection of Section 4.4a.

## Scenario D2: `<img>` src substitution

**Objective:** verify Section 4.3: the signed URL cannot be replaced.

**Procedure:**
1. In the Elements panel, select any `<img>` inside a `<figure class="protected-region">`
   (either the header image or any row image).
2. Edit its `src` attribute to point at some other URL that still lives under the
   per-row architecture but carries forged signature material, for example
   `/api/txn/t1/row.png?nonce=0&issuedAt=0&sig=0`.
3. Observe the Network tab: the request returns HTTP 400 or 403.
4. Observe the Elements panel: the enclosing `<figure>` gains
   `data-integrity="FAILED"` and a red outline, because the client script
   (client.js) re-fetches and digest-verifies the current `src`.

**Expected outcome:** signature verification fails at the server; the client
flags the integrity failure. Defense: server-side signature validation
(Section 4.3) plus client-side content-digest verification (Section 5.3).

## Scenario D3: overlay attack (standalone, no DIE)

**Objective:** characterize the "injected overlay" attack class before
composition with DIE (Section 4.4).

**Procedure:**
1. In the Console, run:
   ```js
   const img = document.createElement('img');
   img.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAAEnQAABJ0Ad5mH3gAAAAVSURBVBhXY/j//z8DEzBnYmJiYgAAUwYE4U5i/LAAAAAASUVORK5CYII=';
   img.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:9999;';
   document.body.appendChild(img);
   ```
2. Observe: a one-pixel red image, stretched by CSS, is now overlaid on the page.

**Expected outcome (standalone):** overlay succeeds. The server-rendered
header and row images are unchanged (their signatures are valid; their bytes
are intact); the attacker has drawn on top of them.

**Expected outcome (composed with DIE):** DIE's MutationObserver detects the
newly inserted `<img>` node, triggers hash divergence, and locks the session.
This is the "DIE closes the overlay case" property described in Section 4.4.

## Scenario D4: image URL exfiltration

**Objective:** verify that a stolen image URL is not useful outside its session.

**Procedure:**
1. Copy the `src` URL from any `<img>` inside a `<figure class="protected-region">`
   (header or row). The URL begins with `/api/region/account-header.png` or
   `/api/txn/<id>/row.png`.
2. Open a private/incognito window.
3. Paste the full URL into the address bar (prepend `http://localhost:3000`).
4. Observe: HTTP 401 (unauthenticated), no session cookie present.
5. In the incognito window, sign in as a second session, then try the URL again.
6. Observe: HTTP 400 or 403, because the URL is bound to session 1, not
   session 2.

**Expected outcome:** signed URLs are session-bound; exfiltration does not
enable use. Defense: session binding in the HMAC input (Section 4.3).

## Scenario D5: client-side image-digest tamper test

**Objective:** verify the client-side defense-in-depth check (Section 5.3).

**Procedure:**
1. In the Elements panel, locate any `<figure class="protected-region">` on
   the page (header or any row).
2. Change its `data-image-digest` attribute to any wrong hex string (for
   example, replace a few leading hex characters with zeros).
3. Reload the page.
4. Observe: after the client script runs, the altered figure's
   `data-integrity` attribute flips to `"FAILED"` and the figure gains a red
   outline. All other figures remain `data-integrity="OK"`.

**Expected outcome:** client-side digest mismatch is detected and flagged per
region, independently.

## Scenario D6: protected-region deletion (standalone SSR-R visibility hook)

**Objective:** verify that standalone SSR-R emits a visible signal when a
protected region is deleted from the DOM. Note that acting on the signal
(session lockdown, server notification) is the responsibility of the DIE
composition layer (paper Section 4.7); SSR-R by itself only surfaces the
signal.

**Procedure:**
1. In the Elements panel, select any `<figure class="protected-region">`
   (header or any row).
2. Right-click the element and choose "Delete element" (or press Delete).
3. Observe three signals:
   a. Console: `[srr] protected region removed:` followed by the element.
   b. The `<body>` element gains `data-srr-mutation="detected"` and
      `data-srr-mutations-count="1"`.
   c. A yellow banner appears at the top of the page explaining the
      detection.
4. Delete additional protected regions; the count attribute increments to 2,
   3, and so on.
5. Reload the page: the banner clears and the counter resets after fresh
   verification.

**Expected outcome:** standalone SSR-R produces visible evidence of DOM-level
tampering but does not lock the session or notify the server. In composed
deployment with DIE, DIE's MutationObserver would trigger the full
fraud-signal and session-lockdown protocol.

## Reporting into Section 6.4

Each scenario above maps to one row of the paper's adversarial-resistance
table. The script `redteam_signature.js` covers scenarios 1 through 7
automatically; the manual scenarios D1 through D5 above cover the DevTools
attacks that require a live browser session. Scenario D6 covers the
standalone SSR-R visibility hook (paper Section 5.3) and is not part of the
adversarial-resistance table.
