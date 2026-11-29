# Canvas, documentos editables y arquitectura: documento raíz

**Estado:** investigación cerrada, objetivo y plan definidos, implementación por fases.
**Fecha:** 2026-11-21. **Alcance:** este es el **documento raíz** del trabajo. Reemplaza y
absorbe las notas anteriores: diagnóstico, objetivo de producto, modelo de datos,
arquitectura, decisiones y plan están todos acá.

Los diagramas están en Mermaid y se renderizan en GitHub y en el sitio de documentación.

**Índice**

1. [Qué es Artiflow hoy](#1-qué-es-artiflow-hoy)
2. [Cómo se guarda y gestiona un artefacto hoy](#2-cómo-se-guarda-y-gestiona-un-artefacto-hoy)
3. [Modelo actual y arquitectura actual](#3-modelo-actual-y-arquitectura-actual)
4. [Por qué un canvas no entra en ese molde](#4-por-qué-un-canvas-no-entra-en-ese-molde)
5. [Las tres deudas de diseño](#5-las-tres-deudas-de-diseño)
6. [Qué enseñan los productos que ya lo resolvieron](#6-qué-enseñan-los-productos-que-ya-lo-resolvieron)
7. [Qué significa "compatible con uso basado únicamente en MCP"](#7-qué-significa-compatible-con-uso-basado-únicamente-en-mcp)
8. [Objetivo de producto](#8-objetivo-de-producto)
9. [Objetivo: modelo de datos](#9-objetivo-modelo-de-datos)
10. [Objetivo: arquitectura de la aplicación](#10-objetivo-arquitectura-de-la-aplicación)
11. [Las siete decisiones de diseño](#11-las-siete-decisiones-de-diseño)
12. [El plan, fase por fase](#12-el-plan-fase-por-fase)
13. [Cómo sabemos que llegamos](#13-cómo-sabemos-que-llegamos)
14. [Riesgos del modelo nuevo](#14-riesgos-del-modelo-nuevo)
15. [Decisiones abiertas](#15-decisiones-abiertas)
16. [Interior estructurado](#16-interior-estructurado)
17. [Glosario](#17-glosario)

---

## 1. Qué es Artiflow hoy

Artiflow hace tres cosas, en este orden de importancia:

1. **Recibir contenido de agentes.** Un agente (Claude, Codex, OpenCode, Cursor) publica
   una página HTML o un documento Markdown y obtiene un artefacto con dueño.
2. **Entregarlo con seguridad.** El dueño, las personas invitadas y los enlaces públicos
   abren un visor. El contenido nunca ejecuta en el dominio de la aplicación.
3. **Dejar que las personas lo administren.** Biblioteca, permisos, enlaces, edición de
   Markdown, comentarios, historial, borrado.

Dos tipos de artefacto: `html` y `markdown`. Nada más.

---

## 2. Cómo se guarda y gestiona un artefacto hoy

Esta sección es la base de todo lo demás. Si el modelo no se entiende, el resto del
documento parece una opinión.

### 2.1 El viaje de una publicación

Un agente que publica pasa por estos pasos:

1. **Anuncia** cuánto va a pesar y con qué firma, y recibe un identificador de subida.
2. **Manda el contenido por partes**, en pedazos de 1 MiB como máximo.
3. **Confirma** al final. En ese momento el servidor junta las partes, **vuelve a calcular
   la firma del archivo completo** y la compara con la anunciada.
4. **Se crea una revisión**: un objeto nuevo, cerrado, en el almacenamiento.
5. La base de datos mueve el puntero "revisión actual" del artefacto hacia la nueva.
6. El visor ya muestra lo nuevo. Lo viejo sigue existiendo.

Si el agente manda algo chico (menos de 1 MiB de texto), hay un atajo: una sola llamada
que hace todo de una vez.

**Lo importante:** el servidor no guarda "el artefacto". Guarda **revisiones**, y el
artefacto es una fila que apunta a la última. Las partes de una subida son temporales: si
no se confirma en 60 minutos, se descartan.

Ese camino es correcto **para HTML**. Para Markdown tiene un costo que se explica en las
deudas: no existe "crear el documento dentro del producto", solo subir un archivo.

### 2.2 Qué es una revisión, y por qué nunca se toca

Una revisión es un archivo **inmutable**: bytes + tamaño + firma. Nunca se edita.
"Cambiar el artefacto" significa **agregar otra revisión y mover el puntero**.

Cuatro consecuencias que no son obvias:

- **No hay deduplicación.** Si subís dos veces el mismo contenido, son dos revisiones y dos
  copias en el almacenamiento. Fue una decisión deliberada.
- **Restaurar no es rebobinar.** Restaurar la revisión 3 crea la revisión 8 con el
  contenido de la 3. El historial nunca retrocede, siempre crece.
- **Cada revisión se identifica por su contenido.** Si alguien cambia un byte, es otro
  objeto, con otra firma. Eso permite detectar corrupción: el servidor vuelve a calcular
  la firma cada vez que sirve algo y se niega a servir si no coincide.
- **Cambiar una letra cuesta el documento entero.** No hay operaciones: el guardado actual
  reenvía el documento completo y crea otra copia. Con texto se paga en kilobytes; con
  cualquier documento grande, en segundos y en almacenamiento.

### 2.3 Cómo se lee un artefacto

El servidor **no sirve archivos**. Cada request de visor hace este trabajo:

1. Resolver quién sos y si podés verlo (dueño, invitado con permiso, o token de enlace
   público).
2. Leer los bytes desde el almacenamiento.
3. Verificar la firma.
4. **Construir** una página del servidor: el contenido va adentro de un marco aislado.

Por eso la URL que ves no es el archivo. Es una vista.

**Detalle técnico — el aislamiento.** El contenido se escapa y se inyecta en el atributo
`srcdoc` de un `<iframe sandbox="allow-scripts">`, con una política de contenido heredada
del padre que arranca en `default-src 'none'`. Ese marco tiene un **origen opaco**: puede
ejecutar JavaScript, pero no tiene `localStorage`, no puede pedir nada a la red, no puede
cargar imágenes ni fuentes externas. Es el precio de que un HTML de un agente nunca pueda
tocar la aplicación. Markdown tiene otro régimen: no se enmarca, se renderiza en la propia
página con HTML crudo deshabilitado, y sí puede mostrar imágenes.

**Consecuencia aritmética:** un artefacto HTML no puede mostrar imágenes externas ni embebidas como
`data:`, porque el marco solo habilita el propio origen (`img-src 'self'`) y hasta F4 no existía
ningún lugar donde alojar un binario. No es un fallo de render: es el aislamiento funcionando. Con la
llegada de la vía de assets (F4) el canvas sí muestra imágenes, y lo hace con una política que
nombra **un solo origen**, el de la instancia, nunca un tercero.

El visor del host respeta esa misma política. Cuando el agente abre un canvas o un deck en la
conversación, el visor pide el documento ya renderizado —el mismo que sirve esta página— por una
llamada proxy, y el marco que lo dibuja nombra **ese único origen** para las imágenes: el de la
instancia. Una imagen que el artefacto no posee se dibuja como marcador con su digest, nunca desde
un tercero. Si la instancia no tiene un origen utilizable, el marco no nombra ningún origen.

### 2.4 Quién puede ver y quién puede tocar

| Quién                            | Cómo se identifica                                            | Qué puede                               |
| -------------------------------- | ------------------------------------------------------------- | --------------------------------------- |
| Dueño                            | Sesión del navegador o token de agente                        | Todo                                    |
| Invitado `reader`                | Sesión del navegador                                          | Ver                                     |
| Invitado `editor`                | Sesión del navegador                                          | Ver y editar el documento               |
| Invitado `commenter`             | Sesión del navegador                                          | Ver y comentar                          |
| Cualquiera con el enlace público | Token secreto en la URL                                       | Ver (el dueño decide si ve comentarios) |
| Agente                           | Token OAuth con permisos `artifacts:read` / `artifacts:write` | Según el permiso                        |

Detalle que importa: **los agentes ven el artefacto como si fueran el dueño**. Los permisos
de invitados existen, pero el camino de los agentes los ignora.

### 2.5 Cómo se edita (y por qué solo Markdown)

Markdown se edita en el navegador. El editor guarda solo, con dos salvaguardas:

- **Si alguien más guardó mientras escribías, tu guardado se rechaza** y te avisa. No hay
  mezcla: no se fusionan dos versiones, se rechaza la que llega tarde.
- Mientras editás, el editor consulta cada tanto si hay una versión nueva, y te deja
  elegir entre quedarte con la tuya o traer la del otro.

HTML no se edita en el navegador, y por decisión de producto no se va a editar: un HTML se
reemplaza, solo lo produce un agente.

Como no hay estado vivo del lado del servidor, **no se ven las ediciones en tiempo real**:
se ve "hay una versión nueva" cada ocho segundos. Es la deuda que resuelve el borrador.

### 2.6 Cómo funcionan los comentarios

Un comentario no se guarda como "comentario en este artefacto". Se guarda **anclado a un
lugar del documento**:

- En Markdown, a un rango de texto concreto (línea y columna de origen, más el texto
  citado), así se puede detectar si el texto cambió y marcarlo como desactualizado.
- En HTML, a un elemento identificado por un selector, o a un punto de la página.

El servidor revalida el ancla contra el contenido vivo antes de aceptarla. Un ancla que ya
no corresponde se rechaza.

**`board-point` se entregó en F5 y `slide-point` sigue esperando su tipo.** El ancla nombra el marco,
el nodo y un punto **normalizado dentro del nodo**, que es lo que hacía falta: un punto suelto no
decía a qué nodo pertenecía y se despegaba en cuanto alguien movía la tarjeta. El servidor la resuelve
contra la escena viva antes de guardarla, y un hilo cuyo nodo desapareció se lista como huérfano en
vez de dibujarse en una posición vieja. `slide-point` conserva la misma forma y espera a que exista el
tipo deck.

### 2.7 Qué pasa al borrar

Se marca como borrado, se corta el acceso y se intentan borrar los objetos de sus
revisiones. Las filas de metadatos sobreviven. Además hay una limpieza diaria que recorre
el almacenamiento y borra objetos que ninguna fila reclama.

**Las tres reglas de oro del modelo actual:**

1. **El servidor desconfía de lo que le mandan** y verifica cada byte que sirve.
2. **Una revisión es un archivo cerrado**; cambiar es agregar, nunca modificar.
3. **Un artefacto es un documento entero**, sin partes con identidad propia adentro.

---

### 2.8 Artboards vivos: un frame que apunta a una página publicada

Un frame de un Diseño puede mostrar una página HTML existente en lugar de nodos propios. La
referencia vive en el frame y no copia bytes:

```json
{
  "id": "propuesta-a",
  "name": "Propuesta A",
  "x": 0,
  "y": 0,
  "w": 390,
  "h": 640,
  "nodes": [],
  "source": { "artifactId": "<página>", "revisionId": "<revisión elegida>", "mode": "fluid" }
}
```

Decisiones que sostienen la entrega:

- **La revisión está fijada.** Publicar una revisión nueva del origen no cambia el artboard. La
  actualización es explícita, por artboard: `update_frame` con el `revisionId` nuevo, desde el botón
  “Update to latest revision” del editor (confirmado, y publica el Diseño) o desde `scene_apply`.
- **El permiso se revalida al abrir el Diseño.** `apps/api/src/viewer/artboards.ts` resuelve cada
  origen con el viewer efectivo (`readableArtifactPredicate`) y devuelve `ready`, `forbidden`,
  `missing`, `not_html` o `too_large`. Vincular no escribe ACLs: quien no puede leer el origen ve
  “This proposal is not available to you.” y ningún byte. Un viewer público o anónimo nunca recibe
  contenido del origen.
- **El contenido se sirve inline, sellado y sin ampliar accesos.** `views/scene.ts` compone un
  `iframe` sandbox con `data:` (límite `ARTBOARD_MAX_INLINE_BYTES`, 1 MiB) resuelto del lado del
  servidor; leer una revisión histórica del propio Diseño es una ruta aparte (sección 2.11) que
  revalida el acceso al Diseño y nunca entrega bytes de un origen ajeno. Un documento
  `data:` no hereda la CSP del padre, así que `withDocumentPolicy` (misma `DOCUMENT_CSP` que usa la
  página HTML autónoma) inyecta el `<meta http-equiv="content-security-policy">` después del doctype
  y dentro del `<head>` cuando existe, tolerando BOM y espacios. Sin red, sin frames y sin eval: una
  página que pide recursos externos los pierde dentro del Diseño, a cambio de contenido sellado.
  Funciona igual en el visor web y en MCP Apps, donde `artifact_get_scene` resuelve para el usuario
  que pregunta.
- **El wrapper de la escena también decide.** El documento de la escena viaja en un `iframe`
  `srcdoc`, y un `srcdoc` hereda la política del header de la respuesta: un `<meta>` interno nunca la
  amplía. Por eso `views/scene.ts` informa `frames` junto con el documento —`artboards` cuando la
  página emite frames de artboards, `shell` cuando no— y el header de una escena con artboards HTML
  declara `frame-src 'self' data:`; Markdown, HTML normal, Diseños sin artboards, imágenes y
  comentarios conservan `frame-src 'self'`. El comparador de versiones hace lo mismo con sus dos
  paneles, también `srcdoc`. La entrega sellada (`DELIVERY_DOCUMENT_CSP`) no cambia: se sirve como
  archivo y lleva su propia política en el `<meta>`.
- **Fijo o fluido.** `mode: "fixed"` dibuja la página al ancho del frame; `mode: "fluid"` la
  reacomoda en 390 o 1280 dentro de la misma caja del canvas, sin escalarla como imagen. El frame
  conserva `x/y/w/h` como geometría del canvas y no admite nodos sueltos.
- **Página autónoma intacta.** El origen mantiene su visor y su enlace; incorporarlo no lo modifica.
- **MCP.** `add_frame`/`update_frame` aceptan `source` (y `source: null` lo quita); `scene_apply`
  responde `url` con el enlace absoluto al Diseño; `scene_read` devuelve `source` y `sourceState`
  (revisión fijada, estado y última revisión). La comparación en vivo ocurre en el visor del Diseño.
- **El editor dibuja el artboard, no una ficha.** La tarjeta del canvas pide el HTML ya sellado al
  mismo endpoint que el selector de elementos (`GET /api/artifacts/:id/frames/:frameId/pick`) y lo
  muestra dentro de un `iframe` con `sandbox="allow-scripts"` sin `allow-same-origin` y
  `referrer-policy: no-referrer`, que toma el ancho y el alto del frame. El HTML no se inyecta en el
  DOM del padre y la tarjeta no pone ningún control encima del artboard.
- **Encabezado del artboard.** Arriba de cada artboard hay un encabezado (`ArtboardHeader`) con el
  nombre (y un candado si está bloqueado) a la izquierda y, a la derecha, `Interact`, `Focus`,
  `Play` y un menú ⋯ con bloquear posición, mover a otra página y exportar PNG (que selecciona el
  artboard y abre su inspector). Las acciones aparecen al pasar el cursor, con el artboard
  seleccionado o en modo Interact. El encabezado se escala con la inversa del zoom, así que mide lo
  mismo en pantalla con cualquier zoom, y todos sus colores salen de los tokens. Cada acción tiene
  tooltip.
- **Interact: el artboard real, sin perder el canvas.** Por defecto el `iframe` y su contenedor
  llevan `pointer-events: none` y `tabIndex: -1`, así que el puntero, la rueda y el zoom siguen
  siendo del canvas y un click en el cuerpo del artboard sigue seleccionando y arrastrando el
  frame. `Interact` activa un solo artboard a la vez (`artboard-interaction.ts`: `interactionToggle`
  guarda artboard y página) y le devuelve el puntero y el teclado: el `iframe` pasa a
  `pointer-events: auto` y a `tabIndex: 0`, y deja de arrastrar el frame —el contenedor corta el
  `pointerdown` en vez de usarlo como manija—. Abrir `Interact` selecciona el artboard que entra
  (`showFrame`), así que el activo y el inspector siguen al artboard que recibe los eventos y no al
  que estaba seleccionado: entrar desde un frame que no era el activo deja ese frame activo y vivo,
  y no remonta su `iframe` —el preview se guarda por frame, no por frame activo—. El modo se sale
  con el mismo control del encabezado, ya rotulado **Back to editing**, con el banner del canvas
  («Interacting with …» y **Back to editing**, con Esc en su tooltip),
  con `Escape` —también con el foco dentro del `iframe`—, al pulsar cualquier otro artboard
  (`selectionLeavesInteraction`) y al cambiar de artboard o de página (`interactionHeldOn`). Un
  solo effect lo sostiene o lo cierra; ninguno lo vuelve a abrir. Dentro del `iframe`, el puente
  interior escucha `keydown` en burbuja y, si el HTML del artboard no consumió la tecla
  (`defaultPrevented`) ni hay texto en edición, envía `artboard:escape` por el canal con nonce; el
  editor lo acepta sólo de ese frame y lo trata como un Escape propio. El banner vive arriba del
  canvas, fuera de la superficie que el paneo y el zoom transforman, así que el encabezado del
  artboard puede quedar fuera de pantalla sin dejar a nadie sin salida. Cambiar
  de modo no reescribe `srcDoc` ni remonta el `iframe`: solo cambian `data-interactive`, `tabIndex`
  y la clase, así que el documento no se recarga ni se trunca. El sandbox, el `referrerPolicy` y la
  CSP no cambian.
  La tarjeta vuelve a pedir el HTML cuando la escena guarda: la identidad del frame no cambia aunque
  cambien el HTML o sus overrides, así que la clave del preview es frame + referencia + overrides +
  `seq` confirmado.
- **El documento del editor es una proyección explícita.** `editorSceneOf`
  (`apps/api/src/viewer/editor-scene.ts`) entrega los frames con la forma v1 —`source` y `overrides`,
  nunca `html`— dentro de un sobre `formatVersion: 1`, y usa el digest SHA-256 del HTML como
  `source.revisionId` y como `overrides.sourceRevisionId`, que es la misma identidad que usan el pick
  y los overrides. Por eso el cliente lee ese documento con `readEditorScene`, que acepta un
  `revisionId` UUID o un digest; la validación de lo persistido no se relaja: `validateScene` sigue
  exigiendo UUID y `validateSceneV2` sigue exigiendo `html`. El guardado devuelve el documento con
  `editorTargetOf`, que recompone `html` desde el borrador guardado, así que mover un artboard
  conserva su HTML y su digest.

### 2.9 Focus, Play y navegación conectada

**Tres modos del mismo documento.** `Canvas` es la vista general; `Focus` llena la vista con un
artboard a 390 o 1280; `Play` recorre el prototipo. No son documentos distintos: el servidor solo
elige el modo inicial y el resto lo cambia el controlador del documento en la misma página, así que
volver al canvas restaura el paneo, el zoom y la selección sin guardar nada.

**El enlace profundo vive en la URL del visor.**

```
/artifact/<design>?frame=<frameId>&view=focus&width=390
/artifact/<design>?frame=<frameId>&view=play&width=1280
```

`parseSceneLink` valida `view` (`focus` o `play`), `width` (390 o 1280) y `frame` (no vacío, sin
caracteres de control, hasta 200 caracteres) en `packages/domain/src/scene-link.ts`. `sceneLinkGap`
comprueba el target contra la escena: un `frame` o una `page` que el Diseño no tiene, o un valor mal
formado, responden 404 con su propia vista y **no** caen al canvas ni muestran otro contenido; un
`view` desconocido o un `width` no soportado se normalizan al canvas, y `play` exige que el frame sea
un artboard vivo (`frameArtboardModeOf`: un `source` v1 o un `html` v2 dentro de la escena; un frame
de nodos no lo es). Las dos rutas del visor (`/artifact/:id` y el enlace compartido `/share/:token`)
usan el mismo plan, así que el enlace de Focus y Play respeta los permisos que ya aplicaba cada ruta y
un lector sin acceso al origen sigue viendo el estado no disponible.

**Qué dibuja cada modo.** `views/scene.ts` recibe el plan y compone el documento: en `focus` el
artboard pedido lleva `data-scene-active`, la caja y el `iframe` se ajustan al ancho elegido y la
barra ofrece 390/1280 y «Back to canvas» —un artboard `fixed` conserva el ancho con el que se
escribió, porque ese es su contrato—; en `play` no se emite barra, ni nombre de frame, ni índice,
ni herramientas, ni pines, y el control de salida es el único control del contenedor. Los demás
frames siguen en el documento —ocultos— para que una conexión pueda alcanzarlos. La política y el
sandbox no cambian: `frame-src data:` solo cuando hay artboards, `sandbox="allow-scripts"` y el
documento sellado con su propio `<meta>` de CSP.

**Contrato de navegación.** El HTML sellado no puede navegar ni leer el padre, así que la conexión
es un mensaje al contenedor con vocabulario cerrado:

```js
parent.postMessage(
  { channel: "artiflow-play", version: 1, kind: "navigate", frame: "<frameId>", state: { plan: "pro" } },
  "*",
);
```

El contenedor (`views/canvas-controller.ts`) acepta el mensaje solo si llega en Play, desde el
`contentWindow` del artboard que se está usando (el origen es opaco: `event.source` es la identidad),
con la forma exacta, y si `frame` es otro frame del **mismo** Diseño que además es un artboard. Si
algo falla, no hay efecto: ni cambio de pantalla, ni movimiento de la vista, ni mensaje entregado. El
destino recibe `{ channel, version, kind: "enter", frame, state }`. No se aceptan URLs, ni destinos
de otro Diseño, ni navegación del top.

**Estado entre pantallas.** El camino mínimo es el que el flujo declara: `state` viaja en el mensaje
de navegación (objeto JSON de hasta 2048 caracteres) y llega solo a la pantalla destino. Un flujo que
necesita recordar algo durante todo el recorrido se escribe como un solo artboard. No hay
almacenamiento de estado por pantalla ni backend nuevo.

**Permisos y límites.** El enlace de Play no reemplaza la revalidación de acceso al origen: un lector
sin permiso ve «This proposal is not available to you.» también en Play, y el contenedor no entrega
estado a un artboard no disponible. Quedan fuera de Play: comentarios y pedidos de cambio,
edición directa, páginas internas y componentes. Comparar revisiones y compartir una versión fija
viven en el visor (Canvas y Focus), no en Play.

### 2.10 Pedir un cambio desde un artboard vivo

En el visor del Diseño (Canvas y Focus, nunca Play) cada artboard legible lleva una bridge inyectada
con el mismo contrato de mensajes que los comentarios de HTML. El iframe sigue sellado con origen
opaco y sin acceso al padre: su HTML solo puede proponer una selección (`select`), nunca abrir una
solicitud ni obtener permisos. La persona confirma.

Con la selección, el contenedor arma una referencia portable: Diseño, artboard, revisión fijada del
source, elemento o punto normalizado y el pedido de la persona. La referencia separa de forma
explícita qué es selección, qué es pedido de la persona y qué es contenido del artifact —dato, nunca
instrucción— y no incluye tokens, cookies, DOM ni datos de otros artifacts.

La solicitud se guarda como comentario raíz con ancla `artboard-point`, atada al frame y a la revisión
fijada del source; el servidor revalida ambas y que el source sea legible antes de escribir, sin leer
sus bytes. Al volver al mismo artboard el hilo sigue visible como pin dentro del artboard y como ficha
en el panel. El estado se deriva siempre de evidencia y solo se muestran los dos que el producto
puede probar: **pendiente** mientras el target siga fijando la revisión de la solicitud, y **target
cambiado** cuando el frame pasó a fijar otra revisión; un source ilegible se muestra como **no
disponible** y un guardado fallido se informa como error, nunca como publicado. «Aplicado» o
«publicado» exigiría evidencia de la edición del agente y del estado de publicación de la última
revisión, y no se promete hasta que exista. Comentar no concede editar ni publicar, y quien no puede
leer el source ve el estado no disponible, sin referencia.

### 2.11 Revisar, comparar, volver y compartir una versión

Un Diseño acumula revisiones inmutables; la persona necesita poder recorrerlas sin tocar la actual.

- **Abrir una revisión.** `GET /artifact/:id?revision=<revisionId>` resuelve la revisión contra el
  artifact _y_ contra el acceso vigente (`readableArtifactPredicate`). Una revisión inexistente, de
  otro artifact o de un Diseño que ya no se puede leer responde 404: nunca se cae a la última
  publicación. La página se sella con el número y la fecha de esa revisión, avisa cuál es la última y
  no monta el sondeo de refresco, así que no cambia si alguien publica mientras se lee. **Una
  revisión pedida es siempre una revisión fijada**, incluso cuando el id pedido es el de la
  publicación actual: esa URL no sondea ni cambia cuando aparece otra publicación.
- **Elegir cuál mirar.** El visor ofrece las últimas 25 revisiones (y dice cuántas quedan atrás) con
  enlace a cada una y a la comparación contra la actual. La lista la sirve el mismo historial que ya
  usa `GET /api/artifacts/:id/revisions`.
- **Comparar.** `GET /artifact/:id/compare?from=<A>&to=<B>&frame=<artboard>` dibuja el mismo artboard
  de A y de B lado a lado, cada lado rotulado con su letra, su número de revisión y su fecha. No hay
  diff de texto: se comparan los artboards vivos. Si el frame no existe en ambas revisiones, 404.
- **Volver.** `POST /api/artifacts/:id/revisions/:revisionId/restore` reutiliza `restoreDocument`:
  escribe una operación `replace_scene` (o `replace_document`) y un snapshot **nuevo**, con el
  historial intacto. Exige `expectedRevisionId`; si la revisión publicada cambió, responde 409 con
  `currentRevisionId` y `currentSeq` y no escribe nada. También rechaza (`restore_pending_changes`)
  cuando el borrador tiene cambios sin publicar, porque el restore los descartaría.
- **Compartir fijo o al día.** `artifactPublicLinks.pinnedRevisionId` (nullable) decide qué muestra
  un enlace público. Sin pin, el enlace sigue la última publicación. Con pin, `/share/:token` sirve
  esa revisión incluso después de publicar otra, la anuncia como «Pinned to version N» y no cae a la
  última si el pin deja de resolver (404). Revocar el enlace lo corta; el pin no concede permisos
  nuevos porque el enlace solo muestra el artifact que ya autorizaba. Dos límites, explícitos:
  un enlace fijado **no monta comentarios** (la opción `showComments` solo aplica a los enlaces que
  siguen la última publicación, y `/share/:token/comments` responde 404 para un enlace fijado);
  y el alcance de un enlace **no se edita**: `PATCH` solo cambia `showComments`, así que cambiar de
  «última» a «fija» (o al revés) exige crear otro enlace, y rotar conserva `pinnedRevisionId`, de
  modo que un enlace fijado rotado sigue fijado.

**Borrador y publicado.** El Diseño sí tiene un borrador real (`documentDrafts.seq` frente a
`artifacts.publishedSeq`): es lo que el canvas edita y publica. Esa distinción vive en dos lugares y
en ninguno más: la etiqueta de publicación del visor (número y fecha de la versión que se está
mirando, y si es la última) y el chip del canvas («Published · vN» o «Unpublished changes ·
published vN»). El visor **no** avisa de cambios sin publicar: mostrar ese aviso exigiría leer el
borrador en cada visita y el único lector que puede actuar sobre él es quien ya tiene el canvas
abierto con el chip. No se inventa un borrador en el visor ni se presenta un borrador como publicado.

### 2.12 Páginas, notas, guías y bloqueo

Un Diseño grande necesita orden sin tocar la geometría ni el prototipo. Cuatro piezas opcionales del
scene lo resuelven, y un documento que no las declara se comporta exactamente como antes:

- **Páginas de diseño.** `scene.pages` es una lista ordenada de `{id, name}` (hasta 40). Un frame
  declara `page` y un nodo suelto declara `page`; los ids comparten el espacio del scene, así que una
  página nunca reutiliza el id de un frame o de un nodo. El contenido sin `page` pertenece a la
  primera página declarada, de modo que agregar páginas a un Diseño existente no esconde nada. Una
  página de diseño es una sección del mismo Diseño, no una página HTML autónoma. En el editor, el
  panel **Pages** del ángulo superior izquierdo es la única lista de páginas: marca la activa en un
  tono neutro (el acento queda para la selección en el lienzo) y crea una nueva. Cada fila tiene, al
  pasar el cursor, un menú ⋯ con Rename, Move up, Move down y Delete page; un doble clic renombra en
  el lugar (Enter confirma, Esc cancela). Eliminar respeta las reglas del formato: se deshabilita
  para una página con contenido y para la última página de un Diseño v2, y el menú dice por qué.
  Debajo, **Layers** es una sección plegable con las capas del artboard activo, las notas del
  lienzo y el árbol de elementos del artboard; sólo aparece cuando hay algo que listar, y el panel
  nunca lista todos los frames. Bloquear un artboard y moverlo a otra página viven en su encabezado
  y en su inspector. Las guías
  son un menú de vista junto al botón `?`: elegir el tipo que declara el Diseño y mostrarlas u
  ocultarlas son dos decisiones separadas. En el visor, el
  enlace acepta `?page=<id>`, la vista general dibuja solo esa página y ofrece un conmutador; sin
  `pages`, se ve el lienzo único de siempre. Una página pedida que no existe no cae a la primera:
  el visor responde 404 y, si el documento se renderiza igual, muestra «This design page is not
  available» sin dibujar frames ni notas de otra página. `remove_page` rechaza con `page_not_empty`
  una página que todavía tiene frames o notas, incluida la primera mientras su contenido siga sin
  `page` explícito: re-alojar ese contenido implícito exige nombrarlo antes.
- **Notas y títulos de conjunto.** Un nodo del nivel lienzo declara `annotation`: `kind` es `title` o
  `note`, y `targets` nombra los frames que explica. Un `title` siempre apunta a dos o más
  artboards; una `note` puede apuntar a cualquiera, incluso a ninguno. Una anotación nunca vive
  dentro de un frame y nunca aparece en Focus ni en Play: es material de trabajo, no del prototipo.
  Borrar un frame que un título explica se rechaza con `invalid_annotation` hasta que el título se
  reapunte a otros frames; el motor no poda los targets en silencio. Hoy el canvas no ofrece
  controles para crear o editar anotaciones: se crean y editan por MCP con `add_canvas_node` y
  `update_canvas_node`, y la persona solo las mueve con el gesto normal del lienzo.
- **Guías.** `scene.guides` declara `kind` (`columns`, `rows` o `grid`), `count` (1–24), `gutter`,
  `margin` y `color` opcionales. Las guías son un overlay que el visor dibuja encima de la superficie
  y que se muestra u oculta; no cambian la geometría de ningún nodo y no salen en Focus, Play ni en
  una exportación futura.
- **Bloqueo.** Un frame declara `locked: true` para impedir que se mueva o se borre por error.
  El motor de operaciones compara el estado final de cada frame bloqueado con el de la escena base:
  si cambió su posición, tamaño, nombre, `source` o la forma de sus nodos (ids, tipos y geometría, o
  su orden), o si desapareció, rechaza **el lote completo** con `frame_locked` y su `frameId`, sin
  escribir. La regla vale para cualquier lote —incluido `replace_scene`— y por lo tanto también para
  el guardado del canvas y para las rutas HTTP y MCP que usan el mismo motor. El texto, el color y el
  estilo de los nodos siguen editables, y asignar el frame a otra página no es un cambio protegido.
  Desbloquear es explícito: `update_frame` con `locked: false` se acepta, pero mover o borrar exige
  un lote posterior, porque un mismo lote que desbloquea y mueve se rechaza (`frame_locked`). Un
  `replace_scene` que copia el documento sin tocar el frame bloqueado se acepta.

Las cuatro piezas viajan en el modelo de escena: las operaciones `add_page`, `update_page`,
`remove_page` y `reorder_page` administran páginas, los patches de frame y de nodo suelto llevan
`page`, `annotation` y `locked`, y `scene_outline` informa `pageCount`, `pages` y `guides`. Un
cliente que no conoce estos campos sigue leyendo el documento: son opcionales, se conservan los
campos desconocidos y la validación rechaza con un motivo nombrado (`page_limit`, `unknown_page`,
`invalid_annotation`, `invalid_guides`, `frame_locked`, `page_not_empty`) en vez de fallar en
silencio.

### 2.13 Editar un artboard vivo sin tocar su HTML

El HTML de un artboard es un artefacto inmutable: una edición visual nunca reescribe sus bytes ni
mueve su revisión. Lo que se edita se guarda como **overrides del Diseño**, al lado del frame, y se
aplica al renderizar dentro del iframe sellado. La página autónoma del `source` queda idéntica byte
por byte.

- **Dónde viven.** Un frame con `source` puede declarar `overrides`: `sourceRevisionId` (la revisión
  del `source` sobre la que se editó) y `entries`, una lista de hasta 40 overrides. Un frame sin
  `source` no los acepta: sin artboard vivo no hay nada que sobreescribir, y la validación responde
  `invalid_override`.
- **Quién los escribe.** El editor ya no ofrece un formulario propio para crearlos: el editor de
  overrides (selector, texto, variante y el diálogo para elegir elemento) se retiró porque duplicaba
  la edición interior del §16. Los overrides que ya están guardados se conservan, se validan y se
  siguen aplicando al renderizar en el editor y en el visor, y el endpoint `pick` sigue sirviendo la
  página sellada del artboard que usa la vista previa. **Ni Focus ni Play** muestran controles de
  edición.
- **Qué localizadores se aceptan.** Tres formas, las mismas que resuelve el puente: `#id` con un
  identificador que no necesite escapes, un único selector de atributo (`[data-block="hero"]`,
  `[data-testid="cta"]`) o el texto del elemento como pista. Cualquier otro selector (`.cta`,
  `#a .b`, combinadores) se rechaza con `invalid_override` y el editor lo muestra como no editable:
  se prefiere no guardar nada a guardar una edición que el artboard no puede aplicar.
- **Cómo se identifica un elemento.** Cada entrada lleva ese localizador — `selector` o `textHint` —
  más `key`, la clave estable derivada de él (`node:<selector>` o `text:<hint>`). La clave se guarda
  y se valida: si no coincide con el localizador, el documento se rechaza. Dos entradas con la misma
  clave en un frame también. Un localizador vacío no es editable.
- **Qué se puede cambiar.** `text` (hasta 400 caracteres, nunca vacío) y cuatro propiedades de
  estilo: `color`, `fontSize` (6–200), `align` (`left`, `center`, `right`) y `spacing` (0–96,
  espaciado entre letras). Cualquier otra propiedad se rechaza con `unsupported_property` en vez de
  guardarse sin efecto. `color` se valida contra hexadecimal, `rgb()`/`hsl()` y un puñado de
  palabras: una cadena que pudiera escapar del atributo `style` no entra. El editor no emite un
  valor vacío ni fuera de rango: muestra el campo en error, nombra el campo y conserva el valor
  anterior, así que la escena local nunca queda inválida y el guardado no se traba.
- **Variantes.** `variant` es un ajuste comprensible que agrupa varios valores: `compact`,
  `comfortable` y `spacious` mueven tamaño y espaciado juntos; `warm` y `cool` mueven el color de
  acento. La variante aporta valores por defecto y el estilo explícito de cada entrada gana. Como el
  ajuste vive en el frame, probar `spacious` en la propuesta B no cambia la A. Una variante no tiene
  nada que recolorear mientras el frame no tenga al menos una entrada, así que el control queda
  deshabilitado con esa explicación en vez de aceptar una elección sin efecto.
- **Cómo se aplica.** El visor inyecta un script en el mismo iframe sellado del artboard: resuelve el
  elemento con el localizador, reemplaza el texto y escribe solo las cuatro propiedades permitidas.
  El script revalida cada valor antes de escribirlo y no concede red ni acceso al padre. No cambia el
  sandbox (`allow-scripts`). Un elemento que ya no está no se inventa: el override queda guardado,
  el visor simplemente no lo aplica y el editor sigue mostrando el localizador para que la persona lo
  quite o lo reemplace. No hay un estado "no editable" por elemento: lo que se muestra como no
  editable es el localizador que el resolver no puede usar, y por eso no se guarda.
- **Qué pasa si el `source` cambia de revisión.** Política elegida: los overrides **se conservan y se
  marcan obsoletos**; no se aplican ni se borran. Si `source.revisionId` deja de coincidir con
  `sourceRevisionId`, el frame queda en estado `stale`, el visor no inyecta el script y el editor
  avisa que el HTML cambió. El rebind es explícito: sólo cuando la persona **cambia de forma
  deliberada un elemento que ya estaba editado** (texto, color, tamaño, alineación o espaciado
  distinto), o agrega uno nuevo, las entradas guardadas se atan de nuevo a la revisión que está en
  pantalla. Un parche que no cambia ningún valor, o que nombra un elemento que la propuesta no tiene,
  no es una edición: no persiste, no ensucia el historial de deshacer y **nunca** rebindea.
- **Bloqueo.** `locked` protege lo que no debe moverse: un frame bloqueado sigue rechazando `x`, `y`,
  `w`, `h`, el `source` y el borrado con `frame_locked`. El texto y el estilo sí se editan, porque
  cambiar una palabra o un color no altera la propuesta aprobada que se quiso proteger.
- **Focus y Play.** Los overrides se aplican también en Focus y en Play: lo que la persona ajustó es
  parte del diseño que se reproduce, y la variante se ve igual en los tres modos. Ninguno de los dos
  permite editar: el script sólo escribe los valores guardados, no hay controles de edición dentro
  del iframe y el puente de selección del editor no se inyecta en Play.
- **Persistencia y deshacer.** El cliente no inventa operaciones nuevas: el guardado envía la escena
  completa y el servidor la diferencia en `update_frame` con `props.overrides`, con el mismo
  `baseSeq`. Un conflicto de `baseSeq` conserva el trabajo local y lo informa como conflicto. Los
  overrides entran en las instantáneas de deshacer junto con el resto de la escena.

### 2.14 Tokens, componentes y sistema compartido

Un Diseño puede llevar un **sistema de diseño** junto a la escena: tokens y componentes con nombre. El
sistema vive en la escena, no en otra tabla, así que entra en la misma escritura por operaciones, en
las instantáneas de revisión, en el deshacer y en la misma comprobación de permisos que editar un
artboard. Un Diseño sin sistema no cambia ni un byte: la clave no existe y la serialización canónica
sigue siendo la de siempre.

- **Tokens.** Un token es `{ id, kind, name, value }` con `kind` `color`, `font-size` o `spacing` y un
  valor con los mismos límites que un override de elemento (color que el puente acepta, tamaño de 6 a
  200, espaciado de 0 a 96). No hay CSS arbitrario, ni `url()`, ni red: lo que no valida se rechaza
  con `invalid_system` y la ruta exacta. Un diseño admite hasta 60 tokens.
- **Cómo llegan al artboard.** El puente sellado agrega dos cosas al documento que ya inyecta:
  declara los tokens como variables CSS en `:root` (por ejemplo `--af-color-primary:#ff6a2b`) para
  que una página que opte por usarlas siga al sistema, y recibe cada estilo con sus referencias a
  tokens ya resueltas. Una parte del HTML de origen que no menciona la variable no cambia porque
  exista el token; sólo cambia cuando un override o un componente nombra el token. El HTML de origen y
  sus revisiones nunca se reescriben.
- **Referencia a un token.** Dentro de un estilo, un valor puede ser literal (`#ff6a2b`, `18`, `4`) o
  `{ "token": "primary" }`. La escena guarda la referencia, no el valor: cambiar el token alcanza a
  todas las propuestas que lo nombran, sin tocarlas una por una. El editor de elementos muestra el
  valor ya resuelto —el que aplica el artboard— y confirmar el campo sin cambiarlo conserva la
  referencia: sólo un valor literal distinto la reemplaza. Un token que ya no existe no aplica nada
  para ese campo; no se adivina un valor. Borrar un token quita las referencias que deja, igual que
  borrar un componente desata sus instancias, y `danglingTokenRefsOf` informa las que una escena
  guardada todavía nombre, tanto en las propuestas como en las entradas de un componente.
- **Componentes.** Un componente es un preset con nombre: hasta 20 entradas, cada una con un
  localizador (`#hero`, `[data-block="hero"]` o el texto del elemento) y los mismos campos de estilo
  que un override. Se aplica a un artboard atando su id en el frame, con lo que hereda la regla de
  revisión de `source` y el estado obsoleto que ya tenían los overrides. Un componente **no es markup
  compartido**: el puente lo aplica dentro de cada artboard que lo nombra. Sin reescribir el HTML no
  hay otra forma honesta de compartir la pieza, y esta es explícita.
- **Propagación y ajuste local.** Los overrides efectivos de un frame son los de sus componentes, en el
  orden en que se ataron, y encima las entradas locales del frame. Una entrada local del mismo
  elemento gana **propiedad por propiedad**: el ajuste local pisa sólo el text y los campos de estilo
  que fija, y el resto de la entrada del componente sigue aplicándose. Eso define el contrato: cambiar
  el componente común actualiza toda instancia sin ajuste local y, en una que lo tiene, actualiza
  justamente las propiedades que el ajuste no fija. Quitar una entrada local devuelve ese elemento
  entero al común.
- **Registro de uso.** `componentUsageOf` responde, para cada componente, qué propuestas lo aplican
  (`frameId` y nombre), y qué propuestas nombran un componente que el sistema ya no declara. El editor
  lo muestra antes de tocar el común; `scene_system` lo expone por MCP. Borrar un componente desata sus
  instancias en la misma operación, así que no quedan referencias colgadas por ese camino.
- **Sistema vacío, sistema elegido.** El sistema es opcional. Un Diseño se crea desde el agente por MCP
  —se sube el HTML de origen con `artifact_start_upload` / `artifact_commit` y la escena nace vacía—,
  así que el sistema inicial único (`STARTER_DESIGN_SYSTEM`: un token de cada tipo, ningún componente)
  se ofrece en el editor la primera vez que se abre el panel del Diseño recién creado, nunca antes de
  que exista: no hay una pantalla previa de creación en el dashboard que lo ofrezca. No hay catálogo de temas. Un sistema sin tokens ni componentes se guarda
  como ausencia, para no cambiar los bytes de un diseño que no lo usa.
- **Permisos.** Editar el sistema es editar el Diseño: pasa por el mismo `PUT /scene` que exige
  `canEdit`, y por el mismo `scene_apply` que exige el scope de escritura. Un lector recibe `forbidden`
  y no se escribe nada; su panel de sistema abre en sólo lectura.
- **Compatibilidad.** Canvas, Focus, Play, páginas, notas, guías, bloqueo, revisiones, enlaces fijos,
  deck, HTML, Markdown y MCP Apps siguen usando el mismo render: el sistema sólo agrega la declaración
  inerte de variables y estilos ya resueltos en el artboard.

### 2.15 Marcas de entrega y traspaso

Un Diseño no sólo se mira: se entrega. Dos piezas opcionales del scene registran qué se aprueba y con
qué contexto se traspasa, sin tocar la geometría ni el prototipo:

- **Marca por frame.** Un frame declara `delivery`: `approved` o `exploratory`. Es una decisión de
  entrega, no del artboard: no cambia el `source` fijado, no viaja al HTML de origen y no la aplica
  ningún puente. Un frame sin la clave está **sin decidir**, que es distinto de exploratorio: el
  resumen los cuenta por separado en vez de asumir un valor por defecto.
- **Traspaso de la escena.** `scene.delivery` declara `startFrameId` —el frame que el revisor abre
  primero— y `notes`, hasta 2000 caracteres. Esas son las únicas dos claves: una clave desconocida se
  rechaza con `invalid_delivery` y su `property`, en vez de guardarse como campo ignorado.
  `startFrameId` tiene que nombrar un frame de la misma escena **y ese frame tiene que llevar marca**:
  si el frame desaparece en un lote y el traspaso lo sigue nombrando, el motor rechaza **el lote
  completo** con `invalid_delivery` y su `frameId`; si el frame existe pero está sin marcar —o si un
  `update_frame` borra la marca del frame de arranque— rechaza el lote con
  `delivery_start_frame_unmarked` y su `frameId`. `set_scene_delivery` con `null` borra el traspaso,
  y un `notes` vacío no se inventa: el resumen lo omite.
- **Operaciones.** `update_frame` acepta `props.delivery` (`approved`, `exploratory` o `null` para
  borrar la marca) y `set_scene_delivery` guarda o borra el traspaso completo. Las dos se validan en
  el mismo motor de operaciones que el resto del scene, así que un valor inválido, un `startFrameId`
  que no existe o uno que apunta a un frame sin marca rechaza el lote sin escribir nada.
- **Lectura por MCP.** `scene_outline` agrega `delivery` al frame que declara una marca, y el
  traspaso (`startFrameId`, `notes`) con el recuento `tally` de aprobados, exploratorios y sin decidir
  cuando la escena lo declara; `scene_read` repite la marca del frame que se lee. Nada de eso aparece
  en un documento que no lo usa, así que las respuestas anteriores no cambian de forma. La lectura
  sigue exigiendo el scope de lectura y la escritura el de escritura: marcar una entrega es editar el
  Diseño.
- **Resumen portable.** `deliverySummary` y `deliverySummaryText` arman el traspaso como texto
  determinista —título, recuento, frame de arranque, notas, una línea por frame con su decisión y la
  lista de revisiones fijadas— para que el resumen se pueda pegar fuera del producto sin arrastrar la
  escena completa. Las revisiones se listan una vez aunque varios frames fijen la misma.
- **Copia autocontenida.** `GET /api/artifacts/:id/delivery` devuelve, en JSON, el manifiesto y el
  resumen portable del traspaso; `?format=html` devuelve una sola página HTML `attachment` con la
  copia sellada. La copia incluye sólo los frames con marca, en el orden del canvas y contra la
  revisión fijada de cada `source`: cada artboard viaja como `data:text/html;base64` con el sello de
  documento que ya usa el visor (CSP meta, `sandbox="allow-scripts"`, sin `allow-same-origin`), sin
  barra de comentarios, sin puente de selección, sin refresco y sin fuentes ni assets externos, así
  que abre desde un archivo local sin red y sin la instancia. Cada pantalla lleva su nombre, su
  estado aprobado/exploratorio y la marca visible «Starts here» sólo en el frame que `startFrameId`
  nombra y que además está marcado: la copia nunca sustituye el arranque por otra pantalla, y si el
  documento con el que se la arma nombra un inicio que no está en la entrega, la línea de arranque
  dice «no start» y ninguna pantalla se marca. La página agrega las notas del traspaso y el mismo
  texto de `deliverySummaryText`. El manifiesto va
  embebido en un `<script type="application/json">` con `format` (`artiflow.delivery/1`),
  `artifactId`, `title`, `revisionId`, `revisionNumber`, `seq`, `startFrameId`, `notes`, `summary` y,
  por frame, `frameId`, `name`, `status` y `source` con `artifactId`, `revisionId` y `sha256`: nunca
  tokens, cookies ni datos de otros artifacts. El origen público sólo se usa para enlaces de la
  instancia, nunca para el contenido de la copia, y por eso el contenido se resuelve con origen nulo.
  El ancho del artboard sale de la misma función que el canvas (`artboardViewportWidth`): un artboard
  `fixed` conserva el ancho del frame y uno `fluid` se exporta a 1280 CSS px —el viewport por defecto
  del canvas— dentro de una caja del tamaño del frame que hace scroll, así que la copia no reescala
  la propuesta. Si el número de revisión no se conoce, la cabecera dice «Revision unknown» en vez de
  inventar una `v0`, y el manifiesto deja `revisionNumber` en `null`.
- **Sellado y encuadre.** El HTML de la copia lleva su CSP sólo en `meta` porque `frame-ancestors`
  no es una directiva válida ahí (los navegadores la ignoran en `meta`: sólo se aplica como cabecera
  HTTP), y la copia no se sirve para embeberla en terceros sino como `content-disposition:
attachment` para abrirla localmente. El encuadre lo resuelve el `sandbox` del iframe, no la CSP de
  la página: la copia no declara `frame-ancestors` y no se promete como widget embebible.
- **Permisos de la entrega.** Marcar, fijar el traspaso y exportar exigen `canEdit` del Diseño (dueño
  o editor): las dos rutas de la copia pasan por el mismo guard que `PUT /scene` y un lector o
  commenter recibe `forbidden` (403) sin escribir ni exportar nada. Leer la entrega compartida —las
  marcas en `scene_outline` y `scene_read` y el resumen— sólo exige poder leer el Diseño.
- **Escena guardada inconsistente.** Si el borrador guardado no valida —por ejemplo un traspaso de
  antes de esta regla que nombra un frame sin marca— la exportación no elige otro inicio ni genera
  una copia parcial: responde 409 con `delivery_scene_invalid` y el `reason` que da el motor de
  escena (`delivery_start_frame_unmarked`), en las dos variantes, JSON y HTML.
- **Fuente ilegible.** Si un `source` de un frame incluido no se puede leer para quien exporta, la
  copia no se genera a medias: la ruta responde 409 con `delivery_source_unavailable` y el `frameId`
  que la causó (más el `reason` del resolver: `forbidden`, `missing`, `too_large` o `not_html`), y un
  frame marcado que no es un artboard responde `delivery_frame_not_an_artboard` con su `frameId`. No
  hay camino que devuelva bytes de otro dueño ni una copia silenciosamente incompleta.
- **Compatibilidad.** Los dos campos son opcionales y se conservan como cualquier campo desconocido:
  un documento sin `delivery` se valida, se lee y se renderiza igual que antes, sus respuestas MCP
  conservan la forma anterior y el visor todavía no dibuja la marca.

## 3. Modelo actual y arquitectura actual

### 3.1 DER actual

```mermaid
erDiagram
    user ||--o{ artifacts : "posee"
    user ||--o{ artifactShares : "recibe"
    user ||--o{ artifactComments : "escribe"
    artifacts ||--o{ artifactRevisions : "historial"
    artifacts ||--o{ artifactShares : "comparte"
    artifacts ||--o{ artifactComments : "comenta"
    artifacts ||--o{ artifactPublicLinks : "publica"
    artifactRevisions ||--o{ artifactComments : "ancla en"
    artifactComments ||--o{ artifactComments : "responde"
    artifactPublicLinks ||--o| artifactPublicLinks : "rota desde"
    artifactUploads ||--o{ artifactChunks : "contiene"

    artifacts {
        text id PK
        text ownerId FK
        text title
        text kind "html | markdown"
        text currentRevisionId FK
        int observedSizeBytes
        timestamptz deletedAt
    }
    artifactRevisions {
        text id PK
        text artifactId FK
        int revision UK
        int sizeBytes
        text sha256
        text storageKey
        timestamptz createdAt
    }
    artifactUploads {
        text id PK
        text ownerId FK
        int declaredSizeBytes
        text declaredSha256
        text status "open | complete | aborted"
        timestamptz expiresAt
    }
    artifactChunks {
        text id PK
        text uploadId FK
        int chunkIndex UK
        int sizeBytes
        text sha256
    }
    artifactShares {
        uuid id PK
        text artifactId FK
        text sharedWithUserId FK
        text grantedByUserId FK
        text role "reader | editor | commenter"
    }
    artifactPublicLinks {
        uuid id PK
        text artifactId FK
        text tokenHash UK
        boolean showComments
        timestamptz revokedAt
        uuid rotatedFromId FK
    }
    artifactComments {
        uuid id PK
        text artifactId FK
        text authorId FK
        uuid parentId FK
        jsonb anchor
        text revisionId FK
        text body
        timestamptz resolvedAt
    }
```

### 3.2 Qué dice el modelo actual, en seis frases

1. **Un artefacto es una fila con un tipo y un puntero** a su revisión publicada
   (`artifacts.currentRevisionId`). El contenido no está en la base.
2. **El contenido vive en revisiones inmutables**: cada una es un objeto en el
   almacenamiento con su firma (`sha256`), y nada las edita nunca.
3. **Subir y publicar son dos cosas.** `artifactUploads` y `artifactChunks` son una sesión
   temporal que no conoce ningún artefacto; recién al confirmar se verifica la firma y nace
   una revisión.
4. **Los permisos cuelgan del artefacto, no del tipo**: dueño, invitados con rol y enlaces
   públicos con token hasheado.
5. **Los comentarios son hilos con un ancla libre** (`jsonb`), cuyo `kind` está validado por
   un CHECK, y que recuerdan sobre qué revisión se hicieron.
6. **No hay ninguna tabla de partes.** Ni bloques, ni nodos, ni operaciones, ni assets. El
   artefacto es un bloque de bytes sin estructura interna.

### 3.3 Arquitectura actual

```mermaid
flowchart TB
    subgraph Clientes
        SPA["Dashboard<br/>biblioteca · editor markdown · comentarios"]
        AG["Agente MCP<br/>Claude · Codex · OpenCode"]
        PLUG["Plugin del harness<br/>HTTP /api/v1"]
        PUBV["Visitante de enlace público"]
    end

    subgraph Edge["Proxy mismo origen"]
        PX["Caddy / Vite dev proxy"]
    end

    subgraph API["API (Hono)"]
        AUTH["Auth + OAuth 2.1"]
        MCP["/mcp<br/>12 herramientas JSON"]
        V1["/api/v1<br/>scopes: read · write · comments · shares"]
        HUMAN["Rutas humanas<br/>library · sharing · editing · comments"]
        VIEW["Visores server-side<br/>html.ts · markdown.ts"]
        DOM["Dominio de artefactos<br/>staging · commit · revisions · borrado · GC"]
    end

    PG[("PostgreSQL<br/>metadatos y permisos")]
    S3[("Almacenamiento S3<br/>un objeto por revisión")]

    SPA --> PX
    PUBV --> PX
    AG --> PX
    PLUG --> PX
    PX --> AUTH
    PX --> MCP
    PX --> V1
    PX --> HUMAN
    PX --> VIEW
    MCP --> DOM
    V1 --> HUMAN
    HUMAN --> DOM
    VIEW --> DOM
    DOM --> PG
    DOM --> S3
```

**Lectura.** No hay motor: cada superficie habla con las rutas humanas, y las rutas humanas
hablan directo con la base y el almacenamiento. El visor tiene **dos copias** de la misma
decisión (dueño y enlace público). MCP y `/api/v1` son dos caminos distintos hacia la misma
escritura. Publicar es siempre "objeto nuevo completo", y no hay nada entre el cliente y la
base.

### 3.4 Los cuatro huecos que expone el modelo

| Hueco                  | Consecuencia concreta                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| No hay **operaciones** | Guardar un carácter es escribir otro objeto completo y otra revisión.                                              |
| No hay **borrador**    | El estado vivo de una edición no existe fuera del navegador; si cerrás la pestaña, se pierde.                      |
| No hay **partes**      | No hay a qué anclar un comentario que sobreviva a mover su objetivo; no hay enlace profundo.                       |
| No hay **assets**      | No hay lugar para una imagen; el límite de 16 MiB es el único techo, y las imágenes están prohibidas por política. |

El resto del modelo —permisos, enlaces, comentarios, borrado, barrido— **ya está bien**:
cuelga del artefacto y no del tipo. Es la razón por la que el canvas se agrega como tipo y
no como objeto aparte.

---

## 4. Por qué un canvas no entra en ese molde

Cuatro diferencias, todas funcionales.

**4.1 No es un documento cerrado, es un estado que cambia.** Un HTML es una foto: se publica
y se mira. Un canvas es una mesa de trabajo: alguien mueve un rectángulo, otro cambia un
color, un agente agrega una pantalla. El valor está en la edición, no en la publicación.

**4.2 Tiene partes que la gente necesita señalar.** "Mové este botón 8 píxeles", "comentá esta
tarjeta", "abrí esta pantalla". Todo eso necesita que cada parte tenga un **nombre estable**
que sobreviva a que la muevan, la renombren o la dupliquen. Hoy no existe.

**4.3 Necesita imágenes.** Un canvas sin imágenes no sirve, y hoy no hay ningún lugar donde
guardar un binario asociado a un artefacto.

**4.4 Se navega y se toca.** "Navegable" puede significar dos cosas distintas: **mover la
vista** sobre un plano grande (zoom y desplazamiento) o **recorrer pantallas** dentro de un
mismo artefacto. La primera exige interacción en el cliente; la segunda se resuelve en el
servidor. Elegir una u otra cambia el trabajo por semanas.

**Resuelto y entregado en F3:** las dos cosas. Zoom de rueda y paneo por arrastre, navegación
por teclado, por índice de marcos y por `?frame=<id>` en la URL, y el mismo documento en las
dos rutas del visor y en el enlace público. En el visor de canvas todos los marcos viven sobre
una misma superficie navegable, posicionados por `frame.x`/`frame.y` (con una columna de respaldo
cuando se apilan en el origen); en un deck se muestra una diapositiva por vez.

---

## 5. Las tres deudas de diseño

Las tres son consecuencias de decisiones nuestras, no impedimentos del medio: se arreglan.
El objetivo y el plan para saldarlas están en las secciones 9 a 12.

### Deuda 1 — Nadie sabe qué es un canvas

El sistema decide "qué hacer según el tipo" en **diez lugares distintos**, y cada lugar lo
decide por su cuenta. Hoy eso funciona porque hay dos tipos y el segundo siempre cae en el
`else`. Con un tercero, cada lugar elige distinto y **nadie avisa**:

- la biblioteca lo muestra como si fuera una página HTML;
- la API pública lo presenta como un tipo "desconocido", y entonces el plugin del agente no
  puede actualizarlo: responde "te equivocaste de tipo";
- el visor dentro de Claude lo imprime como texto crudo;
- si un agente publica un archivo `.canvas`, el plugin lo guarda como HTML;
- los dos visores (dueño y enlace público) son **dos copias escritas a mano** de la misma
  decisión, y ya difieren en detalles.

**Detalle técnico.** Agregar el tipo nuevo al contrato produce exactamente **un** error de
compilación y **un** test en rojo. Los otros diez lugares compilan y siguen. En números: 20
archivos deciden por tipo, 25 comparaciones directas, 32 archivos de test mencionan tipos, 3
rompen, y hay 2.394 líneas de visor y comentarios.

**Consecuencia para el producto:** "completamente soportado" no es un estado que hoy se pueda
verificar. Soportar el canvas de verdad empieza por construir el registro, no por agregar el
valor.

### Deuda 2 — Guardar cada cambio como archivo nuevo hace inviable editar

Con texto no se nota. Con un canvas, una sesión de cinco minutos genera del orden de
**doscientas revisiones completas**. Cada una es un objeto nuevo e irrepetible, y el
historial nunca se poda.

Y hay un segundo costo, invisible desde el servidor: **lo que le cuesta al agente**. Si para
cambiar el color de un botón tiene que leer el documento entero y escribirlo entero, cada
edición cuesta el tamaño del documento dos veces. Medido sobre una escena de 200 nodos: unas
16.000 unidades de contexto por edición completa contra unas 1.000 si puede leer y escribir
un pedazo. Dieciséis a treinta veces más caro, y la brecha crece con el tamaño.

### Deuda 3 — Los comentarios y los enlaces necesitan identidad de nodo

Comentar una tarjeta y que el comentario siga pegado a esa tarjeta cuando alguien la mueve,
la renombra o la borra. Compartir un enlace que abra directamente la pantalla de checkout.
Las dos cosas dependen de lo mismo: que cada parte tenga un nombre estable y una regla de qué
pasa cuando desaparece.

Es lo único que está a medio construir: el contrato ya nombra el espacio, y falta la parte
difícil (dibujar el pin, resolverlo, y definir qué pasa cuando el nodo murió).

---

## 6. Qué enseñan los productos que ya lo resolvieron

Se leyó el código de ocho proyectos open source a versiones concretas (Penpot, tldraw y su
servidor de sincronización, Excalidraw y su relay, GrapesJS con su capa para agentes, Puck,
Craft.js, BlockSuite) y la superficie de agente de siete productos más (Notion, Google Docs,
Confluence, Figma, Miro, tldraw, Pitch).

**Lección 1 — El pin se guarda en coordenadas relativas al nodo.** tldraw guarda el comentario
con una posición de 0 a 1 **dentro** del nodo, más el identificador del nodo: por eso
sobrevive a mover y redimensionar. Penpot guarda un punto absoluto relacionado a un marco: si
el marco se mueve, el comentario queda mintiendo.

**Lección 2 — Los comentarios no viajan con el documento.** En tldraw viven fuera del archivo
y se sirven por un canal con su propio permiso. Eso es exactamente el rol `commenter` que
Artiflow ya tiene. Si van adentro, un enlace público los arrastra.

**Lección 3 — El servidor valida y devuelve el resultado real.** tldraw aplica el cambio, lo
vuelve a comparar y responde: aceptado, descartado, o "te lo reescribí así". Google Docs
expone lo mismo con dos modos: "revisión obligatoria" (rechaza) y "revisión destino"
(reaplica). Miro ni siquiera pide sesión: manda un documento con identificadores estables y
**el servidor lo compara contra el tablero vivo y aplica solo las diferencias**.

**Lección 4 — Un número de versión adentro del documento, y leer tolerante.** Los documentos
se abren años después, con la versión de visor que esté desplegada. La regla que funciona:
rellenar faltantes con valores por defecto, preservar lo que no se entiende, y rechazar
explícitamente un documento **más nuevo** que el visor. Lo que no funciona: una migración al
abrir que lance excepción, porque convierte un cambio de esquema en pérdida de datos.

**Lección 5 — Las operaciones son más baratas que el documento, y el reemplazo por texto es la
primitiva que falta.** Notion escribe con `old_str`/`new_str` y avisa por operación cuando no
encontró; Google Docs escribe por rango con un lote atómico; Confluence es la excepción que
guarda el cuerpo entero y por eso no puede editar en vivo sin un borrador compartido.

**Los tres rechazos:**

- **No copiar el patrón "ejecutá este código"** (Penpot, Figma, tldraw lo tienen porque hay
  una persona con el editor abierto). Se detalla en 11.6.
- **No copiar el guardado de proyecto entero sin tipo** (GrapesJS): cada renombre de campo es
  pérdida silenciosa en documentos viejos.
- **No copiar el editor dentro de un iframe del mismo origen** (GrapesJS, Puck): es lo
  contrario del aislamiento que hoy sostiene el visor.

**Y el dato incómodo:** ninguno de los ocho guarda el canvas como Artiflow guarda sus
artefactos (objeto inmutable, contenido direccionado por firma, puntero versión). Todos corren
un documento mutable con su propio historial. No hay nada que copiar de la capa de guardado;
hay que diseñarla.

---

## 7. Qué significa "compatible con uso basado únicamente en MCP"

Significa que un agente puede crear, leer, editar y navegar un canvas **sin plugin y sin
navegador**. Casi todos los productos tienen MCP hoy, pero casi todos escriben contra una
**sesión viva**: pen.dev habla por socket con la aplicación abierta, tldraw ejecuta código
contra el editor en pantalla, Figma usa la API del archivo abierto. La excepción que importa
es **Miro**, que hace la comparación del lado del servidor con identificadores estables.

Lo que eso impone, en términos de producto:

- **El agente no ve píxeles.** No puede juzgar si algo se ve bien. Solo puede verificar reglas:
  que los nodos no se superpongan, que nada se salga del marco, que los identificadores no se
  repitan. Si esas reglas no las verifica el servidor, el agente edita a ciegas.
- **El límite real no es el tamaño del artefacto.** Con una respuesta máxima de 32k tokens, un
  agente escribe del orden de 800 nodos en una respuesta: el techo práctico aparece **siete
  veces antes** que el límite de 1 MiB por llamada y cien veces antes que los 16 MiB por
  artefacto. Subir nuestros límites no cambia ese techo, porque lo pone el modelo que escribe.
  La conclusión no es "no se puede", es "por eso el protocolo es por operaciones".
- **Leer todo para cambiar una cosa no es viable.** Hoy el agente recibe el contenido completo,
  además en base64. Para un canvas hace falta lectura por ventana y edición por operaciones.

---

## 8. Objetivo de producto

### 8.1 Agent-first, y la interfaz como capacidad

**Todo es agent-first.** El agente es la vía principal y obligatoria en todos los tipos:
crear, leer, editar, comentar, publicar. La interfaz es una **capacidad adicional** que cada
tipo habilita o no, y hay uno que no la habilita nunca.

### 8.2 Qué tiene que poder hacer cada tipo

1. **Markdown se edita**, y una persona puede editarlo, en vivo.
2. **Canvas se edita**, en la línea de Figma.
3. **HTML ni se crea ni se edita adentro**: solo lo produce un agente.
4. **Deck se edita a mano también.**

Ninguna de esas cuatro filas se puede expresar con el diseño actual.

### 8.3 La forma del sistema

Un solo motor de documentos con adaptadores por tipo, en vez de tres caminos paralelos:

```
Tipos (datos)        →  registro de capacidades: crear, ver, editar, comentar, publicar
Motor (paquete)      →  operaciones · instantáneas · borrador/publicado · assets
Adaptadores (por tipo) →  markdown (texto + bloques) · canvas/deck (escena) · html (opaco)
Superficies          →  visor · editor · MCP · plugin · enlace público
```

La regla que hace que esto no se vuelva a romper: **ninguna superficie decide por tipo**.
Todas le preguntan al registro. La matriz de 8.4 es el contrato.

### 8.4 Matriz de capacidades

**Eje agente (MCP/HTTP) — obligatorio en todos los tipos:**

|           | markdown                       | canvas                   | deck                  | html              |
| --------- | ------------------------------ | ------------------------ | --------------------- | ----------------- |
| Crear     | sí                             | sí                       | sí                    | sí (única vía)    |
| Leer      | índice, ventana, buscar, diff  | índice, subárbol, buscar | índice, slide, buscar | metadatos y bytes |
| Editar    | operaciones de texto y bloques | operaciones de nodo      | operaciones de slide  | reemplazo total   |
| Comentar  | ancla a rango de texto         | ancla a nodo + punto     | ancla a slide + punto | ancla a elemento  |
| Publicar  | sí                             | sí                       | sí                    | sí                |
| Restaurar | sí                             | sí                       | sí                    | sí                |

**Eje persona (interfaz) — capacidad opcional por tipo:**

|                         | markdown | canvas                    | deck          | html        |
| ----------------------- | -------- | ------------------------- | ------------- | ----------- |
| Crear en la aplicación  | sí       | sí                        | sí            | **nunca**   |
| Editar en la aplicación | sí, vivo | sí, vivo                  | sí, vivo      | nunca       |
| Ver                     | sí       | sí, con zoom y navegación | sí, presentar | sí, aislado |
| Comentar                | sí       | sí                        | sí            | sí          |
| Exportar                | `.md`    | `.json`, `.svg`           | ninguno       | ninguno     |
| Imágenes                | sí       | sí                        | sí            | no          |

Una fila por capacidad, un test por fila. "Soportado" pasa a ser verificable, y "agent-first"
deja de ser una intención: es la primera tabla, y la segunda no puede contradecirla.

---

## 9. Objetivo: modelo de datos

### 9.1 DER objetivo

Las tablas nuevas son **tres**; las existentes se extienden, no se reemplazan.

```mermaid
erDiagram
    user ||--o{ artifacts : "posee"
    artifacts ||--o{ artifactRevisions : "instantáneas publicadas"
    artifacts ||--o| documentDrafts : "borrador vivo"
    artifacts ||--o{ documentOperations : "bitácora"
    documentDrafts ||--o{ documentOperations : "produce"
    artifacts ||--o{ artifactAssets : "usa"
    assets ||--o{ artifactAssets : "referenciada por"
    artifacts ||--o{ artifactShares : "comparte"
    artifacts ||--o{ artifactComments : "comenta"
    artifacts ||--o{ artifactPublicLinks : "publica"
    artifactComments ||--o{ artifactComments : "responde"

    artifacts {
        text id PK
        text ownerId FK
        text title
        text kind "html | markdown | canvas | deck"
        text currentRevisionId FK "última publicada"
        int publishedSeq "última operación incluida"
        int observedSizeBytes
        timestamptz deletedAt
    }
    artifactRevisions {
        text id PK
        text artifactId FK
        int revision UK
        int formatVersion "nuevo"
        int seqFrom "nuevo"
        int seqTo "nuevo"
        jsonb blockIndex "nuevo"
        int sizeBytes
        text sha256
        text storageKey
        timestamptz createdAt
    }
    documentDrafts {
        text artifactId PK
        bigint seq
        jsonb state "texto o escena"
        int formatVersion
        text updatedByUserId FK
        timestamptz updatedAt
    }
    documentOperations {
        uuid id PK
        text artifactId FK
        int seq UK
        int baseSeq
        text authorKind "persona | agente"
        text authorId
        jsonb ops
        text result "applied | rejected"
        text idempotencyKey UK
        timestamptz createdAt
    }
    assets {
        text sha256 PK
        int sizeBytes
        text contentType
        text storageKey
        timestamptz createdAt
    }
    artifactAssets {
        text artifactId FK
        text assetSha256 FK
        timestamptz firstSeenAt
    }
    artifactComments {
        uuid id PK
        text artifactId FK
        uuid parentId FK
        jsonb anchor "rango, elemento o nodo"
        text revisionId FK
        text body
    }
```

### 9.2 Qué cambia, tabla por tabla

| Tabla                                    | Cambio                                                                                                      | Motivo                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `artifacts`                              | `kind` acepta `canvas` y `deck`; se agrega `publishedSeq`                                                   | D1 y D4: el tipo es un dato y la publicación sabe hasta qué operación incluye                          |
| `artifactRevisions`                      | **Pasa a significar "instantánea publicada"**; se agregan `formatVersion`, `seqFrom`, `seqTo`, `blockIndex` | D2 y D4: cada instantánea sabe qué operaciones cubre y qué partes contiene, sin dejar de ser inmutable |
| `documentDrafts`                         | **Nueva**                                                                                                   | D6: el estado vivo de una edición, por artefacto                                                       |
| `documentOperations`                     | **Nueva**                                                                                                   | D4: cada escritura es una fila, no un archivo; con autor, versión base e idempotencia                  |
| `assets`                                 | **Nueva**                                                                                                   | D5: binarios direccionados por contenido, servidos por nosotros                                        |
| `artifactAssets`                         | **Nueva**                                                                                                   | D5: referencias para que el barrido no borre una imagen viva                                           |
| `artifactComments`                       | El `anchor` acepta `nodo + punto relativo`                                                                  | D2: el comentario sobrevive a que muevan su objetivo                                                   |
| `artifactUploads` / `artifactChunks`     | Sin cambios                                                                                                 | El camino de subida sigue existiendo, ahora como **una** de las formas de publicar                     |
| `artifactShares` / `artifactPublicLinks` | Sin cambios                                                                                                 | Los permisos no dependen del tipo                                                                      |

### 9.3 Por qué el registro de tipos **no** es una tabla

Las capacidades de cada tipo (¿se edita en la interfaz?, ¿qué visor usa?, ¿qué anclas acepta?)
van en **código versionado**, no en una fila. Son comportamiento, no datos de usuario: una
tabla obligaría a migrar comportamiento, permitiría que producción y código discrepen, y no se
podría revisar en un pull request. La base guarda **el valor del tipo**; el registro dice
**qué significa ese valor**.

Vive en `packages/domain/src/kinds.ts`, con una exportación propia, y no en
`packages/contracts`: el chequeo de fronteras declara a `contracts` una hoja que no puede
importar otros paquetes, mientras que `domain` sí puede importar los vocabularios de
`contracts`. La consecuencia es una regla de paridad permanente: el enumerado literal que
`contracts` conserva para el contrato de red está pinneado por un test contra las claves del
registro, y `unknown` es el único valor permitido de más. Si alguien agrega un tipo al registro
y olvida el contrato, o al revés, el test de paridad falla antes de que la discrepancia llegue
a producción.

El registro se verifica con una **matriz**: una fila por capacidad y superficie, más una prueba
negativa que exige que borrar una fila o una capacidad rompa la matriz. Si la matriz pasa con
una fila menos, el registro es decorativo.

### 9.4 Invariantes del modelo nuevo

1. **Lo publicado es inmutable y se verifica por firma.** La instantánea sigue siendo un
   objeto con su sha256.
2. **El borrador nunca es fuente de lectura pública.** Quien mira, mira publicado.
3. **Toda escritura es una fila.** No existe un camino que mute el documento sin dejar
   operación con autor y versión base.
4. **Una operación pertenece a una secuencia por artefacto.** `seq` es monótona y única, y
   aplicarla dos veces no la duplica (clave de idempotencia). La secuencia es **por artefacto,
   no global**, y por eso alcanza con un entero de 32 bits: no existe un techo realista. La
   unicidad vale para las operaciones **aplicadas**; una operación rechazada deja su fila (para
   auditar el intento) sin avanzar el documento, así que guarda la secuencia que habría tomado y
   queda fuera del índice único.
5. **La escena se serializa de forma canónica** (claves ordenadas, números normalizados) para
   que la firma sea estable; el markdown sigue siendo UTF-8 tal cual.
6. **Los binarios se referencian por firma**, nunca se incrustan en la instantánea.
7. **El barrido solo borra lo que no tiene referencias** y respeta la ventana de gracia.
8. **Nadie decide por tipo fuera del registro.**

---

## 10. Objetivo: arquitectura de la aplicación

```mermaid
flowchart TB
    subgraph Clientes
        SPA["Dashboard<br/>visor + editores"]
        AG["Agente MCP"]
        PLUG["Plugin del harness"]
        PUBV["Visitante de enlace público"]
    end

    subgraph Edge["Proxy mismo origen"]
        PX["Caddy / Vite dev proxy"]
    end

    subgraph API["API (Hono)"]
        AUTH["Auth + OAuth 2.1"]
        MCP["/mcp"]
        V1["/api/v1"]
        HUMAN["Rutas humanas"]
        RT["Canal en vivo<br/>borrador · presencia"]
        subgraph MOTOR["Motor de documentos (paquete nuevo)"]
            REG["Registro de tipos<br/>capacidades por tipo"]
            ENG["Operaciones<br/>validar · aplicar · canonizar"]
            SNAP["Instantáneas y compactado"]
            LAY["Layout de escena<br/>una sola implementación"]
            ASSET["Assets<br/>firma · referencias"]
        end
        VIEW["Render por tipo<br/>una sola función"]
        DOM["Dominio de artefactos<br/>staging · commit · borrado · GC"]
    end

    PG[("PostgreSQL<br/>+ operaciones + borradores + assets")]
    S3[("Almacenamiento<br/>artifacts/ y assets/")]

    SPA --> PX
    PUBV --> PX
    AG --> PX
    PLUG --> PX
    PX --> AUTH
    PX --> MCP
    PX --> V1
    PX --> HUMAN
    PX --> RT
    PX --> VIEW
    MCP --> ENG
    V1 --> ENG
    HUMAN --> ENG
    RT --> ENG
    ENG --> REG
    ENG --> SNAP
    ENG --> LAY
    ENG --> ASSET
    ENG --> PG
    SNAP --> S3
    ASSET --> S3
    VIEW --> REG
    VIEW --> PG
    VIEW --> S3
    HUMAN --> DOM
    DOM --> PG
    DOM --> S3
```

### 10.1 Qué se mueve de lugar

| Hoy                                                    | Objetivo                                         | Por qué                                     |
| ------------------------------------------------------ | ------------------------------------------------ | ------------------------------------------- |
| Las dos rutas de visor deciden el render por su cuenta | una sola función de visor guiada por el registro | las dos copias ya divergieron               |
| La edición recibe el documento completo                | recibe **operaciones**                           | D3 y D4                                     |
| MCP y `/api/v1` escriben por caminos distintos         | los dos entran al motor                          | una sola regla de validación y de conflicto |
| El visor lee bytes y los enmarca                       | igual, pero el render lo elige el registro       | no cambia la seguridad, cambia quién decide |
| No hay nada entre el cliente y la base                 | **canal en vivo** para el borrador               | D6                                          |
| No existen binarios                                    | servicio de assets con ruta autenticada          | D5                                          |
| No hay una sola implementación de layout               | `packages/scene` compartido por servidor y visor | sin eso, la verificación del agente miente  |

### 10.2 Una escritura, de punta a punta

```mermaid
sequenceDiagram
    participant A as Agente
    participant API as API /mcp
    participant E as Motor
    participant DB as PostgreSQL
    participant S3 as Almacenamiento

    A->>API: replace_text(base 42, "Guardar", "Continuar")
    API->>E: validar permiso + aplicar
    E->>DB: leer borrador y operaciones desde 42
    alt la base no coincide
        E-->>API: conflicto (secuencia vigente)
        API-->>A: 409 con la secuencia actual
    else coincide
        E->>E: aplicar, validar, canonizar
        E->>DB: append operación (seq 43)
        opt umbral de congelado alcanzado
            E->>S3: escribir instantánea canónica
            E->>DB: insertar revisión y mover puntero
        end
        E-->>API: aplicado (seq 43)
        API-->>A: ok
    end
```

Lo que muestra la secuencia: **el agente nunca publica un archivo**. Manda una operación
contra una versión; el motor valida, aplica, deja rastro y decide si además hay que congelar
una instantánea. Publicar deja de ser un acto del cliente y pasa a ser una decisión del
servidor.

---

## 11. Las siete decisiones de diseño

### 11.1 D1 — Registro de tipos como dato, no como `if`

Cada tipo declara sus capacidades en un solo lugar; los diez sitios que hoy deciden por su
cuenta pasan a consultarlo. Se eliminan las dos copias del visor en una sola función. El
registro es código versionado (9.3).

### 11.2 D2 — Documento con partes

Markdown deja de ser "un texto opaco": pasa a ser texto **con bloques identificables**, y el
canvas es una escena con nodos identificables. Los identificadores son la base de todo lo
demás (comentarios, enlaces profundos, operaciones, sugerencias). Para markdown el formato de
transporte y export sigue siendo `.md`; los identificadores se persisten al lado, no dentro del
texto.

### 11.3 D3 — Escritura por operaciones, con lectura por ventana

Cinco primitivas para cualquier tipo:

- **leer el índice** (un nivel: títulos de bloque, marcos, slides), no el documento;
- **leer una ventana** (un rango, un subárbol, una lista de identificadores);
- **buscar** y **comparar** dos versiones;
- **aplicar operaciones**: atómicas por lote, con aviso explícito cuando no encuentran lo que
  el cliente describe;
- **escribir el documento entero**, que sigue existiendo pero deja de ser el camino normal.

Toda escritura lleva la versión sobre la que se apoya: o se rechaza si alguien escribió antes,
o se reaplica sobre lo nuevo. Copiamos las dos ideas de Google Docs ("revisión obligatoria" y
"revisión destino") y la comparación del lado del servidor de Miro.

**Las operaciones de markdown, nombradas.** Hoy solo hay dos formas de escribir un documento:
por número de línea y el documento entero. Falta la más útil de todas:

| Necesidad                   | Primitiva                                                                                                         | Quién lo hace así                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Cambiar una palabra o frase | `replace_text`: texto viejo, texto nuevo, opción "todas las ocurrencias" y aviso explícito cuando **no** encontró | Notion `update_content` (`old_str`/`new_str`, con avisos por operación); Docs `replaceAllText` |
| Editar una zona exacta      | `insert_text` / `delete_range` sobre un rango, con identidad de bloque                                            | Google Docs `insertText` / `deleteContentRange`                                                |
| Agregar contenido nuevo     | `append_blocks`: al final o dentro de un bloque                                                                   | Notion `patch-block-children` (hasta 100 hijos por llamada)                                    |
| Reemplazar todo             | `replace_document`: sigue existiendo, deja de ser el camino normal                                                | Confluence (cuerpo completo); Notion `replace_content`                                         |
| Crear desde cero            | `create_document` y después `append_blocks`                                                                       | Notion; Google Docs                                                                            |

`replace_text` importa más de lo que parece: reemplazar por **texto** sobrevive a que alguien
inserte líneas arriba, que es exactamente lo que hoy rompe el reemplazo por número de línea.

### 11.4 D4 — Revisión = instantánea + bitácora de operaciones

Cada escritura aceptada es una **fila de operación** (append-only, con autor y versión base).
Cada tanto —por cantidad de operaciones o por tiempo— se congela una **instantánea**, que es
lo que hoy llamamos revisión y conserva su firma. El documento vigente es "la última
instantánea más las operaciones posteriores". Restaurar sigue sin rebobinar: crea una
instantánea nueva.

Consecuencia directa: escribir un carácter deja de copiar el documento entero. El historial
que ve la persona sigue siendo de instantáneas, y el diff se calcula desde la bitácora.

### 11.5 D5 — Assets como ciudadanos de primera

Tabla propia, dirección por contenido (sha256), mismo almacenamiento con prefijo distinto,
ruta autenticada, y política de contenido que permita mostrar imágenes servidas por nosotros.
Con conteo de referencias para que el barrido no borre una imagen viva.

**Entregado en F4**: `assets` + `artifactAssets`, subida en la superficie del dueño y por la
herramienta `asset_upload` para el agente, entrega por ruta para dueño, invitado y enlace público, un
solo origen de imagen en la política de la escena, y un barrido propio con ventana de gracia de 24
horas. Los formatos aceptados son raster; SVG se rechaza con su razón.

Cada imagen se guarda **una sola vez** y se referencia por su firma; el documento publicado
nunca lleva los bytes adentro. Eso evita que una escena con tres fotos reviente el límite de
tamaño y permite que dos documentos compartan la misma imagen sin duplicarla.

### 11.6 D6 — Borrador vivo y publicado inmutable

**Entregado en F2.** El borrador es una sesión Yjs con presencia —nombre, color y cursor— y el registro
sigue siendo la bitácora: al quedarse quieto el documento, y al irse el último, el servidor serializa el
fragmento a markdown, difiere contra el último volcado y agrega **una** operación, con las mismas reglas
de secuencia y congelado que el camino HTTP. Una escritura del agente invalida la sala y los clientes
convergen a la base nueva. Las salas viven en el proceso del API, que coincide con el despliegue de un
solo contenedor: una segunda réplica necesitaría awareness compartido y routing pegajoso.

La inmutabilidad se muda del archivo al **publicado**. Mientras se trabaja existe un
**borrador** (no versionado) donde las personas y los agentes escriben; publicar congela la
instantánea. Es el modelo de Confluence, y es la única forma de tener "editar y ver en vivo"
sin romper el historial inmutable que el producto ya vende.

En la sesión, el estado vivo se resuelve con un canal de tiempo real y la sincronización fina
vive **solo en la sesión**: lo publicado es siempre un documento canónico. Para texto, el
camino conocido es el editor actual más su capa colaborativa estándar; para la escena,
operaciones arbitradas por el servidor con presencia, porque la escena se identifica por su
contenido y una estructura CRDT no produce bytes canónicos.

### 11.7 D7 — Sugerencias como objetos (después, con visto bueno)

El día que el agente proponga en vez de escribir, la operación acepta un modo "sugerencia" con
aceptar/rechazar y regla de obsolescencia. Confirmado como futuro; el modelo de operaciones de
D3 lo habilita sin rediseño.

### 11.8 Dónde vive cada cosa (mapa de almacenamiento)

| Qué                               | Dónde vive                                                                           | ¿Inmutable?                  |
| --------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------- |
| Documento publicado (markdown)    | el `.md` UTF-8 tal cual, como objeto de revisión con su sha256 — igual que hoy       | sí                           |
| Documento publicado (canvas/deck) | el JSON canónico de la escena con su sha256 (claves ordenadas, números normalizados) | sí                           |
| Índice de bloques o nodos         | un mapa al lado de la instantánea: identificador → ubicación, generado al publicar   | sí, viaja con la instantánea |
| Operaciones                       | tabla append-only: documento, versión base, autor, operaciones, resultado            | sí, nunca se edita           |
| Borrador                          | tabla propia con el estado vigente y su número de secuencia                          | no                           |
| Assets                            | tabla por firma más objetos bajo un prefijo propio                                   | sí                           |
| Historial visible                 | las instantáneas (lo que hoy llamamos revisiones)                                    | sí                           |

Tres consecuencias:

1. **El markdown publicado sigue siendo un `.md` de verdad.** Exportable, versionable en git,
   abrible con cualquier herramienta. Los identificadores van al costado, no adentro.
2. **El borrador no reemplaza a la instantánea.** Si el borrador se corrompe, se descarta y se
   vuelve al publicado.
3. **Nada de esto cambia cómo se lee.** El visor sigue leyendo una instantánea, verificándola
   por firma.

### 11.9 Lo que el plan deliberadamente no hace

- **No ejecuta código escrito por el agente.** "Código del agente" no es una metáfora: es una
  herramienta cuyo argumento es un **programa**. El agente no manda "creá un marco de 375 por
  812"; manda JavaScript que el entorno evalúa:

  ```js
  const frame = penpot.createBoard();
  frame.resize(375, 812);
  for (const child of frame.children) child.x += 16;
  ```

  Así funcionan el `execute_code` de Penpot, el `use_figma` de Figma y el `exec` de tldraw. Los
  tres pueden permitírselo por la misma razón: ese programa corre en **la máquina y la sesión
  del usuario**, el radio de daño es el archivo que esa persona tiene abierto, y hay alguien
  mirando. Acá no hay pestaña de nadie: el único lugar donde correría es el servidor que tiene
  las credenciales de la base y del almacenamiento, así que un texto malicioso —incluso uno
  escondido en un artefacto que el agente leyó— podría leer o borrar todo. Además rompe las
  garantías: un programa no se puede validar sin ejecutarlo, no produce bytes canónicos y no
  deja una operación auditable.

  Lo que sí usamos son **datos declarativos**: "moví este nodo", no "ejecutá esto". Para el
  caso repetitivo alcanza con buscar y después mandar un lote de operaciones. Si alguna vez
  hace falta más expresividad, se resuelve con un **lenguaje restringido de datos** con
  presupuesto de pasos y sin entrada/salida —el camino que eligió Miro, el único de los tres
  que no depende de una pestaña— y nunca con código arbitrario.

- **No** guarda una estructura CRDT como documento publicado: no tiene bytes canónicos, y con
  eso se pierden la firma, la deduplicación y el barrido.
- **No** guarda proyectos "sin tipo" con guardado entero: cada renombre de campo es pérdida
  silenciosa.
- **No** pone el editor dentro del marco aislado del artefacto: el editor vive en la
  aplicación; el marco sigue siendo de solo lectura.
- **No** le da a HTML una vía de creación o edición desde la interfaz, por decisión de
  producto.

---

## 12. El plan, fase por fase

Cada fase entrega algo observable y verificable. Ninguna fase deja el producto roto.

### F0 — Registro de tipos y capacidades

**Objetivo:** que agregar un tipo sea una fila, no una auditoría.

- Registro único con las capacidades de la matriz; los diez sitios de decisión por tipo pasan
  a consultarlo; una sola función de visor para dueño y enlace público.
- Test de matriz: una fila por capacidad y superficie; ningún tipo puede caer en "desconocido"
  sin que el test lo diga.

**Terminado cuando:** agregar un tipo de prueba sin tocar ningún archivo fuera del registro
hace pasar los tests de matriz, y borrar esa fila los hace fallar.

### F1 — Operaciones sobre markdown, y crearlo desde la vía del agente

**Objetivo:** que un agente cree un documento adentro y cambie una palabra sin reescribir
nada; que una persona siga editando igual que hoy.

- Tabla de operaciones + congelado de instantáneas por umbral (D4).
- Lectura por índice, ventana y búsqueda; comparación entre instantáneas (D3).
- Escritura por operaciones atómicas con versión base: `replace_text`, `insert_text`,
  `delete_range`, `append_blocks` y `replace_document` como salida de emergencia. El guardado
  del editor pasa a emitir operaciones.
- Creación desde la vía del agente: `create_document` y después `append_blocks`.

**Terminado cuando:** un test mide que cambiar una palabra en un documento de 20.000 palabras
mueve un solo registro de operación y no crea un objeto nuevo de tamaño completo; y el mismo
documento se puede crear sin subir ningún archivo.

### F2 — Edición en vivo sobre borrador

**Objetivo:** ver los cambios mientras ocurren, sin perder el historial.

- Borrador por documento, canal de tiempo real, presencia.
- Publicar = congelar instantánea; descartar borrador = volver al publicado.
- Las operaciones del agente entran al mismo borrador y se arbitran igual que las de una
  persona.
- Crear desde la interfaz ("documento nuevo") recién acá; el agente ya podía desde F1.

**Terminado cuando:** dos sesiones y un agente editan un documento y las tres ven el mismo
estado en menos de un segundo; el historial solo muestra publicados.

### F3 — Canvas de solo lectura

**Objetivo:** el agente publica un canvas y se ve, se navega y se comparte.

- Tipo `canvas` con escena JSON versionada, identificadores de nodo, validador en el servidor y
  **una sola implementación de layout** compartida por servidor y visor.
- Visor con zoom, desplazamiento y navegación entre marcos; enlace público incluido.
- Lectura por índice y por subárbol; escritura por documento entero (todavía).

**Terminado cuando:** la matriz pasa con la fila `canvas` en modo "ver", y un test de
presupuesto comprueba que inspeccionar una escena de 200 nodos no exige leerla entera.

### F4 — Assets

**Objetivo:** imágenes en canvas, markdown y deck.

- Tabla de assets por contenido, ruta autenticada, política de contenido, conteo de referencias
  y barrido que respeta lo vivo.

**Terminado cuando:** una imagen subida una vez y usada en dos documentos se sirve una sola vez,
y borrar uno de los dos no la rompe.

### F5 — Edición de canvas y comentarios de nodo

**Objetivo:** el canvas deja de ser de solo lectura.

- Operaciones por nodo dirigidas a identificador, atómicas, con versión base y verificación de
  geometría en la respuesta.
- Editor en la aplicación (no dentro del marco): mover, crear, renombrar, cambiar estilo, con
  el borrador vivo de F2.
- Comentarios con ancla `nodo + punto relativo`, con estado "el objetivo ya no existe".

**Terminado cuando:** pasa el test de aceptación de autoría sin navegador (crear, ubicar,
parchear, detectar conflicto, verificar geometría, comentar y mover el comentado) dentro de un
presupuesto de bytes y de llamadas.

### F6 — Deck

**Objetivo:** el cuarto tipo, barato porque reusa todo.

**Entregado en su primera mitad:** el tipo existe, presenta una slide a la vez con contador, teclado,
controles y toggle de índice, y `slide-point` dejó de ser un ancla inalcanzable. Las compuertas de
escena dejaron de nombrar un tipo: preguntan si el tipo renderiza una escena, así que un deck abre
borrador, aplica lotes, restaura y publica por el mismo camino que un canvas. Falta el editor de deck; el export a PDF **no está planificado**: no salió de ningún requisito, y si
hiciera falta un archivo alcanza con la impresión del navegador desde el modo presentación.

- Deck = escena con marcos ordenados y modo presentación; hereda operaciones, assets,
  comentarios y borrador.

**Terminado cuando:** la matriz pasa con las cuatro filas y ninguna superficie consulta el tipo
por fuera del registro.

### 12.1 Camino corto

F0 → F3 → F1 → F2 → F4 → F5 → F6. Se puede adelantar el canvas de solo lectura porque no
depende de operaciones ni de borrador; lo que no conviene adelantar es la **edición**, porque
sin operaciones (F1) y sin borrador (F2) vuelve el problema de las doscientas instantáneas por
sesión.

### 12.2 Migración del modelo, por fase

| Fase | Tablas que entran                                                          | Qué habilita                                                  |
| ---- | -------------------------------------------------------------------------- | ------------------------------------------------------------- |
| F0   | ninguna                                                                    | El registro es código; el DER no cambia                       |
| F1   | `documentOperations`, `documentDrafts`; extensiones en `artifactRevisions` | Operaciones sobre markdown y creación desde la vía del agente |
| F2   | `documentDrafts` en uso pleno                                              | Borrador vivo, publicar, presencia                            |
| F3   | `artifacts.kind` acepta `canvas`                                           | Canvas de solo lectura                                        |
| F4   | `assets`, `artifactAssets`                                                 | Imágenes                                                      |
| F5   | `artifactComments.anchor` con nodo                                         | Edición de canvas y comentarios de nodo                       |
| F6   | `artifacts.kind` acepta `deck`                                             | Deck                                                          |

Compatibilidad que conviene decidir ahora:

- **Markdown existente**: cada artefacto arranca con un borrador vacío y una instantánea que
  cubre "cero operaciones". No hace falta backfill: la primera escritura crea la secuencia.
- **Comentarios existentes**: los anclas de texto y de elemento siguen válidas; solo se agrega
  un tipo de ancla, sin migrar datos.
- **Enlaces públicos y permisos**: intactos.
- **`currentRevisionId`** conserva su significado ("última publicada"), así que el visor y los
  enlaces no cambian de comportamiento durante la migración.

---

## 13. Cómo sabemos que llegamos

Tres pruebas que no se pueden maquillar:

1. **Matriz completa:** una fila por tipo y capacidad, cada una con su test. El registro es la
   única fuente; si una superficie vuelve a decidir por su cuenta, el test de matriz la delata.
2. **Presupuesto de autoría sin navegador:** crear, ubicar, editar, detectar conflicto,
   verificar geometría y comentar un canvas de 12 pantallas con un tope de llamadas y de bytes.
3. **Una operación, una fila:** cambiar una palabra o mover un nodo no crea un objeto nuevo del
   tamaño del documento.

---

## 14. Riesgos del modelo nuevo

| Riesgo                                                | Mitigación                                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Doble escritura (borrador + operación) desincronizada | La operación es la fuente de verdad; el borrador es una proyección reconstruible       |
| El compactado puede corromper un documento            | Nunca borra la instantánea anterior; si falla, se vuelve a la última publicada         |
| `blockIndex` puede quedar obsoleto                    | Se genera **al publicar**, junto con la instantánea, y viaja con ella                  |
| Presencia y borrador en memoria se pierden            | El borrador es durable; la presencia es efímera y no se persiste                       |
| La escena puede crecer más que el límite              | Los binarios van a `assets/`; el límite aplica al JSON, no a las imágenes              |
| El barrido puede borrar un asset vivo                 | El borrado se decide por referencias, con ventana de gracia, nunca por antigüedad sola |

---

## 15. Decisiones abiertas

**De producto** (cada una cambia el trabajo por semanas):

1. **¿Editable en el navegador, o solo por agentes?** Resuelto en 8.2: los cuatro tipos; HTML
   nunca. Confirmado.
2. **¿Navegable es mover la vista, o recorrer pantallas?** Entregado en F3: las dos, en el visor de
   solo lectura.
3. **¿Las imágenes entran en v1?** Propuesta: no en F3, sí desde F4.
4. **¿Comentarios de canvas en v1?** Propuesta: en F5, junto con la edición.

**Técnicas:**

5. **Umbral de congelado**: propuesta 100 operaciones o 10 minutos, lo que ocurra primero, y
   siempre al publicar.
6. **Retención del borrador**: propuesta 30 días sin actividad, con aviso en la interfaz.
7. **`seq` por artefacto, no global**: propuesta por artefacto, que hace la bitácora legible y
   el diff barato.
8. **Presencia**: propuesta primero el aviso "alguien más está editando", cursores después.

---

## 16. Interior estructurado

Estado: protocolo v1 (lectura) y escritura v1 (re-serialización) implementados sobre el puente
que ya existe. No cambia ningún formato público: ni el `artifactId`/`frameId` del preview, ni el
contrato del `pick` entre padre e iframe, ni el esquema de la escena.

### 16.1 Protocolo de introspección

El editor no puede leer el DOM del artboard desde fuera: el iframe está aislado a propósito. La
lectura pasa por un script puente que se inyecta dentro del frame y responde a mensajes tipados
del padre, con el mismo canal y la misma verificación que el puente de comentarios
(`packages/domain/html-bridge.ts`): `channel`, `version` y `nonce`, más un `requestId` de
correlación por mensaje.

| Dirección     | Mensaje                     | Respuesta                                                        |
| ------------- | --------------------------- | ---------------------------------------------------------------- |
| padre → frame | `artboard:snapshot`         | `artboard:snapshot:result` con el árbol, o `artboard:error`      |
| padre → frame | `artboard:hit-test {x,y}`   | `artboard:hit-test:result` con el nodo superior o `hit: null`    |
| padre → frame | `artboard:patch {id,style}` | `artboard:patch:result` con el `style` resultante (§16.6)        |
| padre → frame | —                           | `artboard:error` con `unsupported`, `out-of-frame` o `too-large` |
| frame → padre | `artboard:ready`            | anuncia que el puente está montado                               |

**Qué es un nodo.** `id` (camino de índices de elementos desde `document.documentElement`),
`tag`, `role`, `box` en coordenadas del frame (el viewport del iframe, redondeado a dos
decimales), `text` plano colapsado con tope de 400 caracteres, `styles` resueltos por
`getComputedStyle` limitados a una lista blanca, `inline` con el atributo `style` tal como está
escrito (lo necesita la escritura), y `children` en orden de documento.

**Roles.** Se derivan, no se preguntan. La escalera es explícita y se evalúa en este orden:

| Prioridad | Regla                                                        | Rol       |
| --------- | ------------------------------------------------------------ | --------- |
| 1         | `tag` de gráfico (`svg`, `img`, `canvas`, `path`, `g`, …)    | `graphic` |
| 2         | `button`, `a[href]`, `role` declarado `button`/`link`/`tab`… | `button`  |
| 3         | `display` flex con `flex-direction` que empieza en `row`     | `row`     |
| 4         | `display` flex con `flex-direction` que empieza en `column`  | `column`  |
| 5         | `display` grid                                               | `row`     |
| 6         | `display` inline, inline-block                               | `text`    |
| 7         | bloque con hijos de elemento                                 | `column`  |
| 8         | cualquier otro caso (bloque hoja)                            | `text`    |

**Lista blanca de estilos.** Tamaño, `min`/`max`, `display`, `flex-direction`, `flex-wrap`,
plantillas y flujo de grid, `gap`/`row-gap`/`column-gap`, `align-*`, `justify-*`, `padding-*`,
`margin-*`, `background-color`, `background-image`, `color`, `border-width`, `border-style`,
`border-color`, `border-radius`, `opacity`, `overflow-x`, `overflow-y`, `position` y `cursor`.
Se envían solo las propiedades con valor no vacío.

**Límites y truncado.** Profundidad ≤ 24, ≤ 5000 nodos, ≤ 512 KiB por snapshot y 400 caracteres
de texto por nodo. Una petición puede **bajar** esos límites; nunca subirlos. Cuando se toca un
techo, la respuesta lo dice con `truncated: true` y una lista `truncation` con `depth`, `nodes`
y/o `bytes`, en lugar de mentir con un árbol incompleto silencioso. `bytes` es la suma del
tamaño UTF-8 de cada nodo **sin sus hijos**, para que la decisión de cortar sea lineal y no
obligue a serializar el árbol entero en cada paso.

**Hit-test.** `document.elementFromPoint(x, y)` en coordenadas del frame, y desde el elemento
encontrado se sube por `parentElement` hasta el `documentElement` para devolver el `id`, la
cadena de ancestros y la caja. Si el punto no cae en nada, la respuesta es `hit: null`, no un
nodo inventado.

**Aislamiento.** El iframe del artboard nunca lleva `allow-same-origin`, y el puente no acepta
HTML del padre: no usa `innerHTML`, `outerHTML`, `document.write`, `insertAdjacentHTML` ni
`eval`, y solo emite datos JSON por `postMessage`. El padre revalida todo lo que llega
(`parseInteriorMessage`, `interiorSnapshotIsValid`, `interiorHitTestIsValid`) y vuelve a recortar
con `interiorClampSnapshot` si el frame manda de más: el iframe es entrada no confiable.

Los nodos del snapshot y los elementos serializados comparten la misma identidad de camino, así
que el `id` que devuelve un hit-test se puede buscar en el árbol serializado sin traducción.

### 16.2 Escritura: round-trip de serialización estable

**La decisión: tokenizador con spans, no AST reconstruido ni `outerHTML`.** Serializar el DOM
vivo es la opción obvia y es la que rompe el contrato: el navegador normaliza comillas,
reordena y descarta atributos, reescribe entidades (`&nbsp;` vuelve como el carácter), colapsa
espacios en `pre`, y devuelve `<script>`/`<style>` reformateados o re-escapados. Con 1 MiB de
HTML eso produce un diff gigante donde nadie puede ver qué cambió de verdad. Un AST completo
tiene el problema simétrico: hay que reproducir cada byte al imprimir, y cualquier nodo que el
parser no modele exactamente (contenido crudo, CDATA, comentarios condicionales) se pierde.

La estrategia elegida guarda **spans sobre el texto original**: se tokeniza sin copiar, cada
elemento conserva `openStart`/`openEnd`/`closeStart`/`closeEnd` y cada atributo conserva el span
de su valor y su comilla. La escritura son reemplazos locales sobre esos spans, aplicados en
orden y sin solaparse. La consecuencia es la garantía que importa: si no hay edición, la salida
es **byte a byte** la entrada, porque es literalmente la entrada; si hay una edición de
`padding`, el diff vive dentro del atributo `style` de ese nodo y ningún otro byte se mueve.

**Invariantes comprobados por los tests:**

- DOCTYPE, comentarios HTML, CDATA, instrucciones de proceso y etiquetas sueltas sobreviven
  intactas.
- Entidades, comillas simples, dobles y valores sin comilla se conservan como estaban escritos.
- `<script>` y `<style>` se tratan como texto crudo: nada dentro se reinterpreta como etiqueta.
- Espacios significativos (`pre`, `textarea`, `white-space: pre-wrap`) no se colapsan.
- SVG inline se preserva con sus atributos tal cual.
- Atributos desconocidos o personalizados (`data-*`, `aria-*`, `xlink:*`) no se tocan.
- Una edición repetida es idempotente: aplicar dos veces el mismo `padding` deja el documento
  igual la segunda vez.

**Identidad por nodo.** Cada nodo tiene un digest SHA-256 de su forma canónica: `tag` en
minúsculas, atributos ordenados por nombre con el valor decodificado y los espacios colapsados,
y los digests de sus hijos (los nodos de texto entran como `#t:` con el texto canónico). El
texto se colapsa salvo dentro de `pre`, `textarea`, `xmp`, `plaintext`, `script` y `style`, donde
el espacio es contenido. Los comentarios no entran: no cambian lo que se ve. La identidad es de
**contenido**, así que reformatear la fuente (comillas, espacios entre atributos, entidades
equivalentes) no la mueve, mientras que cambiar un `padding` mueve el digest del nodo y el de
todos sus ancestros, y deja intactos los de sus hermanos y descendientes. Dos nodos idénticos en
contenido comparten digest; el camino es lo que los distingue.

**Coste medido.** Test `a one mebibyte artboard parses, rewrites and digests within a bounded
cost` (Node 24 en la máquina de desarrollo): 1 MiB, 19.072 nodos, parseo ≈ 400 ms, edición más
identidad ≈ 500 ms, total por debajo de 1 s en una corrida aislada. El test corta a 8 s para no
volverse frágil cuando la suite corre en paralelo, y siempre imprime el número real como
diagnóstico. Con la suite en paralelo el mismo trabajo ronda los 2,5 s. Un round-trip sin edición
sigue siendo byte a byte.

**Lo que queda fuera de este corte.** La edición no vuelve a escribir el DOM del frame: produce
el HTML nuevo y el digest, y quien persiste decide (el frame se recarga en un corte posterior).
Los nodos cuyo contenido genera JavaScript en tiempo de ejecución no aparecen en el snapshot; el
camino de un nodo se desplaza si alguien inserta elementos antes, y para eso está el digest.

Piezas: `packages/domain/src/interior-protocol.ts` (roles, lista blanca, caminos, límites,
validación de mensajes), `apps/api/src/viewer/interior-bridge-script.ts` (el puente),
`packages/domain/src/artboard-serialize.ts` (tokenizador, escritura, identidad).

### 16.3 Árbol de capas del artboard

Con un artboard v2 activo, el panel del editor suma una sección **Element layers** debajo de
Layers. Se deriva del snapshot del §16.1, no del DOM del frame: el panel solo recibe el snapshot
por prop, así que el frame sigue siendo entrada no confiable y el árbol es de lectura.

El modelo plano vive en `apps/dashboard/src/canvas/interior-tree.ts`: recorre en pre-orden los niveles
expandidos y entrega filas con profundidad, rol, etiqueta, tooltip, marca de enlace y marca de
selección. Un nodo con hijos trae `aria-expanded`; los demás no. La expansión es un conjunto de
ids, y revelar un nodo profundo abre todos sus ancestros (`interiorAncestorsOf`), que es el enlace
que usa la selección del canvas cuando llega el turno de resaltar filas.

El límite es 300 filas visibles: un árbol de 5000 nodos dibuja solo ese tramo y ofrece
_Show more_ de a 300. Los nodos que quedan fuera, sea por ramas colapsadas o por el tope, se
informan al pie con `… N more not shown`, y los motivos de truncamiento del snapshot viajan como
`data-interior-truncation`. Sin snapshot (o con el puente todavía sin inyectar en el preview del
editor) la sección muestra un placeholder discreto: `Element layers unavailable`.

Piezas: `apps/dashboard/src/canvas/interior-tree.ts` (modelo), `apps/dashboard/src/canvas/interior-layers.ts`
(sección del panel), `apps/dashboard/src/canvas/hooks/useInteriorSession.ts` (estado de selección) y
`apps/dashboard/src/canvas/chrome/LayersPanel.tsx` (montaje).

### 16.4 Selección visual y barra del elemento

El puente de interior entra al iframe del editor como un `<script>` más: el editor compone la
página que ya devuelve el `pick` con el cuerpo del puente, con un nonce propio y la misma
verificación de canal, versión y `requestId` que el resto de los puentes. El contrato del `pick`
no cambia: el HTML sigue siendo el mismo documento con un script al final.

**Modo normal (no interact).** El wrapper del artboard y el iframe tienen `pointer-events: none`
mientras el artboard no está en interact, así que los eventos llegan al canvas. Sobre el artboard
activo, cada movimiento pide `artboard:hit-test` con las coordenadas del frame (convertidas con el
rectángulo ya escalado del div), con throttle de 24 ms y solo si el surface está quieto: nada de
hit-test durante un drag de frame, de nodo o de lienzo, ni con el espacio apretado. La respuesta se
dibuja como outline en **coordenadas del canvas**: el overlay vive dentro del `.canvas-surface`
transformado, así que pan y zoom mueven outline, handles y la barra del elemento sin recalcular nada por
snapshot. Los handles de esquina compensan la escala para medir siempre lo mismo en pantalla.

**Click.** Un press que no arrastra pide `artboard:hit-test` y fija una selección persistente; un
drag de frame o de nodo no es un click. Escape cierra primero la capa más alta (§16.10) y, sin capas encima, deselecciona; cambiar de página o de frame limpia
la selección. El estado es separado del de nodos y notas: la marquesina y la selección de frames
siguen igual.

**Barra del elemento.** Una selección muestra una sola barra flotante (`ElementBar`), anclada a la
caja del elemento: seleccionar el padre (sólo si el padre no es el `body`), editar texto (sólo si el
elemento tiene texto propio), Insertar ▾ (un menú con las cinco piezas de §16.7), duplicar (⌘D) y
eliminar (Del). Todos los botones son `ToolbarButton`, con tooltip que nombra la acción y su atajo.
La barra se escala con la inversa del zoom (`--canvas-interior-inverse`), así que mide lo mismo en
pantalla con cualquier zoom. La apariencia y las propiedades viven en el inspector, que se abre con
la selección, así que la barra no las repite. El Delete de la barra inferior del canvas sólo aparece
con una selección de varios nodos; ya no hay un tacho deshabilitado esperando.

**Barra de texto.** Editar texto reemplaza la barra del elemento por la barra de texto: estilo ▾,
negrita, cursiva, subrayado y tachado, color en un popover (muestras y hex), link en un popover
(URL, aplicar y quitar), alineación ▾ y listas ▾, y **Done**, cuyo tooltip muestra Esc. No hay
campos siempre visibles ni un párrafo fijo de ayuda: un mensaje aparece sólo cuando un valor se
rechaza. Los popovers y menús se cierran con Esc antes que la edición (§16.10).

**Degradación.** Si el puente no está (preview no listo, o el frame no responde), no hay respuesta,
no hay outline ni barra, y no se escribe nada en la consola. En interact mode el iframe come
los eventos: nada de hit-test, outline ni barra, y al volver a editar reaparece la selección
anterior.

Piezas de este corte: `apps/dashboard/src/canvas/interior-selection.ts` (geometría de outline y barra del elemento,
modos, throttling y validación de respuestas), `packages/domain/src/interior-bridge.ts` (el cuerpo
del puente que compone el editor), `apps/dashboard/src/canvas/artboard-frame.tsx` (canal por iframe y
sección del panel), `apps/dashboard/src/canvas/hooks/useInteriorPointer.ts` (hover y click) y
`apps/dashboard/src/canvas/stage/SelectionOverlay.tsx` (overlay).

### 16.5 Play e `isInteractive`: la marca, no la puerta

**El problema.** Hay dos modelos vivos para decir "este artboard se usa, no solo se mira".

| Modelo                   | Cómo lo expresa                                                               | Consecuencia                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Artiflow, hoy            | El wrapper del viewer ofrece **Play siempre**, en todo artboard fijo o fluido | Nadie pierde la vista viva; el sistema no registra qué artboard es interactivo               |
| Claude, `is_interactive` | Un flag en la especificación del lienzo                                       | La intención viaja con el documento y el consumidor puede distinguir estático de interactivo |

**La decisión: adoptar el flag como marca del modelo v2, no como puerta.** Un frame artboard
acepta `isInteractive` (camelCase, booleano, **opcional**). Ausente equivale a `false` y el
ausente no se escribe: el motor nunca materializa un `false` que el autor no declaró. El flag
**no** habilita ni quita Play: el viewer sigue ofreciendo Play en todo artboard, y lo único que
cambia en la interfaz es la marca `Interactive` en la barra del artboard cuando el flag es
explícitamente `true`. Es lo más fiel a los dos modelos a la vez: la vista viva sigue siendo un
derecho del revisor, y la intención del autor queda legible para el resto del sistema.

**Por qué así.**

- _A favor de adoptar el flag_: es la única señal machine-readable de "esto se usa"; sin él, el
  delivery y el export no pueden distinguir una propuesta interactiva de una lámina de referencia,
  y el nombre coincide con la especificación de Claude, así que un cliente MCP que ya la conoce no
  tiene que aprender otro vocabulario.
- _A favor de no convertirlo en puerta_: atar Play al flag rompe el camino que ya existe (cualquier
  artboard se puede probar), y un flag olvidado dejaría al revisor sin poder abrir la propuesta que
  vino a ver. Un flag que esconde funcionalidad es un flag que puede dejarte afuera.
- _En contra de adoptar el flag_: agrega una segunda fuente de verdad junto al botón del wrapper, y
  por eso el alcance se fija acá como marca y no como comportamiento: mientras el flag no decida
  nada de la vista, las dos fuentes no pueden contradecirse.

**Reglas del modelo.**

- `isInteractive` existe **solo** en frames artboard de un documento v2. Un frame con `nodes` que
  lo declara, o un valor que no es booleano, se rechaza con `invalid_interactivity` y su `frameId`.
- Un documento v1 no lo lleva y no cambia: la validación v1 no se toca, y `frameIsInteractiveOf`
  devuelve `false` para cualquier frame v1.
- Sin migración: al ser opcional y no alterar el comportamiento de la escena, los lienzos v1 y v2
  existentes siguen leyéndose igual, y un documento sin el flag conserva exactamente sus bytes
  canónicos.
- Round-trip: el flag viaja por `add_frame`, `update_frame` y `replace_scene`, y sobrevive la
  serialización canónica ida y vuelta sin ganar ni perder el campo (tests `scene-v2`,
  `scene-v2-operations`, `scene-v2-mcp`).

**Lo que queda deliberadamente afuera de este corte.** El manifiesto de delivery
(`GET /api/artifacts/:id/delivery`, sección de delivery del handoff) todavía no usa el flag para su
"Enable": tocar ese pipeline es un cambio de contrato de entrega y merece su propio corte, con su
propio test de export. Tampoco hay toggle en el editor del dashboard: el flag se escribe por MCP
(`add_frame`/`update_frame`/`replace_scene`) y el editor lo preserva porque reconstruye desde la
escena. Queda como follow-up explícito, no como deuda silenciosa.

Piezas: `packages/domain/src/scene.ts` (`isInteractive`, `frameIsInteractiveOf`,
`validateSceneV2`), `packages/mcp-server/src/scene-tools.ts` (esquema de `add_frame` y
`update_frame`), `apps/api/src/viewer/views/scene.ts` (la marca en la barra).

### 16.6 Apariencia por elemento interno

Estado: edición de apariencia sobre el elemento seleccionado. No cambia ningún formato público: ni
el `pick`, ni el HTML del sandbox, ni el esquema de la escena.

**Las secciones.** El inspector del elemento muestra cinco secciones: **Fill** (un color con
muestras, selector y campo hex), **Opacity** (0–100 %), **Radius** (todas las esquinas o una por
esquina), **Border** (todos los lados o uno por lado, con ancho, estilo y color) y **Shadow** (una
sola `box-shadow` a partir de desplazamientos, desenfoque y color). Fill, Border y Shadow pueden no
existir: en ese caso la sección es sólo su título con un botón `+`, y una vez agregada el botón pasa
a `−` para quitarla. No hay interruptores `None` ni campos vacíos a la vista. Las secciones ya
están en el inspector, que aparece con la selección.

**El inspector.** Hay un solo inspector y sólo aparece cuando hay algo seleccionado: un texto del
canvas, un elemento dentro de un artboard o el artboard mismo (un press sobre el `body` del
artboard lo selecciona). Flota sobre el canvas, a la derecha, sin quitarle ancho, así que
seleccionar algo nunca mueve el lienzo. Su cabecera nombra lo seleccionado y trae el botón para
cerrarlo; cerrarlo deja la selección intacta y vale sólo mientras siga seleccionado lo mismo. El
inspector del artboard muestra su tamaño (sólo lectura), bloquear posición, mover a otra página y
exportar PNG. Escape cierra primero lo que haya abierto dentro del inspector (por ejemplo, las
muestras de color) y después deselecciona, lo que también lo cierra.

Cada sección es una función pura de la apariencia (`interiorAppearanceSectionsOf`), así que el
panel se prueba sin DOM: los campos, sus límites y sus opciones se comparan contra un valor de
apariencia, y cada cambio pasa por un reductor (`interiorAppearanceUpdated`) que recorta en vez de
aceptar lo que un campo libre pueda escribir.

**Qué se escribe.** La apariencia se traduce a declaraciones inline (`interiorAppearancePatchOf`),
nunca a CSS generado: `background-color`, `opacity` (el porcentaje se convierte a 0–1 y el 100 % no
se escribe, porque es el valor por defecto), `border-radius` **o** los cuatro
`border-*-radius`, `border-width`/`-style`/`-color` **o** los doce `border-<lado>-*`, y
`box-shadow` en forma de string (`0px 4px 12px #000000`). El modo uniforme limpia la familia por
lado y el modo por lado limpia los atajos, así que cambiar de modo nunca deja restos del anterior.
Un valor en `null` en el parche significa **borrar** la declaración: quitar el fill borra
`background-color` en lugar de escribir `transparent`. Al leer, un color inline que el navegador
reescribió como `rgb()` vuelve a hex; un color calculado no se adivina.

**Lista blanca y límites.** Escribir estilos dentro del iframe es la operación más delicada del
editor, así que la lista blanca es corta y cerrada (`INTERIOR_APPEARANCE_RULES`, 23 propiedades) y
cada propiedad tiene un tipo con su propio patrón (`INTERIOR_APPEARANCE_PATTERNS`): color hex de 3,
4, 6 u 8 dígitos, opacidad 0–1 con hasta tres decimales, longitudes en `px` hasta 9999, radio de 1
a 4 longitudes, estilos de borde de un conjunto de cinco palabras y una sombra con tres longitudes
hasta 512 y un color hex. Además: un parche no puede traer más de 32 declaraciones y ningún valor
pasa de 128 caracteres. Las mismas reglas, patrones y límites viajan como literales al cuerpo del
puente: el frame valida por su cuenta y el test de paridad comprueba que el frame acepte
exactamente los valores que el dominio acepta.

**El canal.** El cuerpo del puente de interior está duplicado byte a byte en el visor y está
anclado por un test de paridad, así que la escritura viaja por un **segundo** cuerpo
(`interiorAppearanceBridgeBody`) que el editor compone a continuación del primero, con el mismo
canal, la misma versión, el mismo nonce y la misma verificación de `requestId`. Los tipos de
mensaje son disjuntos: el puente de lectura ignora `artboard:patch` y el de escritura ignora
`artboard:snapshot`. Del lado del frame, un parche que nombra una propiedad fuera de la lista, un
valor fuera de patrón, un `id` que no es un camino de índices o un nodo que no existe responde
`artboard:error` (`unsupported` u `out-of-frame`) y **no toca el elemento**: el DOM queda como
estaba.

**Lectura y round-trip.** Un nodo se identifica por su camino (`interiorSnapshotNodeOf`), el mismo
que devuelve el hit-test y que usa el árbol de capas. Después de cada escritura, y al cambiar de
nodo, de artboard, de sección o de modo: el editor vuelve a pedir `artboard:snapshot` y el panel se
llena con los valores actuales (`interiorAppearanceOf`). La lectura prefiere el atributo `inline`
del nodo —lo que el editor escribió— y cae a los `styles` calculados que el snapshot ya trae para
`background-color`, `opacity` y el borde uniforme. La lista de lectura del snapshot **no** se
amplía con las longhand por lado ni con `box-shadow`: en un navegador real esas propiedades
calculadas nunca vienen vacías, y sumarlas inflaría cada snapshot hasta el techo de bytes.

**Lo que este corte no hace.** No persiste el outline completo en la escena: la escritura vive en
el DOM del frame mientras el preview está montado, y la escena sigue siendo la fuente de verdad de
los nodos del lienzo. Convertir la apariencia en overrides de la escena (y su re-serialización con
el tokenizador de §16.2) llega con el corte de persistencia; el parche ya produce declaraciones
válidas y acotadas, que es la entrada que ese corte necesita.

Piezas: `packages/domain/src/interior-appearance.ts` (lista blanca, patrones, límites, parche,
lectura, cuerpo del segundo puente), `apps/dashboard/src/canvas/interior-appearance-panel.ts` (secciones,
reductor y markup del panel), `apps/dashboard/src/canvas/artboard-frame.tsx` (canal `snapshot`/`patch` y
montaje del panel), `apps/dashboard/src/canvas/hooks/useInteriorSession.ts` (selección, pedido de snapshot y
reenvío del parche), `apps/dashboard/src/canvas/interior-selection.ts` (composición del documento y
validación de respuestas).

### 16.7 Inserción de piezas en el interior

Estado: inserción sobre el elemento seleccionado de un artboard v2, en modo edición. No cambia
ningún formato público y **no** persiste nada nuevo.

**Las cinco herramientas.** El menú Insertar de la barra del elemento (§16.4) ofrece texto,
envolver en stack, envolver en grid, rectángulo contenedor y enlace sobre la selección. No hay una
segunda barra flotante.

**Dónde se ancla y por qué respeta el flujo.** El ancla es la selección actual, que es lo que deja
un click en el canvas. La pieza se ubica en `before`, `after` o `into` según el rol del ancla tal
como lo derivó el snapshot (§16.1): con un contenedor (`row` o `column`) el destino es `into`, así
que la pieza entra como hijo de flujo del flex o grid que ya está ahí y el layout la acomoda; con
cualquier otra hoja el destino es `after`. Ninguna pieza escribe `position`, `top` ni `left`: nada
se saca del flujo, y por eso insertar dentro de un contenedor existente es un drop-in y no una capa
flotante. `stack`, `grid` y `link` envuelven el ancla en el lugar: el contenedor nuevo toma el lugar
del ancla y el ancla pasa a ser su único hijo, que es lo que hace que la selección quede dentro de
lo que se acaba de crear.

**Estilos por defecto.** Salen de `INTERIOR_INSERT_PIECES`, una tabla cerrada por tipo: el texto
usa `margin`, `font-size`, `line-height` y `color`; el stack usa `display: flex`,
`flex-direction: column` y `gap`; el grid usa `display: grid` y una plantilla de dos columnas; el
rectángulo usa ancho, alto, `background-color` y `border-radius`; el enlace usa `href="#"` local más
color y subrayado. Son declaraciones inline, del mismo tipo que la apariencia de §16.6 ya escribe,
así que el panel de apariencia las puede leer y editar sin traducción.

**El comando.** `artboard:insert {requestId, kind, anchorNodeId, position}` viaja con el mismo canal,
la misma versión, el mismo nonce y el mismo `requestId` que el resto del protocolo, y el frame
responde `artboard:insert:result {requestId, kind, nodeId, digest}` con el camino de la pieza nueva
y el digest del documento después de la mutación. Un `kind` o un `position` fuera del contrato
responde `artboard:error` con `unsupported`; un ancla que no es un camino de índices o que no existe
responde `out-of-frame`. En los dos casos el DOM queda como estaba: la validación corre antes de
tocar nada, y el camino de la pieza se vuelve a resolver después de insertar, así que un resultado
que no se puede ubicar se reporta como error en lugar de mentir con un id inventado.

**El tercer cuerpo del puente.** El puente de lectura está duplicado byte a byte en el visor y lo
ancla un test de paridad, así que la inserción viaja por un cuerpo propio
(`interiorInsertBridgeBody`) que el editor compone a continuación de los otros dos, con los mismos
literales de canal, versión y nonce. Los tipos de mensaje son disjuntos: el cuerpo de inserción
ignora `artboard:snapshot` y `artboard:patch`, y los otros dos ignoran `artboard:insert`. El digest
que devuelve se calcula con el mismo algoritmo que el puente de lectura, copiado a propósito en vez
de compartido, y un test corre los dos cuerpos sobre el mismo DOM falso y compara el digest del
snapshot con el de la respuesta: si los algoritmos se separan, ese test falla.

**La pieza nueva queda seleccionada.** El camino de un nodo se desplaza al insertar, así que el
editor no adivina: toma el `nodeId` de la respuesta, vuelve a pedir `artboard:snapshot` y deriva la
selección del snapshot (`interiorInsertedSelectionOf`, con el mismo `id`, `ancestors`, `tag` y `box`
que produce el hit-test). Así se reusa la selección de §16.4 sin abrir un camino paralelo, y el
outline, los handles y la barra del elemento siguen a la pieza nueva sin código nuevo.

**Duplicar y eliminar.** Viajan por el mismo cuerpo del puente con
`artboard:structure {requestId, op, nodeId}`, donde `op` es `duplicate` o `remove`, y el frame
responde `artboard:structure:result {requestId, op, nodeId, digest}`. Duplicar inserta una copia
profunda justo después del elemento y devuelve el camino de la copia; eliminar quita el elemento y
devuelve el camino del padre. En los dos casos el editor selecciona ese nodo con el mismo camino que
la inserción. `html`, `head` y `body`, y los hijos directos del documento, no se pueden duplicar ni
eliminar: responden `artboard:error` y el DOM queda como estaba.

**Persistencia: la misma estrategia.** Igual que §16.6, este corte no persiste el outline completo.
La inserción vive en el DOM del frame mientras el preview está montado, la escena sigue siendo la
fuente de verdad de los nodos del lienzo, y el digest es la única marca de que el frame cambió.
Convertir piezas en overrides de la escena —con la re-serialización estable de §16.2— queda para el
corte de persistencia, que es el mismo que ya espera la apariencia.

Piezas: `packages/domain/src/interior-insert.ts` (tipos, tabla de piezas, validación, cuerpo del
tercer puente), `apps/dashboard/src/canvas/interior-selection.ts` (acciones, posición por rol, geometría de
la pill, lectura del snapshot), `apps/dashboard/src/canvas/interior-insert-toolbar.tsx` (la pill),
`apps/dashboard/src/canvas/artboard-frame.tsx` (canal `insert`),
`apps/dashboard/src/canvas/hooks/useInteriorEdits.ts` (ancla, pedido y selección de la pieza nueva).

### 16.8 Export de un PNG por selección

Estado: export a PNG del elemento interno seleccionado o del artboard completo, en 1× o 2×,
desde **Properties › Export**. No cambia ningún formato público: no hay endpoint nuevo, no cambia
el `pick`, no cambia la escena y no se agrega ninguna dependencia.

**Qué exporta.** El bloque Export del panel de propiedades ofrece dos objetivos y dos escalas. Con
objetivo _Selection_ el recorte es la caja del nodo tal como la reporta el snapshot de §16.1
(`box` en coordenadas del frame); con objetivo _Artboard_ el recorte es la caja del nodo raíz, es
decir el documento completo. La escala multiplica solo el ráster: 1× produce `width×height`
píxeles y 2× el doble, mientras el recorte sigue expresado en píxeles del documento.

**Por qué no lo hace el servidor.** El pipeline de composición del visor
(`apps/api/src/viewer/views/delivery.ts`) produce un documento HTML autocontenido: el artboard
viaja como `iframe` sobre una URL `data:` sellada, con CSP `default-src 'none'` y el puente de
overrides ya inyectado. Ese documento es la entrega, **no** un ráster: convertir HTML y CSS en
píxeles exige un motor de render (Chromium headless) o un rasterizador de terceros
(`sharp`/`resvg`/`satori`), y el repositorio no tiene ninguno de los dos. Implementarlo habría
significado una dependencia nueva y un navegador headless en el servidor, que este corte prohíbe
explícitamente; por eso el PNG se compone en el cliente, donde el HTML del artboard ya está
disponible (el editor lo pide con el mismo `pick` de `artboard-source.ts`) y donde el navegador es
al motor de render que ya está en ejecución.

**Cómo se compone.** Tres pasos, todos con piezas puras y verificables sin DOM:

1. `artboardExportRefusalOf` decide si el export es posible y con qué recorte. Devuelve la región
   (caja recortada a los límites del documento, tamaño en píxeles según la escala) o un mensaje
   de negativa: sin snapshot, selección sin área dentro del artboard, o export por encima del
   techo de `ARTBOARD_EXPORT_MAX_PIXELS` (4096 px por lado).
2. `artboardExportSvgOf` arma un SVG con el recorte como `viewBox` y el tamaño de salida como
   `width`/`height`, con el cuerpo del artboard dentro de un `foreignObject` que cubre el
   documento entero: el `viewBox` es el que recorta, así que la disposición original no se toca.
   El CSS del artboard viaja inline, y la tipografía que el snapshot reportó para la raíz se
   escribe en el `style` del contenedor.
3. El SVG se carga como imagen, se dibuja en un `canvas` del tamaño de salida y se serializa con
   `toBlob("image/png")`. La descarga usa el mecanismo del app: un `Blob`, un `a[download]` con el
   nombre ya normalizado (`design-elemento-2x.png`) y la URL del objeto revocada después.

**Límites conocidos, y por qué se avisa en vez de fallar en silencio.** Un artboard que referencia
recursos remotos (`<img src="https://…">`, `url(https://…)` o `@import`) haría que el `canvas`
quede contaminado y `toBlob` revienta; el export detecta la referencia antes de rasterizar y
responde con el mensaje `ARTBOARD_EXPORT_BLOCKED` más la URL culpable. Las tipografías web
externas no se cargan dentro del `foreignObject`, así que el texto cae a la familia de respaldo: es
una diferencia real frente al artboard en pantalla y se documenta acá, no se disimula. El CSS con
selectores `body` no alcanza al contenedor del export (que es un `div`); lo que sí viaja es la
tipografía y el color de raíz que el snapshot trae. Los `data:` URL funcionan sin problema, que es
el caso de los artboards autocontenidos del producto.

Piezas: `apps/dashboard/src/canvas/artboard-export.ts` (región, recorte, SVG, detección de recursos
remotos, nombre de archivo y copy), `apps/dashboard/src/canvas/artboard-export-png.ts` (fragmento con
`DOMParser`, rasterizado con `canvas` y descarga), `apps/dashboard/src/canvas/interior-export-markup.ts`
(bloque Export del panel), `apps/dashboard/src/canvas/hooks/useInteriorEdits.ts` (pedido del HTML del artboard
y estado del export).

### 16.9 Reordenar elementos internos

Estado: reordenado por drag dentro del artboard, con dos superficies y un comando nuevo del
interior. No cambia la escena, ni la persistencia, ni el HTML sellado del `pick`.

**El comando.** Ordenar es una escritura en el DOM del frame, así que viaja por el mismo canal que
`artboard:patch` y con la misma forma: `artboard:move {requestId, nodeId, parentId, index}`. El
`index` es la posición entre los hijos del padre **después** de que el nodo haya salido de la
lista, que es exactamente lo que espera `insertBefore`: mover un nodo de índice 0 al índice 1 de
su propio padre significa "queda detrás de su hermano siguiente", no "vuelve a su lugar". El
puente valida la forma, busca los dos nodos por camino, aplica `insertBefore` (`removeChild` lo
hace el propio DOM cuando el nodo cambia de padre) y responde `artboard:move:result` con el camino
**nuevo** del nodo movido, el camino del padre, la posición real que ocupó y el digest del
documento después del cambio, más `changed`. Cuando la posición pedida es la que el nodo ya ocupa,
responde `changed: false` con el digest intacto y no toca el DOM.

**Las reglas.** Un nodo no se mueve dentro de sí mismo ni de su propio subárbol (`invalid-edit`), no
entra en un campo de formulario ni en un subárbol `contenteditable` (`invalid-edit`, el puente
mira el atributo y todos los ancestros del padre nuevo), no supera la profundidad del protocolo
(`INTERIOR_MAX_DEPTH`, 24, contada como profundidad del padre más la altura del subárbol movido) y
no acepta un `index` negativo, fraccionario o más allá del final del padre. El nodo raíz (`"0"`)
nunca se mueve. Un nodo que no puede tener hijos no se ofrece como destino "dentro": el puntero en
su banda media cae a "después", así que una fila hoja nunca promete un destino que no puede tomar.

**El árbol de capas.** Cada fila es arrastrable y la posición del puntero decide el destino, con el
mismo reparto que el editor de referencia: el cuarto superior de la fila significa **antes**, el
cuarto inferior **después** y el medio **dentro**; la fila se marca con `data-drop` y el origen con
`data-dragging`, y el indicador es solo CSS. La resolución vive en el dominio
(`interiorMoveTargetOf`), no en el componente: dado el snapshot, el nodo que se arrastra, la fila
de destino y la colocación, devuelve el `{parentId, index}` listo para el puente, con el ajuste de
índice cuando el nodo ya estaba en ese padre y salía de una posición anterior al destino. Los
rechazos (`guarded`, `too-deep`, `cycle`, `missing-node`) se muestran como un aviso del panel; un
destino que no cambia nada no dice nada.

**El canvas.** Arrastrar con el elemento ya seleccionado mueve el outline sin tocar el frame: el
rectángulo se dibuja desplazado mientras el gesto está armado. Al soltar, el editor pide un
hit-test en el punto de destino (con un `requestId` de tipo `move:`), y con el `box` del impacto y
la posición del puntero resuelve la misma colocación que el árbol; el resultado se manda al puente
y, cuando el movimiento se aplica, la selección sigue al nodo por su camino nuevo mientras se
refresca el snapshot. Un clic sin arrastre sigue seleccionando como siempre: el gesto solo se arma
después del umbral de arrastre.

**El teclado.** Alt+↑/↓ mueve el elemento seleccionado entre sus hermanos, con la paridad pedida
respecto de frames y notas: arriba es el hermano anterior y abajo el siguiente, y en los bordes no
pasa nada. Frames y notas se reordenan por z-order en la escena; el interior se reordena en el
orden del documento, que es el que el árbol muestra y el que el DOM tiene.

**Lo que este corte no hace.** No hay undo/redo del interior: el historial del editor cubre la
escena, y las escrituras del interior (parche, texto, apariencia, orden) todavía no entran en él,
así que deshacer un movimiento llega con el corte que unifique las dos escrituras. Y no persiste:
igual que el parche y la apariencia, el movimiento vive en el DOM del frame mientras el preview
está montado; la escena sigue siendo la fuente de verdad de los nodos del lienzo y la escritura
del HTML reordenado con el serializador de §16.2 llega con la ola de integración. Inventar aquí una
persistencia parcial dejaría el editor con dos verdades.

Piezas: `packages/domain/src/interior-move.ts` (forma del pedido, matemática del drop, resolución a
`{parentId, index}`, paso entre hermanos, guardas), `packages/domain/src/interior-protocol.ts`
(comando y respuesta `artboard:move`/`artboard:move:result`), `packages/domain/src/interior-bridge.ts`
y `apps/api/src/viewer/interior-bridge-script.ts` (aplicación en el frame, con paridad byte a byte),
`apps/dashboard/src/canvas/interior-tree.ts` y `apps/dashboard/src/canvas/interior-layers.ts` (filas
arrastrables y drop-target), `apps/dashboard/src/canvas/interior-selection.ts` (canal `move` y textos de
rechazo), `apps/dashboard/src/canvas/artboard-frame.tsx`, `apps/dashboard/src/canvas/hooks/useStageGestures.ts` (gesto
en el canvas) y `apps/dashboard/src/canvas/hooks/useCanvasShortcuts.ts` (Alt+↑/↓).

### 16.10 Escape: una pila de capas

Escape tiene un solo dueño en el dashboard: `components/ui/dismiss-stack.ts`. Cada cosa que se
puede cerrar se registra mientras está abierta con `useDismissLayer(open, close, level)`, y un
único listener de `keydown` en `document`, en fase de captura, cierra la capa más alta y consume la
tecla. Como escucha antes que cualquier guard de tipeo, Escape funciona con el foco en un input, un
select o dentro del `iframe` (vía `artboard:escape`, §16.5 y la sección de Interact). Con la pila
vacía la tecla pasa sin tocar.

Los niveles fijan el orden, de arriba hacia abajo: popover o menú (60), renombrado inline (50),
panel flotante (40), edición de texto (30), modo Interact (20) y selección (10). Dos capas del mismo
nivel cierran primero la más nueva. El orden se decide por nivel y no por orden de registro, así que
es estable aunque un hijo y su padre se abran en el mismo render. Los `Popover` y `DropdownMenu` de
Radix anulan su propio Escape para que una sola pulsación no cierre dos cosas, y el `Menu`
compartido también se registra.

Un diálogo modal (Compartir, Eliminar) bloquea la pila mientras está abierto: `DialogContent` monta
un `DismissBlock`, Radix conserva su Escape y el canvas no pierde la selección por debajo.

## 17. Glosario

- **Artefacto** — el objeto con dueño. Tiene un tipo y una revisión publicada.
- **Revisión / instantánea** — una versión cerrada del documento, con su firma. Nunca se
  modifica.
- **Operación** — una escritura mínima y atómica ("reemplazá este texto", "moví este nodo"),
  con autor y versión base.
- **Bitácora** — la lista append-only de operaciones aplicadas desde la última instantánea.
- **Borrador** — el estado vivo donde se trabaja; no versionado. Se publica para convertirlo en
  instantánea.
- **Registro de tipos** — la tabla única, en código, que dice qué capacidades tiene cada tipo.
- **Escena** — el documento de un canvas o un deck: nodos con identificador, geometría y
  estilo.
- **Layout** — las reglas que resuelven dónde termina cada cosa; una sola implementación
  compartida por servidor y visor.
- **Firma (sha256)** — huella del contenido. Cambia un byte, cambia la firma.
- **Origen opaco** — un marco del navegador sin identidad propia: no puede guardar datos ni
  llamar a la red. Es lo que hace seguro mostrar HTML ajeno.
- **Ancla** — el lugar del documento al que se pega un comentario.
- **Nodo** — una parte con identidad de un canvas (un marco, un texto, una imagen).
