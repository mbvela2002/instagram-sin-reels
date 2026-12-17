package app.sinreels

import android.content.Context
import android.util.Log
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * Obtiene el script que se inyecta en Instagram, por orden de preferencia:
 *   1. GitHub (para que los arreglos lleguen sin reinstalar la app)
 *   2. Última versión descargada (si no hay red)
 *   3. Copia empaquetada en el APK
 */
class ScriptRepository(private val context: Context) {

    private val cache = File(context.filesDir, ASSET_NAME)

    fun load(): String {
        fetchRemote()?.let { remote ->
            if (looksValid(remote)) {
                runCatching { cache.writeText(remote) }
                Log.i(TAG, "Script remoto (${remote.length} B)")
                return remote
            }
            Log.w(TAG, "Script remoto descartado: no parece válido")
        }
        if (cache.exists()) {
            runCatching { cache.readText() }.getOrNull()?.takeIf(::looksValid)?.let {
                Log.i(TAG, "Script de caché")
                return it
            }
        }
        Log.i(TAG, "Script empaquetado")
        return context.assets.open(ASSET_NAME).bufferedReader().use { it.readText() }
    }

    private fun fetchRemote(): String? = try {
        val url = URL("${BuildConfig.SCRIPT_URL}?t=${System.currentTimeMillis()}")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            connectTimeout = 3000
            readTimeout = 3000
            useCaches = false
        }
        try {
            if (conn.responseCode == 200) conn.inputStream.bufferedReader().use { it.readText() } else null
        } finally {
            conn.disconnect()
        }
    } catch (e: Exception) {
        Log.w(TAG, "No se pudo descargar el script: ${e.message}")
        null
    }

    // Comprobación mínima para no inyectar una página de error de GitHub
    private fun looksValid(s: String) = s.length in 1_000..500_000 && s.contains("__nrLoaded")

    companion object {
        private const val TAG = "SinReels"
        private const val ASSET_NAME = "no-reels.js"
    }
}
