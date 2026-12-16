import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { pool } from './../../../db/pool.js';

/**
 * GET /dashboard/cotizaciones
 * Carga los ítems aprobados y activos de la empresa con su IVA desde `categorias`,
 * consulta las cotizaciones registradas en `cotizaciones` y renderiza `quotermg`.
 */
export async function renderQuoterManagement(req, res, next) {
  try {
    const currentUser = req.session.user;
    const empresaId = Number(currentUser.empresa_id);

    const itemsQuery = `
      SELECT
        ic.item_id AS id,
        ic.tipo_item AS tipo,
        COALESCE(p.nombre, s.nombre) AS nombre,
        p.marca AS marca,
        p.fabricante AS fabricante,
        COALESCE(p.descripcion, s.descripcion, '') AS descripcion,
        COALESCE(p.precio_unitario, s.precio_unitario, 0) AS precio_unitario,
        COALESCE(cp.titulo, cs.titulo, 'Sin categoría') AS categoria_titulo,
        COALESCE(cp.iva_porcentaje, cs.iva_porcentaje, 0) AS iva_porcentaje,
        COALESCE(p.activo, s.activo, false) AS activo,
        COALESCE(p.estado_aprobacion, s.estado_aprobacion, '') AS estado_aprobacion
      FROM item_company ic
      LEFT JOIN producto p
        ON ic.tipo_item = 'producto' AND p.item_id = ic.item_id
      LEFT JOIN categorias cp
        ON cp.id = p.categoria_id
      LEFT JOIN servicio s
        ON ic.tipo_item = 'servicio' AND s.item_id = ic.item_id
      LEFT JOIN categorias cs
        ON cs.id = s.categoria_id
      WHERE ic.empresa_id = $1
        AND COALESCE(p.activo, s.activo, false) = TRUE
        AND LOWER(COALESCE(p.estado_aprobacion, s.estado_aprobacion, '')) = 'aprobado'
      ORDER BY nombre ASC
    `;

    const quotesQuery = `
      SELECT
        id,
        empresa_id,
        creado_por,
        codigo,
        cliente_nombre,
        fecha_emision,
        subtotal_sin_iva,
        total_iva,
        total_con_iva
      FROM cotizaciones
      WHERE empresa_id = $1
      ORDER BY fecha_emision DESC, id DESC
    `;

    const [itemsRes, quotesRes] = await Promise.all([
      pool.query(itemsQuery, [empresaId]),
      pool.query(quotesQuery, [empresaId])
    ]);

    return res.render('quotermg', {
      title: 'Gestionar cotizaciones | Cotizaciones Ya!',
      user: currentUser,
      items: itemsRes.rows,
      cotizaciones: quotesRes.rows,
      empresaNombre: currentUser.empresa_nombre || 'Mi Empresa',
      activePage: 'cotizaciones',
      error: null,
      success: null
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /dashboard/cotizaciones
 * Registra la cotización inmutable en `cotizaciones` y `detalle_cotizacion`
 * y genera/descarga el PDF con los totales y snapshots del momento.
 */
export async function createAndGeneratePdf(req, res, next) {
  const client = await pool.connect();
  try {
    const currentUser = req.session.user;
    const empresaId = Number(currentUser.empresa_id);
    const usuarioId = Number(currentUser.id);

    const clienteNombre = String(req.body.cliente_nombre || '').trim();

    if (!clienteNombre) {
      return res.status(400).send('El nombre del cliente es obligatorio para crear la cotización.');
    }

    let selected = [];

    if (Array.isArray(req.body.items) && Array.isArray(req.body.cantidades)) {
      selected = req.body.items.map((itemIdVal, idx) => ({
        itemId: Number(itemIdVal),
        cantidad: Number(req.body.cantidades[idx])
      }));
    } else {
      const rawItems = Array.isArray(req.body.items)
        ? req.body.items
        : Object.values(req.body.items || {});

      selected = rawItems
        .filter((entry) => entry && (entry.selected === '1' || entry.selected === true || entry.selected === 'true' || entry.selected === undefined))
        .map((entry) => ({
          itemId: Number(entry.item_id),
          cantidad: Number(entry.cantidad)
        }));
    }

    selected = selected.filter(
      (entry) => Number.isInteger(entry.itemId) && entry.itemId > 0
    );

    if (selected.length === 0) {
      return res.status(400).send('Debes seleccionar al menos un producto o servicio para guardar la cotización.');
    }

    for (const entry of selected) {
      if (!Number.isFinite(entry.cantidad) || entry.cantidad <= 0) {
        return res.status(400).send('La cantidad de cada ítem seleccionado debe ser mayor que 0.');
      }
    }

    await client.query('BEGIN');

    const detalles = [];
    let subtotalSinIvaTotal = 0;
    let totalIvaGeneral = 0;
    let totalConIvaGeneral = 0;

    for (const entry of selected) {
      const linkRes = await client.query(
        'SELECT item_id, empresa_id, tipo_item FROM item_company WHERE item_id = $1',
        [entry.itemId]
      );
      const linkRow = linkRes.rows[0];

      if (!linkRow || Number(linkRow.empresa_id) !== empresaId) {
        await client.query('ROLLBACK');
        return res.status(400).send(`El ítem #${entry.itemId} no pertenece a tu empresa.`);
      }

      const isServicio = linkRow.tipo_item === 'servicio';
      const itemQuery = isServicio
        ? `SELECT
             s.item_id,
             s.nombre,
             s.precio_unitario,
             COALESCE(c.titulo, 'Sin categoría') AS categoria_titulo,
             COALESCE(c.iva_porcentaje, 0) AS iva_porcentaje
           FROM servicio s
           LEFT JOIN categorias c ON c.id = s.categoria_id
           WHERE s.item_id = $1
             AND s.activo = TRUE
             AND LOWER(s.estado_aprobacion) = 'aprobado'`
        : `SELECT
             p.item_id,
             p.nombre,
             p.precio_unitario,
             COALESCE(c.titulo, 'Sin categoría') AS categoria_titulo,
             COALESCE(c.iva_porcentaje, 0) AS iva_porcentaje
           FROM producto p
           LEFT JOIN categorias c ON c.id = p.categoria_id
           WHERE p.item_id = $1
             AND p.activo = TRUE
             AND LOWER(p.estado_aprobacion) = 'aprobado'`;

      const itemRes = await client.query(itemQuery, [entry.itemId]);
      const itemRow = itemRes.rows[0];

      if (!itemRow) {
        await client.query('ROLLBACK');
        return res.status(400).send(`El ítem #${entry.itemId} no está disponible o no está aprobado.`);
      }

      const precioUnitario = Number(itemRow.precio_unitario);
      const ivaPorcentaje = Number(itemRow.iva_porcentaje);
      const cantidad = Number(entry.cantidad);
      const subtotalLinea = Number((precioUnitario * cantidad).toFixed(2));
      const ivaLinea = Number((subtotalLinea * (ivaPorcentaje / 100)).toFixed(2));
      const totalLinea = Number((subtotalLinea + ivaLinea).toFixed(2));

      subtotalSinIvaTotal = Number((subtotalSinIvaTotal + subtotalLinea).toFixed(2));
      totalIvaGeneral = Number((totalIvaGeneral + ivaLinea).toFixed(2));
      totalConIvaGeneral = Number((totalConIvaGeneral + totalLinea).toFixed(2));

      detalles.push({
        itemId: Number(itemRow.item_id),
        nombreSnapshot: itemRow.nombre,
        categoriaSnapshot: itemRow.categoria_titulo,
        ivaPorcentajeSnapshot: ivaPorcentaje,
        cantidad,
        precioUnitarioSnapshot: precioUnitario,
        subtotalLinea,
        ivaLinea,
        totalLinea
      });
    }

    const codigoTemporal = `COT-${Date.now()}`;
    const cotizacionInsert = await client.query(
      `INSERT INTO cotizaciones (
         empresa_id,
         creado_por,
         codigo,
         cliente_nombre,
         subtotal_sin_iva,
         total_iva,
         total_con_iva
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, codigo, fecha_emision`,
      [
        empresaId,
        Number.isInteger(usuarioId) && usuarioId > 0 ? usuarioId : null,
        codigoTemporal,
        clienteNombre,
        subtotalSinIvaTotal.toFixed(2),
        totalIvaGeneral.toFixed(2),
        totalConIvaGeneral.toFixed(2)
      ]
    );

    const cotizacionId = cotizacionInsert.rows[0].id;
    const codigoFinal = `COT-${String(cotizacionId).padStart(6, '0')}`;

    await client.query(
      `UPDATE cotizaciones SET codigo = $1 WHERE id = $2`,
      [codigoFinal, cotizacionId]
    );

    for (const det of detalles) {
      await client.query(
        `INSERT INTO detalle_cotizacion (
           cotizacion_id,
           empresa_id,
           item_id,
           nombre_snapshot,
           categoria_snapshot,
           iva_porcentaje_snapshot,
           cantidad,
           precio_unitario_snapshot,
           subtotal_linea,
           iva_linea,
           total_linea
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          cotizacionId,
          empresaId,
          det.itemId,
          det.nombreSnapshot,
          det.categoriaSnapshot,
          det.ivaPorcentajeSnapshot.toFixed(2),
          det.cantidad.toFixed(2),
          det.precioUnitarioSnapshot.toFixed(2),
          det.subtotalLinea.toFixed(2),
          det.ivaLinea.toFixed(2),
          det.totalLinea.toFixed(2)
        ]
      );
    }

    await client.query('COMMIT');

    const pdfDir = path.resolve('storage/cotizaciones');
    fs.mkdirSync(pdfDir, { recursive: true });
    const pdfFilePath = path.join(pdfDir, `${codigoFinal}.pdf`);

    await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const writeStream = fs.createWriteStream(pdfFilePath);

      doc.pipe(writeStream);

      doc.fontSize(18).font('Helvetica-Bold').text(`Cotización ${codigoFinal}`);
      doc.moveDown(0.4);
      doc.fontSize(10).font('Helvetica').text(`Empresa: ${currentUser.empresa_nombre || 'Mi Empresa'}`);
      doc.text(`Cliente: ${clienteNombre}`);
      doc.text(`Elaborado por: ${currentUser.nombre || currentUser.email || 'Cotizador'}`);
      doc.moveDown(1);

      doc.fontSize(10).font('Helvetica-Bold');
      const headerY = doc.y;
      doc.text('Nombre', 40, headerY, { width: 190 });
      doc.text('Precio', 235, headerY, { width: 75 });
      doc.text('IVA', 315, headerY, { width: 55 });
      doc.text('Cant.', 375, headerY, { width: 60 });
      doc.text('Total', 440, headerY, { width: 115, align: 'right' });
      doc.moveDown(0.6);

      doc.font('Helvetica');
      for (const det of detalles) {
        const rowY = doc.y;
        doc.text(det.nombreSnapshot, 40, rowY, { width: 190 });
        doc.text(`${det.precioUnitarioSnapshot.toFixed(2)} USD`, 235, rowY, { width: 75 });
        doc.text(`${det.ivaPorcentajeSnapshot}%`, 315, rowY, { width: 55 });
        doc.text(`${det.cantidad}`, 375, rowY, { width: 60 });
        doc.text(`${det.totalLinea.toFixed(2)} USD`, 440, rowY, { width: 115, align: 'right' });
        doc.moveDown(0.8);
      }

      doc.moveDown(1);
      doc.fontSize(10).font('Helvetica').text(`Subtotal sin IVA: ${subtotalSinIvaTotal.toFixed(2)} USD`, { align: 'right' });
      doc.text(`Total IVA: ${totalIvaGeneral.toFixed(2)} USD`, { align: 'right' });
      doc.moveDown(0.3);
      doc.fontSize(13).font('Helvetica-Bold').text(
        `Precio total de la cotización: ${totalConIvaGeneral.toFixed(2)} USD`,
        { align: 'right' }
      );

      doc.end();

      writeStream.on('finish', resolve);
      writeStream.on('error', reject);
    });

    return res.download(pdfFilePath, `${codigoFinal}.pdf`);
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

/**
 * GET /dashboard/cotizaciones/:codigo/pdf
 * Busca la cotización por `codigo` y `empresa_id` de la sesión,
 * lee su detalle desde `detalle_cotizacion` y descarga el PDF.
 */
export async function downloadQuotePdf(req, res, next) {
  try {
    const currentUser = req.session.user;
    const empresaId = Number(currentUser.empresa_id);
    const codigoParam = String(req.params.codigo || '').trim().toUpperCase();

    if (!codigoParam || !/^[A-Z0-9_-]{1,30}$/.test(codigoParam)) {
      return res.status(400).send('Código de cotización inválido.');
    }

    const quoteRes = await pool.query(
      `SELECT
         id,
         empresa_id,
         codigo,
         cliente_nombre,
         fecha_emision,
         subtotal_sin_iva,
         total_iva,
         total_con_iva
       FROM cotizaciones
       WHERE empresa_id = $1 AND UPPER(TRIM(codigo)) = $2
       LIMIT 1`,
      [empresaId, codigoParam]
    );

    const quote = quoteRes.rows[0];
    if (!quote) {
      return res.status(404).send('Cotización no encontrada para tu empresa.');
    }

    const detailsRes = await pool.query(
      `SELECT
         nombre_snapshot,
         categoria_snapshot,
         iva_porcentaje_snapshot,
         cantidad,
         precio_unitario_snapshot,
         subtotal_linea,
         iva_linea,
         total_linea
       FROM detalle_cotizacion
       WHERE cotizacion_id = $1 AND empresa_id = $2
       ORDER BY id ASC`,
      [quote.id, empresaId]
    );

    const codigoFinal = quote.codigo || codigoParam;
    const pdfDir = path.resolve('storage/cotizaciones');
    fs.mkdirSync(pdfDir, { recursive: true });
    const pdfFilePath = path.join(pdfDir, `${codigoFinal}.pdf`);

    await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const writeStream = fs.createWriteStream(pdfFilePath);

      doc.pipe(writeStream);

      doc.fontSize(18).font('Helvetica-Bold').text(`Cotización ${codigoFinal}`);
      doc.moveDown(0.4);
      doc.fontSize(10).font('Helvetica').text(`Empresa: ${currentUser.empresa_nombre || 'Mi Empresa'}`);
      doc.text(`Cliente: ${quote.cliente_nombre || 'Cliente General'}`);
      if (quote.fecha_emision) {
        doc.text(`Fecha de emisión: ${new Date(quote.fecha_emision).toLocaleString('es-VE')}`);
      }
      doc.moveDown(1);

      doc.fontSize(10).font('Helvetica-Bold');
      const headerY = doc.y;
      doc.text('Nombre', 40, headerY, { width: 190 });
      doc.text('Precio', 235, headerY, { width: 75 });
      doc.text('IVA', 315, headerY, { width: 55 });
      doc.text('Cant.', 375, headerY, { width: 60 });
      doc.text('Total', 440, headerY, { width: 115, align: 'right' });
      doc.moveDown(0.6);

      doc.font('Helvetica');
      for (const det of detailsRes.rows) {
        const rowY = doc.y;
        doc.text(det.nombre_snapshot, 40, rowY, { width: 190 });
        doc.text(`${Number(det.precio_unitario_snapshot).toFixed(2)} USD`, 235, rowY, { width: 75 });
        doc.text(`${Number(det.iva_porcentaje_snapshot)}%`, 315, rowY, { width: 55 });
        doc.text(`${Number(det.cantidad)}`, 375, rowY, { width: 60 });
        doc.text(`${Number(det.total_linea).toFixed(2)} USD`, 440, rowY, { width: 115, align: 'right' });
        doc.moveDown(0.8);
      }

      doc.moveDown(1);
      doc.fontSize(10).font('Helvetica').text(
        `Subtotal sin IVA: ${Number(quote.subtotal_sin_iva).toFixed(2)} USD`,
        { align: 'right' }
      );
      doc.text(
        `Total IVA: ${Number(quote.total_iva).toFixed(2)} USD`,
        { align: 'right' }
      );
      doc.moveDown(0.3);
      doc.fontSize(13).font('Helvetica-Bold').text(
        `Precio total de la cotización: ${Number(quote.total_con_iva).toFixed(2)} USD`,
        { align: 'right' }
      );

      doc.end();

      writeStream.on('finish', resolve);
      writeStream.on('error', reject);
    });

    return res.download(pdfFilePath, `${codigoFinal}.pdf`);
  } catch (err) {
    return next(err);
  }
}