# Spec — Creación manual de Docs y Designs

- **Estado:** Draft para revisión
- **Fecha:** 2026-12-07
- **Repo:** `guidobuilds/artiflow`
- **Worktree:** `/home/dev/orca/workspaces/artiflow/manual-creation`
- **Rama:** `feat/manual-creation` (desde `main`, `4a1b3d7`)
- **Linear:** sin issue duplicado; ver §2

---

## 1. Problema

Hoy un artifact solo puede nacer de dos formas:

1. Un agente lo publica por MCP o por la API v1 (`POST /api/artifacts` con bearer y scope `artifacts:write`).
2. El usuario elige uno de los ejemplos curados (`POST /api/artifacts/examples`).

El library no tiene una acción para crear un artifact en blanco. Su empty state lo dice explícitamente:

> “Artifacts appear when an agent publishes one. Connect your agent, then ask it to make something.”

El canvas sí permite `New page` y `Add artboard`, pero solo **dentro de un canvas que ya existe**. No hay forma de crear el canvas inicial desde cero.

## 2. Chequeo en Linear

Búsqueda realizada sobre el proyecto **Artiflow** (equipo GUI), issues y documentos:

- No existe un issue para “crear un doc/design en blanco manualmente”.
- Lo más cercano:
  - `GUI-1068` (Done): “Canvas: crear artboards y sumar herramientas de edición manual”. Cubre insertar artboards **dentro de un canvas existente**.
  - “Crear manualmente una tab dentro de un documento”: bug de tabs, no creación del artifact.
  - “Editor: crear, renombrar, reordenar y borrar tabs”: gestión de tabs.
- Conclusión: este trabajo es nuevo y no duplica esos issues.

> Pendiente al aprobar la spec: crear el issue en Linear (proyecto Artiflow, tipo Improvement, prioridad Medium) con un resumen y link a esta spec.

## 3. Objetivo

Permitir que una persona autenticada cree manualmente, desde el library:

- un **Doc** (`kind: "markdown"`), y
- un **Design** (`kind: "canvas"`),

en blanco, y que el artifact se abra inmediatamente en su editor.

## 4. No objetivos

- Crear `deck` o `html` desde el library.
- Templates, outlines, contenido de ejemplo o asistentes de arranque.
- Crear tabs adicionales de un documento.
- Publicar o compartir automáticamente al crear.
- Artifacts de equipo/workspace; el dueño sigue siendo el usuario de la sesión.
- Cambiar los flujos de creación por agente, MCP o v1.
- Sincronizar el rename del doc con su H1.

## 5. Decisiones cerradas en el grilling

| Tema                  | Decisión                                                                   |
| --------------------- | -------------------------------------------------------------------------- |
| Tipos                 | `markdown` (Doc) y `canvas` (Design) solamente                             |
| Entrada               | Un botón **New** con menú, en el header del library y en el empty state    |
| Estado inicial Doc    | Título `Untitled document` + cuerpo `# Untitled document`                  |
| Estado inicial Design | 1 página `Page 1` + 1 artboard `Artboard 1` de 1280×800 con HTML en blanco |
| Después de crear      | Abrir el editor: `/edit/:id` o `/canvas/:id`                               |
| Título                | Auto (`Untitled document` / `Untitled design`) + `Rename…` en el topbar    |
| Visibilidad           | Solo el dueño; sin shares ni links públicos al crear                       |
| Rename en Docs        | Solo metadata; el H1 del cuerpo no se toca                                 |
| Ubicación             | Worktree `feat/manual-creation` en Artiflow                                |

## 6. UX

### 6.1 Library con artifacts

En `PageHeader` del library, el grupo de acciones queda:

1. **New** — botón primario con menú.
2. **Start from an example** — secundario, comportamiento actual.
3. **Copy agent setup prompt** — secundario, comportamiento actual.

Menú **New**:

- `New document` → crea `markdown`.
- `New design` → crea `canvas`.

Comportamiento:

- Al elegir un tipo, el menú se cierra y se dispara la creación.
- Mientras hay una creación en vuelo, las acciones quedan deshabilitadas (`aria-busy`) para evitar dobles artifacts.
- Éxito: navegar al editor correspondiente.
- Error: quedarse en el library, mostrar el mensaje y no presentar nada como creado.

El botón debe funcionar con teclado y con el comportamiento actual de `Menu` (foco al primer item, flechas, Escape, retorno de foco al trigger).

### 6.2 Empty state

Se actualiza el copy para que la creación manual sea la acción principal:

- Título: `Nothing here yet`
- Texto: `Start a new document or design, open an example, or connect your agent and ask it to make something.`
- Acciones:
  - **New** (primario, mismo menú).
  - **Start from an example**.
  - **Set up step by step**.
- Se conserva la caja con el prompt para el agente y **Copy prompt**.

Se elimina la frase “Artifacts appear when an agent publishes one…”, que ya no describe el producto.

### 6.3 Rename en Doc y Design

Hoy el rename solo existe en el visor HTML. Esta entrega lo lleva a los editores:

- `ArtifactTopBar` de Doc y Design agrega `Rename…` en el menú del título.
- Se reutiliza el diálogo actual del visor HTML, extraído a un componente compartido.
- Guarda con `PATCH /api/artifacts/:id/metadata`.
- Doc: cambia el título del artifact (library/topbar). El H1 del cuerpo queda como contenido editable y no se modifica.
- Design: cambia el título del artifact.
- Al guardar: cerrar el diálogo, actualizar el título visible y refrescar el library al volver.

### 6.4 Accesibilidad y responsive

- El trigger `New` tiene `aria-haspopup="menu"` y `aria-expanded` (lo aporta `Menu`).
- Estados de carga con `aria-busy` y texto `Creating…`.
- Errores con `role="alert"` o el toast existente.
- El menú respeta `max-w-[calc(100vw-32px)]` y el flip vertical que ya implementa `Menu`.
- El diálogo de rename conserva el focus trap y el foco inicial del diálogo actual.

## 7. Contenido inicial

### 7.1 Doc (`markdown`)

- `title`: `Untitled document`
- bytes UTF-8: `# Untitled document\n`
- `kind`: `markdown`

El H1 coincide con el título inicial, igual que el comportamiento de `document_create` cuando no recibe texto.

### 7.2 Design (`canvas`)

- `title`: `Untitled design`
- `kind`: `canvas`
- bytes UTF-8: el JSON de escena v2, validado por `readScene`.

Escena exacta (IDs generados con `randomUUID()`):

```json
{
  "formatVersion": 2,
  "pages": [{ "id": "<page-uuid>", "name": "Page 1" }],
  "frames": [
    {
      "id": "<frame-uuid>",
      "name": "Artboard 1",
      "x": 0,
      "y": 0,
      "w": 1280,
      "h": 800,
      "page": "<page-uuid>",
      "html": "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>",
      "mode": "fixed"
    }
  ]
}
```

Notas:

- El frame es un **artboard HTML** (`html` + `mode`), no un frame de nodos. No lleva `nodes`.
- El HTML es exactamente `BLANK_ARTBOARD_HTML`, el mismo que usa `Insert artboard` hoy.
- 1280×800 coincide con `ARTBOARD_DEFAULT_SIZE` del editor de canvas.
- La escena debe pasar `readScene` antes de escribir; si no, la creación falla y no deja artifact.

## 8. Diseño técnico

### 8.1 Domain: starters puros

Nuevo archivo `packages/domain/src/manual-artifacts.ts`:

```ts
export const MANUAL_ARTIFACT_KINDS = ["markdown", "canvas"] as const;
export type ManualArtifactKind = (typeof MANUAL_ARTIFACT_KINDS)[number];

export const manualArtifactTitle = (kind: ManualArtifactKind): string =>
  kind === "markdown" ? "Untitled document" : "Untitled design";

export const MANUAL_ARTBOARD_SIZE = { w: 1280, h: 800 } as const;
```

API propuesta:

```ts
export type ManualArtifactStarter = {
  readonly kind: ManualArtifactKind;
  readonly title: string;
  readonly bytes: Uint8Array;
};

export function manualArtifactStarter(input: { kind: ManualArtifactKind; newId: () => string }): ManualArtifactStarter;
```

- `manualArtifactStarter` decide título, texto y bytes.
- Es puro y testeable: los IDs se inyectan.
- Para `canvas` genera dos IDs: `pageId` y `frameId`.
- Serializa con `JSON.stringify(scene, null, 2)` para que el artifact sea legible.

`BLANK_ARTBOARD_HTML` se mueve a `packages/domain/src/scene.ts` y se re-exporta desde `apps/dashboard/src/canvas/scene-api.ts`, para que servidor y dashboard usen una sola definición. El test existente que lo importa desde `scene-api.ts` sigue funcionando por el re-export.

Tests de dominio:

- Doc: título, kind, texto exacto `# Untitled document\n`, UTF-8 válido, bytes no vacíos.
- Design: la escena valida con `readScene`; 1 página, 1 frame, `html === BLANK_ARTBOARD_HTML`, `mode === "fixed"`, dimensiones 1280×800, `page` apunta a la página, sin `nodes`, IDs únicos.
- `MANUAL_ARTBOARD_SIZE` coincide con `ARTBOARD_DEFAULT_SIZE` (test que importa ambos) para evitar drift.

### 8.2 API: ruta de sesión

Nuevo archivo `apps/api/src/routes/manual-artifacts.ts`.

**Endpoint:** `POST /api/artifacts/new`

**Body:**

```json
{ "kind": "markdown" }
```

o

```json
{ "kind": "canvas" }
```

**Auth y guards** (mismo patrón que `POST /api/artifacts/examples`):

1. `cookieMutationGuard(c, publicOrigin)`:
   - origen inválido → `403 origin_not_allowed`
   - content-type no JSON → `415 json_content_type_required`
2. `sessionUserId(auth, headers)`:
   - sin sesión → `401 unauthorized`
3. Body máximo 8 KB y JSON válido.
4. `kind` debe ser `markdown` o `canvas`; cualquier otro → `400 invalid_kind`.

**Escritura:** `writeArtifact` de `apps/api/src/domain/commit-flow.ts` con:

- `ownerId` de la sesión
- `bytes`, `title`, `kind` del starter
- `artifactStore` y `database` inyectados

`writeArtifact` ya:

- valida el kind contra `ARTIFACT_KINDS`,
- exige UTF-8 en kinds de texto,
- valida la escena en kinds que renderizan escena,
- crea el artifact y la revisión 1,
- deja `publishedSeq = 0`,
- no crea shares ni links.

**Respuesta `201`:**

```json
{
  "artifactId": "<uuid>",
  "kind": "markdown",
  "title": "Untitled document",
  "revisionId": "<uuid>"
}
```

El cliente calcula el destino con `ownArtifactOpenHref(kind, artifactId)`; el servidor no codifica rutas de UI.

**Errores:**

| Situación                       | Status          | `error`                            |
| ------------------------------- | --------------- | ---------------------------------- |
| Sin sesión                      | 401             | `unauthorized`                     |
| Origen inválido                 | 403             | `origin_not_allowed`               |
| Content-type no JSON            | 415             | `json_content_type_required`       |
| Body inválido / `kind` inválido | 400             | `invalid_kind`                     |
| Payload demasiado grande        | 413             | `too_large`                        |
| Fallo de `writeArtifact`        | 400/409/413/500 | el `reason`/`kind` correspondiente |

**Montaje:** registrar `createManualArtifactsApp` en `apps/api/src/app.ts` **antes** de `createLibraryApp`, porque `library.ts` termina con `app.all("/api/artifacts/*", methodNotAllowed)` y, si se registra después, la ruta nueva responde 405.

No hay cambios de schema ni migración.

### 8.3 Contracts

En `packages/contracts/src/artifacts.ts`:

```ts
export const manualArtifactRequestSchema = z.object({
  kind: z.enum(["markdown", "canvas"]),
});

export const manualArtifactResponseSchema = z.object({
  artifactId: z.string().min(1),
  kind: z.enum(["markdown", "canvas"]),
  title: z.string().min(1),
  revisionId: z.string().min(1),
});
```

Se usan en la ruta y en el parser del cliente.

### 8.4 Cliente del dashboard

En `apps/dashboard/src/artifact-api.ts`:

```ts
export async function createManualArtifact(
  kind: "markdown" | "canvas",
): Promise<ManageResult<{ artifactId: string; kind: ManualArtifactKind; title: string; revisionId: string }>>;
```

- Usa `manageRequest("/api/artifacts/new", "POST", parseManualArtifact, { kind })`.
- `manageRequest` ya envía `credentials: "same-origin"`, JSON y `origin`.
- Mensajes de error:
  - `unauthorized` → “Sign in to create an artifact.”
  - `origin_not_allowed` → “This page was not opened from the app's own address, so the artifact was refused.”
  - `json_content_type_required` → “The request was refused because it was not a JSON one.”
  - `invalid_kind` → “That artifact type cannot be created here.”
  - resto → “The server did not confirm the creation, so nothing was created.”

### 8.5 UI

**Componente compartido** `apps/dashboard/src/components/new-artifact-menu.tsx`:

- `NewArtifactMenu({ onCreated?, variant?, size? })`.
- Renderiza `Menu` con trigger `Button` (`Icon name="plus"`, texto `New`).
- Items:
  - `New document` (`Icon name="doc"`) → `createManualArtifact("markdown")`.
  - `New design` (`Icon name="artboard"`) → `createManualArtifact("canvas")`.
- Estado `busy`: deshabilita los items y muestra `Creating…` en el item elegido.
- Éxito: `window.location.assign(ownArtifactOpenHref(kind, artifactId))` (mismo patrón que `ExampleDialog`).
- Error: `toast(error)`; no navega.
- Guard de reentrada por ref para que un doble click no dispare dos requests.

**LibraryPage** (`apps/dashboard/src/LibraryPage.tsx`):

- `PageHeader.action`: `<NewArtifactMenu />` como primario, seguido de “Start from an example” y “Copy agent setup prompt”.
- Empty state: `<NewArtifactMenu />` en la caja de acciones, con el copy actualizado (§6.2).
- No cambiar filtros, orden, cards, share ni delete.

**Rename compartido**:

- Extraer `RenameDialog` de `apps/dashboard/src/view/HtmlViewPage.tsx` a `apps/dashboard/src/components/artifact-rename-dialog.tsx`.
- Mantener `renameArtifact`, `renameState`, `renameNotice` y el markup actual.
- `HtmlViewPage` lo importa; no cambia comportamiento.
- `EditorPage`: agregar estado `renameOpen`, item `Rename…` (`Icon name="pencil"`) en `ArtifactTopBar.menu.children`, render del diálogo, y actualización del título local (`useState(initial.title)`) + invalidación de `queryKeys.artifact.detail(artifactId)`.
- Canvas: ampliar el union de `useCanvasView` a `"share" | "rename" | "delete" | null`; `TopBar.setPanel` acepta `"rename"`; agregar el item en el menú; renderizar el diálogo en `canvas-workspace.tsx` junto a share/delete; al guardar, invalidar `queryKeys.artifact.detail(artifactId)` para que `documentTitle` se actualice.

**Iconos:** `doc` y `artboard` ya existen en `components/ui/icon.tsx`. No hace falta agregar iconos.

## 9. Compatibilidad y semántica de publicación

- La creación no agrega shares ni links públicos: el artifact es visible solo para el dueño.
- `writeArtifact` deja `publishedSeq = 0`, pero el endpoint `/published` sirve el **head actual**, no una revisión publicada. Por eso el editor de canvas abre un canvas recién creado sin problema (`canvasOpeningOf` recibe `access: "edit"`).
- No se promete “Unpublished” en la UI de creación; la visibilidad privada se garantiza por ausencia de shares/links.
- El Doc abre aunque todavía no exista la fila de tab principal: `openDraft` materializa la tab `main` desde la revisión actual.
- Los flujos de agente, MCP, v1, ejemplos, share, delete y visores no cambian.

## 10. Casos borde

| Caso                                     | Comportamiento                                            |
| ---------------------------------------- | --------------------------------------------------------- |
| Doble click en el mismo item             | El guard de reentrada ignora el segundo; un solo artifact |
| Sesión expirada                          | 401; mensaje de sign-in; sin artifact                     |
| Origen distinto                          | 403; sin artifact                                         |
| `kind` manipulado                        | 400 `invalid_kind`; sin artifact                          |
| Falla de red                             | Error visible; se queda en el library; reintentable       |
| Falla de storage/DB                      | Error; `writeArtifact` no deja artifact parcial           |
| Escena inválida                          | `readScene` la rechaza; sin artifact                      |
| Título repetido                          | Permitido; los títulos no son únicos                      |
| Usuario abre el artifact en otra pestaña | Flujo normal de colaboración; sin cambios                 |
| Nombre del doc y H1 divergen tras rename | Aceptado; el H1 es contenido                              |

## 11. Criterios de aceptación

1. **Crear doc desde library con artifacts**
   - Dado un usuario con sesión y artifacts existentes,
   - cuando abre **New → New document**,
   - entonces se crea un artifact `markdown` titulado `Untitled document`, con cuerpo `# Untitled document`,
   - y se abre `/edit/:id`.

2. **Crear design desde library con artifacts**
   - Cuando elige **New → New design**,
   - entonces se crea un artifact `canvas` titulado `Untitled design`, con 1 página `Page 1` y 1 artboard `Artboard 1` de 1280×800 con HTML en blanco,
   - y se abre `/canvas/:id` mostrando el artboard, sin el estado “This canvas has no frames yet”.

3. **Crear desde el empty state**
   - Con el library vacío, el botón **New** y su menú están disponibles y producen los mismos resultados.

4. **Sin duplicados por doble click**
   - Dos clicks rápidos en el mismo item crean un solo artifact.

5. **Fallo de creación**
   - Si el servidor rechaza o falla la creación, el usuario ve el error, permanece en el library y no aparece ninguna card nueva.

6. **Privacidad inicial**
   - El artifact recién creado no tiene shares ni links públicos; otro usuario no puede abrirlo.

7. **Rename de Doc**
   - Desde el topbar del doc, `Rename…` cambia el título del artifact,
   - el library muestra el nuevo título,
   - el H1 del cuerpo no cambia,
   - el cambio persiste tras recargar.

8. **Rename de Design**
   - Desde el topbar del design, `Rename…` cambia el título del artifact y el topbar/library lo reflejan; persiste tras recargar.

9. **Sin regresiones**
   - Creación por agente/MCP, v1, ejemplos, share, delete, tabs y visores siguen funcionando.
   - El rename del visor HTML sigue funcionando tras extraer el diálogo.

10. **Accesibilidad**
    - El menú New se opera con teclado, Escape cierra y el foco vuelve al trigger.
    - Los estados de carga y error son anunciados.

11. **Responsive**
    - El botón New y el menú caben y funcionan en el ancho móvil actual del library.

## 12. Plan de tests

### Unit / domain

- `test/manual-artifacts.test.ts`:
  - starters de doc y canvas,
  - validación de escena con `readScene`,
  - igualdad de tamaño con `ARTBOARD_DEFAULT_SIZE`,
  - `BLANK_ARTBOARD_HTML` compartido.

### HTTP

- `test/manual-artifacts-http.test.ts` (patrón de `library-http.test.ts`):
  - 401 sin sesión,
  - 403 origen inválido,
  - 415 content-type no JSON,
  - 400 `kind` inválido,
  - 201 para `markdown` y `canvas`,
  - el writer recibe `ownerId`, `kind`, `title`, bytes correctos,
  - los errores del writer se mapean sin crear artifact.

- Si hay DB de integración: un test que cree ambos artifacts y verifique revisión 1, `publishedSeq = 0`, sin shares ni links.

### UI

- Extender `test/library-ui.test.ts` (tests de fuente, como el resto):
  - el header y el empty state renderizan `NewArtifactMenu`,
  - el menú tiene `New document` y `New design`,
  - el copy del empty state ya no dice “Artifacts appear when an agent publishes one”,
  - `EditorPage` y `TopBar` incluyen `Rename…` y el diálogo compartido.

### Comandos

```bash
bun run test
bun run typecheck
bun run build
```

Verificación manual en navegador:

1. Library vacío → New → Document → escribe, recarga y comprueba persistencia.
2. Library vacío → New → Design → mueve/edita el artboard, recarga.
3. Library con artifacts → New → ambos tipos.
4. Doble click rápido en cada item.
5. Rename en doc y design; volver al library.
6. Abrir con otra cuenta para confirmar que no hay acceso.

## 13. Archivos previstos

| Archivo                                                    | Cambio                               |
| ---------------------------------------------------------- | ------------------------------------ |
| `packages/domain/src/manual-artifacts.ts`                  | Nuevo: starters y títulos            |
| `packages/domain/src/scene.ts`                             | Mover/exportar `BLANK_ARTBOARD_HTML` |
| `apps/dashboard/src/canvas/scene-api.ts`                   | Re-exportar `BLANK_ARTBOARD_HTML`    |
| `packages/contracts/src/artifacts.ts`                      | Schemas de request/response          |
| `apps/api/src/routes/manual-artifacts.ts`                  | Nuevo: `POST /api/artifacts/new`     |
| `apps/api/src/app.ts`                                      | Montar la ruta antes de library      |
| `apps/dashboard/src/artifact-api.ts`                       | `createManualArtifact`               |
| `apps/dashboard/src/components/new-artifact-menu.tsx`      | Nuevo: menú New                      |
| `apps/dashboard/src/components/artifact-rename-dialog.tsx` | Nuevo: rename compartido             |
| `apps/dashboard/src/LibraryPage.tsx`                       | Header + empty state                 |
| `apps/dashboard/src/EditorPage.tsx`                        | Rename en doc                        |
| `apps/dashboard/src/canvas/chrome/TopBar.tsx`              | Rename en design                     |
| `apps/dashboard/src/canvas/hooks/useCanvasView.ts`         | Panel `rename`                       |
| `apps/dashboard/src/canvas/canvas-workspace.tsx`           | Render del diálogo                   |
| `apps/dashboard/src/view/HtmlViewPage.tsx`                 | Usar el diálogo compartido           |
| `test/manual-artifacts.test.ts`                            | Nuevo                                |
| `test/manual-artifacts-http.test.ts`                       | Nuevo                                |
| `test/library-ui.test.ts`                                  | Assertions del flujo                 |

## 14. Riesgos y preguntas abiertas

1. **Dos fuentes de título en Docs.** La metadata y el H1 pueden divergir tras un rename. Se acepta en esta entrega; si molesta, el follow-up es sincronizar el H1 cuando el primer bloque siga siendo el título anterior.
2. **Sin idempotencia server-side.** El guard es del cliente. Un reintento manual después de un timeout podría crear un artifact extra. Aceptable para esta entrega; un `Idempotency-Key` queda como mejora.
3. **Acoplamiento del starter del canvas.** Si cambia `BLANK_ARTBOARD_HTML` o el tamaño por defecto, el starter debe seguirlo. El test de igualdad con `ARTBOARD_DEFAULT_SIZE` y el uso de la constante compartida lo cubren.
4. **Semántica de “published”.** El endpoint `/published` sirve el head; no se debe usar `publishedSeq === 0` como sinónimo de “no visible”. La privacidad real son los shares/links.
5. **Tests de UI basados en fuente.** El repo no tiene testing library de React; la verificación visual/manual sigue siendo necesaria.
6. **Ruta y catch-all de library.** Si se registra después de library, `app.all("/api/artifacts/*")` responde 405. El orden de montaje está especificado y debe testearse.

## 15. Fuera de alcance / follow-ups

- Crear decks o páginas HTML desde el library.
- Plantillas, outline o contenido inicial con secciones.
- Crear tabs desde el diálogo de creación.
- Publicar o compartir al crear.
- Sincronizar rename con el H1.
- Idempotencia server-side.
- Artifacts de equipo/workspace.
- Analytics del flujo de creación.
