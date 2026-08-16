package com.mura.mybatissqlexpander.desktop;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

import javafx.animation.KeyFrame;
import javafx.animation.Timeline;
import javafx.application.Application;
import javafx.application.Platform;
import javafx.concurrent.Worker;
import javafx.geometry.Rectangle2D;
import javafx.scene.Scene;
import javafx.scene.web.WebEngine;
import javafx.scene.web.WebView;
import javafx.stage.Screen;
import javafx.stage.Stage;
import javafx.util.Duration;
import netscape.javascript.JSObject;

/**
 * Thin JavaFX shell around the existing, unmodified mybatis-sql-expander
 * HTML/JS tool (bundled as a classpath resource, see build.gradle's
 * syncWebAsset task). All parsing/rendering/UI logic stays in that JS; this
 * class only hosts a WebView and never talks to the network.
 */
public class MainApp extends Application {

    private static final String RESOURCE_PATH = "/index.html";

    // Must match the key ui.js itself uses for localStorage (src/ui.js,
    // STORAGE_KEY). We never touch ui.js's storage format - only its key
    // name, so we know which entry to save/restore across app restarts.
    private static final String APP_STORAGE_KEY = "mybatis-sql-expander:v1";

    private static final Duration AUTOSAVE_INTERVAL = Duration.seconds(2);

    private String lastSavedValue = null;

    @Override
    public void start(Stage stage) throws IOException {
        WebView webView = new WebView();
        WebEngine engine = webView.getEngine();

        File userDataDir = new File(System.getProperty("user.home"), ".mybatis-sql-expander/webview-data");
        engine.setUserDataDirectory(userDataDir);

        Path stateFile = new File(System.getProperty("user.home"), ".mybatis-sql-expander/state.json").toPath();

        // Loading the bundled page straight from its jar: URL
        // (getResource().toExternalForm() when packaged) breaks
        // localStorage: WebKit throws "SecurityError: The operation is
        // insecure" on any localStorage access under a jar: URL, even
        // though plain script execution works fine there. This never
        // showed up under `gradlew run` because dev-mode resources load
        // from a plain file:// path (loose files, not inside a jar). Fix:
        // extract the page to a real file and load that via file://.
        String allowedUrl = extractIndexHtml().toUri().toURL().toExternalForm();

        // This app must never navigate anywhere but its own bundled page:
        // no external sites, no auto-update checks, no telemetry.
        engine.locationProperty().addListener((obs, oldLocation, newLocation) -> {
            if (newLocation != null && !newLocation.equals(allowedUrl)) {
                engine.getLoadWorker().cancel();
            }
        });

        // JavaFX's WebView does not reliably persist localStorage to disk
        // across app restarts even with setUserDataDirectory set (observed:
        // the configured directory stays empty even after confirmed writes
        // within a session). So persistence is bridged through a plain file
        // ourselves: on the first successful load, inject any previously
        // saved JSON into localStorage under the same key ui.js uses, then
        // reload - ui.js's own restore() then picks it up through its
        // normal startup path, unmodified.
        engine.getLoadWorker().stateProperty().addListener(new javafx.beans.value.ChangeListener<Worker.State>() {
            private boolean injected = false;

            @Override
            public void changed(
                javafx.beans.value.ObservableValue<? extends Worker.State> obs,
                Worker.State oldState,
                Worker.State newState
            ) {
                if (newState != Worker.State.SUCCEEDED || injected) {
                    return;
                }
                injected = true;
                if (!Files.exists(stateFile)) {
                    return;
                }
                // Defer to the next pulse instead of calling back into
                // WebEngine synchronously from within WebKit's own
                // load-finished notification: that re-entrant native call
                // pattern crashed the JVM (EXCEPTION_ACCESS_VIOLATION deep
                // in WebPage.twkExecuteScript) when running under a
                // manually jlink-produced runtime image. Letting jpackage
                // link its own runtime (no --runtime-image) made the crash
                // go away, but this deferral is cheap and still correct, so
                // it stays as a defense in depth.
                Platform.runLater(() -> {
                    try {
                        String json = Files.readString(stateFile, StandardCharsets.UTF_8);
                        engine.executeScript(
                            "window.__mybatisRestoreState = function(json) {"
                                + "  try { localStorage.setItem(arguments.callee.key, json); } catch (e) {}"
                                + "};"
                                + "window.__mybatisRestoreState.key = " + jsonQuote(APP_STORAGE_KEY) + ";"
                        );
                        JSObject window = (JSObject) engine.executeScript("window");
                        window.call("__mybatisRestoreState", json);
                        lastSavedValue = json;
                        engine.reload();
                    } catch (IOException e) {
                        // Corrupt or unreadable state file: just start fresh.
                    }
                });
            }
        });

        engine.load(allowedUrl);

        // Persist on a timer rather than at window-close time: WebKit threw
        // a JSException ("SecurityError: The operation is insecure") from
        // setOnCloseRequest when reading localStorage there, even after the
        // jar: URL fix above. A small periodic autosave avoids depending on
        // that close-time hook at all, at the cost of a window of at most
        // AUTOSAVE_INTERVAL between an edit and it being safely on disk.
        Timeline autosave = new Timeline(new KeyFrame(AUTOSAVE_INTERVAL, event -> {
            if (engine.getLoadWorker().getState() != Worker.State.SUCCEEDED) {
                return;
            }
            Object value = engine.executeScript("localStorage.getItem(" + jsonQuote(APP_STORAGE_KEY) + ")");
            if (!(value instanceof String) || value.equals(lastSavedValue)) {
                return;
            }
            try {
                Files.createDirectories(stateFile.getParent());
                Files.writeString(stateFile, (String) value, StandardCharsets.UTF_8);
                lastSavedValue = (String) value;
            } catch (IOException e) {
                // Best-effort: skip this save, try again on the next tick.
            }
        }));
        autosave.setCycleCount(Timeline.INDEFINITE);
        autosave.play();

        Rectangle2D visualBounds = Screen.getPrimary().getVisualBounds();
        double width = Math.min(1280, visualBounds.getWidth() * 0.9);
        double height = Math.min(900, visualBounds.getHeight() * 0.9);

        Scene scene = new Scene(webView, width, height);
        stage.setTitle("MyBatis SQL Expander");
        stage.setScene(scene);
        stage.show();
    }

    /**
     * Copies the bundled /index.html classpath resource out to a real file
     * on disk (overwritten on every launch, so it always matches whatever
     * this build's jar currently contains) and returns its path.
     */
    private static Path extractIndexHtml() throws IOException {
        Path dir = new File(System.getProperty("user.home"), ".mybatis-sql-expander/app-cache").toPath();
        Files.createDirectories(dir);
        Path target = dir.resolve("index.html");
        try (InputStream in = MainApp.class.getResourceAsStream(RESOURCE_PATH)) {
            if (in == null) {
                throw new IllegalStateException(
                    "Bundled " + RESOURCE_PATH + " not found on the classpath. "
                        + "Run `node build.mjs` in the project root, then rebuild this app."
                );
            }
            Files.copy(in, target, StandardCopyOption.REPLACE_EXISTING);
        }
        return target;
    }

    /** Minimal JSON string-literal quoting for the one fixed, known-safe key we embed in script text. */
    private static String jsonQuote(String s) {
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'";
    }

    public static void main(String[] args) {
        launch(args);
    }
}
