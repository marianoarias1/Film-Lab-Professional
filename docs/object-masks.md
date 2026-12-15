# Seleccionar un objeto

En Revelar, abrí Máscaras y elegí Nueva máscara → Objeto. Hacé clic dentro del sujeto o dibujá un trazo corto por su interior. La superposición verde indica el área que van a afectar los ajustes. Para corregir la selección elegí Incluir y hacé clic en una parte que falta, o Excluir y hacé clic en el fondo que sobra. Los puntos quedan guardados y podés deshacer cada corrección. El límite es de 32 puntos, incluido el trazo inicial. Usá Borde para ajustar la dureza y Añadir o Restar con Pincel para los retoques manuales. También podés intersectar el objeto con un degradado. La selección corresponde a una foto y queda fija aunque cambies los ajustes.

La primera selección necesita internet para descargar unos 14 MB. FilmLab verifica los pesos con SHA-256 y los conserva en la carpeta models de los datos de la aplicación. La foto se procesa en CPU en tu equipo. El proyecto guarda los valores de la selección, así que se puede reabrir y exportar sin descargar el modelo. Cada componente agrega unos 342 KiB al JSON. Las versiones guardadas también cuentan para el límite de 16 MiB por proyecto.

Las máscaras anteriores de 256 × 256 siguen funcionando. Las nuevas usan una cuadrícula de 512 × 512 guiada por los colores de una vista sin ajustes. Para sujetos pequeños se intenta una segunda pasada sobre un recorte ampliado. Se descarta si difiere demasiado de la primera. Revisá bordes finos, pelo y objetos superpuestos al ampliar. Esta versión solo permite crear selecciones de objetos en fotografías.

## Componentes

- [SlimSAM cuantizado de Xenova](https://huggingface.co/Xenova/slimsam-77-uniform/tree/5850ab45f587c112167512ffef949107115e26a0), modelo basado en nielsr/slimsam-77-uniform. Se descargan vision_encoder_quantized y prompt_encoder_mask_decoder_quantized.
- [ONNX Runtime](https://github.com/microsoft/onnxruntime) ejecuta ambos modelos en CPU.

Para probar la inferencia con Node, configurá FILMLAB_TEST_MODELS con una ruta de caché y ejecutá npm test. Si la carpeta está vacía, la prueba descarga los pesos. La prueba nativa compara el resultado de vista previa y exportación con una selección sintética y comprueba que ocultarla restaura el original.

## Separar sujetos cercanos

Elegí Nueva máscara → Encuadrar. Arrastrá un rectángulo que contenga la persona o el vehículo completo y luego trazá una línea dentro del sujeto. El recuadro limita la selección y las correcciones posteriores. Si queda parte del sujeto afuera, repetí el encuadre. En Objeto y Encuadrar se descartan las regiones aisladas sin puntos positivos. Para recuperar una región separada usá Incluir.

Incluir conserva la selección anterior y Excluir solo puede reducirla. Si una corrección afecta demasiado, usá Deshacer antes de probar otro punto.
