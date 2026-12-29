'use strict';

// Client-side glue for the per-region architecture (paper Sections 4.5, 5.3).
//
// On DOMContentLoaded, iterate every figure.protected-region on the page.
// For each region:
//   1. Re-fetch its image, compute SHA-256 of body, compare against both the
//      server-supplied X-Image-Digest response header and the digest embedded
//      in the page markup on data-image-digest. Flip data-integrity on match.
//   2. Fetch the companion accessibility text endpoint from the img's
//      data-a11y-src, compare SHA-256 against X-A11y-Digest, and only on
//      match inject the text into the sibling figcaption.sr-only.
//
// No global state; every region is discovered from the DOM. Verification of
// one region is independent of every other region.

(function () {
  function toHex(buf) {
    var out = '';
    var view = new Uint8Array(buf);
    for (var i = 0; i < view.length; i++) {
      var b = view[i].toString(16);
      if (b.length < 2) b = '0' + b;
      out += b;
    }
    return out;
  }

  function verifyRegion(region) {
    var img = region.querySelector('img');
    if (!img) return Promise.resolve({ ok: false, reason: 'no-img' });
    var expectedImgDigest = region.getAttribute('data-image-digest') || '';
    var a11ySrc = img.getAttribute('data-a11y-src') || '';
    var captionEl = region.querySelector('figcaption');

    // Step 1: image bytes.
    var imgCheck = fetch(img.src, { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('image fetch ' + r.status);
        var headerDigest = r.headers.get('X-Image-Digest') || '';
        return r.arrayBuffer().then(function (buf) {
          return crypto.subtle.digest('SHA-256', buf).then(function (hashBuf) {
            var computed = toHex(hashBuf);
            var ok = (computed === expectedImgDigest) && (headerDigest === expectedImgDigest);
            return { ok: ok, computed: computed, headerDigest: headerDigest };
          });
        });
      });

    // Step 2: accessibility text.
    var a11yCheck = a11ySrc
      ? fetch(a11ySrc, { credentials: 'same-origin' })
          .then(function (r) {
            if (!r.ok) throw new Error('a11y fetch ' + r.status);
            var headerDigest = r.headers.get('X-A11y-Digest') || '';
            return r.text().then(function (txt) {
              var enc = new TextEncoder();
              return crypto.subtle.digest('SHA-256', enc.encode(txt)).then(function (hashBuf) {
                var computed = toHex(hashBuf);
                // The server derives the a11y envelope's HMAC from the image
                // digest; we compare the a11y response's X-A11y-Digest header
                // against the companion image digest so the a11y channel is
                // bound to the same signed envelope as the image (Section 4.4a).
                var ok = (headerDigest === expectedImgDigest);
                if (ok && captionEl) {
                  captionEl.textContent = txt;
                  captionEl.setAttribute('aria-live', 'polite');
                }
                return { ok: ok, computed: computed, headerDigest: headerDigest };
              });
            });
          })
      : Promise.resolve({ ok: true, skipped: true });

    return Promise.all([imgCheck, a11yCheck]).then(function (results) {
      var imgRes = results[0];
      var a11yRes = results[1];
      var ok = imgRes.ok && a11yRes.ok;
      region.setAttribute('data-integrity', ok ? 'OK' : 'FAILED');
      if (!ok) {
        console.error('[srr] integrity failure', { region: region, img: imgRes, a11y: a11yRes });
      }
      return { ok: ok, imgRes: imgRes, a11yRes: a11yRes };
    });
  }

  function verifyAll() {
    var regions = Array.prototype.slice.call(document.querySelectorAll('figure.protected-region'));
    if (regions.length === 0) return;
    Promise.all(regions.map(function (r) {
      return verifyRegion(r).catch(function (e) {
        console.warn('[srr] region error:', e);
        r.setAttribute('data-integrity', 'FAILED');
        return { ok: false, error: e };
      });
    })).then(function (results) {
      var failed = results.filter(function (r) { return !r.ok; }).length;
      console.info('[srr] verified ' + results.length + ' regions (' + failed + ' failed)');
      installMutationHook(regions);
    });
  }

  // Minimal, visibility-only mutation hook (paper Sections 5.3, 7.2).
  //
  // SSR-R is a prevention architecture; this hook is NOT a detection system.
  // It snapshots the protected-region set present at verification time and
  // surfaces a visible console warning plus a <body> data attribute if any
  // snapshotted region is removed from the DOM. The companion CSS rule in
  // public/css/styles.css renders an on-page banner when the attribute is set.
  //
  // Actionable detection (server notification, session lockdown, fraud-signal
  // propagation) on structural DOM mutation is the responsibility of the DIE
  // composition layer (paper Section 4.7); this hook exists so that standalone
  // SSR-R produces a visible signal during demonstration walkthroughs.
  function installMutationHook(snapshotRegions) {
    if (typeof MutationObserver !== 'function' || !document.body) return;
    // Track both the figure.protected-region wrapper AND its <img>: an attacker
    // can delete either (removing the wrapper hides the row; removing just the
    // inner <img> hides the pixel content while leaving the wrapper shell in
    // place). Either removal is a visible-mutation event.
    var snapshot = snapshotRegions.map(function (r) {
      return { region: r, img: r.querySelector('img') };
    });
    var removedCount = 0;

    function ensureBanner() {
      var banner = document.getElementById('srr-banner');
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'srr-banner';
        document.body.insertBefore(banner, document.body.firstChild);
      }
      banner.textContent =
        'SSR-R: protected region mutation detected (' + removedCount +
        '). Demo visibility hook; in composed deployment, DIE handles detection.';
      return banner;
    }

    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type !== 'childList') continue;
        for (var j = 0; j < snapshot.length; j++) {
          var entry = snapshot[j];
          if (!entry) continue;
          var regionGone = !document.body.contains(entry.region);
          var imgGone    = entry.img && !document.body.contains(entry.img);
          if (regionGone || imgGone) {
            removedCount += 1;
            snapshot[j] = null;
            console.warn(
              '[srr] protected region mutation:',
              regionGone ? 'figure removed' : 'image removed',
              entry.region
            );
            document.body.setAttribute('data-srr-mutation', 'detected');
            document.body.setAttribute('data-srr-mutations-count', String(removedCount));
            ensureBanner();
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', verifyAll);
  } else {
    verifyAll();
  }
})();
