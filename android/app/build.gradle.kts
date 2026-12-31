plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.devtools.ksp")
}

import java.io.File

android {
    namespace = "com.wachtwerk.timetracking"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.wachtwerk.timetracking"
        minSdk = 26
        targetSdk = 35
        versionCode = 17
        versionName = "1.4.3"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // Produktions-Release: Signierung ist VERBINDLICH.
            //
            // Zugangsdaten kommen aus Umgebungsvariablen (bevorzugt) oder aus
            // der bisherigen lokalen Schlüsselkonfiguration ausserhalb des
            // Repositories (~/.config/wachtwerk/keys). Sie stehen nie im Code.
            //
            // Fehlt der Schlüssel, bricht der Release-Build ab - es entsteht
            // niemals stillschweigend eine unsignierte "Release"-APK.
            val envKeystore = System.getenv("ANDROID_KEYSTORE_PATH")
            val envStorePass = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            val envAlias = System.getenv("ANDROID_KEY_ALIAS")
            val envKeyPass = System.getenv("ANDROID_KEY_PASSWORD")
            val localKeystore = File(System.getProperty("user.home"), ".config/wachtwerk/keys/wachtwerk-release.keystore")
            val localPassword = File(System.getProperty("user.home"), ".config/wachtwerk/keys/release-keystore.pw")
            val keystoreFile = when {
                !envKeystore.isNullOrBlank() -> File(envKeystore)
                localKeystore.exists() -> localKeystore
                else -> null
            }
            val keystorePassword = when {
                !envStorePass.isNullOrBlank() -> envStorePass
                localPassword.exists() -> localPassword.readText().trim()
                else -> null
            }
            val keyAliasValue = envAlias?.takeIf { it.isNotBlank() } ?: "wachtwerk"
            // Schlüssel- und Keystore-Passwort dürfen verschieden sein.
            val keyPasswordValue = envKeyPass?.takeIf { it.isNotBlank() } ?: keystorePassword
            // Nur beim echten Release-Build verlangen: Debug-Build und Unit-Tests
            // werten diese Konfiguration ebenfalls aus, brauchen aber keinen Produktionsschluessel.
            val releaseRequested = gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }
            if (releaseRequested && (keystoreFile == null || !keystoreFile.exists() || keystorePassword.isNullOrBlank() || keyPasswordValue.isNullOrBlank())) {
                throw GradleException(
                    "Release-Signierung nicht möglich: Keystore oder Passwort fehlt. " +
                    "Entweder ANDROID_KEYSTORE_PATH/ANDROID_KEYSTORE_PASSWORD/ANDROID_KEY_ALIAS/ANDROID_KEY_PASSWORD setzen " +
                    "oder ~/.config/wachtwerk/keys mit Keystore und Passwortdatei bereitstellen. " +
                    "Ein unsignierter Release-Build wird nicht erzeugt."
                )
            }
            signingConfig = signingConfigs.create("release").apply {
                storeFile = keystoreFile
                storePassword = keystorePassword
                keyAlias = keyAliasValue
                keyPassword = keyPasswordValue
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    ksp("androidx.room:room-compiler:2.6.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    // org.json ist in Android-Unit-Tests nur ein Stub: echte Implementierung für Export-Tests.
    testImplementation("org.json:json:20240303")
    // Echte SQLite-Datei für den JVM-Migrationstest (Room-Migration 3 -> 4).
    testImplementation("org.xerial:sqlite-jdbc:3.46.1.3")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    // WorkManager im Testmodus (TestScheduler/TestDriver) fuer den
    // instrumentierten Sync-Integrationstest mit injizierbarem Transport.
    androidTestImplementation("androidx.work:work-testing:2.10.0")
}
