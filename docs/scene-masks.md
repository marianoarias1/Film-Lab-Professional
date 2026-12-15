# Selección automática en fotografías

En Revelar → Máscaras, elegí Activar detección. La primera vez FilmLab descarga el modelo de 87 MB y verifica su SHA-256. El análisis corre en CPU sobre una vista sin ajustes. La foto permanece en tu equipo. La preferencia se guarda en este dispositivo. Desactivar detiene el análisis de nuevas fotos y conserva el modelo descargado.

Al abrir Máscaras o cambiar de foto aparecen sugerencias. Pasá el puntero o enfocá un botón con el teclado para ver la zona verde. Un clic crea una máscara editable. El proyecto conserva solo las máscaras que creaste. Podés reabrirlas y exportarlas sin volver a analizar la foto.

- Sujeto principal prioriza tamaño, cercanía al centro y confianza. Fondo selecciona su complemento, que puede incluir otras personas. Sin un sujeto identificable, estas dos opciones pueden faltar.
- Las personas y los vehículos se presentan por separado. Vehículo agrupa las etiquetas auto y camión. También se reconocen animales y objetos de las categorías COCO. Se muestran hasta 12 instancias por foto.
- Cielo, Vegetación y Arquitectura agrupan las regiones detectadas de cada tipo. Una fachada puede quedar clasificada como pared y omitirse.
- Revisá pelo, sombras y personas pequeñas o superpuestas. Para corregir usá Incluir y Excluir (SlimSAM, descarga adicional de 14 MB si todavía no está instalado), o Añadir y Restar con Pincel. Si falta un sujeto, usá Encuadrar.

## Modelo

[DETR ResNet-50 Panoptic en ONNX FP16](https://huggingface.co/Xenova/detr-resnet-50-panoptic/tree/ea24b2d4e0bfae31f0a1299ba3fb892a2df064de), conversión de Xenova del modelo facebook/detr-resnet-50-panoptic. El código usa los [identificadores panópticos COCO](https://github.com/cocodataset/panopticapi/blob/master/panoptic_coco_categories.json). Los pesos se descargan a la carpeta models de los datos de la aplicación.

## Refinamiento al elegir una sugerencia

Al pasar el puntero se ve la detección inicial sin ejecutar SlimSAM. Al elegir una zona, FilmLab usa hasta cinco puntos interiores y un recuadro para ajustar solo una franja del contorno. La primera vez puede requerir descargar SlimSAM (14 MB). Si el modelo falla o el área compartida cubre menos del 80 % de cualquiera de las dos selecciones, se conserva la inicial.

La sugerencia refinada se reutiliza mientras siga activa esa foto. Sujeto principal y Fondo comparten el mismo resultado. Cancelar descarta la operación aunque la inferencia iniciada pueda terminar en segundo plano. Solo se registra un paso en el historial cuando se crea la máscara.
