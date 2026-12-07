# Diseño: red de contactos (base central de la organización)

Estado: base implementada (vínculo por cédula, membresías, datos compartidos, fusión inicial, reporte).
Pendiente: contratos y documentos por proyecto, sincronización de encuestadores con Survey.

## Modelo

- **Persona maestra:** contacto (`clients`) de la cuenta organización. Una por cédula.
- **Contacto local:** contacto de la cuenta proyecto, ligado con `clients.master_record_id`. Es el que usan chats,
  campañas, flujos y encuestas de esa cuenta.
- **Membresía** (`project_members`): persona × proyecto, con su estado (registrado, contrato enviado, contrato
  firmado, activo, retirado). Es el equivalente de `users_proyectos` en Survey. Única por (proyecto, persona).

## Decisiones
1. La cuenta proyecto puede editar los datos personales; se copian a la base central y a los demás proyectos.
2. Los contactos existentes se fusionan por cédula (sin espacios, puntos ni guiones).
3. Los documentos se guardan por proyecto (en la membresía, cuando llegue el flujo de contratos).

## Funcionamiento
- Un trigger de PostgreSQL (`trg_clients_contact_network`) encola en `contact_sync_queue` cada contacto cuyo dato
  personal cambie, solo si su cuenta es organización o proyecto con organización. Cubre todas las formas de
  escribir contactos (formulario, API, chats, importaciones, automatizaciones).
- `ContactNetworkWorker` procesa la cola cada 3 segundos:
  - Contacto de proyecto con cédula: busca o crea la persona maestra, liga el contacto, crea la membresía, copia sus
    datos a la maestra y de la maestra a todos sus contactos locales.
  - Persona maestra editada en la organización: copia sus datos a todos sus contactos locales.
- Datos compartidos: nombre, apellido, nombre completo, tipo y número de documento, teléfono, indicativo, correo,
  género, fecha de nacimiento, ciudad, región y dirección. Los vacíos no borran.
- Si el teléfono ya es de otro contacto en la cuenta destino (índice único por cuenta), se copia lo demás.
- Las escrituras propias marcan la sesión (`SET LOCAL smarter.contact_sync = 'on'`) y el trigger las ignora.
- Interruptor: `CONTACT_NETWORK_ENABLED=false` detiene el worker (el trigger sigue encolando).
- Quitar el trigger: `DROP TRIGGER IF EXISTS trg_clients_contact_network ON clients;`

## Pantallas
- Organización → «Red de personas»: personas con sus proyectos y estado, totales por proyecto, búsqueda, filtro y
  «Fusionar por cédula» (en segundo plano, con reporte de ligados, personas nuevas, sin cédula y duplicados).
- Detalle de contacto: en la organización, sus proyectos; en un proyecto, su persona de la base central y su estado.
  Una cuenta proyecto solo ve su propia membresía.

## Pendiente
- Contratos por proyecto (estados contrato enviado / firmado) y documentos de la membresía.
- Sincronizar personas y membresías con Survey (`users`, `users_proyectos`, `users_documents`).
- Atribuir cada respuesta del cuestionario a su contacto encuestador (cédula de la columna F).
