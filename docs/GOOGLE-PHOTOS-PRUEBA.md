# Importar desde Google Fotos

1. Abrí Film Lab Professional en Windows.
2. Pulsá **+ → Importar de Google Fotos…** para abrir el navegador.
3. Iniciá sesión en el navegador, autorizá el acceso y elegí las imágenes.
4. Pulsá **Listo** en Google Fotos y volvé a Film Lab para ver la descarga.

Film Lab crea la carpeta `Documentos\FilmLab Professional\Google Fotos` en la primera importación. Para elegir otra, usá **Ajustes → Carpeta de importación**. El cambio aplica a las próximas importaciones.

FilmLab recuerda la conexión en el equipo mediante almacenamiento cifrado de Windows. Podés desconectar la cuenta desde Configuración. Si Google vence o revoca el permiso, se vuelve a solicitar autorización. Las copias descargadas quedan en la carpeta elegida y los proyectos guardados las referencian ahí. Para editar originales RAW, usá **Agregar archivos**.

## Configuración para quien arma la aplicación

El cliente OAuth de escritorio y Google Photos Picker API se configuran en el proyecto de Google Cloud de Film Lab. Si el proyecto está en modo de prueba, agregá cada cuenta de prueba a la pantalla de consentimiento.

Configurá `FILMLAB_GOOGLE_OAUTH_DESKTOP_SECRET` como secreto de Actions para los builds de `main`. En desarrollo, definí la misma variable de entorno antes de iniciar Electron o ejecutar `npm run build:win`. Usá la credencial del cliente de escritorio cuyo ID está en `desktop/google-photos.cjs`.

El ejecutable incluye esa credencial de cliente público como recurso del paquete. Los usuarios pueden extraerla del paquete. Esta configuración es exclusiva del cliente OAuth de escritorio. Los tokens de acceso permanecen en el proceso principal y la credencial de renovación se guarda cifrada en el equipo.
