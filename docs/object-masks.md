# Seleccionar un objeto

En Revelar, abrí Máscaras y elegí Nueva máscara → Objeto. Hacé clic dentro del sujeto o dibujá un trazo corto por su interior. La superposición verde indica el área que van a afectar los ajustes. Para incluir o excluir detalles usá Añadir o Restar con Pincel. También podés intersectar el objeto con un degradado. La selección corresponde a una foto y queda fija aunque cambies los ajustes.

La primera selección necesita internet para descargar unos 14 MB. FilmLab verifica los pesos con SHA-256 y los conserva en la carpeta models de los datos de la aplicación. La foto se procesa en CPU en tu equipo. El proyecto guarda los valores de la selección, así que se puede reabrir y exportar sin descargar el modelo. Cada componente agrega unos 86 KiB al JSON. Las versiones guardadas también cuentan para el límite de 16 MiB por proyecto.

La cuadrícula es de 256 × 256. Revisá bordes finos, pelo y objetos superpuestos al ampliar. Esta versión solo permite crear selecciones de objetos en fotografías.

## Componentes

- [SlimSAM cuantizado de Xenova](https://huggingface.co/Xenova/slimsam-77-uniform/tree/5850ab45f587c112167512ffef949107115e26a0), modelo basado en nielsr/slimsam-77-uniform. Se descargan vision_encoder_quantized y prompt_encoder_mask_decoder_quantized.
- [ONNX Runtime](https://github.com/microsoft/onnxruntime) ejecuta ambos modelos en CPU.

Para probar la inferencia con Node, configurá FILMLAB_TEST_MODELS con una ruta de caché y ejecutá npm test. Si la carpeta está vacía, la prueba descarga los pesos. La prueba nativa compara el resultado de vista previa y exportación con una selección sintética y comprueba que ocultarla restaura el original.
