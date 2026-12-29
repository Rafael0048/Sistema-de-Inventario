# Sistema de Inventario — API

API REST (Express + Sequelize + PostgreSQL) del sistema de inventario y ventas.
El frontend está en el repositorio `invfrontWeb`.

## Puesta en marcha

1. Instala las dependencias: `npm install`
2. Copia `.env.example` como `.env` y completa los valores (`JWT_SECRET` y `DATABASE_URL` o las variables `Db_*` de PostgreSQL).
3. Aplica el esquema: `npm run migrate`
   El script es idempotente: crea las tablas que falten (`sequelize.sync()`) y solo aplica columnas o cambios pendientes.
4. Arranca la API: `npm start` (o `npm run dev` para recargar al guardar). Por defecto escucha en el puerto 3000.
5. Crea el primer usuario: mientras no haya usuarios activos, `POST /usuarios/register` no pide sesión
   y el usuario se crea siempre como **Administrador**. A partir de ahí, registrar usuarios requiere sesión de Administrador.

## Despliegue en Render (PostgreSQL)

El proyecto incluye [`render.yaml`](render.yaml) (Blueprint) con una base de datos PostgreSQL (`inventario-db`) y el servicio web (`inventario-api`).

- **Despliegue automático con Blueprint:** en Render elige **New → Blueprint**, conecta este repositorio y define `CORS_ORIGINS` con la URL de tu frontend.
- El comando de arranque en Render es `npm run start:render`, que ejecuta `npm run migrate && npm start` en cada despliegue de forma idempotente (compatible con el plan gratuito).
- **Migrar desde tu máquina hacia Render:** usa la **External Database URL** que muestra Render en la base de datos:
  - PowerShell: `$env:DATABASE_URL="postgres://..."; npm run migrate`
  - Bash: `DATABASE_URL="postgres://..." npm run migrate`

## Tests

```bash
npm test                  # todos
npm run test:unit         # cálculo de precios, validaciones, paginación (sin base de datos)
npm run test:integration  # la API completa contra una base de prueba
```

Los tests de integración crean una base **`<Db_NAME>_test`** (o `<bd_de_DATABASE_URL>_test`) en el mismo servidor PostgreSQL, la reconstruyen con
`sequelize.sync` y la eliminan al terminar. **Nunca usan la base de trabajo.** El usuario de PostgreSQL
necesita permiso para crear y eliminar bases.

## Roles

| Acción | Vendedor | Administrador |
|---|:---:|:---:|
| Ver productos, lotes, clientes y proveedores | ✔ | ✔ |
| Crear y editar clientes | ✔ | ✔ |
| Registrar ventas e imprimir su recibo | ✔ (con el precio del producto) | ✔ (puede fijar el precio) |
| Dashboard | Versión reducida, sin datos financieros | Completo |
| Productos, lotes, proveedores y compras | | ✔ |
| Consultar, editar y anular ventas; pagos | | ✔ |
| Reportes y usuarios | | ✔ |
| Cambiar la propia contraseña | ✔ | ✔ |

Los permisos se validan en la API (`routes/requireRole.js`). El rol se lee de la base de datos en cada
petición, así que un usuario eliminado o con otro rol pierde el acceso de inmediato.

## Precio de venta recomendado

Se calcula en `utils/pricing.js` a partir de los lotes del producto:

- **Costo base** = el mayor entre el *costo promedio ponderado* del stock actual y el *costo de la última compra*.
- **Precio recomendado** = costo base × (1 + margen %), redondeado hacia arriba al céntimo. El margen se
  configura por producto (30 % por defecto).
- **Precio efectivo** = el precio de venta manual del producto, si existe; si no, el recomendado.
  Es el que se aplica a las ventas del Vendedor.

## Reglas de negocio importantes

- El total de ventas y compras se calcula en el servidor (cantidad × precio de cada producto).
- Las ventas descuentan stock por antigüedad de lote (FIFO) y bloquean los lotes durante la transacción.
- El estado de una venta o compra (Pendiente / Parcial / Pagado) se deriva siempre de la suma de sus
  pagos **confirmados**.
- Anular una venta o compra devuelve (o retira) el stock, marca sus pagos como "Anulado" y no se puede
  repetir ni editar después.
- Un monto pagado de 0 registra una venta o compra a crédito, sin pago.

## Variables de entorno

Ver `.env.example`. Además de la conexión, se puede configurar `CORS_ORIGINS` (orígenes web permitidos)
y `CORS_ALLOW_FILE_ORIGIN` (acepta la app de escritorio de Electron, que se carga desde `file://`).
