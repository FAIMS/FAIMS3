package org.fedarch.faims3;

import android.os.Bundle;
import android.view.WindowManager;

import androidx.activity.EdgeToEdge;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    // The R namespace varies with APP_ID; MainActivity's Java package does not.
    int blockCapture =
        getResources().getIdentifier("screen_capture_blocked", "bool", getPackageName());
    if (blockCapture != 0 && getResources().getBoolean(blockCapture)) {
      getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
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
}
