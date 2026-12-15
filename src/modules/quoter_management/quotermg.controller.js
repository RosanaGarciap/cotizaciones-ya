import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { pool } from './../../../db/pool.js';

/**
 * GET /
 * Carga los productos y servicios activos/aprobados de la empresa del cotizador
 * y renderiza la vista principal de Gestionar Cotizaciones.
 */
export async function renderQuoterManagement(req, res, next) {
  try {
    const currentUser = req.session.user;
    const empresaId = currentUser.empresa_id;

    // TODO (validaciones futuras): verificar que empresaId esté presente y sea válido.
    const query = `
      SELECT
        ic.item_id AS id,
        ic.tipo_item AS tipo,
        COALESCE(p.nombre, s.nombre) AS nombre,
        p.marca AS marca,
        p.fabricante AS fabricante,
        s.descripcion AS descripcion,
        COALESCE(p.precio, s.precio, 0) AS precio,
        COALESCE(p.iva, s.iva, 16) AS iva,
        COALESCE(p.activo, s.activo, false) AS activo,
        COALESCE(p.estado_aprobacion, s.estado_aprobacion, '') AS estado_aprobacion
      FROM item_company ic
      LEFT JOIN producto p
        ON ic.tipo_item = 'producto' AND p.item_id = ic.item_id
      LEFT JOIN servicio s
        ON ic.tipo_item = 'servicio' AND s.item_id = ic.item_id
      WHERE ic.empresa_id = $1
        AND COALESCE(p.activo, s.activo, false) = TRUE
        AND LOWER(COALESCE(p.estado_aprobacion, s.estado_aprobacion, '')) = 'aprobado'
      ORDER BY nombre ASC
    `;

    const { rows } = await pool.query(query, [empresaId]);

    return res.render('modules/quoter_management/quotermg', {
      user: currentUser,
      items: rows,
      empresaNombre: currentUser.empresa_nombre || 'Mi Empresa',
      activePage: 'cotizaciones',
      errorMessage: null
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /
 * Registra la cotización de forma inmutable en BD (sin edición ni eliminación posterior)
 * y genera el PDF con nombre, precio, IVA, cantidad y precio total.
 */
export async function createAndGeneratePdf(req, res, next) {
  const client = await pool.connect();
  try {
    const currentUser = req.session.user;
    const empresaId = currentUser.empresa_id;
    const usuarioId = currentUser.id;

    // TODO (validaciones futuras): reemplazar/complementar con validación de esquema (ej. Joi)
    // y reglas estrictas de rangos, duplicados y formato de entrada.
    const rawItems = Array.isArray(req.body.items)
      ? req.body.items
      : Object.values(req.body.items || {});

    const selected = rawItems
      .filter((entry) => entry && (entry.selected === '1' || entry.selected === true || entry.selected === 'true'))
      .map((entry) => ({
        itemId: Number(entry.item_id),
        cantidad: Number.parseInt(entry.cantidad, 10)
      }))
      .filter((entry) => Number.isInteger(entry.itemId) && entry.itemId > 0);

    if (selected.length === 0) {
      return res.status(400).send('Debes seleccionar al menos un producto o servicio para guardar la cotización.');
    }

    for (const entry of selected) {
      if (!Number.isInteger(entry.cantidad) || entry.cantidad < 1) {
        return res.status(400).send('La cantidad de cada ítem seleccionado debe ser un número entero mayor o igual a 1.');
      }
    }

    await client.query('BEGIN');

    const detalles = [];
    let totalCotizacion = 0;

    for (const entry of selected) {
      const linkRes = await client.query(
        'SELECT tipo_item, empresa_id FROM item_company WHERE item_id = $1',
        [entry.itemId]
      );
      const linkRow = linkRes.rows[0];

      if (!linkRow || Number(linkRow.empresa_id) !== Number(empresaId)) {
        await client.query('ROLLBACK');
        return res.status(400).send(`El ítem #${entry.itemId} no pertenece a tu empresa.`);
      }

      const tableName = linkRow.tipo_item === 'servicio' ? 'servicio' : 'producto';
      const itemRes = await client.query(
        `SELECT nombre, precio, COALESCE(iva, 16) AS iva
         FROM ${tableName}
         WHERE item_id = $1
           AND activo = TRUE
           AND LOWER(estado_aprobacion) = 'aprobado'`,
        [entry.itemId]
      );
      const itemRow = itemRes.rows[0];

      if (!itemRow) {
        await client.query('ROLLBACK');
        return res.status(400).send(`El ítem #${entry.itemId} no está disponible o no está aprobado.`);
      }

      const precioUnitario = Number(itemRow.precio);
      const ivaPorcentaje = Number(itemRow.iva);
      const subtotalBase = precioUnitario * entry.cantidad;
      const montoIva = subtotalBase * (ivaPorcentaje / 100);
      const totalLinea = subtotalBase + montoIva;

      totalCotizacion += totalLinea;

      detalles.push({
        itemId: entry.itemId,
        nombre: itemRow.nombre,
        precioUnitario,
        ivaPorcentaje,
        cantidad: entry.cantidad,
        totalLinea
      });
    }

    // Inserción inmutable: no se exponen flujos de actualización ni borrado para cotizaciones guardadas
    const cotizacionInsert = await client.query(
      `INSERT INTO cotizacion (empresa_id, usuario_id, total)
       VALUES ($1, $2, $3)
       RETURNING id, creado_en`,
      [empresaId, usuarioId, totalCotizacion.toFixed(2)]
    );
    const cotizacionId = cotizacionInsert.rows[0].id;

    for (const det of detalles) {
      await client.query(
        `INSERT INTO cotizacion_detalle (
          cotizacion_id,
          item_id,
          nombre_item,
          precio_unitario,
          iva_porcentaje,
          cantidad,
          total_linea
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          cotizacionId,
          det.itemId,
          det.nombre,
          det.precioUnitario.toFixed(2),
          det.ivaPorcentaje,
          det.cantidad,
          det.totalLinea.toFixed(2)
        ]
      );
    }

    await client.query('COMMIT');

    // Generación del PDF con Nombre, Precio, IVA, Cantidad y Precio total al final
    const pdfDir = path.resolve('storage/cotizaciones');
    fs.mkdirSync(pdfDir, { recursive: true });
    const pdfFilePath = path.join(pdfDir, `cotizacion-${cotizacionId}.pdf`);

    await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const writeStream = fs.createWriteStream(pdfFilePath);

      doc.pipe(writeStream);

      doc.fontSize(18).font('Helvetica-Bold').text(`Cotización #${cotizacionId}`);
      doc.moveDown(0.4);
      doc.fontSize(10).font('Helvetica').text(`Empresa: ${currentUser.empresa_nombre || 'Mi Empresa'}`);
      doc.text(`Elaborado por: ${currentUser.nombre || currentUser.email || 'Cotizador'}`);
      doc.moveDown(1);

      // Encabezados de tabla
      doc.fontSize(10).font('Helvetica-Bold');
      const headerY = doc.y;
      doc.text('Nombre', 40, headerY, { width: 205 });
      doc.text('Precio', 250, headerY, { width: 80 });
      doc.text('IVA', 335, headerY, { width: 55 });
      doc.text('Cantidad', 395, headerY, { width: 65 });
      doc.text('Subtotal', 465, headerY, { width: 90, align: 'right' });
      doc.moveDown(0.6);

      doc.font('Helvetica');
      for (const det of detalles) {
        const rowY = doc.y;
        doc.text(det.nombre, 40, rowY, { width: 205 });
        doc.text(`${det.precioUnitario.toFixed(2)} USD`, 250, rowY, { width: 80 });
        doc.text(`${det.ivaPorcentaje}%`, 335, rowY, { width: 55 });
        doc.text(`${det.cantidad}`, 395, rowY, { width: 65 });
        doc.text(`${det.totalLinea.toFixed(2)} USD`, 465, rowY, { width: 90, align: 'right' });
        doc.moveDown(0.8);
      }

      doc.moveDown(1.2);
      doc.fontSize(13).font('Helvetica-Bold').text(
        `Precio total de la cotización: ${totalCotizacion.toFixed(2)} USD`,
        { align: 'right' }
      );

      doc.end();

      writeStream.on('finish', resolve);
      writeStream.on('error', reject);
    });

    return res.download(pdfFilePath, `cotizacion-${cotizacionId}.pdf`);
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      // Ignorar error secundario en rollback
    }
    return next(err);
  } finally {
    client.release();
  }
}