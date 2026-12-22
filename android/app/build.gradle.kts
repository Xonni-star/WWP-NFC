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
        versionCode = 14
        versionName = "1.4.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // Release-Signatur aus einer lokalen Datei ausserhalb des Repos.
            // Der Schluessel und das Passwort gehoeren NICHT ins Repository.
            val keystoreFile = File(System.getProperty("user.home"), ".config/wachtwerk/keys/wachtwerk-release.keystore")
            val passwordFile = File(System.getProperty("user.home"), ".config/wachtwerk/keys/release-keystore.pw")
            if (keystoreFile.exists() && passwordFile.exists()) {
                val keystorePassword = passwordFile.readText().trim()
                signingConfig = signingConfigs.create("release").apply {
                    storeFile = keystoreFile
                    storePassword = keystorePassword
                    keyAlias = "wachtwerk"
                    keyPassword = keystorePassword
                }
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
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
