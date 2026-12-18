plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// En CI: VERSION_CODE = número de ejecución del workflow; en local, 1
val buildNumber = (System.getenv("VERSION_CODE") ?: "1").toInt()
val keystorePath: String? = System.getenv("KEYSTORE_PATH")

android {
    namespace = "app.sinreels"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.sinreels"
        minSdk = 26
        targetSdk = 34
        versionCode = buildNumber
        versionName = "0.2.$buildNumber"

        // De aquí se descarga el script en cada arranque (con copia local por si no hay red)
        buildConfigField(
            "String",
            "SCRIPT_URL",
            "\"https://raw.githubusercontent.com/mbvela2002/instagram-sin-reels/main/script/no-reels.js\""
        )
    }

    buildFeatures {
        buildConfig = true
    }

    // El script del repo se empaqueta también como asset de respaldo
    sourceSets["main"].assets.srcDirs("src/main/assets", "../../script")

    signingConfigs {
        create("release") {
            if (keystorePath != null) {
                storeFile = file(keystorePath)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Firma estable en CI (para poder actualizar sin desinstalar); en local, la de debug
            signingConfig = if (keystorePath != null) signingConfigs.getByName("release")
                            else signingConfigs.getByName("debug")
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
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
}
