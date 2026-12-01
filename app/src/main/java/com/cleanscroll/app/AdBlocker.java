package com.cleanscroll.app;

import android.net.Uri;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.util.Locale;

/** Blocks network requests to ad and tracking servers. */
final class AdBlocker {
    private static final String[] BLOCKED_HOSTS = {
            // TikTok's own ad and analytics endpoints
            "ads.tiktok.com", "ads-api.tiktok.com", "ads-sg.tiktok.com", "ads-us.tiktok.com",
            "analytics.tiktok.com", "analytics-sg.tiktok.com", "analytics-us.tiktok.com",
            "business-api.tiktok.com", "ads.tiktokw.us", "analytics.tiktokw.us",
            "pangle.io", "pangleglobal.com", "pangle-ads.com",
            // Common third-party ad and tracking networks
            "doubleclick.net", "googlesyndication.com", "googleadservices.com",
            "google-analytics.com", "googletagmanager.com", "googletagservices.com",
            "adservice.google.com", "connect.facebook.net", "facebook.net",
            "amazon-adsystem.com", "adnxs.com", "criteo.com", "criteo.net",
            "taboola.com", "outbrain.com", "scorecardresearch.com", "adsrvr.org",
            "branch.io", "app.link", "appsflyer.com", "adjust.com"
    };

    private AdBlocker() {}

    static boolean isBlocked(Uri uri) {
        if (uri == null || uri.getHost() == null) return false;
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        for (String blocked : BLOCKED_HOSTS) {
            if (host.equals(blocked) || host.endsWith("." + blocked)) return true;
        }
        return false;
    }

    static WebResourceResponse emptyResponse() {
        return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
    }
}
