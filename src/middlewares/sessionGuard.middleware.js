import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';

const INACTIVITY_TIMEOUT_MS = 60 * 10000; // 10 minutes in milliseconds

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
 * Verifies that an active session exists and that the inactivity counter does not exceed 1 minute.
 * If it has expired, destroys the session and returns a 401 response / performs a redirect.
 * If it is valid, resets the activity counter. 
 */
export function validateSessionActivity(req, res) {
  if (!req.session || !req.session.user) {
    return { valid: false, reason: 'no_session' };
  }

  const now = Date.now();
  const lastActivity = Number(req.session.lastActivity || 0);

  if (lastActivity > 0 && now - lastActivity > INACTIVITY_TIMEOUT_MS) {
    req.session.destroy(() => {});
    return { valid: false, reason: 'timeout' };
  }

  // Reinicia el contador de 1 minuto por actividad en la sesión
  req.session.lastActivity = now;
  return { valid: true, reason: 'active' };
}

/**
 * Valida los permisos de escritura sobre base de datos según rol:
 * - Rol 1 (Administrador): acceso a todo.
 * - Rol 2 (Cotizador): solo productos y servicios de su empresa.
 * - Rol 3 (Regente): solo datos de su empresa (no escritura en productos/servicios ni en datos de otras empresas).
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

/**
 * Genera un documento PDF en disco y devuelve la ruta generada.
 * Acepta al menos 5 parámetros:
 * 1) docType: 1 = informe, 2 = quote
 * 2) rol: 1 = administrador, 2 = cotizador, 3 = regente
 * 3) empresaId: ID de la empresa
 * 4) sessionValidatorFn: función de validación de sesión (ej. validateSessionActivity)
 * 5) data: datos opcionales para el cuerpo del PDF (items, total, título, etc.)
 */
export async function generatePdfDocument(docType, rol, empresaId, sessionValidatorFn, data = {}, req = null, res = null) {
  if (typeof sessionValidatorFn !== 'function') {
    throw new Error('Se requiere una función válida para validar la sesión al generar el PDF.');
  }

  if (req && res) {
    const sessionCheck = sessionValidatorFn(req, res);
    if (!sessionCheck || !sessionCheck.valid) {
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

/**
 * Middleware principal del controlador:
 * 1) Valida sesión y contador de inactividad (1 minuto).
 * 2) Valida permisos de escritura según rol (1=admin, 2=cotizador, 3=regente).
 * 3) Expone la función de generación de PDF en req.quoterMiddleware.generatePdfDocument.
 */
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
        )
    };

    return next();
  };
}

export default sessionGuard;