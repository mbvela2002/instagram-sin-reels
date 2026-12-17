# SinReels

Instagram sin Reels para Android, solo para uso personal. Es un WebView que carga `instagram.com` e inyecta [`script/no-reels.js`](script/no-reels.js) al inicio de cada página.

## Qué hace

- Oculta la pestaña de Reels y la pestaña Reels de los perfiles.
- Cualquier reel (`/reel/ID`, `/reels/ID`) se abre como publicación (`/p/ID/`), así no hay feed por el que deslizar.
- En Explorar, las miniaturas de reels quedan en blanco y no se pueden pulsar.
- Un contador flotante (arrastrable) muestra el tiempo de la sesión y el de hoy.
  - La sesión vuelve a 0 tras 10 min fuera.
  - El total del día se reinicia a medianoche.
  - A partir de 1 h al día aparece un aviso cada 5 min de uso.

## Instalar o actualizar la app

1. Desde el móvil, abre la [última release](../../releases/latest) y descarga `SinReels.apk`.
2. Permite instalar apps de origen desconocido cuando Android te lo pida.
3. Instala. Las versiones nuevas se instalan encima y conservan la sesión.

## Arreglar o ajustar el script

Edita `script/no-reels.js` y haz push a `main`. La app descarga el script en cada arranque, así que **no hace falta recompilar**. GitHub cachea los ficheros raw hasta 5 min. Si no hay red, la app usa la última copia descargada o la que lleva empaquetada.

Los ajustes están en el objeto `CONFIG` al principio del script: modo de Explorar, límite diario, frecuencia del aviso, etc.

## Compilación

Cada push que toque `android/` lanza el workflow **Build APK**, que firma con el keystore guardado en los secrets (`KEYSTORE_B64`, `KEYSTORE_PASSWORD`) y publica la release `latest`.
