package com.hometheatre.ai.tv;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.KeyEvent;
import android.view.SoundEffectConstants;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public class MainActivity extends Activity {
    private static final int REQ_VOICE_SEARCH = 4001;
    private static final String PREFS_NAME = "ht_tv_prefs";
    private static final String PREF_LAST_VERSION = "last_version_name";
    private static final String START_URL = "https://anjanikumarkarlapati.github.io/home-theatre-ai/";
    private static final String PAGES_HOST = "anjanikumarkarlapati.github.io";
    private static final String PAGES_PATH_PREFIX = "/home-theatre-ai";
    private static final Set<String> ALLOWED_TV_APPS = new HashSet<String>(Arrays.asList(
            "com.netflix.ninja",
            "com.amazon.amazonvideo.livingroom",
            "com.amazon.avod.thirdpartyclient",
            "in.startv.hotstar",
            "com.jio.media.stb.ondemand",
            "com.sonyliv",
            "ahaflix.tv",
            "com.graymatrix.did",
            "com.zee5.aosp",
            "com.suntv.sunnxt",
            "com.etvwin.mobile",
            "com.etvwin.tv",
            "com.apple.atve.androidtv.appletv",
            "com.lionsgateplay.videoapp",
            "com.lionsgateplay.tv",
            "com.mubi",
            "com.vodafone.vodafoneplay",
            "com.mmtv.manoramamax",
            "com.mxtech.videoplayer.ad",
            "com.google.android.videos",
            "com.google.android.youtube.tv",
            "com.mediatek.wwtv.tvcenter",
            "com.android.tv.settings",
            "com.tvlauncher"
    ));

    private static boolean isTrustedHubUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme();
        String host = uri.getHost();
        String path = uri.getPath();
        return "https".equalsIgnoreCase(scheme)
                && PAGES_HOST.equalsIgnoreCase(host)
                && path != null
                && (PAGES_PATH_PREFIX.equals(path) || path.startsWith(PAGES_PATH_PREFIX + "/"));
    }
    private WebView webView;
    private long lastChannelRepeatAtMs = 0L;
    /** Computed once in onCreate: binder calls are not allowed on the JS-bridge
     * thread (StrictMode), so voice availability is cached at startup. */
    private boolean voiceAvailable;

    private String currentVersionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return null;
        }
    }

    /** Start URL with a per-release cache-buster: WebView LOAD_DEFAULT serves
     * stale 10-minute-cached copies otherwise, so a fresh install/resume could
     * show an outdated hub. Same origin → localStorage is preserved. */
    private String startUrl() {
        String v = currentVersionName();
        return (v != null && !v.isEmpty()) ? (START_URL + "?v=" + v) : START_URL;
    }

    /** Clear orphaned ?v=<versionName> HTTP disk cache once when upgrading to a
     * new app version so 4-8 GB Android TVs don't accumulate stale caches. */
    private void clearStaleCacheOnUpdate() {
        String currentVersion = currentVersionName();
        if (currentVersion == null || currentVersion.isEmpty()) {
            return;
        }
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String lastVersion = prefs.getString(PREF_LAST_VERSION, null);
        if (lastVersion != null && !lastVersion.equals(currentVersion)) {
            webView.clearCache(true);
        }
        if (!currentVersion.equals(lastVersion)) {
            prefs.edit().putString(PREF_LAST_VERSION, currentVersion).apply();
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().getDecorView().setBackgroundColor(Color.parseColor("#07090E"));

        voiceAvailable = SpeechRecognizer.isRecognitionAvailable(this);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#07090E"));
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setLoadWithOverviewMode(false);
        settings.setUseWideViewPort(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUserAgentString(settings.getUserAgentString() + " HomeTheatreTV/3.3.4");
        // Defense in depth: this app only ever loads the GitHub Pages hub.
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);

        // Allow HttpOnly; Secure; SameSite=None refresh cookies between GitHub Pages
        // and the HTTPS FastAPI backend without falling back to XSS-readable headers.
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUri(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUri(Uri.parse(url));
            }
        });

        webView.addJavascriptInterface(new OttBridge(), "HTAndroidBridge");
        setContentView(webView);
        webView.requestFocus();
        clearStaleCacheOnUpdate();
        webView.loadUrl(startUrl());
    }

    private final class OttBridge {
        /** Trusted-origin + hub-path gate: every bridge method must only fire while
         * the WebView is showing the official GitHub Pages `/home-theatre-ai/` hub. */
        private boolean trusted() {
            String currentUrl = webView != null ? webView.getUrl() : null;
            Uri curUri = currentUrl == null ? null : Uri.parse(currentUrl);
            return isTrustedHubUri(curUri);
        }

        @JavascriptInterface
        public void launchOtt(final String platform, final String pkg, final String tvUrl, final String webUrl) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!trusted()) return;
                    launchOttWithFallbacks(pkg, tvUrl, webUrl);
                }
            });
        }

        @JavascriptInterface
        public boolean hasVoiceSearch() {
            return voiceAvailable;
        }

        @JavascriptInterface
        public void startVoiceSearch() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!trusted()) return;
                    Intent voice = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                    voice.putExtra(
                            RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                            RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                    voice.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault());
                    try {
                        startActivityForResult(voice, REQ_VOICE_SEARCH);
                    } catch (ActivityNotFoundException e) {
                        Toast.makeText(MainActivity.this, "Voice search unavailable on this TV", Toast.LENGTH_SHORT).show();
                        // v3.3.2: dead mic / no recognizer service — let the page
                        // offer the phone-as-mic pairing instead of dead-ending.
                        webView.evaluateJavascript(
                                "window.htVoiceUnavailable && window.htVoiceUnavailable();", null);
                    }
                }
            });
        }

        private long lastNavSoundAtMs = 0L;

        @JavascriptInterface
        public void playClickSound(final String kind) {
            if ("nav".equals(kind)) {
                long now = SystemClock.uptimeMillis();
                if (now - lastNavSoundAtMs < 60L) {
                    return;
                }
                lastNavSoundAtMs = now;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (webView == null || !trusted()) return;
                    int effect = "nav".equals(kind)
                            ? SoundEffectConstants.NAVIGATION_RIGHT
                            : SoundEffectConstants.CLICK;
                    webView.playSoundEffect(effect);
                }
            });
        }
    }

    private boolean handleUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.US);

        if (isTrustedHubUri(uri)) {
            return false;
        }
        // Never load cleartext or unknown-scheme content inside the WebView.
        if ("http".equals(scheme)) {
            Toast.makeText(this, "Blocked insecure link", Toast.LENGTH_SHORT).show();
            return true;
        }

        if ("tvapp".equals(scheme)) {
            if (ALLOWED_TV_APPS.contains(host)) {
                launchInstalledApp(host);
            } else {
                Toast.makeText(this, "Blocked app package", Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        String targetPackage = resolveOttPackage(scheme, host);
        if (targetPackage != null) {
            launchExternalUri(uri, targetPackage);
            return true;
        }
        // Fail closed: block all non-hub HTTPS links AND all unrecognized URI schemes
        // so stray data/javascript/file/intent links can never navigate the WebView.
        Toast.makeText(this, "Blocked external link", Toast.LENGTH_SHORT).show();
        return true;
    }

    private void launchInstalledApp(String packageName) {
        PackageManager pm = getPackageManager();
        Intent launch = pm.getLeanbackLaunchIntentForPackage(packageName);
        if (launch == null) {
            launch = pm.getLaunchIntentForPackage(packageName);
        }
        if (launch == null && "com.android.tv.settings".equals(packageName)) {
            launch = new Intent(Settings.ACTION_SETTINGS);
        }
        if (launch == null) {
            Toast.makeText(this, "App not installed: " + packageName, Toast.LENGTH_SHORT).show();
            return;
        }
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        try {
            startActivity(launch);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Unable to open: " + packageName, Toast.LENGTH_SHORT).show();
        }
    }

    private String resolveOttPackage(String scheme, String host) {
        if ("hotstar".equals(scheme) || "www.hotstar.com".equals(host) || "hotstar.com".equals(host)
                || "www.jiohotstar.com".equals(host) || "jiohotstar.com".equals(host)) {
            return "in.startv.hotstar";
        }
        if ("www.netflix.com".equals(host) || "netflix.com".equals(host)) {
            return "com.netflix.ninja";
        }
        if ("app.primevideo.com".equals(host) || "www.primevideo.com".equals(host)
                || "primevideo.com".equals(host) || "watch.amazon.com".equals(host)) {
            return "com.amazon.amazonvideo.livingroom";
        }
        if ("sonyliv".equals(scheme) || "www.sonyliv.com".equals(host) || "sonyliv.com".equals(host)) {
            return "com.sonyliv";
        }
        if ("aha".equals(scheme) || "www.aha.video".equals(host) || "aha.video".equals(host)) {
            return "ahaflix.tv";
        }
        if ("zee5".equals(scheme) || "www.zee5.com".equals(host) || "zee5.com".equals(host)) {
            return "com.graymatrix.did";
        }
        if ("sunnxt".equals(scheme) || "www.sunnxt.com".equals(host) || "sunnxt.com".equals(host)) {
            return "com.suntv.sunnxt";
        }
        if ("etvwin".equals(scheme) || "www.etvwin.com".equals(host) || "etvwin.com".equals(host)) {
            return "com.etvwin.mobile";
        }
        if ("appletv".equals(scheme) || "tv.apple.com".equals(host) || "apple.com".equals(host)
                || "www.apple.com".equals(host)) {
            return "com.apple.atve.androidtv.appletv";
        }
        if ("lionsgateplay".equals(scheme) || "lionsgateplay.com".equals(host)
                || "www.lionsgateplay.com".equals(host)) {
            return "com.lionsgateplay.videoapp";
        }
        if ("mubi".equals(scheme) || "mubi.com".equals(host) || "www.mubi.com".equals(host)) {
            return "com.mubi";
        }
        if ("moviesandtv.myvi.in".equals(host) || "myvi.in".equals(host) || "www.myvi.in".equals(host)) {
            return "com.vodafone.vodafoneplay";
        }
        if ("www.manoramamax.com".equals(host) || "manoramamax.com".equals(host)) {
            return "com.mmtv.manoramamax";
        }
        if ("www.mxplayer.in".equals(host) || "mxplayer.in".equals(host)) {
            return "com.mxtech.videoplayer.ad";
        }
        if ("play.google.com".equals(host)) {
            return "com.google.android.videos";
        }
        if ("vnd.youtube".equals(scheme) || "www.youtube.com".equals(host)
                || "youtube.com".equals(host) || "youtu.be".equals(host)) {
            return "com.google.android.youtube.tv";
        }
        return null;
    }

    private List<String> candidatePackages(String primaryPkg, String resolvedPkg) {
        Set<String> pkgs = new LinkedHashSet<String>();
        if (primaryPkg != null && ALLOWED_TV_APPS.contains(primaryPkg)) {
            pkgs.add(primaryPkg);
        }
        if (resolvedPkg != null && ALLOWED_TV_APPS.contains(resolvedPkg)) {
            pkgs.add(resolvedPkg);
        }
        if (pkgs.contains("com.amazon.amazonvideo.livingroom")) {
            pkgs.add("com.amazon.avod.thirdpartyclient");
        }
        if (pkgs.contains("in.startv.hotstar")) {
            pkgs.add("com.jio.media.stb.ondemand");
        }
        if (pkgs.contains("com.graymatrix.did")) {
            pkgs.add("com.zee5.aosp");
        }
        if (pkgs.contains("com.etvwin.mobile")) {
            pkgs.add("com.etvwin.tv");
        }
        if (pkgs.contains("com.lionsgateplay.videoapp")) {
            pkgs.add("com.lionsgateplay.tv");
        }
        if (pkgs.contains("com.lionsgateplay.tv")) {
            pkgs.add("com.lionsgateplay.videoapp");
        }
        return new ArrayList<String>(pkgs);
    }

    private boolean isAllowlistedOttUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.US);
        return resolveOttPackage(scheme, host) != null;
    }

    private boolean tryStartViewIntent(Uri uri, String packageName) {
        if (uri == null || !isAllowlistedOttUri(uri)) {
            return false;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
        if (packageName != null) {
            intent.setPackage(packageName);
            if ("com.netflix.ninja".equals(packageName)) {
                intent.putExtra("source", "30");
            }
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        try {
            startActivity(intent);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }

    private void launchOttWithFallbacks(String pkg, String tvUrl, String webUrl) {
        Uri tvUri = (tvUrl != null && !tvUrl.trim().isEmpty()) ? Uri.parse(tvUrl.trim()) : null;
        Uri webUri = (webUrl != null && !webUrl.trim().isEmpty()) ? Uri.parse(webUrl.trim()) : null;
        String resolvedPkg = null;
        if (tvUri != null) {
            String s = tvUri.getScheme() == null ? "" : tvUri.getScheme().toLowerCase(Locale.US);
            String h = tvUri.getHost() == null ? "" : tvUri.getHost().toLowerCase(Locale.US);
            resolvedPkg = resolveOttPackage(s, h);
        }
        if (resolvedPkg == null && webUri != null) {
            String s = webUri.getScheme() == null ? "" : webUri.getScheme().toLowerCase(Locale.US);
            String h = webUri.getHost() == null ? "" : webUri.getHost().toLowerCase(Locale.US);
            resolvedPkg = resolveOttPackage(s, h);
        }

        List<String> candidates = candidatePackages(pkg, resolvedPkg);
        for (String candidate : candidates) {
            if (tvUri != null && tryStartViewIntent(tvUri, candidate)) {
                return;
            }
            if (webUri != null && !webUri.equals(tvUri) && tryStartViewIntent(webUri, candidate)) {
                return;
            }
        }
        if (webUri != null && "https".equalsIgnoreCase(webUri.getScheme()) && tryStartViewIntent(webUri, null)) {
            return;
        }
        Toast.makeText(this, "Install OTT app to open this movie", Toast.LENGTH_SHORT).show();
    }

    private void launchExternalUri(Uri uri, String packageName) {
        for (String candidate : candidatePackages(packageName, packageName)) {
            if (tryStartViewIntent(uri, candidate)) {
                return;
            }
        }
        if (!tryStartViewIntent(uri, null)) {
            Toast.makeText(this, "App not installed: " + packageName, Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) {
            webView.onPause();
            webView.pauseTimers();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
            webView.requestFocus();
            // v3.3: returning from Netflix / Prime / ZEE5 must restore the
            // visible D-pad focus on the hub (Netflix TechBlog focus rule).
            webView.evaluateJavascript(
                    "window.htRestoreFocus && window.htRestoreFocus();", null);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_VOICE_SEARCH && data != null) {
            ArrayList<String> results =
                    data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (results != null && !results.isEmpty()) {
                String query = results.get(0);
                String quoted = JSONObject.quote(query);
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.htOnVoiceResult && window.htOnVoiceResult(" + quoted + ");",
                            null);
                }
            }
        }
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (webView != null && (level == TRIM_MEMORY_UI_HIDDEN
                || level == TRIM_MEMORY_RUNNING_LOW
                || level == TRIM_MEMORY_RUNNING_CRITICAL
                || level == TRIM_MEMORY_BACKGROUND
                || level == TRIM_MEMORY_MODERATE
                || level == TRIM_MEMORY_COMPLETE)) {
            webView.clearCache(false);
        }
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        if (webView != null) {
            webView.clearCache(false);
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_MENU && webView != null) {
            webView.reload();
            return true;
        }
        // v3.3 trick keys: forward Search / Media Play / Play-Pause / Channel +/- to
        // the hub's window.htHandleRemoteKey() so the JS engine can direct-launch,
        // open voice search, or rail-jump. D-pad + Back stay native below.
        if (webView != null
                && (keyCode == KeyEvent.KEYCODE_SEARCH
                    || keyCode == KeyEvent.KEYCODE_MEDIA_PLAY
                    || keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                    || keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE
                    || keyCode == KeyEvent.KEYCODE_CHANNEL_UP
                    || keyCode == KeyEvent.KEYCODE_CHANNEL_DOWN)) {
            if ((keyCode == KeyEvent.KEYCODE_CHANNEL_UP || keyCode == KeyEvent.KEYCODE_CHANNEL_DOWN)
                    && event != null && event.getRepeatCount() > 0) {
                long now = SystemClock.uptimeMillis();
                if (now - lastChannelRepeatAtMs < 75L) {
                    return true;
                }
                lastChannelRepeatAtMs = now;
            }
            webView.evaluateJavascript(
                    "window.htHandleRemoteKey && window.htHandleRemoteKey(" + keyCode + ");",
                    null);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null) {
            // 1. Let the page close its own layers (movie modal, search overlay).
            // 2. Otherwise walk web history (external pages opened in the WebView).
            // 3. Never silently finish the activity while the hub is on screen:
            //    Back on the launcher is "go home", not "kill the app".
            webView.evaluateJavascript(
                "window.htHandleBack ? String(window.htHandleBack()) : 'false'",
                new android.webkit.ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String handled) {
                        if (handled != null && handled.contains("true")) {
                            return;
                        }
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                if (webView != null && webView.canGoBack()) {
                                    webView.goBack();
                                } else {
                                    moveTaskToBack(true);
                                }
                            }
                        });
                    }
                });
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
