# Webhook Inspector para equipos

**Estado** · Organización de endpoints aprobada. Proveedor de identidad decidido para la siguiente entrega.

La primera instalación la administrará el dueño del proyecto. El producto debe servirle para revisar webhooks de varias aplicaciones desde un mismo panel y permitir que, más adelante, otras empresas inviten a sus propios equipos. Cada persona debe ver únicamente los eventos de los entornos a los que tenga acceso.

Esta propuesta parte del [diseño de la primera versión](../../design.md) y del [contrato actual del API](../../engineering.md).

## Enfoques considerados

| Enfoque | Qué aporta | Coste |
| --- | --- | --- |
| Agrupar los endpoints bajo el operador actual | Ordena muchas aplicaciones con pocos cambios. | El login compartido impide distinguir qué puede ver y hacer cada desarrollador. |
| Añadir espacios de trabajo con permisos por entorno | Permite que una instalación atienda a varias empresas y que el administrador de cada empresa gestione a su equipo. | Requiere identidad individual, migrar el historial y verificar el aislamiento en cada ruta. |
| Hacer del inspector la puerta de entrada de todas las integraciones | Da visibilidad sobre los intentos de entrega que realiza el inspector. | Añade latencia y una dependencia operativa a los flujos que necesitan el webhook para actuar. |

La propuesta es construir espacios de trabajo y dar prioridad al monitoreo. La primera instalación puede empezar con una cuenta y una empresa. Conservamos el reenvío y el replay para los entornos que los necesiten.

## Organización y permisos

```text
Instalación
└── Empresa X
    ├── Tienda
    │   ├── Pruebas       → Stripe, PayPal
    │   └── Producción    → Stripe, PayPal
    └── Portal interno
        └── Producción    → GitHub
```

Cada empresa es un espacio de trabajo. Cada aplicación es un proyecto y cada proyecto tiene entornos. Dentro de un entorno, el responsable crea endpoints con nombres como «Stripe — Checkout». El proveedor envía eventos a la URL de captura específica de ese endpoint.

| Rol | Alcance | Acciones |
| --- | --- | --- |
| Propietario de la instalación | Instalación | Crea empresas, designa a su primer administrador y puede recuperar una empresa que se quede sin administrador. |
| Administrador de empresa | Empresa | Ve sus eventos, crea proyectos y entornos, invita miembros y asigna o revoca accesos. Descarga payloads y administra endpoints dentro de la empresa. |
| Responsable | Entornos asignados | Consulta eventos y sus payloads, administra endpoints, configura destinos y solicita replays. |
| Desarrollador | Entornos asignados | Consulta eventos, cabeceras visibles, payloads, descargas e historial de entrega. |

Un permiso sobre **Tienda → Pruebas** se aplica solo a ese entorno. El administrador de la empresa puede ver tanto Pruebas como Producción. En la primera versión con equipos, los administradores de empresa emiten las invitaciones. Los endpoints nuevos empiezan en modo captura. Habilitar un destino permite solicitar replays nuevos y conserva el contrato de idempotencia actual.

El propietario puede administrar empresas desde el panel. Para ver webhooks usa una membresía explícita en la empresa correspondiente. Al crear tu propia empresa, puedes nombrarte su primer administrador. En empresas ajenas, un administrador autoriza cualquier acceso al contenido. Si una empresa se queda sin administradores, el propietario puede nombrar a un representante que esa empresa haya autorizado para la recuperación. Esa acción registra el motivo y el usuario designado. El acceso operativo a la infraestructura se gestiona aparte.

## Identidad e invitaciones

- **Login individual.** Usar [Supabase Auth](https://supabase.com/docs/guides/auth) como emisor, con cuentas enlazadas por emisor e identificador de usuario. GitHub es el primer método de acceso. Google y GitLab son opciones sociales para la siguiente ampliación del login. Para aceptar una invitación, el correo confirmado por el proveedor debe coincidir con el destinatario. El acceso con correo y contraseña se habilitará cuando haya un [servicio SMTP](https://supabase.com/docs/guides/auth/auth-smtp) para confirmar direcciones y recuperar contraseñas.
- **Segundo factor.** Exigir TOTP al propietario de la instalación y los administradores de empresa. Axum valida el nivel `aal2` de una sesión verificada antes de otorgar acceso administrativo. La base de datos del inspector guarda las membresías, los permisos y los eventos. [MFA de Supabase](https://supabase.com/docs/guides/auth/auth-mfa#apis)
- **Alta y recuperación inicial.** El operador genera desde el servidor una invitación de un solo uso vinculada al correo verificado del primer propietario. Un comando de recuperación ejecutado con acceso administrativo al servidor permite reemplazar a ese propietario y revocar sus sesiones. Quien instale el repositorio en su propio servidor administra esta operación en su propia base de datos.
- **Invitación manual.** El administrador indica el correo, el rol y los entornos, y copia un enlace para compartirlo por su canal habitual. El enlace caduca a las 48 horas, admite revocación y se consume en la misma transacción que otorga los permisos. La base de datos guarda un resumen criptográfico del token. Los registros excluyen la URL de invitación y el token.
- **Sesiones revocables.** Guardar sesiones individuales en PostgreSQL y usar cookies `HttpOnly`, `Secure` y `SameSite`. Next.js mantiene la sesión web y pasa al backend una credencial de sesión por su canal interno. Axum valida esa sesión y los permisos. El token interno identifica al servicio que llama, mientras que la sesión identifica a la persona que actúa.
- **Auditoría.** Registrar quién invitó, cambió permisos, recuperó una empresa, creó o rotó un endpoint, solicitó un replay o descargó un payload. El registro usa identificadores y fechas. El contenido de los eventos y los secretos se mantienen fuera de los registros operativos.

El acceso por GitHub está en `/auth/github` y usa `/auth/callback` como retorno de Supabase. Axum verifica el token de acceso de Supabase y consulta en PostgreSQL la sesión y la membresía para cada solicitud. Un operador de base de datos puede generar el enlace inicial del propietario de la instalación y reemplazar a ese propietario revocando sus sesiones del inspector. Desde el panel, el propietario crea organizaciones e invita a su primer administrador. Si una organización se queda sin administradores, el propietario puede invitar a un representante autorizado mediante un enlace de recuperación. Cada administrador con TOTP puede invitar a más miembros, editar sus roles y entornos, revocar enlaces y accesos, y consultar la auditoría de su organización. [Membresías y auditoría](../../engineering.md#manage-and-audit-organization-members)

## Monitoreo y entrega

```text
Proveedor ── webhook principal ──→ Backend de la aplicación
          └─ webhook de observación ──→ Webhook Inspector
```

Cuando el proveedor permite varios destinos, el backend recibe su webhook directamente y el inspector recibe una entrega separada. Si el proveedor admite un destino, una aplicación puede emitir una copia en segundo plano después de validar el webhook. En ese caso, el inspector observa los eventos que llegaron a la aplicación.

El panel muestra **Capturado** cuando el inspector guardó la solicitud. Cuando el operador activa reenvío, muestra también el resultado de cada intento realizado por el inspector. Una entrega de observación por sí sola solo acredita la recepción por el inspector. Reportar el procesamiento del sistema de negocio sería una integración adicional.

El primer panel de equipos incluye selector de empresa y proyecto, filtros por entorno, endpoint y fecha, y paginación con un cursor estable de fecha e ID. El detalle sigue mostrando cabeceras, payload y descargas según los permisos. La búsqueda por identificador externo y las alertas por ausencia de eventos pueden seguir cuando haya uso real.

Mantener PostgreSQL como almacenamiento y cola de reenvío. Medir por separado el tiempo hasta confirmar la captura, el tiempo en cola y la duración de la entrega. Si el tiempo en cola crece con la carga, evaluar despertar al worker al entrar trabajo y añadir concurrencia con las reclamaciones de PostgreSQL. La entrega por copia deja la ruta crítica del cliente fuera de ese experimento.

## Compatibilidad y arquitectura

- La primera versión guarda eventos vinculados a endpoints y usa un único operador. La migración `0004` añade organizaciones, proyectos y entornos, y vincula cada endpoint a un entorno. Las migraciones de identidad y membresías se añaden al incorporar el acceso para equipos.
- El operador valida el mapa de endpoints antes de conceder acceso a miembros. Para datos de una sola empresa basta un proyecto y un entorno inicial. Si un endpoint tiene un origen dudoso o reúne historial de varias empresas, puede seguir recibiendo eventos mientras queda fuera de las vistas de equipos hasta revisar su asignación. La migración conserva los IDs, URLs de captura, eventos, cuerpos originales e intentos de entrega.
- Mantener el monolito modular. `webhook-core` define identidades, permisos y puertos. `webhook-infra` guarda sesiones, invitaciones, membresías y auditoría, y aplica el alcance al consultar. Axum aplica estas reglas a las rutas de operador. Next.js presenta únicamente los espacios autorizados.
- Toda consulta de eventos aplica el alcance antes de ordenar y paginar. El mismo alcance protege el detalle, el cuerpo original, el historial, la configuración de endpoints y replay. El backend comprueba la pertenencia del entorno a su proyecto y de ese proyecto a su empresa. Cambiar un ID en una URL no amplía el acceso.
- La ruta de captura sigue identificando el endpoint por su clave opaca. Los webhooks se asignan al entorno del endpoint en el servidor. El acceso a esa URL da permiso de envío. Las lecturas y la administración requieren una sesión autorizada.
- Probar el cambio de esquema y el acceso individual en una copia privada de la instalación. Antes del corte, inventariar cualquier cliente del API que use el bearer global. Al habilitar equipos, el backend exige también una sesión individual para toda ruta de operador, incluidas las llamadas directas. La ingesta y el worker pueden seguir activos durante el cambio. Cualquier vuelta a la versión de acceso global se ensaya antes de habilitar cuentas de equipos. La demo pública sigue funcionando con su fixture sintético y su proceso separado.

## Orden de entrega

1. **Organización del historial existente.** Añadir empresa, proyecto y entorno, asignar los endpoints actuales a un entorno inicial y mostrar un selector en la instalación privada del operador. El operador puede crear una combinación de empresa, aplicación y entorno y mover allí un endpoint con su historial. Verificar que una URL existente sigue admitiendo webhooks. Mantener el acceso de equipos pendiente hasta completar el aislamiento.
2. **Dos desarrolladores con acceso distinto.** Introducir el propietario inicial, el login individual, las invitaciones manuales, los permisos y la auditoría de operaciones sensibles. En pruebas, un administrador invita a Ana a Tienda → Pruebas y a Bruno a Portal interno. Cada uno consulta su historial y el administrador ve ambos. Añadir una segunda empresa sintética para verificar el aislamiento antes de invitar al primer equipo real.
3. **Un panel para uso diario.** Entregar filtros por entorno, endpoint y fecha, y paginación. Medir tiempos de captura con carga de prueba y documentar la diferencia entre captura y entrega.
4. **Preparar una prueba con otra empresa.** Acordar conservación y eliminación de datos, hacer una prueba de respaldo y restauración y revisar la revocación de accesos. El primer piloto usa destinos de observación configurados por el equipo. El correo automático, los grupos de identidad, las alertas, la búsqueda de payloads completos y los cambios de escala del worker quedan para una fase posterior según el uso observado.

## Criterios de aceptación antes de invitar a un equipo

- La importación conserva las URLs de captura, el historial y los bytes originales. Los endpoints siguen vinculados al entorno asignado tras reiniciar el servicio.
- Dos personas de una misma empresa con permisos distintos reciben listas filtradas y la API rechaza accesos fuera de su entorno, incluidas descargas y replay. Una segunda empresa también queda aislada. El propietario administra la instalación y abre eventos solo con la membresía correspondiente.
- La revocación de un permiso surte efecto para una sesión abierta. Una invitación caducada, revocada o destinada a otra persona se rechaza. Dos intentos simultáneos de aceptar el mismo enlace conceden el acceso una sola vez.
- En el modo de equipos, el token interno por sí solo resulta insuficiente para acceder a cualquier API de operador. Los endpoints que aún esperan revisión en la importación quedan fuera de las vistas y descargas del equipo.
- El visor distingue capturas de observación e intentos de reenvío. La auditoría permite explicar cambios de permisos y descargas sin guardar contenido ni secretos.
- La validación combina pruebas Axum, integración con PostgreSQL y un recorrido de navegador con varias cuentas. Los comandos existentes de CI cubren arquitectura, compilación, frontend y navegador.
