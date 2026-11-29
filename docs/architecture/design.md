# Diseño: modelo, superficies y operaciones

**Estado:** actual. Describe lo que corre en `feat/artifacts-design` (integrado desde `main` en `af04863`).
**Fecha:** 2026-11-28. **Alcance:** páginas HTML y Diseños interactivos; no reemplaza la investigación histórica de [canvas.md](canvas.md), que conserva el porqué y el plan por fases.

Este documento responde tres preguntas: **qué cambió** respecto del Artiflow anterior, **qué conceptos** usa el producto ahora y **cómo funciona la arquitectura actual** de punta a punta.

---

## 1. Qué cambió

Antes de esta épica, Artiflow publicaba páginas HTML y documentos Markdown, y tenía un canvas donde cada frame era un rectángulo con nodos de geometría fija. Un agente podía publicar un HTML interactivo, pero no podía **reunir interfaces vivas**, compararlas, probarlas ni pedir cambios sobre un elemento.

Ahora hay dos salidas de primera clase:

| Antes                       | Ahora                                                                       |
| --------------------------- | --------------------------------------------------------------------------- |
| Página HTML o Markdown      | Igual, y además un **Diseño** con artboards vivos.                          |
| Frame = nodos posicionados  | Frame puede ser un **artboard**: referencia a una revisión HTML inmutable.  |
| Un HTML se reemplaza entero | Un Diseño guarda **overrides** de texto/estilo sin tocar el HTML de origen. |
| Sin páginas internas        | **Páginas de diseño**, notas, títulos, guías y lock dentro de un Diseño.    |
| Sin prototipos              | **Focus**, **Play** y navegación entre pantallas.                           |
| Sin feedback dirigido       | **Pedir un cambio** desde una selección, con ancla por artboard y revisión. |
| Versiones solo por API      | Abrir/comparar/restaurar revisiones y **enlaces públicos fijados**.         |
| Un canvas básico            | **Tokens, componentes**, sistema de diseño y **entrega** con copia sellada. |

Las diez entregas que produjeron esto:

| #   | Entrega                       | Qué dejó                                                                                                 |
| --- | ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| 01  | Crear y abrir Página o Diseño | `url` en la respuesta MCP; registro lee `canvas` como **Diseño**; escena inválida rechazada al publicar. |
| 02  | Artboards vivos               | `frame.source {artifactId, revisionId, mode}`; render sellado; viewport 390/1280.                        |
| 03  | Focus y Play                  | `?frame&view&width`; enlace profundo; navegación por mensajes cerrados.                                  |
| 04  | Pedir cambios                 | Puente de selección; referencia portable; ancla `artboard-point`; redacción fail-closed.                 |
| 05  | Revisiones y enlaces          | `?revision=`; comparar A/B; restore con CAS; `pinnedRevisionId` en links públicos.                       |
| 06  | Páginas, notas, guías, lock   | `pages`, anotaciones `title`/`note`, `guides`, `locked`; lock aplicado en el motor.                      |
| 07  | Edición directa               | `overrides` por frame y elemento; picker; variantes; undo.                                               |
| 08  | Sistema de diseño             | `system {tokens, components}`; presets reutilizables; `scene_system`.                                    |
| 09  | Biblioteca y retomar          | Filtro por tipo; 404 de targets inválidos; ejemplos; `artifact_resolve_link`.                            |
| 10  | Entrega                       | `delivery` por frame; traspaso; resumen; copia HTML sellada con manifiesto.                              |

---

## 2. Conceptos

```mermaid
flowchart TD
  A["Artifact"] --> B["Página HTML"]
  A --> C["Diseño"]
  A --> D["Markdown"]
  C --> E["Canvas (vista general)"]
  C --> F["Páginas de diseño"]
  F --> G["Artboards"]
  F --> H["Notas y títulos"]
  G --> I["Overrides"]
  G --> S["source: Artifact HTML + revisión"]
  C --> J["Sistema de diseño: tokens + componentes"]
  C --> K["Entrega: marcas + traspaso"]
  E --> L["Focus"]
  E --> M["Play"]
```

### Artifact

Un resultado con identidad, revisiones, permisos y enlace propios. Los kinds vigentes son `html`, `markdown`, `canvas` y `deck`. En la interfaz, `canvas` se lee **Diseño**.

### Página HTML (`html`)

Una pieza autónoma con su propio visor: informe, dashboard, demo o herramienta. Puede ser interactiva y responsive. No está dentro de un Diseño y no tiene artboards. Conserva su enlace y su URL al publicarse.

### Diseño (`canvas`)

El artifact que reúne propuestas. Se guarda como una **escena** JSON versionada y se abre en un canvas. Sus partes:

- **Canvas**: la vista general donde se acomodan y comparan artboards y notas. No es un objeto persistido aparte: es un modo de ver el Diseño.
- **Página de diseño**: una sección del mismo Diseño que agrupa artboards y notas (`pages`). No confundir con una **Página HTML**: la página de diseño vive dentro de un Diseño; la Página HTML es un artifact independiente.
- **Artboard**: una pantalla, variante o recorrido que ocupa un lugar en el canvas. Puede ser una **referencia viva** a una revisión HTML (`source`, formato v1), un **artboard con HTML inline** (`html` + `mode`, formato v2) o un frame declarativo con nodos. En el lenguaje del producto, «artboard» suele implicar una vista HTML; un frame sin vista es un frame de composición.
- **Nota**: un nodo de lienzo con semántica. `title` es un título de **varios** artboards (exige al menos dos targets); `note` es un sticky. No aparecen en Focus ni en Play.
- **Guía**: overlay de columnas, filas o grid para alinear. No cambia la geometría y no aparece en Play.

### Variante y revisión

Son ejes distintos:

- **Variante**: dos propuestas que se comparan a la vez (A y B). Cada una es un artboard con su propio estado y overrides.
- **Revisión**: la misma propuesta antes y después de publicar (v12 y v13). Es un snapshot inmutable del Diseño.

Un Diseño puede tener varias variantes, y cada variante evoluciona por revisiones.

### Fuente de un artboard (`source`)

```json
"source": {
  "artifactId": "0d5b0f6a-…",
  "revisionId": "8f0d9c2e-…",
  "mode": "fluid"
}
```

- `artifactId`: la Página HTML de origen.
- `revisionId`: la revisión **fijada**. Publicar una revisión nueva del origen no cambia el artboard.
- `mode`: `fixed` conserva el ancho del frame; `fluid` se prueba a 390 o 1280 y reacomoda el contenido.

En el formato v1 el HTML del origen nunca se copia dentro del Diseño ni se reescribe, y el artboard conserva el enlace y los permisos de la Página HTML. El formato v2 reemplaza esa referencia por el HTML inline (ver «Formato v2»).

### Focus y Play

- **Canvas**: ver el conjunto, mover, comparar.
- **Focus**: abrir un artboard ocupando la vista, cambiar 390/1280 y volver al canvas conservando zoom, paneo y selección.
- **Play**: operar el prototipo, navegar entre pantallas conectadas y ocultar herramientas de edición, notas y guías.

### Override

Una edición visual guardada **al lado del frame**, no en el HTML de origen. Se identifica por una clave estable del elemento (`#id`, un selector de atributo o el texto) y admite:

- `text` (hasta 400 caracteres);
- `color`, `fontSize` (6–200), `align` (left/center/right), `spacing` (0–96, espaciado entre letras).

Los overrides viven en `frame.overrides` con la revisión del source sobre la que se editaron. Si el source cambia de revisión, quedan `stale` y no se aplican; una edición deliberada los rebindea. Un frame bloqueado no se mueve ni se borra, pero su texto y color sí se editan.

### Token y componente

- **Token**: un valor con nombre de color, tamaño de fuente o espaciado. Se guarda en `scene.system.tokens` y el puente lo declara como variable CSS en cada artboard. Un estilo puede referenciar `{"token":"primary"}` en vez de un literal; cambiar el token actualiza las propuestas que lo nombran.
- **Componente**: un **preset** con nombre, no markup compartido. Agrupa localizadores y estilos reutilizables y se ata a un artboard con `componentIds`. Cambiar el preset común se propaga a las instancias; un override local pisa **propiedad por propiedad**.

### Pedido de cambio

Una solicitud iniciada por una persona sobre un elemento de un artboard. Viaja con: Diseño, artboard, revisión fijada, elemento/punto y el texto de la persona. El HTML solo puede **proponer** una selección; la persona confirma. Se guarda como comentario con ancla `artboard-point`.

### Entrega

El conjunto de pantallas que se entrega, su estado y su traspaso:

- `frame.delivery`: `approved` o `exploratory`.
- `scene.delivery`: `startFrameId` (debe estar marcado) y `notes`.
- Una **copia HTML autocontenida** con solo las pantallas marcadas, contenido sellado, estados, inicio y un manifiesto verificable.
- Un **resumen portable** legible por personas y agentes.

### Enlace fijado

Un enlace público que muestra siempre una revisión concreta (`pinnedRevisionId`) en vez de seguir la última publicación. Un enlace fijado no sirve comentarios; revocar el acceso lo corta. Un enlace sin pin sigue la última.

---

## 3. Modelo de la escena

Una escena es el JSON que se guarda como revisión del Diseño. Forma actual (campos opcionales omitidos cuando no se usan, para conservar los bytes de los documentos anteriores):

```json
{
  "formatVersion": 1,
  "frames": [
    {
      "id": "a",
      "name": "Propuesta A",
      "x": 0,
      "y": 0,
      "w": 1440,
      "h": 900,
      "nodes": [],
      "page": "exploracion",
      "source": { "artifactId": "…", "revisionId": "…", "mode": "fluid" },
      "overrides": {
        "sourceRevisionId": "…",
        "entries": [
          { "key": "node:#cta", "selector": "#cta", "text": "Continuar", "style": { "color": { "token": "primary" } } }
        ],
        "variant": "comfortable",
        "componentIds": ["button-primary"]
      },
      "delivery": "approved",
      "locked": false
    }
  ],
  "nodes": [
    {
      "id": "n1",
      "type": "rect",
      "x": 0,
      "y": -120,
      "w": 800,
      "h": 80,
      "fill": "#111",
      "annotation": { "kind": "title", "targets": ["a", "b"] }
    }
  ],
  "pages": [{ "id": "exploracion", "name": "Exploración" }],
  "guides": { "kind": "columns", "count": 12, "gutter": 24, "margin": 80 },
  "system": {
    "tokens": [{ "id": "primary", "kind": "color", "name": "Primary", "value": "#ff6a2b" }],
    "components": [
      {
        "id": "button-primary",
        "name": "Primary button",
        "entries": [{ "selector": "#cta", "style": { "color": { "token": "primary" } } }]
      }
    ]
  },
  "delivery": { "startFrameId": "a", "notes": "Entregar A; B queda como exploración." }
}
```

### Límites del modelo

| Límite                                 | Valor                                           |
| -------------------------------------- | ----------------------------------------------- |
| Frames por Diseño                      | 200                                             |
| Nodos por escena                       | 2.000                                           |
| Profundidad                            | 2 (un frame contiene nodos; no hay anidamiento) |
| Páginas de diseño                      | 40                                              |
| Guías                                  | 24 (un spec por escena)                         |
| Overrides por frame                    | 40                                              |
| Componentes atados por frame           | 8                                               |
| Tokens por sistema                     | 60                                              |
| Componentes por sistema                | 24                                              |
| Entradas por componente                | 20                                              |
| Notas de traspaso                      | 2.000 caracteres                                |
| Texto de un override                   | 400 caracteres                                  |
| Tamaño de fuente                       | 6–200                                           |
| Espaciado                              | 0–96                                            |
| Viewports de artboard                  | 390 y 1280                                      |
| HTML inline de un artboard             | 1 MiB                                           |
| Enlace de Play: estado entre pantallas | 2.048 caracteres                                |

### Reglas estructurales

- `title` exige al menos dos targets; un target debe ser un frame existente.
- Un frame con `source` no admite nodos (`invalid_source`); su contenido es el HTML referenciado.
- `source.artifactId` y `source.revisionId` son UUID; `mode` es `fixed` o `fluid`.
- Los localizadores aceptados son `#id` sin escapes, un único selector de atributo (`[data-testid="cta"]`) o el texto del elemento. `.cta`, `#a .b` y combinadores se rechazan.
- Un token referenciado que ya no existe no aplica nada; el campo queda sin valor resuelto.
- Un `startFrameId` que no está marcado para entrega se rechaza (`invalid_delivery`).

### Formato v2 (el formato escrito)

Todo Diseño se guarda como v2 (`formatVersion: 2`) autocontenido. Un Diseño nuevo nace con su página por defecto y sus artboards llevan el HTML dentro de la escena; un Diseño v1 existente se migra al abrir su borrador, con el mismo CAS, y su Página HTML externa no se borra ni se reescribe. Las revisiones viejas se siguen leyendo como v1.

- `formatVersion: 2` exige `pages` (1–40, ids y nombres válidos): un Diseño nunca queda sin páginas.
- Un artboard v2 es `{ id, name, x, y, w, h, html, mode }`: `html` es el documento UTF-8 completo (no vacío, hasta 1 MiB por artboard y 8 MiB por escena) y `mode` es `fixed` o `fluid`. No existe `source` en v2: rechazarlo es un error nombrado.
- `html` y `nodes` son mutuamente exclusivos: un frame con nodos sigue siendo un frame heredado válido dentro de la página.
- Los overrides usan `htmlDigest` (sha256 hex del HTML) en lugar de `sourceRevisionId`; comparar el digest actual con el guardado decide el estado stale.
- Un ancla `artboard-point` de un artboard inline identifica la propuesta por `htmlDigest`, no por la revisión de un artifact externo.
- La entrega manifiesta el `htmlSha256` del HTML inline en lugar del `source`; un frame incluido sin HTML se rechaza con `frame_without_html` y su frame id.
- `page` sigue siendo opcional en un frame v2: sin `page`, el frame pertenece a la **primera** página. Todo `page` presente debe nombrar una página existente. La migración escribe siempre la página explícita, así que un documento migrado no depende de esa regla.
- El motor de escena opera v2: `add_frame` y `update_frame` aceptan `html` y `mode`, `props.page` mueve un artboard entre páginas, `apply_component` y los overrides usan el `htmlDigest`, `remove_page` rechaza la última página de un v2 (`last_page`) y escribir `html` sobre un documento v1 se rechaza con `legacy_format`. `replace_scene` v2 persiste sobre un borrador v2, y `artifact_write`/`artifact_commit` guardan un canvas v2 o migran uno v1 con el lector real; si una fuente no se puede leer la migración devuelve un error tipado y no escribe.
- `scene_read` no entrega el HTML completo por defecto: devuelve `mode`, `htmlSha256` y `htmlBytes`, y el HTML sólo cuando entra en la ventana de lectura o con `includeHtml`. `scene_outline` informa `htmlBytes` por artboard inline.
- Ya no existe la ruta de refresh de source ni el chip de revisión fijada con «Update to latest revision»: el picker de un artboard inline sirve su HTML desde el borrador y un artboard v1 sigue resolviendo su `source` como lectura heredada.

---

## 4. Persistencia, borrador y publicación

Artiflow no guarda «el artifact»: guarda **revisiones inmutables** y un puntero a la actual.

```mermaid
sequenceDiagram
  participant A as Agente o editor
  participant E as Motor de escena
  participant DB as PostgreSQL
  participant S3 as Storage
  A->>E: operación(es) con baseSeq + idempotencyKey
  E->>DB: leer borrador
  alt baseSeq viejo
    E-->>A: conflicto con la secuencia vigente
  else coincide
    E->>E: validar y aplicar
    E->>DB: append operación (seq nueva)
    opt umbral de congelado
      E->>S3: snapshot canónico
      E->>DB: insertar revisión y mover puntero
    end
    E-->>A: aplicado (seq nueva)
  end
```

- **Borrador**: `documentDrafts` guarda el estado vivo y su `seq`. El editor y MCP leen el borrador.
- **Operaciones**: `documentOperations` es append-only, con autor, `baseSeq` e `idempotencyKey`. Una operación repetida se reproduce sin volver a aplicarse.
- **Revisión**: `artifactRevisions` es un snapshot inmutable; el visor y los enlaces fijados leen la revisión publicada. Publicar congela una instantánea y mueve `publishedSeq`.
- **Restaurar** no rebobina: crea una revisión nueva con el contenido de la anterior.
- **Conflicto**: si `baseSeq` o `expectedRevisionId` no coinciden, se rechaza con la secuencia/revisión vigente y no se escribe.
- **Lock**: el motor rechaza mover, redimensionar, cambiar nodos, renombrar o borrar un frame bloqueado, incluso desde `replace_scene` y desde el guardado del canvas. Desbloquear y mover se hacen en lotes separados.

El visor web muestra **lo publicado**; el editor y las tools de escena leen el **borrador**. Un cambio sin publicar no aparece en el visor hasta que se publica.

---

## 5. Superficies y URLs

| Superficie          | Ruta                                                       | Qué hace                                                                               |
| ------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Biblioteca          | `/library`                                                 | Lista propia y compartida, filtro por tipo (`?kind=`), abre Página o Diseño.           |
| Editor de canvas    | `/canvas/<id>`                                             | Edita el borrador: frames, artboards, páginas, notas, guías, lock, overrides, sistema. |
| Editor de documento | `/edit/<id>`                                               | Markdown con autosave, historial y comentarios.                                        |
| Visor               | `/artifact/<id>`                                           | Renderiza la revisión publicada.                                                       |
| Visor con foco      | `/artifact/<id>?frame=<id>&view=focus&width=390`           | Abre un artboard en Focus.                                                             |
| Visor en Play       | `/artifact/<id>?frame=<id>&view=play&width=1280`           | Inicia el prototipo.                                                                   |
| Visor con página    | `/artifact/<id>?page=<id>`                                 | Abre una página de diseño.                                                             |
| Visor con revisión  | `/artifact/<id>?revision=<revId>`                          | Muestra esa revisión y nunca sigue la última.                                          |
| Comparar            | `/artifact/<id>/compare?from=<revA>&to=<revB>&frame=<id>`  | Mismo artboard en A y B.                                                               |
| Entrega             | `/api/artifacts/<id>/delivery`                             | Manifiesto y resumen (editor).                                                         |
| Entrega HTML        | `/api/artifacts/<id>/delivery?format=html`                 | Copia autocontenida (editor).                                                          |
| Comentarios         | `/artifact/<id>/comments` y `/api/artifacts/<id>/comments` | Hilos con anclas.                                                                      |
| Enlace público      | `/share/<token>`                                           | Vista pública, con pin opcional.                                                       |
| MCP                 | `POST /mcp`                                                | Tools y recurso MCP Apps.                                                              |

Un target inexistente o mal formado (`frame`, `page`, `revision`) responde 404 con su propia vista; no cae al canvas ni a la última revisión.

---

## 6. Flujos

### Crear una Página o un Diseño

1. La persona pide un informe, demo o herramienta → Página HTML.
2. Pide un mockup, variantes o un flujo → Diseño.
3. La elección explícita de la persona prevalece. Si el pedido no aclara, el agente sugiere y la persona confirma.
4. La respuesta MCP incluye el `url` absoluto al visor correcto. Un Diseño vacío también abre su espacio.

### Comparar y probar

1. El agente publica cada propuesta como Página HTML.
2. Crea un Diseño y agrega artboards que referencian `artifactId + revisionId`.
3. El canvas muestra las propuestas lado a lado.
4. Focus abre una a 390/1280; Play la opera y permite navegar por conexiones declaradas.
5. Republicar el origen no cambia el artboard; actualizarlo es una acción explícita por artboard.

### Pedir un cambio

1. En Canvas o Focus, la persona selecciona un elemento.
2. El puente propone una selección; la persona pide el cambio.
3. Se arma una referencia con Diseño, artboard, revisión, elemento y pedido.
4. El agente relee la base, aplica el cambio y publica.
5. El hilo queda anclado; el visor muestra el estado.

### Editar sin tocar el HTML

1. El editor pide al servidor la página sellada del artboard con el puente de selección.
2. La persona elige un elemento y edita texto o estilo.
3. El cambio se guarda como override en la escena con `baseSeq`.
4. El visor aplica el override dentro del iframe sellado; la página autónoma del source no cambia.

### Sistema de diseño

1. El Diseño puede declarar tokens y componentes.
2. El puente declara las variables CSS y resuelve las referencias en cada artboard.
3. Cambiar un token o un componente actualiza las propuestas que lo usan.
4. Un ajuste local pisa solo las propiedades que fija.

### Entregar

1. La persona marca artboards como aprobados o exploratorios y elige el inicio.
2. El resumen lista solo lo incluido, con revisión, estado y notas.
3. El editor descarga la copia HTML: se abre sin la instancia, sin red, con estados, inicio y manifiesto.
4. Un lector no puede marcar ni exportar; un source ilegible devuelve un 409 tipado.

---

## 7. Superficie MCP

27 herramientas en `POST /mcp`, agrupadas:

| Grupo              | Herramientas                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ingesta            | `artifact_start_upload`, `artifact_put_chunk`, `artifact_commit`, `artifact_write`                                                                     |
| Lectura y metadata | `artifact_get`, `artifact_get_scene`, `artifact_get_markdown`, `artifact_resolve_link`, `artifact_update_metadata`                                     |
| Documentos         | `document_create`, `document_outline`, `document_read`, `document_query`, `document_diff`, `document_apply`, `document_publish`, `artifact_edit_lines` |
| Escena y Diseño    | `scene_outline`, `scene_read`, `scene_system`, `scene_apply`                                                                                           |
| Comentarios        | `artifact_list_comments`, `artifact_add_comment`, `artifact_reply_comment`, `artifact_resolve_comment`, `artifact_unresolve_comment`                   |
| Assets             | `asset_upload`                                                                                                                                         |

### Operaciones de escena

`add_frame`, `update_frame`, `remove_frame`, `add_node`, `update_node`, `move_node`, `reorder_node`, `remove_node`, las cinco de canvas (`add_canvas_node`, `update_canvas_node`, `move_canvas_node`, `reorder_canvas_node`, `remove_canvas_node`), las de página (`add_page`, `update_page`, `remove_page`, `reorder_page`), las de sistema (`set_system`, `apply_component`, `remove_component`), `set_scene_delivery` y `replace_scene`.

`scene_apply` recibe `baseSeq` e `idempotencyKey`, aplica un lote atómico y devuelve la secuencia nueva, las cajas de los nodos tocados, las violaciones y si congeló una revisión (`published`, `revisionId`). Un fallo devuelve `invalid_operation` con `opIndex` y no escribe. La herramienta `scene_outline` devuelve las marcas de entrega y el traspaso; `scene_read` devuelve `source` y su estado; `scene_system` devuelve tokens, variables CSS y uso de componentes.

### Errores tipados que un cliente debe manejar

`frame_locked`, `concurrent_edit` (con `currentSeq`/`currentRevisionId`), `invalid_delivery`, `source_unavailable`, `revision_mismatch`, `link_target_not_visible`, `gone`, `wrong_kind`, `invalid_override`, `invalid_system`, `unsupported_property`, `too_deep`, `duplicate_id`.

---

## 8. Seguridad

- **Contenido sellado.** Cada artifact HTML se sirve dentro de un iframe `sandbox="allow-scripts"` sin `allow-same-origin`: origen opaco, sin cookies, sin almacenamiento y sin red. La política es `default-src 'none'` con scripts y estilos inline, imágenes del propio origen y sin `frame-src`.
- **Artboards.** El HTML de un artboard se embebe como `data:text/html;base64` dentro de otro iframe sellado, con su propio `<meta>` de CSP inyectado **antes de cualquier contenido ejecutable**. Un documento `data:` no hereda la política del padre; por eso se inyecta y se prueba.
- **Puentes.** El HTML solo puede enviar mensajes con vocabulario cerrado al contenedor: selección (pedido de cambio), overrides y navegación de Play. El contenedor valida `event.source` (la ventana del iframe), el canal, la versión, el nonce cuando corresponde, y que el target exista en el mismo Diseño. No hay URLs, ni navegación del top, ni acceso al DOM del padre.
- **Permisos.** Se revalidan en cada render y en cada escritura: dueño, `reader`, `commenter`, `editor`, enlace público. Comentar no habilita editar ni publicar. Un lector no puede marcar entrega, exportar, restaurar ni editar el sistema.
- **Redacción fail-closed.** Un comentario anclado a un artboard puede nombrar un selector y un fragmento de texto del source. Si el lector no puede leer ese source, o el frame ya no existe o cambió de revisión, el ancla se redacta (`selector: ""`, `textHint: "(hidden)"`) en el visor, la API HTTP y el listado MCP. La regla falla cerrada: ante la duda, redacta.
- **Copias.** El HTML de entrega es un attachment autocontenido: sin red, sin puente de comentarios, sin refresco, con manifiesto. No está pensado para embeber en terceros (`frame-ancestors` no aplica en `<meta>`).
- **Enlaces públicos.** El token se guarda hasheado. Un enlace fijado sirve siempre su revisión y no muestra comentarios; revocar el acceso corta el enlace.

---

## 9. Compatibilidad y límites

- Un Diseño **sin páginas, notas, guías, lock, overrides, sistema ni entrega** se serializa byte a byte como antes.
- Un frame sin `source` sigue siendo un frame de composición con nodos.
- El HTML de origen no se modifica: su revisión, su visor y su enlace son independientes.
- **Componente = preset**, no markup compartido. Sin reescribir el HTML no hay otra forma honesta de compartir la pieza.
- **No hay estado entre pantallas más allá de lo que el prototipo declare**: un flujo que conserva una decisión se escribe como un artboard, o transporta un `state` acotado en la navegación.
- **No hay diff visual de assets** en revisiones antiguas ni catálogo de temas.
- **El dashboard todavía no tiene UI** para la marca de entrega ni para descargar la copia; se usan los endpoints o MCP.
- **MCP Apps** dibuja canvas y deck, incluidos artboards resueltos, con el mismo render del servidor; la paridad exacta depende del host.
- La copia de entrega no incluye frames sin `source` (un frame de composición marcado devuelve `delivery_frame_not_an_artboard`).

---

## 10. Cómo probarlo localmente

```sh
cd /Users/guido/orca/workspaces/artiflow/artifacts-design
cp /Users/guido/dev/artiflow/.env.local .env.local
bun install --frozen-lockfile
bun run db:migrate          # aplica 0021 y 0022
bun run dev                 # UI 5173 · API 8787
```

Recorrido mínimo:

1. Crear un Diseño con dos artboards que referencian la misma página en dos revisiones o dos páginas distintas.
2. Comparar a 390 y 1280; entrar en Focus y Play; volver al canvas.
3. Seleccionar un elemento, pedir un cambio y revisar el hilo.
4. Publicar otra revisión, abrir la anterior y comparar A/B; compartir un enlace fijado.
5. Cambiar un token y personalizar una instancia.
6. Marcar una variante aprobada, fijar el inicio y exportar la copia; abrirla desde el archivo.
7. Con un lector, comprobar que no puede exportar ni editar.

---

## 11. Mapa del código

| Área                  | Archivos                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Modelo de escena      | `packages/domain/src/scene.ts`, `scene-operations.ts`, `scene-pages.ts`, `scene-link.ts`                                 |
| Overrides y sistema   | `packages/domain/src/scene-overrides.ts`, `design-system.ts`, `design-values.ts`                                         |
| Entrega               | `packages/domain/src/scene-delivery.ts`, `apps/api/src/viewer/views/delivery.ts`                                         |
| Render del visor      | `apps/api/src/viewer/views/scene.ts`, `canvas-controller.ts`, `compare.ts`                                               |
| Puentes               | `apps/api/src/viewer/selection-bridge-script.ts`, `overrides-bridge-script.ts`, `artboard-pick.ts`                       |
| Resolución y permisos | `apps/api/src/viewer/artboards.ts`, `routes/artboard-sources.ts`                                                         |
| Rutas                 | `apps/api/src/routes/library.ts`, `sharing.ts`, `scene.ts`, `editing.ts`, `comments.ts`, `examples.ts`                   |
| Editor                | `apps/dashboard/src/canvas/CanvasEditorPage.tsx` (orquesta), `chrome/`, `stage/`, `inspector/`, `hooks/`                 |
| MCP                   | `packages/mcp-server/src/server.ts`, `scene-tools.ts`                                                                    |
| Persistencia          | `apps/api/src/domain/documents/service.ts`, `drizzle/0021_artboard_anchor.sql`, `drizzle/0022_pinned_share_revision.sql` |

El editor de un Diseño se reparte en cuatro carpetas bajo `apps/dashboard/src/canvas/`, y ningún archivo
pasa de unas 500 líneas:

- `CanvasEditorPage.tsx` sólo orquesta: tiene el estado compartido, llama a los hooks y monta las piezas.
- `chrome/`: lo que rodea al lienzo. Barra superior, panel de páginas, capas, píldora de herramientas, zoom y
  dock de utilidades.
- `stage/`: el lienzo. Superficie, encabezado de artboard, superposición de selección, barra de elemento y
  banner de interacción.
- `inspector/`: el inspector flotante y sus variantes (texto, elemento, artboard).
- `hooks/`: la lógica.
  - `useSceneSession` guarda.
  - `useSceneHistory` deshace y rehace.
  - `useViewport` maneja zoom y paneo.
  - `useCanvasShortcuts` agrupa los atajos.
  - `useStageGestures` y `useLayerDrag` manejan los gestos.
  - `useInteriorSession`, `useInteriorPointer` y `useInteriorEdits` manejan el puente con el interior de un
    artboard.
  - `useSceneActions` cubre páginas y nodos.

---

## 12. Deuda conocida y próximos pasos

- **Skills para agentes**: las skills actuales no cubren el flujo de Diseño.
- **UI de entrega**: falta marcar y descargar desde el dashboard; hoy se consulta por endpoint o MCP.
- **Prueba visual**: el repo no tiene arnés de UI; lo visual se valida a mano.
- **Infraestructura**: la suite omite PostgreSQL/S3; antes de `main` hay que correr integración y las migraciones.
- **MCP Apps**: validar artboards, Focus/Play y delivery en hosts reales.
- **Componentes**: evaluar si el producto necesita markup compartido (proyecto multifile) o si el preset alcanza.
