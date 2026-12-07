# Diseño: cuestionario de Smarter ↔ hoja de Drive del proyecto

Estado: Fase A, paso 1 (definir el cuestionario y sus columnas) implementado. Pasos 2 y 3 pendientes.

## Objetivo

- **Final:** el cuestionario se define en Smarter, las encuestas se llenan en Smarter y Smarter guarda las respuestas.
- **Mientras tanto:** convivir con el sistema actual sin cambiarlo: la herramienta externa sigue llenando la hoja, los
  revisores siguen trabajando en la hoja y Survey sigue cargando las respuestas con el Excel.

La hoja es el punto de encuentro durante la transición: todo lo que entra por Smarter se escribe en la hoja, y todo
lo que está en la hoja se guarda también en Smarter.

## Qué hay hoy

- La hoja (`proyectos.id_drive` + `sheet_index`) tiene una fila por respuesta y una columna por pregunta.
- Survey carga las respuestas desde un Excel exportado de la hoja (`CuestionarioUploadComponent`): crea `preguntas`
  (una por columna, por letra) e `items` (una por fila, JSON por letra).
- Reglas del importador:
  - Columnas fijas: A «ID de respuesta», B «Respuesta iniciada», F «Cédula del encuestador:»,
    M «1.1. Municipio donde es realizada la Encuesta:».
  - «ID de respuesta» identifica la fila (actualiza si existe, crea si no).
  - Las columnas solo crecen: rechaza menos columnas o una columna renombrada.
  - Columnas de revisión con nombre exacto (Contenido, Estado Contenido, Telefónico, …, Estado final).
- Los segmentos por criterio apuntan a la letra de una columna: las letras no pueden cambiar.
- Survey ya tiene un service account con lectura y escritura en Google Sheets.

## Reglas de convivencia

1. **Las columnas son de la hoja.** Smarter nunca renombra, mueve ni borra columnas. Una pregunta nueva en Smarter
   agrega una columna al final.
2. **Cada pregunta de Smarter apunta a una letra.** El vínculo es permanente; cambiar el texto de la pregunta en
   Smarter no cambia la cabecera de la hoja.
3. **Las filas se identifican por «ID de respuesta».** Las de Smarter usan un prefijo propio (`SM-…`) para no chocar
   con los ids de la herramienta externa.
4. **Durante la transición la hoja manda sobre las filas.** Una respuesta de Smarter se escribe una vez; si después
   alguien corrige la fila en la hoja, Smarter toma esa corrección. Las columnas de revisión y «Estado final» solo se
   escriben en la hoja.
5. **Smarter no tiene credenciales de Google.** Survey lee y escribe la hoja desde `SmarterSyncController.php` con su
   service account.

## Fases

### Fase A: convivencia (lo que se construye ahora)
1. **Estructura.** Desde la ficha del proyecto se lee la cabecera de la hoja y se crea (o se vincula) la encuesta de
   Smarter: una pregunta por columna, con su letra. Las columnas fijas y las de revisión quedan marcadas como
   especiales (A y B las llena Smarter; F y M son preguntas; las de revisión no se preguntan).
2. **Hoja → Smarter.** Cada pocos minutos se leen las filas. Una fila con un id nuevo se guarda como respuesta de
   Smarter (canal «hoja»); una fila conocida que cambió (hash por fila) actualiza la respuesta y su estado de revisión.
3. **Smarter → hoja.** Cada respuesta enviada en Smarter (web o WhatsApp) se agrega como fila por la cola con
   reintentos. Las opciones se escriben con su texto visible, igual que la herramienta externa.
4. **Survey no cambia:** el Excel se sigue exportando de la hoja y subiendo como hoy.

### Fase B: Smarter alimenta Survey directamente
El controlador recibe de Smarter las preguntas y las respuestas y crea `preguntas` e `items` con las mismas reglas del
importador, sin Excel. La hoja pasa a ser una copia.

### Fase C: Smarter es la fuente
La herramienta externa se apaga, la revisión se hace en Smarter y la hoja se deja de usar (o queda como exportación).

## Riesgos
- Cuota de la API de Google: se lee por bloques y solo las pestañas vinculadas.
- Dos escritores en la misma pestaña: Smarter usa `append`, que agrega al final sin pisar filas.
- Hoja vinculada a Google Forms: el Form también agrega al final; ambos conviven.
- Cambiar una opción de respuesta en Smarter cambia el texto que se escribe en la hoja y puede dejar de coincidir con
  un segmento por criterio: se avisa en el editor.

## Paso 1 implementado: cuestionario libre + adaptador

Decisión: el cuestionario de Smarter no se sincroniza columna a columna. Es un formulario libre (encuesta de
Smarter, `surveys.recruitment_project_id`) y un adaptador lo traduce al formato de Survey en ambos sentidos.

- Fuentes de las columnas fijas:
  - A «ID de respuesta» y B «Respuesta iniciada»: de la respuesta en Smarter.
  - F «Cédula del encuestador:»: del contacto encuestador de la respuesta (su número de documento).
  - M «1.1. Municipio donde es realizada la Encuesta:»: la pregunta que se elija como municipio (se responde en cada
    encuesta).
- `recruitment_questionnaire_columns` es la tabla interna del adaptador: letra, cabecera exacta, tipo y campo. Cada
  pregunta nueva toma la siguiente letra libre; la cabecera por defecto es el enunciado (texto anterior al campo).
- Sin respuestas se pueden quitar columnas (salvo si la hoja ya las tiene); con respuestas las letras son
  permanentes y una pregunta borrada deja su columna vacía.
- «Comparar con la hoja» y «Tomar columnas de la hoja» siguen disponibles para proyectos con hoja existente; la M de la
  hoja se convierte en la pregunta del municipio.
- Pendiente para escribir respuestas: vincular cada respuesta de Smarter con su contacto encuestador.

## Preguntas abiertas
1. ¿Qué herramienta llena hoy la hoja (Google Forms, QuestionPro, otra)?
2. ¿Confirmas la regla 4 (durante la transición la hoja manda sobre las filas)?

## Revisión (aparte de la encuesta)

La encuesta queda pura: solo preguntas y respuestas tal como las llenó el encuestador. La revisión vive en
tablas propias y solo se usa para armar la hoja de Survey:

- `response_reviews` (una por respuesta): `final_status` (aprobada, apr_espec, anulada, recuperada), `criteria`
  (por criterio: observación y estado Buena / Mala / No define), quién y cuándo, `locked` (liquidada en Survey).
- `response_review_comments`: hilo de comentarios con autor y fecha.
- `response_corrections`: correcciones a respuestas con valor original y corregido; vale la última sin revertir.
  La respuesta original (`survey_responses.response_data`) nunca se modifica.
- `recruitment_project.review_criteria`: criterios que usa el proyecto (contenido, telefonico, localizacion).

Hoja de Survey (`review/survey-sheet.ts`): preguntas en sus letras fijas (con la corrección vigente) y, después
de la última columna del cuestionario, el bloque de control: cada criterio activo como observación seguida de su
estado («Contenido», «Estado Contenido», …) y de última «Estado Final», que siempre está. Survey reconoce estas
columnas por su cabecera, así que el bloque se corre al final cuando se agregan preguntas.

Pago en Survey: se liquidan las encuestas con estado Aprobada (1) o Apr Espec (4); Anulada (2) y Recuperada (3)
cuentan como rechazadas; sin estado final no entran en la liquidación. El importador de la hoja solo aplica
«Aprobada» y «Anulada».
