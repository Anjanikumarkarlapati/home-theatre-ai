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
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

public class MainActivity extends Activity {
    private static final String START_URL = "https://anjanikumarkarlapati.github.io/home-theatre-ai/";
    private static final String PAGES_HOST = "anjanikumarkarlapati.github.io";
    private static final Set<String> ALLOWED_TV_APPS = new HashSet<String>(Arrays.asList(
            "com.netflix.ninja",
            "com.amazon.amazonvideo.livingroom",
            "in.startv.hotstar",
            "com.sonyliv",
            "ahaflix.tv",
            "com.graymatrix.did",
            "com.suntv.sunnxt",
            "com.etvwin.mobile",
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
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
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

        setContentView(webView);
        webView.requestFocus();
        webView.loadUrl(START_URL);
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

    private void launchExternalUri(Uri uri, String packageName) {
        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
        intent.setPackage(packageName);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            try {
                Intent fallback = new Intent(Intent.ACTION_VIEW, uri);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(fallback);
            } catch (ActivityNotFoundException inner) {
                Toast.makeText(this, "App not installed: " + packageName, Toast.LENGTH_SHORT).show();
            }
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_MENU && webView != null) {
            webView.reload();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
