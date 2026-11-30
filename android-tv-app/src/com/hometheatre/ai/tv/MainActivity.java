package com.hometheatre.ai.tv;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.KeyEvent;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public class MainActivity extends Activity {
    private static final String START_URL = "https://anjanikumarkarlapati.github.io/home-theatre-ai/";
    private static final String PAGES_HOST = "anjanikumarkarlapati.github.io";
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
            "com.google.android.youtube.tv",
            "com.mediatek.wwtv.tvcenter",
            "com.android.tv.settings",
            "com.tvlauncher"
    ));
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().getDecorView().setBackgroundColor(Color.parseColor("#07090E"));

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
        settings.setUserAgentString(settings.getUserAgentString() + " HomeTheatreTV/3.2");
        // Defense in depth: this app only ever loads the GitHub Pages hub.
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);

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
        webView.loadUrl(START_URL);
    }

    private final class OttBridge {
        @JavascriptInterface
        public void launchOtt(final String platform, final String pkg, final String tvUrl, final String webUrl) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    String currentUrl = webView != null ? webView.getUrl() : null;
                    Uri curUri = currentUrl == null ? null : Uri.parse(currentUrl);
                    if (curUri == null
                            || !"https".equalsIgnoreCase(curUri.getScheme())
                            || !PAGES_HOST.equalsIgnoreCase(curUri.getHost())) {
                        return;
                    }
                    launchOttWithFallbacks(pkg, tvUrl, webUrl);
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

        if ("https".equals(scheme) && PAGES_HOST.equals(host)) {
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
        return false;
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
        if ("www.youtube.com".equals(host) || "youtube.com".equals(host) || "youtu.be".equals(host)) {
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
        }
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= TRIM_MEMORY_RUNNING_LOW && webView != null) {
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
