# Guion de la demo local

Abre [la demo](http://localhost:3002/) en una ventana privada nueva. El recorrido dura unos 90 segundos.

1. **Abrir el evento.** Selecciona el primer evento de la lista. «Aquí veo qué solicitud llegó, cuándo llegó y cómo terminó la entrega».
2. **Inspeccionar la solicitud.** Abre **Headers** y luego **Payload**. Muestra el JSON en **Formatted** y cambia a **Raw**. «Puedo leer el cuerpo formateado o ver los datos tal como llegaron».
3. **Mostrar el fallo.** En **Delivery**, señala el intento original con **HTTP 503**. «La solicitud quedó capturada aunque el destino respondió con un error».
4. **Reintentar.** Pulsa **Replay → Queue replay** y espera a que aparezca **HTTP 204**. «El reintento simulado salió bien y el fallo original sigue en el historial».
5. **Mostrar el aislamiento.** Abre la demo en otro perfil de navegador y vuelve a **Delivery** en el mismo evento. «Aquí sigue apareciendo solo el 503. Cada visitante tiene su propio historial».
