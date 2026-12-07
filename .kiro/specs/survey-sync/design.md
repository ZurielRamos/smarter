# Diseño: sincronización Smarter ↔ Survey (Fase 0, contrato)

Estado: Fase 1 (clientes), Fase 2 (proyectos) y segmentos implementados.

## Objetivo

Migrar de forma gradual de Survey (CakePHP 2, `survey-paying-controller`) a Smarter.
Durante la transición ambos sistemas deben tener los mismos datos, con edición en ambos lados.
La sincronización se puede apagar sin afectar la operación normal de ninguno de los dos.

## Modelo de cuentas

| Cuenta en Smarter | Rol en la sincronización | Equivale en Survey a |
|---|---|---|
| Cuenta **organización** con el marcador "Sincronizar con survey" (ej. Research Control) | Central de procesamiento. Sus empresas de tipo `client` se sincronizan. | `clientes` |
| Cuenta **reclutadora** cuya organización es una cuenta con sincronización activa | Una cuenta reclutadora equivale a un proyecto. | `proyectos` |

Reglas:
- El marcador solo puede activarse en cuentas con `isOrganization = true`.
- Una cuenta reclutadora sincroniza su proyecto solo si su `organizationTenantId` apunta a una organización con el marcador activo.
- Marcador propuesto: `tenant.features.surveySync` (boolean, apagado por defecto), validado en el servicio de tenants.
- Interruptor global: variable de entorno `SURVEY_SYNC_ENABLED`. Si está en `false`, no se encola ni se procesa nada.

## Arquitectura

```
Smarter ──(outbox + worker, HMAC, reintentos)──► POST /smarter_sync/sync     ┐ Survey:
Smarter ──(consulta de 1 a 10 min, adaptativa; cursor modified+id)► POST /smarter_sync/batch_changes (una llamada; páginas extra por /changes)  ┘ SmarterSyncController.php (un solo archivo)
```

### Smarter → Survey (push)
- Tabla `survey_sync_outbox`: `id`, `tenant_id`, `entity` (`organization` | `project`), `entity_id`, `op` (`upsert` | `delete`), `payload` (jsonb), `status` (`pending` | `processing` | `sent` | `failed`), `attempts`, `available_at`, `last_error`, `created_at`.
- Se escribe en la misma transacción que el cambio de negocio (outbox transaccional). Así no se pierde ningún cambio.
- Un worker procesa por orden de creación y por entidad, con backoff exponencial. Se detiene en el primer fallo de una misma entidad para respetar el orden.
- Envío firmado igual que `WebhooksService`: cuerpo `{event, timestamp, data}`, cabeceras `X-Webhook-Signature` (HMAC-SHA256) y `X-Webhook-Event`.

### Survey → Smarter (pull)
Survey solo puede modificarse en un archivo, así que no se pueden enganchar los callbacks de sus modelos para empujar cambios.
Decisión aprobada: Smarter consulta a Survey (`POST /smarter_sync/changes` con `{since, after_id, limit}`) y recibe los registros con `modified` mayor al cursor.
- El cursor se guarda en Smarter. Survey no necesita estado propio ni cambios de esquema.
- Cada cambio llega con el mismo formato canónico que el push.
- Limitación: un `DELETE` físico en Survey no actualiza `modified`. Los clientes usan `state` (borrado lógico), por lo que no hay problema. Para proyectos hay que confirmar en la Fase 2 si se borran físicamente.
- Alternativa literal ("Survey empuja"): el mismo controlador expone una acción de empuje que se dispara por cron con `curl`, y Survey necesitaría guardar su cursor (tabla o archivo). Es más complejo y se recomienda solo si el polling no cumple.

### Controlador único en Survey: `SmarterSyncController`
Acciones (rutas por defecto de Cake, sin tocar `routes.php`):
- `POST /smarter_sync/sync`: recibe un cambio de Smarter. Hace upsert idempotente y responde `{ok, survey_id, cliente}`.
- `POST /smarter_sync/changes`: devuelve los clientes (o, con `entity: "project"`, los proyectos) modificados desde un cursor `(since, after_id)`.
- `POST /smarter_sync/projects`: lista de proyectos para vincular. `POST /smarter_sync/project`: un proyecto por id.
- `POST /smarter_sync/segments`, `/questions`, `/answers`: segmentos de proyectos, preguntas de un proyecto y respuestas de una pregunta. `sync` también recibe `segment.upserted` y `segment.deleted`.
- Todas son POST con cuerpo JSON. Cabeceras `X-Sync-Timestamp` (segundos Unix) y `X-Sync-Signature` = HMAC-SHA256 hex de `"<timestamp>.<cuerpo>"`, con ventana de 5 minutos. La firma no incluye la URL porque Survey puede estar instalado bajo otra ruta.
- Responden 503 si la constante `SECRET` está vacía o `ENABLED` es `false`. Ambas viven en el propio archivo: Survey no usa variables de entorno ni otros archivos de configuración, instalar es copiar el archivo.
- Códigos de error: 401 firma, 404 `NOT_FOUND`, 409 `DUPLICATE_NAME`, 422 `INVALID_DATA`, 503 `DISABLED`.
- Un alta sin `survey_id` se empareja con el cliente existente del mismo NIT (o del mismo nombre cuando ninguno tiene NIT) en vez de duplicarlo. Esto también hace seguro reintentar tras una respuesta perdida.
- Si el cliente ya tiene esos valores no se guarda, para no mover `modified`.
- No se usa `GET /ids`: los clientes se desactivan (`state = 0`), no se borran. Un `DELETE` directo en SQL no se detecta.

## Consistencia con edición en ambos lados

1. **Mapeo de ids.** Todo vive en Smarter, así Survey no cambia de esquema para clientes.
   - `organizations.survey_id` (entero, external id) = `clientes.id`.
   - `recruitment_project.survey_id` ya existe = `proyectos.id`.
   - Para proyectos, Survey ya tiene `proyectos.id_smarter`, que guarda el uuid del proyecto en Smarter.
2. **Emparejamiento inicial.** Los clientes existentes en Survey se emparejan por `nit` ↔ `documentNumber` (backfill). Los que no coinciden se crean en Smarter.
3. **Supresión de eco.** Smarter guarda por entidad `survey_sync_hash` (hash del payload canónico) y `survey_synced_at`. Un cambio que llega de Survey con el mismo hash que el último aplicado se ignora. Lo mismo al contrario.
4. **Conflictos.** Gana el cambio más reciente (`updated_at` de Smarter frente a `modified` de Survey, ambos en UTC). El perdedor queda registrado en `survey_sync_conflicts` para revisión.
5. **Idempotencia.** Survey hace upsert por `survey_id` (o emparejando por NIT), así que repetir un envío deja el mismo resultado. Smarter ignora un cambio de Survey cuyo hash ya es el último estado común.
6. **Una sola cuenta sincroniza.** Survey no distingue cuentas, así que con dos cuentas marcadas ambas recibirían los mismos clientes. `TenantsService.update` rechaza activar `features.surveySync` si otra cuenta ya lo tiene o si la cuenta no es organización.
7. **Nombre único.** En las cuentas que sincronizan, Smarter rechaza al guardar un cliente con nombre exacto repetido (cuentan los eliminados que ya existen en Survey). Si Survey responde 409, el cambio queda `failed` sin reintentos y con un conflicto `DUPLICATE_NAME`.

## Mapeo de campos: cliente ↔ organización (`type = 'client'`)

| Survey `clientes` | Smarter `organizations` | Notas |
|---|---|---|
| `id` | `survey_id` (nuevo) | external id |
| `nombre` | `name` | Survey valida unicidad de nombre. Un duplicado responde 409 y queda en el outbox como fallo. |
| `telefono` | `phones[0].number` | Smarter admite varios. Se sincroniza el primero y se conservan los demás. |
| `correo` | `email` | |
| `direccion` | `address` | |
| `nit` | `documentNumber` (`documentType = 'NIT'`) | clave de emparejamiento |
| `observaciones` | `notes` | |
| `state` (1/0) | `status` (`active`/`inactive`) | Survey no borra, desactiva. |
| `created` / `modified` | `createdAt` / `updatedAt` | UTC |

Campos de Smarter sin equivalente en Survey (`legalName`, `industry`, `size`, `parentId`, `tags`, `customData`, etc.) no se envían y Survey nunca los pisa.
Longitudes: Survey permite 255 en nombre, correo, dirección y NIT. Smarter permite 200, 200, 300 y 50. Se valida en el mapper y un exceso devuelve 422, no se trunca en silencio.

## Proyectos (Fase 2)

Un proyecto de Survey equivale al proyecto (`recruitment_project`) de una cuenta reclutadora cuya
organización tiene «Sincronizar con Survey». En el outbox, `tenant_id` es la organización y
`entity_id` el id del proyecto.

| Survey `proyectos` | Smarter `recruitment_project` | Notas |
|---|---|---|
| `id` | `survey_id` | único |
| `id_smarter` | id de la cuenta reclutadora | lo escribe la sincronización |
| `nombre` | `name` | Smarter admite 120 caracteres |
| `cliente_id` | `client_organization_id` | empresa `client` de la organización; su `survey_id` |
| `muestra` | `sample` | obligatoria; Survey la guarda como FLOAT y se toma su valor |
| `muestra_restante` | `sample_remaining` | solo lectura; al crear = muestra |
| `campo_cerrado`, `fecha_cierre_campo` | `field_closed`, `field_closed_at` | fecha en UTC |
| `descripcion` | `description` | TEXT (65535 bytes), HTML |
| `tiene_coordinacion` | `has_coordination` | obligatoria (regla de Survey) |
| `valor_coordinacion` | `coordination_value` | número > 0 si se indica |
| `descripcion_coordinacion` | `coordination_description` | |
| `configuracion_id` | `settlement_config_id` | 1 Strategee LLC, 2 Research Control |
| `content_contract`, `content_contract_enc`, `content_contract_coor` | `contract_independent`, `contract_coordinated`, `contract_coordinator` | HTML |
| `email_welcome` | `welcome_email` | HTML |
| `precios_enc_independiente`, `precios_enc_coordinado`, `bonos` | `prices_independent`, `prices_coordinated`, `bonuses` | |
| `id_drive`, `sheet_index` | `drive_id`, `sheet_index` | |
| `whatsapp_pais`, `whatsapp_numero` | `whatsapp_country`, `whatsapp_number` | `whatsapp_indicativo` lo calcula Survey |
| `estado` | `survey_status` | 0/1 desde Smarter; 2 (sin segmentos) lo decide Survey |
| `contrato_version`, `version` | `contract_version`, `survey_version` | solo lectura |

Reglas:
- Si la organización sincroniza, guardar exige cliente, muestra y «tiene coordinación»; el id survey
  deja de ser editable.
- El proyecto espera en el outbox (reintento) hasta que su cliente tenga id en Survey.
- Un proyecto de Survey sin cuenta en Smarter no se trae solo. Se vincula desde la vista general
  («Vincular»): los datos de Survey reemplazan los de Smarter y luego Survey recibe `id_smarter`.
- Un id survey escrito a mano antes de activar la sincronización se trata como vínculo: se traen los
  datos de Survey en vez de pisarlos.
- Survey sin `survey_id` busca por `id_smarter` antes de crear (reintentos seguros). Al crear llama a
  `enviarWebhookProyectoCreado`, igual que su alta.
- Pendiente: periodos.

## Segmentos

Tarifas de liquidación del proyecto (`segmentos` en Survey ↔ `recruitment_segments`). Son los valores que
Survey usa al liquidar (unidades × `valor`); los precios de la ficha del proyecto son solo texto.

| Survey `segmentos` | Smarter `recruitment_segments` |
|---|---|
| `id` | `survey_id` (único) |
| `proyecto_id` | `project_id` → `survey_id` del proyecto |
| `nombre`, `valor`, `descripcion` | `name`, `value`, `description` |
| `pregunta_id`, `respuesta_id` | `question_id`, `answer_id` (+ texto para mostrar) |
| `pregunta_id_add`, `respuesta_id_add` (y `item_id`, `item_id_add`) | `question_id_add`, `answer_id_add` |
| `afectar_muestra` | `affects_sample` |
| `tipo_contrato` (0 todos, 1, 2, 3) | `contract_type` |

- Con pregunta y respuesta es un segmento por criterio; sin ellas, una bonificación o tarifa general.
- Las preguntas y respuestas son de Survey (vienen del Drive): Smarter las consulta (`questions`, `answers`) y
  guarda sus ids y su texto. Sin sincronización no se pueden usar criterios.
- Survey borra segmentos de verdad, así que en cada lectura se compara la lista completa de los proyectos
  vinculados (`segments`). Lo que Survey ya no tiene se borra en Smarter.
- Survey no deja borrar un segmento usado en `detalle_encuestas` o `detalle_periodos` (409 `SEGMENT_IN_USE`):
  Smarter lo restaura y registra un conflicto.
- El primer segmento de un proyecto en estado 2 («sin segmentos») lo pasa a 1, como el alta de Survey.
- `tipo_contrato` requiere la columna de `app/Config/sql/add_tipo_contrato_segmentos.sql`. Sin ella, Survey
  rechaza (422) un segmento con tipo de contrato.

## Plan de fases

- **Fase 0.** Este documento. Aprobado.
- **Fase 1: clientes. Implementada.**
  1. Smarter: columnas `organizations.survey_id`, `survey_sync_hash`, `survey_synced_at`. Marcador `features.surveySync`.
  2. Smarter: módulo `survey-sync` (outbox, worker, cliente firmado, poller, conflictos, flag).
  3. Smarter: enganchar `CompaniesService.create/update/remove`, importación masiva y migración desde contactos, solo en cuentas con el marcador.
  4. Survey: `SmarterSyncController` con la entidad cliente, y config `Smarter.*`.
  5. Backfill: comando que empareja por NIT y envía lo restante.
  6. Pruebas: mapper, firma, idempotencia, eco, conflicto, flag apagado.
  7. UI mínima: marcador en la cuenta y estado del outbox.
- **Fase 2: proyectos (vista general). Implementada.**
- **Fases posteriores.** Encuestadores, contratos, liquidaciones, pagos.

## Decisiones tomadas

1. Survey → Smarter por consulta periódica (polling).
2. El cliente de un proyecto sale de `clientOrganizationId`, una empresa de la cuenta organización (Fase 2).
3. Nombre de cliente repetido en Survey: se bloquea (409), sin sufijos, y queda como fallo permanente visible.

## Operación

Smarter (`.env`): `SURVEY_SYNC_ENABLED`, `SURVEY_SYNC_BASE_URL`, `SURVEY_SYNC_SECRET`.
Survey: constantes `SECRET` (mismo valor que `SURVEY_SYNC_SECRET`) y `ENABLED` dentro de `SmarterSyncController.php`.

Puesta en marcha:
1. Marcar la cuenta como organización y activar «Sincronizar con Survey» (detalle de cuenta, super admin).
2. Configurar las variables en ambos lados. El interruptor global de Smarter debe estar en `true`.
3. Pulsar «Primera carga»: lee todo Survey (vincula por NIT, crea lo que falta) y después envía lo que Survey no tiene.

Apagar: `SURVEY_SYNC_ENABLED=false` en Smarter (o poner `ENABLED = false` en el archivo de Survey). Al volver a encender, «Enviar diferencias» pone al día lo cambiado mientras estuvo apagado en Smarter. Lo cambiado en Survey se recupera solo en la siguiente lectura.

## Limitaciones conocidas

- Un cliente de Smarter que cambia de tipo (deja de ser `client`) deja de sincronizarse pero no se desactiva en Survey.
- CakePHP 2.4 solo corre en PHP 5.x (en 7.0+ `String` es palabra reservada). El entorno local de ddev usa PHP 5.6.
- Survey tiene que usar una zona horaria sin cambio de hora (hoy `America/Bogota`) para que el cursor por `modified` sea estable.
- Un `DELETE` físico de un cliente en la base de Survey no se propaga.
