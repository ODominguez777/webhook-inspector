# MVP de Webhook Inspector para equipos

El piloto cubre una organización invitada que configura su primer endpoint, recibe un webhook de prueba, consulta su historial y vuelve a enviarlo después de corregir un fallo. El operador y la demo pública tienen datos y sesiones separados. La revisión de este documento y las comprobaciones se hacen en local antes de publicar.

## Ya disponible

- [x] Capturar webhooks mediante una URL opaca. El inspector conserva los bytes originales y oculta la clave de captura en las vistas de eventos.
- [x] Inspeccionar cabeceras, payload y entrega. Se puede descargar el cuerpo original, configurar un destino, revisar los intentos y repetir una entrega.
- [x] Crear organizaciones, proyectos, entornos y endpoints. Mover un endpoint conserva su URL e historial.
- [x] Entrar con GitHub. Los administradores verifican TOTP y los permisos de lectura y escritura se aplican por membresía y entorno.
- [x] Invitar al primer administrador y a otros miembros. Hay enlaces de 48 horas, roles, selección de entornos y revocación de enlaces pendientes y membresías.
- [x] Enviar invitaciones con Resend cuando está configurado y conservar la opción de copiar el enlace. Se comprobó una entrega real con el remitente de pruebas y una aceptación con GitHub y TOTP en una organización local independiente.
- [x] Mantener la captura para endpoints importados que esperan revisión. Sus datos están aislados de las vistas de equipos hasta su aprobación.
- [x] Mostrar una demo con eventos sintéticos y replay aislado por sesión.

## Completar el producto

- [ ] **Acceso por correo.** Añadir contraseña a una cuenta existente de Supabase y comprobar que el usuario conserva el mismo UID, roles y TOTP. Completar el alta de invitados que no usan GitHub, confirmación de correo, recuperación de contraseña y manejo de enlaces vencidos. Mantener el acceso dentro de las organizaciones invitadas.
  - [x] Implementar acceso local optativo por contraseña para cuentas GitHub existentes. Queda pendiente comprobar el flujo completo con una cuenta real de Supabase.
- [x] **Gestión de miembros.** Consultar y editar rol y entornos desde el panel. La integración verifica que la misma sesión pierde acceso al entorno anterior y recibe el nuevo tras guardar los cambios.
- [x] **Invitaciones y recuperación.** Completar el alta reproducible y la recuperación del propietario, incluida la revocación de sesiones del inspector.
  - [x] Reemitir el enlace para el primer administrador desde el panel, rotando el token anterior.
  - [x] Probar el enlace inicial del propietario y la recuperación del administrador de una organización en una instalación desechable.
  - [x] Probar el reemplazo del propietario. Las sesiones anteriores y sus tokens refrescados quedan revocados, mientras que un inicio nuevo conserva las membresías existentes.
- [x] **Historial de eventos.** Filtrar por organización, proyecto, entorno, endpoint y fechas. Mantener la paginación y el orden cuando llegan eventos nuevos, dentro de los permisos vigentes de la cuenta.
- [x] **Revisión de importados.** El operador de PostgreSQL puede inventariar y aprobar endpoints pendientes con un entorno de destino explícito. La aprobación conserva la URL y el historial. [Comandos de revisión](engineering.md#review-imported-endpoints)
- [x] **Rotación de URLs de captura.** Reemplazar la clave desde el panel. La integración comprueba que la antigua deja de recibir, que la nueva funciona y que el historial se conserva.
- [x] **Auditoría.** Registrar actor, acción, recurso y fecha al invitar, cambiar accesos, recuperar administradores, crear o rotar endpoints, solicitar replay y descargar payloads. Restringir la consulta al alcance autorizado y excluir tokens, secretos y payloads.
  - [x] Registrar invitaciones, cambios de acceso, creación y rotación de endpoints, replay y descargas. Las últimas 50 entradas son visibles para administradores con TOTP solo en su organización.
  - [x] Registrar quién inició y completó la recuperación de una organización, junto con el motivo.
  - [x] Verificar que el reemplazo del propietario registra el rol de PostgreSQL y los identificadores del propietario anterior y del nuevo en la auditoría de instalación.
- [ ] **Operación del piloto.** Fijar la política de retención y el procedimiento de borrado. Medir captura, cola y entrega por separado con tráfico de prueba.
  - [x] Probar respaldo y restauración de PostgreSQL en bases desechables. Se verificaron la clave de captura, el entorno y el permiso de un miembro. También se recuperaron desde Axum los bytes del evento y el intento de entrega. [Procedimiento de restauración](deployment.md#verify-a-postgresql-backup)
  - [x] Ensayar el borrado por organización y fecha y revertirlo en una base desechable. El ensayo dejó fuera las capturas de otra organización, las pendientes de revisión, las nuevas y las que esperaban entrega. [Procedimiento de retención](deployment.md#rehearse-organization-scoped-deletion)
  - [x] Medir captura, cola y entrega por separado con `just measure-latency`. Con 40 capturas sintéticas de 1 KiB en loopback, el p95 fue 6,67 ms para confirmar captura, 234,66 ms de espera en cola y 11,92 ms para entregar. Es una medición local, sin objetivo de rendimiento asignado.
- [ ] **Entorno de pruebas.** Ensayar la instalación desde cero y una actualización con datos sintéticos. Preparar configuración HTTPS, callbacks de Supabase, secretos del servidor y aislamiento entre operador y demo. Para enviar confirmaciones y recuperación a invitados reales, configurar SMTP con un remitente verificado.

## Prueba de salida del MVP

- [ ] En una instalación limpia, el propietario crea una organización; invita a un administrador; este crea proyecto, entorno y endpoint; una captura aparece con cabeceras y cuerpo correctos.
- [ ] El equipo corrige un destino que fallaba y hace replay. El historial conserva el fallo y la nueva entrega. El receptor ve los mismos bytes que recibió el inspector.
- [ ] Dos miembros de una organización con permisos distintos y un miembro de otra organización reciben solo sus datos. La API también comprueba detalle, descarga, configuración y replay.
- [ ] Una invitación vencida, revocada, dirigida a otra cuenta o ya consumida no concede acceso adicional. Una revocación aplicada desde el panel afecta a la sesión abierta.
- [ ] Probar ambos métodos de inicio de sesión en el alcance en que se habiliten, incluido MFA, confirmación y recuperación de correo cuando esté disponible.
- [ ] Verificar que dos visitantes de la demo tienen historial de replay separado, incluidos móvil y escritorio.
- [ ] Ejecutar los checks del backend, la integración con PostgreSQL, los checks del frontend, Playwright y los builds de Compose. Registrar cualquier comprobación pendiente y los pasos para reproducir la demo.

### Verificaciones de esta entrega local

- La integración con PostgreSQL comprobó filtros y paginación con capturas que comparten fecha, reemisión y aceptación del primer enlace, y el requisito de TOTP para el primer administrador antes de crear proyectos.
- Playwright comprobó el historial a 375 px y dos sesiones separadas de la demo. El recorrido completo con las cuentas reales sigue en la lista de salida.
- Las imágenes de Compose iniciaron PostgreSQL, aplicaron las migraciones desde cero y sirvieron el frontend y Axum en puertos de loopback. La misma imagen de Next.js devolvió la página de correo al activar el ajuste en tiempo de ejecución y un 404 al desactivarlo. Se usó configuración de Supabase sintética para esa prueba.
- La prueba de actualización conservó los bytes e historial de un endpoint importado. El arranque desde cero aplicó también las migraciones de auditoría y sesiones. El puerto de Next.js no expone el registro privado de sesiones y Axum exige la credencial de servicio para consultarlo.
- La integración reutilizó el mismo token antes y después de cambiar el rol y el entorno. Comprobó la lista, el detalle, la descarga, el replay, la rotación de URL y la autorización de auditoría. Playwright confirmó que un detalle abierto deja de mostrar el evento tras perder acceso.

### Orden para cerrar el piloto

1. Repetir el recorrido del piloto con cuentas reales de GitHub y TOTP, en dos organizaciones aisladas. Validar desde navegador la primera invitación, los cambios de permisos y la recuperación.
2. Acordar la política de retención de capturas y de auditoría. Preparar el entorno privado con HTTPS y los callbacks de Supabase del entorno elegido.
3. Para habilitar correo para invitados nuevos, completar el alta y la recuperación, configurar SMTP y verificar la entrega. El piloto con GitHub y enlaces manuales puede probarse mientras se prepara el dominio de envío.

## Después del piloto

Alertas, búsquedas por identificador externo o contenido del payload, otros proveedores sociales, grupos de identidad y cambios de escala del worker. El diseño contempla estas ampliaciones según el uso real.

Referencias: [diseño de primera versión](design.md), [diseño para equipos](superpowers/specs/2026-12-01-workspace-webhook-monitor-design.md), [guía de ingeniería](engineering.md) y [despliegue](deployment.md).
