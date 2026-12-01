package com.cleanscroll.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.CheckBox;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    private static final String HOME_URL = "https://www.tiktok.com/foryou";
    private static final Set<String> SCRIPT_ORIGINS = new HashSet<>(Arrays.asList(
            "https://www.tiktok.com", "https://m.tiktok.com", "https://tiktok.com", "https://*.tiktok.com"));

    private Prefs prefs;
    private WebView web;
    private FrameLayout fullscreenHolder;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ScriptHandler scriptHandler;
    private boolean documentStartSupported;
    private String filterSource = "";

    // Counters reported by filter.js
    private volatile int adsRemoved, sponsoredRemoved, lowRemoved, kept;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = new Prefs(this);
        filterSource = readAsset("filter.js");

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });

        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        fullscreenHolder = new FrameLayout(this);
        fullscreenHolder.setBackgroundColor(Color.BLACK);
        fullscreenHolder.setVisibility(View.GONE);
        root.addView(fullscreenHolder, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ImageButton gear = new ImageButton(this);
        gear.setImageResource(R.drawable.ic_tune);
        gear.setBackgroundResource(R.drawable.bg_round);
        gear.setAlpha(0.55f);
        gear.setContentDescription(getString(R.string.settings));
        int size = dp(40);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(size, size);
        lp.leftMargin = dp(6);
        lp.topMargin = dp(140);
        root.addView(gear, lp);
        gear.setOnClickListener(v -> showSettings());

        setContentView(root);
        root.requestApplyInsets();

        setUpWebView();
        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else {
            Uri data = getIntent() != null ? getIntent().getData() : null;
            web.loadUrl(data != null && isTikTok(data) ? data.toString() : HOME_URL);
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void setUpWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        applySiteMode();

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, true);

        web.addJavascriptInterface(new Bridge(), "CleanScrollBridge");

        documentStartSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
        installFilter();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
                // "Open in app" deep links and Play Store redirects: ignore.
                if (!scheme.equals("http") && !scheme.equals("https")) return true;
                if (isAppPush(uri)) return true;
                if (isTikTok(uri) || isLoginHelper(uri)) return false;
                if (AdBlocker.isBlocked(uri)) return true;
                if (!request.hasGesture()) return true; // no surprise redirects
                openExternally(uri);
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (prefs.blockTrackers() && AdBlocker.isBlocked(request.getUrl())) return AdBlocker.emptyResponse();
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                // Older WebView without document-start scripts: inject as early as we can.
                if (!documentStartSupported && url != null && isTikTok(Uri.parse(url))) {
                    view.evaluateJavascript(prefs.configScript() + filterSource, null);
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) { callback.onCustomViewHidden(); return; }
                customView = view;
                customViewCallback = callback;
                fullscreenHolder.addView(view);
                fullscreenHolder.setVisibility(View.VISIBLE);
            }

            @Override
            public void onHideCustomView() { exitFullscreen(); }
        });
    }

    /** Desktop or mobile version of TikTok's site. */
    private void applySiteMode() {
        WebSettings s = web.getSettings();
        boolean desktop = prefs.desktopMode();
        s.setUserAgentString(userAgent(WebSettings.getDefaultUserAgent(this), desktop));
        // Desktop: fit the whole page to the screen and allow pinch zoom.
        s.setUseWideViewPort(desktop);
        s.setLoadWithOverviewMode(desktop);
        s.setSupportZoom(desktop);
        s.setBuiltInZoomControls(desktop);
        s.setDisplayZoomControls(false);
    }

    /** Pages whose only job is to send you to the TikTok app or app store. */
    static boolean isAppPush(Uri uri) {
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
        if (host.equals("play.google.com") || host.equals("apps.apple.com") || host.endsWith("onelink.me")
                || host.endsWith("app.link") || host.endsWith("adj.st") || host.endsWith("app.adjust.com")) return true;
        return isTikTok(uri) && (path.equals("/download") || path.startsWith("/download/")
                || path.startsWith("/app/") || path.equals("/app") || path.startsWith("/openapp"));
    }

    private void installFilter() {
        if (!documentStartSupported) return;
        if (scriptHandler != null) { scriptHandler.remove(); scriptHandler = null; }
        scriptHandler = WebViewCompat.addDocumentStartJavaScript(web, prefs.configScript() + filterSource, SCRIPT_ORIGINS);
    }

    private void exitFullscreen() {
        if (customView == null) return;
        fullscreenHolder.removeView(customView);
        fullscreenHolder.setVisibility(View.GONE);
        customView = null;
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
    }

    // ------------------------------------------------------------ settings

    private void showSettings() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        box.setPadding(pad, dp(8), pad, 0);

        box.addView(header("How picky should the For You feed be?"));
        TextView explain = small("Videos are ranked by how rarely people scroll past them, estimated from likes, comments, shares and saves per view.");
        box.addView(explain);

        RadioGroup strictness = new RadioGroup(this);
        String current = prefs.strictness();
        for (int i = 0; i < Prefs.STRICTNESS_KEYS.length; i++) {
            RadioButton rb = new RadioButton(this);
            rb.setId(View.generateViewId());
            rb.setText(Prefs.STRICTNESS_LABELS[i]);
            rb.setTag(Prefs.STRICTNESS_KEYS[i]);
            strictness.addView(rb);
            if (Prefs.STRICTNESS_KEYS[i].equals(current)) strictness.check(rb.getId());
        }
        box.addView(strictness);

        box.addView(header("Ignore videos with fewer views than"));
        RadioGroup minViews = new RadioGroup(this);
        minViews.setOrientation(RadioGroup.HORIZONTAL);
        for (int v : Prefs.MIN_VIEWS_OPTIONS) {
            RadioButton rb = new RadioButton(this);
            rb.setId(View.generateViewId());
            rb.setText(v >= 1000 ? (v / 1000) + "k" : String.valueOf(v));
            rb.setTag(v);
            minViews.addView(rb);
            if (v == prefs.minViews()) minViews.check(rb.getId());
        }
        box.addView(minViews);

        box.addView(header("Always removed: ads and sponsored posts"));
        CheckBox shop = check("Also remove TikTok Shop, affiliate and promo-code posts", prefs.hideShop());
        CheckBox live = check("Also remove LIVE streams from the feed", prefs.hideLive());
        CheckBox trackers = check("Block ad and tracking servers", prefs.blockTrackers());
        CheckBox desktop = check("Use desktop site (recommended: the mobile site stops you after a few videos)", prefs.desktopMode());
        box.addView(shop);
        box.addView(live);
        box.addView(trackers);
        box.addView(desktop);

        TextView counters = small(String.format(Locale.US,
                "This session: %d ads, %d sponsored/shop/LIVE and %d low-retention videos removed; %d videos shown.",
                adsRemoved, sponsoredRemoved, lowRemoved, kept));
        counters.setPadding(0, dp(12), 0, dp(4));
        box.addView(counters);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(box);

        new AlertDialog.Builder(this)
                .setTitle(R.string.app_name)
                .setView(scroll)
                .setPositiveButton("Save & reload", (d, w) -> {
                    View sel = strictness.findViewById(strictness.getCheckedRadioButtonId());
                    View mv = minViews.findViewById(minViews.getCheckedRadioButtonId());
                    boolean desktopChanged = desktop.isChecked() != prefs.desktopMode();
                    prefs.save(sel != null ? (String) sel.getTag() : "balanced",
                            mv != null ? (Integer) mv.getTag() : 10000,
                            shop.isChecked(), live.isChecked(), trackers.isChecked(), desktop.isChecked());
                    if (desktopChanged) applySiteMode();
                    installFilter();
                    web.reload();
                })
                .setNeutralButton("For You", (d, w) -> web.loadUrl(HOME_URL))
                .setNegativeButton("Cancel", null)
                .show();
    }

    private TextView header(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTypeface(tv.getTypeface(), android.graphics.Typeface.BOLD);
        tv.setPadding(0, dp(14), 0, dp(4));
        return tv;
    }

    private TextView small(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setAlpha(0.8f);
        return tv;
    }

    private CheckBox check(String text, boolean checked) {
        CheckBox cb = new CheckBox(this);
        cb.setText(text);
        cb.setChecked(checked);
        return cb;
    }

    // ------------------------------------------------------------- helpers

    /** Plain Chrome user agent (TikTok and Google treat the WebView marker differently). */
    static String userAgent(String webViewUa, boolean desktop) {
        String chrome = "Chrome/124.0.0.0";
        Matcher m = Pattern.compile("Chrome/[\\d.]+").matcher(webViewUa == null ? "" : webViewUa);
        if (m.find()) chrome = m.group();
        if (desktop) {
            return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                    + chrome + " Safari/537.36";
        }
        String ua = webViewUa == null ? "" : webViewUa;
        ua = ua.replace("; wv)", ")").replaceAll("Version/[\\d.]+ ", "");
        if (!ua.contains("Chrome/")) {
            ua = "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) "
                    + chrome + " Mobile Safari/537.36";
        }
        return ua;
    }

    static boolean isTikTok(Uri uri) {
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        return host.equals("tiktok.com") || host.endsWith(".tiktok.com")
                || host.endsWith(".tiktokv.com") || host.endsWith(".tiktokcdn.com")
                || host.endsWith(".tiktokcdn-us.com") || host.endsWith(".tiktokw.us")
                || host.endsWith(".ttwstatic.com") || host.endsWith(".byteoversea.com");
    }

    /** Pages used during sign-in (captcha, Apple/Facebook/X login, etc.). */
    static boolean isLoginHelper(Uri uri) {
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        return host.endsWith("appleid.apple.com") || host.endsWith("facebook.com")
                || host.endsWith("twitter.com") || host.equals("x.com") || host.endsWith(".x.com")
                || host.endsWith("line.me") || host.endsWith("kakao.com")
                || host.endsWith("byteintl.com") || host.endsWith("ibytedtos.com");
    }

    private void openExternally(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ignored) {
        }
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return "";
        }
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    // ----------------------------------------------------------- lifecycle

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri data = intent.getData();
        if (data != null && isTikTok(data)) web.loadUrl(data.toString());
    }

    @Override
    public void onBackPressed() {
        if (customView != null) { exitFullscreen(); return; }
        if (web.canGoBack()) { web.goBack(); return; }
        super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
        }
        super.onDestroy();
    }

    /** Receives counters from filter.js. Only accepts numbers. */
    private final class Bridge {
        @JavascriptInterface
        public void report(int ads, int sponsored, int low, int shown) {
            adsRemoved = ads;
            sponsoredRemoved = sponsored;
            lowRemoved = low;
            kept = shown;
        }
    }
}
