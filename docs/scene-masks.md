# Selección automática en fotografías

En Revelar → Máscaras, elegí Activar detección. La primera vez FilmLab descarga DETR (87 MB) y, si encuentra zonas y todavía no está instalado, SlimSAM (14 MB). Verifica cada archivo con SHA-256. El análisis corre en CPU sobre una vista sin ajustes. La foto permanece en tu equipo. La preferencia se guarda en este dispositivo. Desactivar detiene el análisis de nuevas fotos y conserva el modelo descargado.

Al abrir Máscaras o cambiar de foto aparecen sugerencias. Pasá el puntero o enfocá un botón con el teclado para ver la zona verde. Un clic crea una máscara editable. El proyecto conserva solo las máscaras que creaste. Podés reabrirlas y exportarlas sin volver a analizar la foto.

- Sujeto principal prioriza tamaño, cercanía al centro y confianza. Fondo selecciona su complemento, que puede incluir otras personas. Sin un sujeto identificable, estas dos opciones pueden faltar.
- Las personas y los vehículos se presentan por separado. Vehículo agrupa las etiquetas auto y camión. También se reconocen animales y objetos de las categorías COCO. Se muestran hasta 12 instancias por foto.
- Cielo, Vegetación y Arquitectura agrupan las regiones detectadas de cada tipo. Una fachada puede quedar clasificada como pared y omitirse.
- Revisá pelo, sombras y personas pequeñas o superpuestas. Para corregir usá Incluir y Excluir (SlimSAM, descarga adicional de 14 MB si todavía no está instalado), o Añadir y Restar con Pincel. Si falta un sujeto, usá Encuadrar.

## Modelo

[DETR ResNet-50 Panoptic en ONNX FP16](https://huggingface.co/Xenova/detr-resnet-50-panoptic/tree/ea24b2d4e0bfae31f0a1299ba3fb892a2df064de), conversión de Xenova del modelo facebook/detr-resnet-50-panoptic. El código usa los [identificadores panópticos COCO](https://github.com/cocodataset/panopticapi/blob/master/panoptic_coco_categories.json). Los pesos se descargan a la carpeta models de los datos de la aplicación.

## Refinamiento durante el análisis

Después de la detección, FilmLab refina cada zona con SlimSAM y muestra el avance. Las sugerencias aparecen juntas al terminar. Pasar el puntero y crear la máscara usan el mismo contorno, sin ejecutar otra inferencia. Sujeto principal y Fondo comparten el mismo resultado.

El ajuste solo modifica una franja del contorno. Cuando el área compartida cubre menos del 80 % de alguna de las dos selecciones, FilmLab conserva la inicial. Si SlimSAM no está disponible, se puede seguir trabajando con las detecciones originales. Al cambiar de foto o desactivar el análisis se descarta el trabajo pendiente cuando termina la inferencia en curso.
