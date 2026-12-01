# CleanScroll

An Android app for watching TikTok without ads, sponsored posts or filler.

It opens TikTok's own website inside the app and cleans the feed before
anything reaches the screen:

- **Ads** are removed (TikTok marks them in the feed data) and ad/tracking
  servers are blocked.
- **Sponsored posts** are removed: branded-content flags, `#ad`,
  `#sponsored`, "paid partnership" and similar.
- **Shop posts** are removed: TikTok Shop product links, affiliate and
  promo-code posts (can be turned off).
- **For You keeps only high-retention videos.** TikTok keeps real watch
  time private, so the app estimates it from what is public:
  `(likes + 2×comments + 3×shares + 3×saves) ÷ views`. Shares and saves count
  most, because people only share or save what they watched to the end.
  Only the top slice of videos survives (15%, 30% or 50% depending on the
  setting), measured against everything seen this session. Videos with too
  few views to judge are skipped.

Tap the round sliders button on the left edge for settings and a count of
what has been removed.

## Getting the APK

This repository builds itself on GitHub. Every push runs
`.github/workflows/build.yml`, which tests the filter, builds the app and
publishes `CleanScroll.apk` under **Releases**. Open the repo's Releases page
on your phone, download the APK and open it. Android will ask you to allow
installs from your browser the first time.

You can also build it yourself in Android Studio (open this folder, then
Build > Build APK) or with `./gradlew assembleRelease`.

### Updates

Without a signing key each build gets a new temporary key, so you have to
uninstall the old version before installing a new one (you will need to log
in again). To avoid that, add your own key as repository secrets:
`KEYSTORE_BASE64` (the .jks file, base64-encoded), `KEYSTORE_PASSWORD`,
`KEY_ALIAS` and `KEY_PASSWORD`.

## Good to know

- Log in with email, phone or username. Google sign-in is blocked by Google
  inside apps like this one.
- TikTok changes its website often. If ads start slipping through, the filter
  lives in one file: `app/src/main/assets/filter.js`. Run
  `node tests/filter.test.js` after editing it.
- The app shows TikTok's desktop site by default, because the mobile site
  stops you after a few videos to push the TikTok app. "Get the app" popups
  are closed automatically. Pinch to zoom if the page looks small.
- Using a third-party viewer may go against TikTok's terms of service.

## Browser version

`cleanscroll.user.js` is the same filter as a userscript. Install it in
Firefox for Android with the Violentmonkey or Tampermonkey add-on, then visit
tiktok.com.
