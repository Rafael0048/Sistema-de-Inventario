# Sistema de Inventario — API

API REST (Express + Sequelize + MySQL/MariaDB) del sistema de inventario y ventas.
El frontend está en el repositorio `invfrontWeb`.

## Puesta en marcha

1. Instala las dependencias: `npm install`
2. Copia `.env.example` como `.env` y completa los valores (clave JWT y conexión a la base de datos).
3. Aplica el esquema: `npm run migrate`
   El script es idempotente: se puede ejecutar varias veces y solo aplica lo que falta.
4. Arranca la API: `npm start` (o `npm run dev` para recargar al guardar). Por defecto escucha en el puerto 3000.
5. Crea el primer usuario: mientras no haya usuarios activos, `POST /usuarios/register` no pide sesión
   y el usuario se crea siempre como **Administrador**. A partir de ahí, registrar usuarios requiere sesión de Administrador.

## Tests

```bash
npm test                  # todos
npm run test:unit         # cálculo de precios, validaciones, paginación (sin base de datos)
npm run test:integration  # la API completa contra una base de prueba
```

Los tests de integración crean una base **`<Db_NAME>_test`** en el mismo servidor, la reconstruyen con
`sequelize.sync` y la eliminan al terminar. **Nunca usan la base de trabajo.** El usuario de MySQL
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
