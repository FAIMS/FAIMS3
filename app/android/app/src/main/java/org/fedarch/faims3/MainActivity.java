package org.fedarch.faims3;

import android.os.Bundle;
import android.view.WindowManager;

import androidx.activity.EdgeToEdge;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.Plugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    // Before the first frame. When screenCaptureBlocked is true, FLAG_SECURE
    // blocks screenshots, screen recording, the recents thumbnail, and display
    // on non-secure outputs. The default is false: capture stays allowed.
    if (isScreenCaptureBlocked()) {
      getWindow()
          .setFlags(
              WindowManager.LayoutParams.FLAG_SECURE,
              WindowManager.LayoutParams.FLAG_SECURE);
    }
    // Before super.onCreate: BridgeActivity registers plugins while loading.
    registerPlugin(MapFileRangePlugin.class);
    registerPlugin(AndroidCompassSensorsPlugin.class);
    super.onCreate(savedInstanceState);
    EdgeToEdge.enable(this);
    // WebView inspection follows capacitor.config.json
    // (android.webContentsDebuggingEnabled and ios.webContentsDebuggingEnabled),
    // generated from VITE_WEB_CONTENTS_DEBUGGING_ENABLED. Do not force it on
    // here: Bridge already applies that flag, and forcing true would expose
    // tokens and records to DevTools on a production build.
  }

  /** Missing or unreadable config does not block capture. */
  private boolean isScreenCaptureBlocked() {
    try (InputStream in = getAssets().open("capacitor.config.json")) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buf = new byte[4096];
      int n;
      while ((n = in.read(buf)) != -1) {
        out.write(buf, 0, n);
      }
      JSONObject json =
          new JSONObject(out.toString(StandardCharsets.UTF_8.name()));
      return json.optBoolean("screenCaptureBlocked", false);
    } catch (Exception ignored) {
      return false;
    }
  }
}
