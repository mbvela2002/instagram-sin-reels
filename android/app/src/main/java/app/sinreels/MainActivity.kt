package app.sinreels

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private lateinit var refresh: SwipeRefreshLayout

    /** Tirar para actualizar solo en el inicio y en Explorar (en DMs el scroll es interno). */
    @Volatile private var refreshAllowed = true
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    /** Solo se usa si el WebView del sistema no soporta inyección al inicio del documento. */
    private var fallbackScript: String? = null

    private val fileChooser =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
            fileCallback?.onReceiveValue(extractUris(res.resultCode, res.data))
            fileCallback = null
        }

    /**
     * FileChooserParams.parseResult solo mira intent.data; el selector de HyperOS (y otros)
     * devuelve los archivos en ClipData, así que los recogemos de los dos sitios.
     */
    private fun extractUris(resultCode: Int, data: Intent?): Array<Uri>? {
        if (resultCode != RESULT_OK || data == null) return null
        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add)
        }
        if (uris.isEmpty()) data.data?.let(uris::add)
        Log.i(TAG, "Archivos seleccionados: ${uris.size}")
        return uris.takeIf { it.isNotEmpty() }?.toTypedArray()
    }

    private fun buildPickerIntent(params: WebChromeClient.FileChooserParams): Intent {
        val mimes = params.acceptTypes
            .flatMap { it.split(',') }
            .map { it.trim() }
            .filter { it.isNotEmpty() && it.contains('/') }   // descarta extensiones tipo ".jpg"
            .distinct()
        val content = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimes.singleOrNull() ?: "*/*"
            if (mimes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
            if (params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }
        return Intent.createChooser(content, null)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        refresh = SwipeRefreshLayout(this).apply {
            addView(web)
            setColorSchemeColors(Color.parseColor("#FF2D55"))
            setProgressBackgroundColorSchemeColor(Color.parseColor("#18181B"))
            // Solo se activa si la página está arriba del todo y estamos en una ruta permitida
            setOnChildScrollUpCallback { _, _ -> !refreshAllowed || web.scrollY > 0 }
            setOnRefreshListener {
                web.reload()
                // Por si la recarga no termina de avisar
                postDelayed({ isRefreshing = false }, 8000)
            }
        }
        setContentView(refresh)
        configureWebView()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        val startUrl = intent?.data?.takeIf { isInstagram(it) }?.toString() ?: HOME

        // Descargamos el script (o usamos la caché) ANTES de cargar Instagram,
        // para que se inyecte desde la primera página.
        Thread {
            val script = ScriptRepository(this).load()
            runOnUiThread {
                installScript(script)
                web.loadUrl(startUrl)
            }
        }.start()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        web.setBackgroundColor(Color.BLACK)

        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            // Quitamos las marcas de WebView para que Instagram sirva la web móvil normal
            userAgentString = userAgentString
                .replace("; wv", "")
                .replace(Regex("Version/\\d+\\.\\d+ "), "")
        }

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(web, true)
        }

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val uri = req.url
                val scheme = uri.scheme ?: return true
                // intent://, instagram:// … → nunca saltar a la app oficial
                if (scheme != "http" && scheme != "https") return true
                if (isAllowedHost(uri.host)) return false
                // Enlaces externos de verdad → navegador del sistema
                if (req.isForMainFrame) {
                    openExternal(uri)
                    return true
                }
                return false
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                fallbackScript?.let { view.evaluateJavascript(it, null) }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                CookieManager.getInstance().flush()
                refresh.isRefreshing = false
            }

            // También se llama en la navegación interna de la SPA (pushState)
            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                val path = url?.let { Uri.parse(it).path } ?: "/"
                refreshAllowed = path == "/" || path.isEmpty() || path.startsWith("/explore")
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    fileChooser.launch(buildPickerIntent(params))
                    true
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }
        }
    }

    private fun installScript(js: String) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(
                web, js, setOf("https://www.instagram.com", "https://instagram.com")
            )
            Log.i(TAG, "Script inyectado al inicio del documento")
        } else {
            fallbackScript = js
            Log.w(TAG, "DOCUMENT_START_SCRIPT no soportado; se usa onPageStarted")
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.data?.takeIf { isInstagram(it) }?.let { web.loadUrl(it.toString()) }
    }

    override fun onPause() {
        // Pausa el contador: el JS se congela y el salto de tiempo no cuenta
        web.evaluateJavascript("window.__nrPause && window.__nrPause()", null)
        CookieManager.getInstance().flush()
        web.onPause()
        web.pauseTimers()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        web.resumeTimers()
        web.onResume()
        web.evaluateJavascript("window.__nrResume && window.__nrResume()", null)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    private fun openExternal(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (e: ActivityNotFoundException) {
            Log.w(TAG, "Sin app para abrir $uri")
        }
    }

    private fun isInstagram(uri: Uri): Boolean {
        val h = uri.host ?: return false
        return h == "instagram.com" || h.endsWith(".instagram.com")
    }

    private fun isAllowedHost(host: String?): Boolean {
        val h = host ?: return false
        return ALLOWED_SUFFIXES.any { h == it || h.endsWith(".$it") }
    }

    companion object {
        private const val TAG = "SinReels"
        private const val HOME = "https://www.instagram.com/"

        // Instagram, sus CDNs y el login con Facebook; todo lo demás se abre fuera
        private val ALLOWED_SUFFIXES = listOf(
            "instagram.com", "cdninstagram.com", "facebook.com", "fbcdn.net"
        )
    }
}
