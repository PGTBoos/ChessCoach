package nl.chesscoach.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * Shell around the chess coach page.
 *
 * The page is served from the app's own assets on a fixed https address, so
 * storage (puzzles, progress) works as on a normal website. Requests to
 * chess.com are done natively, which avoids the browser's CORS block.
 */
public class MainActivity extends Activity {

    // Domain reserved by Google for app assets; it never goes to the internet
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String CHESS_HOST = "api.chess.com";

    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String textToSave;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.background));
        setContentView(web);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setTextZoom(100);

        web.addJavascriptInterface(new Bridge(), "ChessApp");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.loadUrl("https://" + APP_HOST + "/index.html");
    }

    // Back puts the app in the background, so a running game is not lost
    @Override
    public void onBackPressed() {
        moveTaskToBack(true);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    // ---- called from JavaScript ----

    private class Bridge {
        @JavascriptInterface
        public void saveFile(final String name, final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    textToSave = text;
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("application/octet-stream");   // keeps the .pgn extension
                    intent.putExtra(Intent.EXTRA_TITLE, name);
                    startOrExplain(intent, SAVE_FILE);
                }
            });
        }
    }

    private boolean startOrExplain(Intent intent, int code) {
        try {
            startActivityForResult(intent, code);
            return true;
        } catch (android.content.ActivityNotFoundException e) {
            Toast.makeText(this, "No app found for this action", Toast.LENGTH_LONG).show();
            return false;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        Uri uri = (result == RESULT_OK && data != null) ? data.getData() : null;
        if (code == PICK_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(uri == null ? null : new Uri[] { uri });
            fileCallback = null;
        } else if (code == SAVE_FILE) {
            if (uri != null && textToSave != null) {
                writeText(uri, textToSave);
            }
            textToSave = null;
        }
    }

    private void writeText(Uri uri, String text) {
        try (OutputStream out = getContentResolver().openOutputStream(uri)) {
            out.write(text.getBytes("UTF-8"));
            Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show();
        } catch (IOException e) {
            Toast.makeText(this, "Could not save: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    // ---- file picker for PGN and Maia files ----

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(null);
            }
            fileCallback = callback;
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");   // Android does not know .pgn as a type
            if (!startOrExplain(intent, PICK_FILE)) {
                fileCallback = null;
                return false;
            }
            return true;
        }
    }

    // ---- requests ----

    private class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (APP_HOST.equals(url.getHost())) {
                return "/index.html".equals(url.getPath()) ? page() : answer(404, "Not found", "text/plain", null);
            }
            if (CHESS_HOST.equals(url.getHost()) && "https".equals(url.getScheme())) {
                return fetchFromChessCom(url.toString());
            }
            return null;
        }

        // Links leave the app; only our own page is shown inside it.
        // No @Override: this method is newer (API 24) than the android.jar we compile against (API 23).
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (APP_HOST.equals(request.getUrl().getHost())) {
                return false;
            }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
            } catch (android.content.ActivityNotFoundException e) {
                // no browser installed: nothing to open
            }
            return true;
        }
    }

    private WebResourceResponse page() {
        try {
            return new WebResourceResponse("text/html", "utf-8", getAssets().open("index.html"));
        } catch (IOException e) {
            return answer(500, "Missing page", "text/plain", null);
        }
    }

    private WebResourceResponse fetchFromChessCom(String address) {
        try {
            HttpURLConnection con = (HttpURLConnection) new URL(address).openConnection();
            con.setConnectTimeout(15000);
            con.setReadTimeout(20000);
            con.setRequestProperty("User-Agent", "ChessCoachApp/1.0");
            int status = con.getResponseCode();
            InputStream body = status >= 400 ? con.getErrorStream() : con.getInputStream();
            return answer(status, status < 400 ? "OK" : "Error", "application/json", body);
        } catch (IOException e) {
            return answer(504, "No connection", "text/plain", null);
        }
    }

    private WebResourceResponse answer(int status, String reason, String type, InputStream body) {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Access-Control-Allow-Origin", "https://" + APP_HOST);
        return new WebResourceResponse(type, "utf-8", status, reason, headers,
                body != null ? body : new ByteArrayInputStream(new byte[0]));
    }
}
