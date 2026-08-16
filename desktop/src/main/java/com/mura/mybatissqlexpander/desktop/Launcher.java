package com.mura.mybatissqlexpander.desktop;

/**
 * Plain entry point that just delegates to {@link MainApp#main}. Some JDK
 * launchers special-case a jar whose Main-Class directly extends
 * javafx.application.Application and refuse to start with "JavaFX runtime
 * components are missing" when JavaFX isn't on the module path - even though
 * it's present on the classpath here. Using this indirection avoids that.
 */
public final class Launcher {
    private Launcher() {
    }

    public static void main(String[] args) {
        MainApp.main(args);
    }
}
