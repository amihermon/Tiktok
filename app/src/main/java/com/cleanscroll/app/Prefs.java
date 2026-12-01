package com.cleanscroll.app;

import android.content.Context;
import android.content.SharedPreferences;

/** User settings, stored on the device. */
final class Prefs {
    static final String[] STRICTNESS_KEYS = {"off", "relaxed", "balanced", "strict"};
    static final String[] STRICTNESS_LABELS = {
            "Off (only remove ads)",
            "Relaxed (top 50% of videos)",
            "Balanced (top 30% of videos)",
            "Strict (top 15% of videos)"
    };
    static final int[] MIN_VIEWS_OPTIONS = {1000, 10000, 50000, 100000};

    private final SharedPreferences sp;

    Prefs(Context context) {
        sp = context.getSharedPreferences("cleanscroll", Context.MODE_PRIVATE);
    }

    String strictness() { return sp.getString("strictness", "balanced"); }
    int minViews() { return sp.getInt("minViews", 10000); }
    boolean hideShop() { return sp.getBoolean("hideShop", true); }
    boolean hideLive() { return sp.getBoolean("hideLive", true); }
    boolean blockTrackers() { return sp.getBoolean("blockTrackers", true); }
    // TikTok's mobile site stops you after a few videos to push its app,
    // so the desktop site is the default.
    boolean desktopMode() { return sp.getBoolean("desktopSite", true); }

    void save(String strictness, int minViews, boolean hideShop, boolean hideLive,
              boolean blockTrackers, boolean desktopMode) {
        sp.edit()
                .putString("strictness", strictness)
                .putInt("minViews", minViews)
                .putBoolean("hideShop", hideShop)
                .putBoolean("hideLive", hideLive)
                .putBoolean("blockTrackers", blockTrackers)
                .putBoolean("desktopSite", desktopMode)
                .apply();
    }

    /** JavaScript that hands the settings to filter.js. */
    String configScript() {
        String s = strictness();
        boolean known = false;
        for (String k : STRICTNESS_KEYS) if (k.equals(s)) known = true;
        if (!known) s = "balanced";
        return "window.__CLEANSCROLL_CFG={"
                + "strictness:'" + s + "',"
                + "minViews:" + minViews() + ","
                + "hideShop:" + hideShop() + ","
                + "hideLive:" + hideLive() + ","
                + "desktop:" + desktopMode()
                + "};\n";
    }
}
