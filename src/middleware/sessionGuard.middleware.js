import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';

const INACTIVITY_TIMEOUT_MS = 60 * 1000; // 1 minuto

export const DOC_TYPES = Object.freeze({
  INFORME: 1,
  QUOTE: 2
});

export const ROLES = Object.freeze({
  ADMIN: 1,
  COTIZADOR: 2,
  REGENTE: 3
});

function normalizeRole(rolValue) {
  if (typeof rolValue === 'number') return rolValue;
  const normalized = String(rolValue || '').trim().toLowerCase();
  if (normalized === '1' || normalized === 'admin' || normalized === 'administrador' || normalized === 'superusuario') {
    return ROLES.ADMIN;
  }
  if (normalized === '2' || normalized === 'cotizador') {
    return ROLES.COTIZADOR;
  }
  if (normalized === '3' || normalized === 'regente') {
    return ROLES.REGENTE;
  }
  return null;
}

/**
 * Valida sesión activa y contador de inactividad (1 minuto).
 * Si no hay sesión o expiró, destruye la sesión y, si se pasa `res` con `redirectOnFail: true`, redirige a `/login`.
 */
export function validateSessionActivity(req, res = null, { redirectOnFail = false } = {}) {
  if (!req || !req.session || !req.session.user) {
    if (redirectOnFail && res && !res.headersSent) {
      res.redirect('/login');
    }
    return { valid: false, reason: 'no_session' };
  }

  const now = Date.now();
  const lastActivity = Number(req.session.lastActivity || 0);

  if (lastActivity > 0 && now - lastActivity > INACTIVITY_TIMEOUT_MS) {
    req.session.destroy(() => {});
    if (redirectOnFail && res && !res.headersSent) {
      res.redirect('/login?expired=1');
    }
    return { valid: false, reason: 'timeout' };
  }

  req.session.lastActivity = now;
  return { valid: true, reason: 'active' };
}

/**
 * Valida permisos de escritura según rol:
 * - Rol 1 (Administrador): acceso a todo.
 * - Rol 2 (Cotizador): solo productos y servicios (y cotizaciones) de su empresa.
 * - Rol 3 (Regente): solo datos de su empresa.
 */
export function validateDbWriteScope({ rolCode, empresaId, targetEmpresaId, resource }) {
  const normalizedResource = String(resource || 'productos_servicios').trim().toLowerCase();
  const userEmpresa = Number(empresaId);
  const targetEmpresa = targetEmpresaId !== undefined && targetEmpresaId !== null && targetEmpresaId !== ''
    ? Number(targetEmpresaId)
    : userEmpresa;

  if (rolCode === ROLES.ADMIN) {
    return { allowed: true };
  }

  if (rolCode === ROLES.COTIZADOR) {
    const isProductosServicios =
      normalizedResource === 'productos' ||
      normalizedResource === 'servicios' ||
      normalizedResource === 'productos_servicios' ||
      normalizedResource === 'cotizacion';

    if (!isProductosServicios) {
      return { allowed: false, message: 'El cotizador solo puede escribir en productos y servicios de su empresa.' };
    }
    if (!Number.isInteger(userEmpresa) || userEmpresa <= 0 || userEmpresa !== targetEmpresa) {
      return { allowed: false, message: 'Acceso denegado: la empresa no coincide con tu sesión.' };
    }
    return { allowed: true };
  }

  if (rolCode === ROLES.REGENTE) {
    const isDatosEmpresa =
      normalizedResource === 'empresa' ||
      normalizedResource === 'datos_empresa';

    if (!isDatosEmpresa) {
      return { allowed: false, message: 'El regente solo tiene permiso de escritura sobre los datos de su empresa.' };
    }
    if (!Number.isInteger(userEmpresa) || userEmpresa <= 0 || userEmpresa !== targetEmpresa) {
      return { allowed: false, message: 'Acceso denegado: solo puedes operar sobre los datos de tu empresa.' };
    }
    return { allowed: true };
  }

  return { allowed: false, message: 'Rol no autorizado para operaciones de escritura.' };
}

export async function generatePdfDocument(docType, rol, empresaId, sessionValidatorFn, data = {}, req = null, res = null) {
  if (typeof sessionValidatorFn !== 'function') {
    throw new Error('Se requiere una función válida para validar la sesión al generar el PDF.');
  }

  if (req && res) {
    const sessionCheck = sessionValidatorFn(req, res);
    if (
      sessionCheck === false ||
      (typeof sessionCheck === 'object' && sessionCheck !== null && sessionCheck.valid === false)
    ) {
      throw new Error('Sesión inválida o expirada por inactividad de 1 minuto.');
    }
  }

  const parsedDocType = Number(docType);
  if (parsedDocType !== DOC_TYPES.INFORME && parsedDocType !== DOC_TYPES.QUOTE) {
    throw new Error('Tipo de documento inválido. Use 1 para informe o 2 para quote.');
  }

  const parsedRole = normalizeRole(rol);
  if (![ROLES.ADMIN, ROLES.COTIZADOR, ROLES.REGENTE].includes(parsedRole)) {
    throw new Error('Rol inválido. Use 1 (administrador), 2 (cotizador) o 3 (regente).');
  }

  const parsedEmpresaId = Number(empresaId);
  if (!Number.isInteger(parsedEmpresaId) || parsedEmpresaId <= 0) {
    throw new Error('empresa_id inválido para generar el PDF.');
  }

  const docTypeLabel = parsedDocType === DOC_TYPES.INFORME ? 'Informe' : 'Quote';
  const roleLabelMap = {
    [ROLES.ADMIN]: 'Administrador',
    [ROLES.COTIZADOR]: 'Cotizador',
    [ROLES.REGENTE]: 'Regente'
  };

  const outDir = path.resolve('storage/pdfs');
  fs.mkdirSync(outDir, { recursive: true });

  const fileName = `${docTypeLabel.toLowerCase()}-emp${parsedEmpresaId}-${Date.now()}.pdf`;
  const filePath = path.join(outDir, fileName);

  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const stream = fs.createWriteStream(filePath);

    doc.pipe(stream);

    doc.fontSize(18).font('Helvetica-Bold').text(`${docTypeLabel} - Empresa #${parsedEmpresaId}`);
    doc.moveDown(0.5);
    doc.fontSize(10).font('Helvetica').text(`Generado por rol: ${roleLabelMap[parsedRole]} (${parsedRole})`);
    doc.text(`Fecha de emisión: ${new Date().toISOString()}`);
    doc.moveDown(1);

    const items = Array.isArray(data.items) ? data.items : [];
    if (items.length > 0) {
      doc.fontSize(11).font('Helvetica-Bold').text('Detalle');
      doc.moveDown(0.4);
      doc.fontSize(10).font('Helvetica');

      for (const item of items) {
        const nombre = item.nombre || 'Ítem';
        const precio = Number(item.precioUnitario ?? item.precio ?? 0).toFixed(2);
        const iva = Number(item.ivaPorcentaje ?? item.iva ?? 0);
        const cantidad = Number(item.cantidad ?? 1);
        const subtotal = Number(item.totalLinea ?? precio * cantidad * (1 + iva / 100)).toFixed(2);
        doc.text(`${nombre} | Precio: ${precio} USD | IVA: ${iva}% | Cant: ${cantidad} | Total: ${subtotal} USD`);
      }
      doc.moveDown(0.8);
    }

    if (data.total !== undefined && data.total !== null) {
      doc.fontSize(12).font('Helvetica-Bold').text(
        `Total: ${Number(data.total).toFixed(2)} USD`,
        { align: 'right' }
      );
    }

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  return { filePath, fileName, docType: parsedDocType, rol: parsedRole, empresaId: parsedEmpresaId };
}

export async function generateQuotePdf(
  docType,
  rol,
  empresaId,
  validateSessionFn,
  data = {},
  req = null,
  res = null
) {
  if (typeof validateSessionFn === 'function') {
    const sessionCheck = validateSessionFn(req, res);
    if (
      sessionCheck === false ||
      (typeof sessionCheck === 'object' && sessionCheck !== null && sessionCheck.valid === false)
    ) {
      throw new Error('Sesión no válida o expirada.');
    }
  }

  const empresa = data.empresa || {};
  const nombreEmpresa = empresa.nombre || empresa.nombre_completo || 'Empresa';
  const rif = empresa.rif || empresa.documento || 'No especificado';
  const telefono = empresa.telefono || 'No especificado';
  const correo = empresa.correo || empresa.email || 'No especificado';
  const ubicacion = empresa.ubicacion || empresa.direccion || 'No especificada';

  const items = Array.isArray(data.items) ? data.items : [];
  const codigoCotizacion = data.codigo || data.codigo_cotizacion || `COT-${Date.now()}`;
  const fechaEmision = data.fechaEmision || new Date().toLocaleDateString('es-VE');

  let totalCotizacion = 0;
  const rows = items.map((item) => {
    const cantidad = Number(item.cantidad ?? 1);
    const precioBase = Number(item.precioBase ?? item.precio_unitario ?? item.precio ?? 0);
    const ivaPct = Number(item.iva ?? item.iva_porcentaje ?? 0);
    const subtotalBase = cantidad * precioBase;
    const totalLinea =
      item.total !== undefined
        ? Number(item.total)
        : subtotalBase + subtotalBase * (ivaPct / 100);

    totalCotizacion += totalLinea;

    return {
      cantidad,
      nombre: String(item.nombre || item.nombre_item || 'Ítem'),
      precioBase,
      ivaPct,
      totalLinea
    };
  });

  if (data.totalCotizacion !== undefined && data.totalCotizacion !== null) {
    totalCotizacion = Number(data.totalCotizacion);
  }

  const outDir = path.resolve('storage', 'cotizaciones');
  fs.mkdirSync(outDir, { recursive: true });

  const safeCode = String(codigoCotizacion).replace(/[^a-zA-Z0-9_-]/g, '');
  const fileName = `${safeCode || 'cotizacion'}.pdf`;
  const filePath = path.join(outDir, fileName);

  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const writeStream = fs.createWriteStream(filePath);

    doc.pipe(writeStream);

    doc.fontSize(16).font('Helvetica-Bold').text(nombreEmpresa);
    doc.moveDown(0.3);
    doc.fontSize(10).font('Helvetica');
    doc.text(`RIF / Documento: ${rif}`);
    doc.text(`Teléfono: ${telefono}`);
    doc.text(`Correo: ${correo}`);
    doc.text(`Ubicación: ${ubicacion}`);

    doc.moveDown(1);
    doc.moveTo(40, doc.y).lineTo(555, doc.y).stroke();
    doc.moveDown(0.8);

    const colX = {
      cantidad: 40,
      nombre: 105,
      precioBase: 315,
      iva: 405,
      total: 465
    };
    const colWidth = {
      cantidad: 60,
      nombre: 205,
      precioBase: 85,
      iva: 55,
      total: 90
    };

    const headerY = doc.y;
    doc.fontSize(9).font('Helvetica-Bold');
    doc.text('CANTIDAD', colX.cantidad, headerY, { width: colWidth.cantidad });
    doc.text('PRODUCTO/SERVICIO', colX.nombre, headerY, { width: colWidth.nombre });
    doc.text('PRECIO BASE', colX.precioBase, headerY, { width: colWidth.precioBase, align: 'right' });
    doc.text('IVA (%)', colX.iva, headerY, { width: colWidth.iva, align: 'right' });
    doc.text('TOTAL', colX.total, headerY, { width: colWidth.total, align: 'right' });

    doc.moveDown(0.5);
    doc.moveTo(40, doc.y).lineTo(555, doc.y).stroke();
    doc.moveDown(0.5);

    doc.fontSize(9).font('Helvetica');
    for (const row of rows) {
      const y = doc.y;
      doc.text(String(row.cantidad), colX.cantidad, y, { width: colWidth.cantidad });
      doc.text(row.nombre, colX.nombre, y, { width: colWidth.nombre });
      doc.text(row.precioBase.toFixed(2), colX.precioBase, y, { width: colWidth.precioBase, align: 'right' });
      doc.text(`${row.ivaPct}%`, colX.iva, y, { width: colWidth.iva, align: 'right' });
      doc.text(row.totalLinea.toFixed(2), colX.total, y, { width: colWidth.total, align: 'right' });
      doc.moveDown(0.8);
    }

    doc.moveDown(0.8);
    doc.moveTo(40, doc.y).lineTo(555, doc.y).stroke();
    doc.moveDown(0.6);

    doc.fontSize(12).font('Helvetica-Bold').text(
      `PRECIO TOTAL DE LA COTIZACIÓN: ${totalCotizacion.toFixed(2)}`,
      40,
      doc.y,
      { width: 515, align: 'right' }
    );

    doc.moveDown(1);
    doc.fontSize(10).font('Helvetica');
    doc.text(`Código de cotización: ${codigoCotizacion}`, 40);
    doc.text(`Fecha de emisión: ${fechaEmision}`, 40);

    doc.end();

    writeStream.on('finish', resolve);
    writeStream.on('error', reject);
  });

  if (req) {
    req.generatedQuotePdf = {
      filePath,
      fileName,
      docType,
      rol,
      empresaId,
      totalCotizacion
    };
  }
}

export function quoterManagementMiddleware(options = {}) {
  const defaultDocType = options.docType ?? DOC_TYPES.QUOTE;
  const defaultResource = options.resource ?? 'productos_servicios';

  return function handleQuoterMiddleware(req, res, next) {
    const sessionStatus = validateSessionActivity(req, res);

    if (!sessionStatus.valid) {
      if (req.xhr || req.headers.accept?.includes('application/json')) {
        return res.status(401).json({
          error: sessionStatus.reason === 'timeout'
            ? 'Sesión cerrada por inactividad (más de 1 minuto sin trabajar).'
            : 'Sesión no válida.'
        });
      }
      return res.redirect('/login?expired=1');
    }

    const user = req.session.user;
    const rolCode = normalizeRole(user.rol);
    const empresaId = user.empresa_id;

    const isWriteMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(req.method || '').toUpperCase());
    if (isWriteMethod) {
      const targetEmpresaId =
        req.body?.empresa_id ??
        req.params?.empresaId ??
        req.query?.empresa_id ??
        empresaId;

      const writeCheck = validateDbWriteScope({
        rolCode,
        empresaId,
        targetEmpresaId,
        resource: req.body?.recurso || defaultResource
      });

      if (!writeCheck.allowed) {
        return res.status(403).send(writeCheck.message);
      }
    }

    req.quoterMiddleware = {
      rolCode,
      empresaId,
      validateSessionActivity,
      generatePdfDocument: (docType = defaultDocType, customRol = rolCode, customEmpresaId = empresaId, pdfData = {}) =>
        generatePdfDocument(
          docType,
          customRol,
          customEmpresaId,
          validateSessionActivity,
          pdfData,
          req,
          res
        ),
      generateQuotePdf: (docType = DOC_TYPES.QUOTE, customRol = rolCode, customEmpresaId = empresaId, quoteData = {}) =>
        generateQuotePdf(
          docType,
          customRol,
          customEmpresaId,
          validateSessionActivity,
          quoteData,
          req,
          res
        )
    };

    return next();
  };
}

export default quoterManagementMiddleware;